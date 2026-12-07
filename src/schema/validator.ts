// Validator für Eingang und Ausgang: erst alle Schemas registrieren, dann alle
// kompilieren. Ein defektes Schema fällt beim Start auf, nicht bei der ersten
// Nachricht.

import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv/dist/2020.js';
import ajvErrors from 'ajv-errors';
import ajvFormats from 'ajv-formats';
import { fromAjvErrors, makeMessage, unknownFieldMessage } from './messages.js';
import { BvedSchemaError } from './types.js';
import type {
  ApiSchemas, BvedValidator, JsonSchema, OperationBody, ValidateOptions, ValidationMessage, ValidationResult, ValidationTarget,
} from './types.js';
import { findUnknownFields } from './unknown-fields.js';
import type { SchemaAccess } from './unknown-fields.js';
import { isObject, pointerKeys, schemaId } from './util.js';

/** Muster, die der Unicode-Modus ablehnt (z. B. `\-`), gelten ohne ihn. */
const regExp = Object.assign(
  (pattern: string, flags: string): RegExp => {
    try {
      return new RegExp(pattern, flags);
    } catch {
      return new RegExp(pattern);
    }
  },
  { code: 'bvedRegExp' },
);

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function createAjv(): Ajv2020 {
  const ajv = new Ajv2020({
    allErrors: true,
    strict: true,
    strictRequired: false,
    strictTypes: false,
    ownProperties: true,
    logger: false,
    code: { regExp },
  });
  ajvFormats.default(ajv);
  // Das Muster aus ajv-formats prüft zeilenweise und lässt so ungültige Zeilen durch.
  ajv.addFormat('byte', { type: 'string', validate: (s: string) => s.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(s) });
  ajvErrors.default(ajv);
  return ajv;
}

class Validator implements BvedValidator {
  readonly apis: readonly ApiSchemas[];
  private readonly ajv = createAjv();
  private readonly byApi = new Map<string, ApiSchemas>();
  private readonly byId = new Map<string, JsonSchema>();
  private readonly compiled = new Map<string, ValidateFunction>();
  private readonly access: SchemaAccess = {
    resolve: (ref) => this.resolve(ref),
    // Verweise sind absolut, ein Teilschema lässt sich also für sich kompilieren (Ajv merkt sich das Ergebnis).
    matches: (schema, data) => this.ajv.compile(schema)(data) === true,
  };

  constructor(apis: readonly ApiSchemas[]) {
    this.apis = [...apis];
    const problems: string[] = [];
    const attempt = (label: string, run: () => void) => {
      try {
        run();
      } catch (error) {
        problems.push(`${label}: ${errorText(error)}`);
      }
    };
    for (const api of apis) {
      if (this.byApi.has(api.api)) {
        problems.push(`API ${api.api} ist doppelt angegeben`);
        continue;
      }
      this.byApi.set(api.api, api);
      for (const [name, schema] of Object.entries(api.schemas)) {
        const id = schemaId(api.api, name);
        attempt(`${api.api}/${name}`, () => {
          if (schema.$id !== id) throw new Error(`$id ${String(schema.$id)} passt nicht, erwartet ${id}`);
          this.ajv.addSchema(schema);
          this.byId.set(id, schema);
        });
      }
    }
    for (const api of this.byApi.values()) {
      for (const name of Object.keys(api.schemas)) {
        const id = schemaId(api.api, name);
        if (!this.byId.has(id)) continue;
        attempt(`${api.api}/${name}`, () => {
          const validate = this.ajv.getSchema(id);
          if (!validate) throw new Error('nicht kompilierbar');
          this.compiled.set(id, validate);
        });
      }
      for (const [operationId, op] of Object.entries(api.operations))
        for (const part of [op.request, ...Object.values(op.responses), ...op.parameters])
          if (part && part.schema !== null && !Object.hasOwn(api.schemas, part.schema))
            problems.push(`${api.api}/${operationId}: Schema ${part.schema} fehlt`);
    }
    if (problems.length) throw new BvedSchemaError('Schemas nicht verwendbar', problems);
  }

  private resolve(ref: string): JsonSchema {
    const [id = '', fragment = ''] = ref.split('#');
    const found = pointerKeys(decodeURIComponent(fragment)).reduce<unknown>(
      (node, key) => (node as Record<string, unknown> | undefined)?.[key], this.byId.get(id));
    return isObject(found) ? found : {};
  }

  validate(target: ValidationTarget, data: unknown, { mode }: ValidateOptions): ValidationResult {
    if (mode !== 'in' && mode !== 'out') throw new BvedSchemaError(`Unbekannter Modus ${String(mode)}`);
    const api = this.byApi.get(target.api);
    if (!api) throw new BvedSchemaError(`Unbekannte API ${target.api}`);
    if ('schema' in target) return this.check(api, target.schema, data, mode);

    const op = Object.hasOwn(api.operations, target.operationId) ? api.operations[target.operationId] : undefined;
    if (!op) throw new BvedSchemaError(`${api.api}: unbekannte Operation ${target.operationId}`);
    let body: OperationBody | null | undefined = op.request;
    if (target.part === 'response') {
      const status = String(target.status);
      body = op.responses[status] ?? op.responses[`${status[0]}XX`] ?? op.responses.default;
      // Den Status bestimmt die Gegenseite, deshalb Meldung statt Ausnahme.
      if (!body) return failed(makeMessage('NOT_EXPECTED', '', `Status ${status} ist für ${target.operationId} nicht vorgesehen`));
    } else if (data === undefined && op.request && !op.request.required) return { ok: true, messages: [], unknownFields: [] };

    if (body?.schema) return this.check(api, body.schema, data, mode);
    if (body?.contentTypes.length) throw new BvedSchemaError(`${api.api}: ${target.operationId} überträgt hier kein JSON`);
    if (data === undefined || data === null) return { ok: true, messages: [], unknownFields: [] };
    return mode === 'in'
      ? { ok: true, messages: [], unknownFields: [''] }
      : { ...failed(makeMessage('NOT_EXPECTED', '', 'hier ist kein Inhalt vorgesehen')), unknownFields: [''] };
  }

  private check(api: ApiSchemas, name: string, data: unknown, mode: 'in' | 'out'): ValidationResult {
    const id = schemaId(api.api, name);
    const validate = this.compiled.get(id);
    if (!validate) throw new BvedSchemaError(`${api.api}: unbekanntes Schema ${name}`);
    if (data === undefined) return failed(makeMessage('INCOMPLETE', '', 'fehlt'));
    const messages = validate(data) ? [] : fromAjvErrors(validate.errors ?? []);
    const unknownFields = findUnknownFields(this.byId.get(id)!, data, this.access);
    if (mode === 'out') {
      const reported = new Set(messages.filter((m) => m.shortmessage === 'NOT_EXPECTED').map((m) => m.path));
      messages.push(...unknownFields.filter((path) => !reported.has(path)).map(unknownFieldMessage));
    }
    return { ok: messages.length === 0, messages, unknownFields };
  }
}

function failed(message: ValidationMessage): ValidationResult {
  return { ok: false, messages: [message], unknownFields: [] };
}

/** Wirft BvedSchemaError mit allen Problemen, wenn ein Schema nicht kompiliert. */
export function createValidator(apis: readonly ApiSchemas[]): BvedValidator {
  return new Validator(apis);
}
