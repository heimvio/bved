// OpenAPI 3.0 → JSON Schema 2020-12.
//
// OpenAPI 3.0 benutzt einen eigenen Schema-Dialekt. Umgewandelt wird, was
// JSON Schema anders ausdrückt; Beispiele und x-Erweiterungen entfallen.
// Was sich nicht abbilden lässt, steht als Finding im Ergebnis.

import type { Finding, Severity } from '../types.js';
import { BvedSchemaError } from './types.js';
import type { ConvertResult, JsonSchema, Operation, OperationBody, OperationIndex, OperationParameter } from './types.js';
import { isObject, pointerKeys, schemaId } from './util.js';

export interface ConvertOptions {
  /** Kennung der API, siehe apiIdOf(). */
  api: string;
}

const DIALECT = 'https://json-schema.org/draft/2020-12/schema';

/** Unverändert übernommene Schlüsselwörter. */
const COPY = new Set([
  'type', 'title', 'description', 'default', 'enum', 'format', 'pattern', 'multipleOf', 'minimum', 'maximum',
  'minLength', 'maxLength', 'minItems', 'maxItems', 'uniqueItems', 'minProperties', 'maxProperties', 'required',
  'deprecated', 'readOnly', 'writeOnly',
]);
/** Ohne Wirkung auf die Prüfung oder gesondert behandelt. */
const SKIP = new Set(['example', 'examples', 'xml', 'externalDocs', 'nullable', 'discriminator', 'exclusiveMinimum', 'exclusiveMaximum']);

export const KNOWN_FORMATS = new Set([
  'date', 'date-time', 'time', 'duration', 'uri', 'uri-reference', 'email', 'hostname', 'ipv4', 'ipv6', 'uuid', 'regex',
  'byte', 'binary', 'password', 'int32', 'int64', 'float', 'double',
]);

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

const isJson = (contentType: string) => /^application\/(?:[^;]+\+)?json\s*(?:;|$)/i.test(contentType);

/** YAML-Parser nach YAML 1.1 machen aus 2023-12-31 ein Date; im JSON steht immer Text. */
function plain(value: unknown): unknown {
  if (value instanceof Date) {
    const iso = value.toISOString();
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.replace('.000Z', 'Z');
  }
  if (Array.isArray(value)) return value.map(plain);
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
  return value;
}

class Converter {
  readonly findings: Finding[] = [];
  readonly schemas: Record<string, JsonSchema> = {};
  private readonly doc: Record<string, unknown>;
  private readonly components: Record<string, unknown>;

  constructor(doc: object, private readonly api: string) {
    this.doc = doc as Record<string, unknown>;
    const components = isObject(this.doc.components) ? this.doc.components : {};
    this.components = isObject(components.schemas) ? components.schemas : {};
  }

  private find(severity: Severity, code: string, where: string, message: string): void {
    this.findings.push({ severity, code: `bved_api_schema_${code}`, message: `${where}: ${message}`, source: { file: this.api, field: where } });
  }

  run(): OperationIndex {
    for (const [name, schema] of Object.entries(this.components)) this.register(name, schema);
    return this.operations();
  }

  private register(name: string, schema: unknown): void {
    this.schemas[name] = { $schema: DIALECT, $id: schemaId(this.api, name), ...this.schema(schema, name) };
  }

  /** Schemas außerhalb von components bekommen einen eigenen Namen. */
  private registerInline(base: string, schema: unknown): string {
    let name = base;
    for (let n = 2; Object.hasOwn(this.schemas, name) || Object.hasOwn(this.components, name); n++) name = `${base}.${n}`;
    this.register(name, schema);
    return name;
  }

  private componentName(ref: unknown): { name: string; rest: string } | null {
    const match = typeof ref === 'string' ? /^#\/components\/schemas\/([^/]+)(\/.*)?$/.exec(ref) : null;
    if (!match) return null;
    const name = pointerKeys('/' + decodeURIComponent(match[1]!))[0]!;
    return Object.hasOwn(this.components, name) ? { name, rest: match[2] ?? '' } : null;
  }

  private ref(ref: unknown, where: string): string {
    const target = this.componentName(ref);
    if (target) return schemaId(this.api, target.name) + (target.rest && `#${target.rest}`);
    // Bleibt stehen, damit createValidator daran scheitert, statt ungeprüft durchzulassen.
    this.find('error', 'ref', where, `Verweis ${String(ref)} führt auf kein Schema dieses Dokuments`);
    return String(ref);
  }

