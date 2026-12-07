// TypeScript-Typen aus einem OpenAPI-Dokument. Grundlage ist das umgewandelte
// JSON Schema, damit Typen und Prüfung dieselbe Auslegung haben.

import { apiIdOf } from './load.js';
import { openApiToJsonSchema } from './convert.js';
import type { JsonSchema, OperationBody } from './types.js';
import { isObject, schemaId } from './util.js';

export interface GenerateTypesOptions {
  /** Kennung der API; ohne Angabe aus dem Dokument bestimmt. */
  api?: string;
  /** Beschreibungen als Kommentare übernehmen (Vorgabe: ja). */
  comments?: boolean;
}

const SCALARS: Record<string, string> = { string: 'string', number: 'number', integer: 'number', boolean: 'boolean', null: 'null' };

const key = (name: string) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name));
const combine = (parts: string[], operator: '|' | '&') => {
  const unique = [...new Set(parts)];
  return unique.length === 1 ? unique[0]! : `(${unique.join(` ${operator} `)})`;
};
const isFreeObject = (s: JsonSchema) =>
  s.type === 'object' && !s.$ref && !s.properties && !s.additionalProperties && !s.required && !s.allOf && !s.oneOf && !s.anyOf;

class Generator {
  private readonly names = new Map<string, string>();
  private readonly used = new Set<string>();

  constructor(private readonly comments: boolean) {}

  /** Eindeutiger Typname; document-in und documentIn dürfen nebeneinander stehen. */
  declare(id: string, name: string): string {
    const words = name.split(/[^\p{L}\p{N}_$]+/u).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join('');
    const base = /^[\p{L}_$]/u.test(words) ? words : `_${words}`;
    let out = base;
    for (let n = 2; this.used.has(out); n++) out = `${base}_${n}`;
    this.used.add(out);
    this.names.set(id, out);
    return out;
  }

  comment(schema: unknown, indent: string): string {
    const text = this.comments && isObject(schema) ? schema.description : undefined;
    if (typeof text !== 'string' || !text.trim()) return '';
    const lines = text.trim().replace(/\*\//g, '*\\/').split(/\r\n|[\n\r\p{Zl}\p{Zp}]/u).map((l) => l.trimEnd());
    return lines.length === 1 ? `${indent}/** ${lines[0]} */\n` : `${indent}/**\n${lines.map((l) => `${indent} * ${l}`.trimEnd()).join('\n')}\n${indent} */\n`;
  }

  render(schema: unknown, indent = ''): string {
    if (!isObject(schema)) return 'unknown';
    if (typeof schema.$ref === 'string') return this.names.get(schema.$ref) ?? 'unknown';
    // nullable neben allOf/oneOf, siehe convert.ts
    if (schema.if && schema.else) return combine([this.render(schema.else, indent), 'null'], '|');

    const parts: string[] = [];
    if (Array.isArray(schema.enum)) parts.push(combine(schema.enum.map((v) => this.literal(v)), '|'));
    else if (schema.type !== undefined) {
      const types = [schema.type].flat().map((t) => this.ofType(String(t), schema, indent));
      parts.push(combine(types, '|'));
    } else if (Array.isArray(schema.required) && schema.required.length) parts.push(this.object(schema, indent));

    const all = ((schema.allOf as JsonSchema[] | undefined) ?? []);
    const choices = all.filter((s) => s.if && s.then);
    if (choices.length)
      parts.push(combine(choices.map((c) => combine([this.render(c.then, indent), this.render(c.if, indent)], '&')), '|'));
    parts.push(...all.filter((s) => !choices.includes(s) && !isFreeObject(s)).map((s) => this.render(s, indent)));
    for (const list of [schema.oneOf, schema.anyOf])
      if (Array.isArray(list)) parts.push(combine(list.map((s) => this.render(s, indent)), '|'));

    const known = parts.filter((p) => p !== 'unknown');
    return known.length ? combine(known, '&') : 'unknown';
  }

  private literal(value: unknown): string {
    return value === null || ['string', 'number', 'boolean'].includes(typeof value) ? JSON.stringify(value) : 'unknown';
  }

  private ofType(type: string, schema: JsonSchema, indent: string): string {
    if (type === 'array') return `${this.render(schema.items, indent)}[]`;
    if (type === 'object') return this.object(schema, indent);
    return SCALARS[type] ?? 'unknown';
  }

  private object(schema: JsonSchema, indent: string): string {
    const properties = isObject(schema.properties) ? schema.properties : {};
    const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
    const inner = `${indent}  `;
    const lines = Object.entries(properties).map(
      ([name, sub]) => `${this.comment(sub, inner)}${inner}${key(name)}${required.has(name) ? '' : '?'}: ${this.render(sub, inner)};\n`,
    );
    // Pflichtfeld, das ein anderer Teil eines allOf beschreibt: die Schnittmenge macht es dort zur Pflicht.
    for (const name of required) if (!Object.hasOwn(properties, name)) lines.push(`${inner}${key(name)}: unknown;\n`);

    const extra = schema.additionalProperties;
    const composed = schema.allOf || schema.oneOf || schema.anyOf;
    const index = isObject(extra) ? this.render(extra, indent) : extra === true || (!lines.length && extra !== false && !composed) ? 'unknown' : null;
    const parts = lines.length ? [`{\n${lines.join('')}${indent}}`] : [];
    if (index) parts.push(`{ [key: string]: ${index} }`);
    if (parts.length) return combine(parts, '&');
    return composed ? 'unknown' : '{ [key: string]: never }';
  }
}

/** Typen aller Schemas und ein Typ `Operations` mit Anfrage und Antworten je operationId. */
export function generateTypes(doc: object, opts: GenerateTypesOptions = {}): string {
  const api = opts.api ?? apiIdOf(doc);
  const { schemas, operations, version } = openApiToJsonSchema(doc, { api });
  const generator = new Generator(opts.comments ?? true);
  const parameters = new Set(Object.values(operations).flatMap((op) => op.parameters.map((p) => p.schema)));
  const entries = Object.entries(schemas).filter(([name]) => !parameters.has(name));
  const names = new Map(entries.map(([name]) => [name, generator.declare(schemaId(api, name), name)]));
  const operationsName = generator.declare('', 'Operations');

  const body = (b: OperationBody) => (b.schema ? names.get(b.schema)! : b.contentTypes.length ? 'unknown' : 'undefined');
  const line = (text: string) => text.replace(/\s+/g, ' ');
  let out = `// Erzeugt von bved-schema aus ${line(api)} ${line(version)}. Nicht von Hand ändern.\n\n`;
  for (const [name, schema] of entries) out += `${generator.comment(schema, '')}export type ${names.get(name)} = ${generator.render(schema)};\n\n`;
  out += `export type ${operationsName} = {\n`;
  for (const [operationId, op] of Object.entries(operations)) {
    const request = op.request ? body(op.request) + (op.request.required ? '' : ' | undefined') : 'undefined';
    out += `  ${key(operationId)}: {\n    request: ${request};\n    responses: {\n`;
    for (const [status, response] of Object.entries(op.responses)) out += `      ${key(status)}: ${body(response)};\n`;
    out += '    };\n  };\n';
  }
  return `${out}};\n`;
}
