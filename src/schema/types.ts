// Typen des Schema-Werkzeugs (Unterpfad @heimvio/bved/schema).

import type { Finding } from '../types.js';

export type JsonSchema = { [keyword: string]: unknown };

/** Nachrichtentext einer Anfrage oder Antwort. */
export interface OperationBody {
  /** Name in `schemas`; null = kein JSON (kein Inhalt oder Rohdaten wie PDF). */
  schema: string | null;
  contentTypes: string[];
}

export interface OperationParameter {
  name: string;
  in: string;
  required: boolean;
  /** Name in `schemas`, also mit `{ api, schema }` prüfbar. Der Wert muss vorher in Zahl/Boolean gewandelt sein. */
  schema: string;
}

export interface Operation {
  method: string;
  path: string;
  parameters: OperationParameter[];
  request: (OperationBody & { required: boolean }) | null;
  /** Schlüssel wie in OpenAPI: '200', '4XX', 'default'. */
  responses: Record<string, OperationBody>;
}

/** Operationen nach operationId. */
export type OperationIndex = Record<string, Operation>;

/** Schemas und Operationen einer API. Als JSON speicherbar, Eingabe von createValidator. */
export interface ApiSchemas {
  /** Kennung der API, z. B. 'bud'. Trennt gleichnamige Schemas verschiedener APIs. */
  api: string;
  version: string;
  schemas: Record<string, JsonSchema>;
  operations: OperationIndex;
}

export interface ConvertResult extends ApiSchemas {
  findings: Finding[];
}

export type ShortMessage = 'INCOMPLETE' | 'NOT_EXPECTED' | 'IMPLAUSIBLE' | 'MISSING';

/** Meldung, wie sie die bved-APIs in einer Fehlerantwort erwarten. */
export interface BvedMessage {
  type: 'ERROR' | 'WARNING';
  shortmessage: ShortMessage;
  message: string;
  language: string;
}

export interface ValidationMessage extends BvedMessage {
  /** JSON Pointer auf das Feld ('' = ganze Nachricht); bei fehlendem Pflichtfeld auf das fehlende Feld. */
  path: string;
}

export type ValidationTarget =
  | { api: string; operationId: string; part: 'request' }
  | { api: string; operationId: string; part: 'response'; status: number | string }
  | { api: string; schema: string };

export interface ValidateOptions {
  /** 'in': unbekannte Felder nur melden; 'out': unbekannte Felder sind Fehler. */
  mode: 'in' | 'out';
}

export interface ValidationResult {
  ok: boolean;
  messages: ValidationMessage[];
  /** JSON Pointer der Felder, die das Schema nicht kennt (in beiden Modi gefüllt). */
  unknownFields: string[];
}

export interface BvedValidator {
  readonly apis: readonly ApiSchemas[];
  /** Wirft BvedSchemaError, wenn es API, Operation oder Schema nicht gibt; Fehler in den Daten werden nie geworfen. */
  validate(target: ValidationTarget, data: unknown, options: ValidateOptions): ValidationResult;
}

/** Fehler im Schema oder im Aufruf, nicht in den geprüften Daten. */
export class BvedSchemaError extends Error {
  readonly details: string[];
  constructor(message: string, details: string[] = []) {
    super(details.length ? `${message}\n- ${details.join('\n- ')}` : message);
    this.name = 'BvedSchemaError';
    this.details = details;
  }
}