  private schema(input: unknown, where: string): JsonSchema {
    if (!isObject(input)) throw new BvedSchemaError(`${this.api}: ${where} ist kein Schema`);
    if (input.$ref !== undefined) {
      const ignored = Object.keys(input).filter((k) => !['$ref', 'description', 'summary'].includes(k) && !k.startsWith('x-'));
      if (ignored.length) this.find('warning', 'ref_siblings', where, `neben $ref ohne Wirkung (OpenAPI 3.0): ${ignored.join(', ')}`);
      return { $ref: this.ref(input.$ref, where) };
    }

    const out: JsonSchema = {};
    for (const [key, value] of Object.entries(input)) {
      if (COPY.has(key)) out[key] = plain(value);
      else if (key === 'properties' && isObject(value))
        out.properties = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.schema(v, `${where}.${k}`)]));
      else if (key === 'items') out.items = this.schema(value, `${where}[]`);
      else if (key === 'not') out.not = this.schema(value, `${where}.not`);
      else if (key === 'additionalProperties') out[key] = typeof value === 'boolean' ? value : this.schema(value, `${where}.*`);
      else if ((key === 'allOf' || key === 'oneOf' || key === 'anyOf') && Array.isArray(value))
        out[key] = value.map((v, i) => this.schema(v, `${where}.${key}${i}`));
      // Eigene Fehlertexte für ajv-errors.
      else if (key === 'x-error-message') out.errorMessage = plain(value);
      else if (!SKIP.has(key) && !key.startsWith('x-')) {
        this.find('error', 'keyword', where, `unbekanntes Schlüsselwort ${key}`);
        out[key] = plain(value);
      }
    }

    this.inferType(out, where);
    this.exclusive(input, out, 'exclusiveMinimum', 'minimum', where);
    this.exclusive(input, out, 'exclusiveMaximum', 'maximum', where);
    this.formatAndPattern(out, where);
    if (input.discriminator !== undefined) this.discriminator(input, out, where);
    if (out.readOnly === true || out.writeOnly === true)
      this.find('info', 'direction', where, 'readOnly/writeOnly wird nicht nach Anfrage und Antwort unterschieden');
    return input.nullable === true ? this.nullable(out) : out;
  }

  /** `properties` ohne `type` ließe in JSON Schema auch Text oder Zahlen zu; gemeint ist ein Objekt. */
  private inferType(out: JsonSchema, where: string): void {
    if (out.type !== undefined) return;
    const type = out.properties ? 'object' : out.items ? 'array' : null;
    if (!type) return;
    out.type = type;
    this.find('info', 'type_inferred', where, `type fehlt, angenommen wird ${type}`);
  }

  private exclusive(input: JsonSchema, out: JsonSchema, flag: string, limit: string, where: string): void {
    const value = input[flag];
    if (typeof value === 'boolean') {
      if (!value) return;
      if (out[limit] === undefined) return this.find('warning', 'exclusive', where, `${flag} ohne ${limit} hat keine Wirkung`);
      out[flag] = out[limit];
      delete out[limit];
    } else if (value !== undefined) out[flag] = value;
  }

  private formatAndPattern(out: JsonSchema, where: string): void {
    if (typeof out.format === 'string' && !KNOWN_FORMATS.has(out.format)) {
      this.find('warning', 'format', where, `format ${out.format} ist unbekannt und wird nicht geprüft`);
      delete out.format;
    }
    if (typeof out.pattern !== 'string') return;
    try {
      new RegExp(out.pattern, 'u');
    } catch {
      try {
        new RegExp(out.pattern);
        this.find('info', 'pattern', where, 'pattern ist nur ohne Unicode-Modus gültig und wird so geprüft');
      } catch {
        this.find('error', 'pattern', where, 'pattern ist kein gültiger regulärer Ausdruck');
      }
    }
  }

  /**
   * Der Diskriminator wählt den Zweig: je Zweig `if` Wert passt, `then` Schema.
   * Gegenüber oneOf nennt die Prüfung so nur die Fehler des gemeinten Zweigs.
   */
  private discriminator(input: JsonSchema, out: JsonSchema, where: string): void {
    const { propertyName, mapping } = isObject(input.discriminator) ? input.discriminator : {};
    const keyword = Array.isArray(input.oneOf) ? 'oneOf' : 'anyOf';
    const branches = input[keyword];
    if (typeof propertyName !== 'string' || !Array.isArray(branches)) {
      return this.find('warning', 'discriminator', where, 'discriminator ohne oneOf/anyOf: geprüft wird nur das Grundschema');
    }
    const names = branches.map((b) => (isObject(b) ? this.componentName(b.$ref) : null)).map((t) => (t && !t.rest ? t.name : null));
    if (names.includes(null)) {
      return this.find('warning', 'discriminator', where, `discriminator mit eingebettetem Zweig: geprüft wird ${keyword}`);
    }
    const mapped = Object.entries(isObject(mapping) ? mapping : {}).map(([value, target]) => {
      const name = this.componentName(target)?.name ?? String(target);
      if (!names.includes(name)) this.find('error', 'discriminator', where, `Zuordnung ${value} zeigt auf keinen Zweig`);
      return { value, name };
    });
    const valuesOf = (name: string) => [
      ...mapped.filter((m) => m.name === name).map((m) => m.value),
      // Der Schemaname gilt auch ohne Zuordnung, außer er ist als Wert schon vergeben.
      ...(mapped.some((m) => m.value === name) ? [] : [name]),
    ];
    const values = (names as string[]).map(valuesOf);
    const select = (allowed: string[]) => ({
      type: 'object',
      required: [propertyName],
      properties: { [propertyName]: { type: 'string', enum: allowed } },
    });
    const converted = out[keyword] as JsonSchema[];
    delete out[keyword];
    const choice = { ...select([...new Set(values.flat())]), allOf: converted.map((then, i) => ({ if: select(values[i]!), then })) };
    out.allOf = [...((out.allOf as JsonSchema[] | undefined) ?? []), choice];
  }

  private nullable(out: JsonSchema): JsonSchema {
    if (out.allOf || out.oneOf || out.anyOf || out.not) return { if: { type: 'null' }, else: out };
    if (Array.isArray(out.enum) && !out.enum.includes(null)) out.enum = [...out.enum, null];
    if (typeof out.type === 'string') out.type = [out.type, 'null'];
    return out;
  }

  // --- Operationen ----------------------------------------------------------

  /** Löst Verweise auf components/responses, requestBodies und parameters auf. */
  private resolve(value: unknown, where: string): Record<string, unknown> {
    let current = value;
    for (let depth = 0; isObject(current) && typeof current.$ref === 'string'; depth++) {
      const ref = current.$ref;
      current = !ref.startsWith('#/') || depth > 20
        ? undefined
        : pointerKeys(decodeURIComponent(ref.slice(1))).reduce<unknown>(
            (node, key) => (isObject(node) && Object.hasOwn(node, key) ? node[key] : undefined), this.doc);
      if (current === undefined) throw new BvedSchemaError(`${this.api}: ${where}: Verweis ${ref} nicht auflösbar`);
    }
    return isObject(current) ? current : {};
  }

  private body(value: Record<string, unknown>, name: string): OperationBody {
    const content = isObject(value.content) ? value.content : {};
    const contentTypes = Object.keys(content);
    const json = contentTypes.filter((type) => {
      const schema = (content[type] as { schema?: unknown } | null)?.schema;
      // Text mit format binary heißt: beliebige Rohdaten, auch unter application/json.
      return isJson(type) && isObject(schema) && schema.format !== 'binary';
    });
    if (!json.length) return { schema: null, contentTypes };
    if (json.length > 1) this.find('warning', 'content', name, `mehrere JSON-Formate, geprüft wird ${json[0]}`);
    const schema = (content[json[0]!] as { schema: Record<string, unknown> }).schema;
    const target = this.componentName(schema.$ref);
    return { schema: target && !target.rest ? target.name : this.registerInline(name, schema), contentTypes };
  }

  private parameters(lists: unknown[], operationId: string): OperationParameter[] {
    const byKey = new Map<string, Record<string, unknown>>();
    for (const raw of lists.flatMap((l) => (Array.isArray(l) ? l : []))) {
      const parameter = this.resolve(raw, operationId);
      byKey.set(`${String(parameter.in)}:${String(parameter.name)}`, parameter);
    }
    const out: OperationParameter[] = [];
    for (const parameter of byKey.values()) {
      const name = String(parameter.name);
      const label = `${operationId}.parameter.${name}`;
      if (!isObject(parameter.schema)) {
        this.find('warning', 'parameter', label, 'Parameter ohne schema wird nicht geprüft');
        continue;
      }
      out.push({ name, in: String(parameter.in), required: parameter.required === true, schema: this.registerInline(label, parameter.schema) });
    }
    return out;
  }

  private operations(): OperationIndex {
    const index: OperationIndex = {};
    for (const [path, rawItem] of Object.entries(isObject(this.doc.paths) ? this.doc.paths : {})) {
      const item = this.resolve(rawItem, path);
      for (const method of METHODS) {
        const op = item[method];
        if (!isObject(op)) continue;
        const operationId = typeof op.operationId === 'string' ? op.operationId : `${method} ${path}`;
        if (Object.hasOwn(index, operationId)) throw new BvedSchemaError(`${this.api}: operationId ${operationId} ist doppelt`);
        const operation: Operation = {
          method, path, parameters: this.parameters([item.parameters, op.parameters], operationId), request: null, responses: {},
        };
        if (op.requestBody !== undefined) {
          const request = this.resolve(op.requestBody, operationId);
          operation.request = { ...this.body(request, `${operationId}.request`), required: request.required === true };
          if (!operation.request.required)
            this.find('info', 'request_optional', operationId, 'der Nachrichtentext der Anfrage ist laut Spezifikation optional');
        }
        for (const [status, response] of Object.entries(isObject(op.responses) ? op.responses : {}))
          operation.responses[status] = this.body(this.resolve(response, operationId), `${operationId}.response.${status}`);
        index[operationId] = operation;
      }
    }
    return index;
  }
}

/** Wandelt ein OpenAPI-3.0-Dokument um. Die Eingabe bleibt unverändert. */
export function openApiToJsonSchema(doc: object, opts: ConvertOptions): ConvertResult {
  const { openapi, info } = doc as { openapi?: unknown; info?: { version?: unknown } };
  if (!/^3\.0\.\d+/.test(String(openapi))) throw new BvedSchemaError(`${opts.api}: erwartet wird OpenAPI 3.0, gefunden ${String(openapi)}`);
  const converter = new Converter(doc, opts.api);
  const operations = converter.run();
  return { api: opts.api, version: String(info?.version ?? ''), schemas: converter.schemas, operations, findings: converter.findings };
}
