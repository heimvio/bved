// Ajv-Fehler → Meldungen im Format der bved-APIs. Die Texte nennen Feld und
// Erwartung, nie den gesendeten Wert (er kann personenbezogen sein).

import type { ErrorObject } from 'ajv/dist/2020.js';
import type { BvedMessage, ShortMessage, ValidationMessage } from './types.js';
import { pointerKeys, pointerStep } from './util.js';

/** '/a/0/b' → 'a[0].b' */
export function readablePath(pointer: string): string {
  return pointerKeys(pointer).reduce((out, key) => (/^\d+$/.test(key) ? `${out}[${key}]` : out ? `${out}.${key}` : key), '');
}

export function makeMessage(shortmessage: ShortMessage, path: string, text: string): ValidationMessage {
  const subject = path ? `Feld ${readablePath(path)}` : 'Nachrichtentext';
  return { type: 'ERROR', shortmessage, message: `${subject}: ${text}`, language: 'de', path };
}

/** Nur die Felder, die eine bved-Antwort kennt. */
export function toBvedMessages(messages: readonly ValidationMessage[]): BvedMessage[] {
  return messages.map(({ type, shortmessage, message, language }) => ({ type, shortmessage, message, language }));
}

const TYPE_NAMES: Record<string, string> = {
  string: 'Text', number: 'Zahl', integer: 'ganze Zahl', boolean: 'Wahrheitswert', object: 'Objekt', array: 'Liste', null: 'null',
};
const FORMAT_NAMES: Record<string, string> = {
  date: 'Datum JJJJ-MM-TT', 'date-time': 'Zeitpunkt nach RFC 3339 mit Zeitzone', byte: 'Base64', int32: 'ganze Zahl mit 32 Bit',
  int64: 'ganze Zahl mit 64 Bit', email: 'E-Mail-Adresse', uuid: 'UUID', uri: 'URI',
};
const COMPARISON: Record<string, string> = { '>=': 'mindestens', '<=': 'höchstens', '>': 'größer als', '<': 'kleiner als' };

function describe(error: ErrorObject): string {
  const p = error.params as Record<string, unknown>;
  switch (error.keyword) {
    case 'type':
      return `erwartet wird ${[p.type].flat().map((t) => TYPE_NAMES[String(t)] ?? String(t)).join(' oder ')}`;
    case 'enum':
      return `erlaubt sind ${(p.allowedValues as unknown[]).map((v) => String(v)).join(', ')}`;
    case 'format':
      return `erwartet wird ${FORMAT_NAMES[String(p.format)] ?? `Format ${String(p.format)}`}`;
    case 'pattern':
      return `entspricht nicht dem Muster ${String(p.pattern)}`;
    case 'minLength':
      return `mindestens ${String(p.limit)} Zeichen`;
    case 'maxLength':
      return `höchstens ${String(p.limit)} Zeichen`;
    case 'minItems':
      return `mindestens ${String(p.limit)} Einträge`;
    case 'maxItems':
      return `höchstens ${String(p.limit)} Einträge`;
    case 'minProperties':
      return `mindestens ${String(p.limit)} Felder`;
    case 'maxProperties':
      return `höchstens ${String(p.limit)} Felder`;
    case 'minimum':
    case 'maximum':
    case 'exclusiveMinimum':
    case 'exclusiveMaximum':
      return `der Wert muss ${COMPARISON[String(p.comparison)] ?? String(p.comparison)} ${String(p.limit)} sein`;
    case 'multipleOf':
      return `der Wert muss ein Vielfaches von ${String(p.multipleOf)} sein`;
    case 'uniqueItems':
      return `die Einträge ${String(p.j)} und ${String(p.i)} sind gleich`;
    case 'oneOf':
      return p.passingSchemas ? 'passt auf mehrere Varianten, erlaubt ist genau eine' : 'passt auf keine der erlaubten Varianten';
    case 'anyOf':
      return 'passt auf keine der erlaubten Varianten';
    case 'not':
      return 'dieser Wert ist nicht erlaubt';
    default:
      return `ungültig (${error.keyword})`;
  }
}

export function unknownFieldMessage(path: string): ValidationMessage {
  return makeMessage('NOT_EXPECTED', path, 'ist in der Spezifikation nicht vorgesehen');
}

function fromError(error: ErrorObject): ValidationMessage | null {
  const p = error.params as Record<string, unknown>;
  switch (error.keyword) {
    // Meldet nur, dass der gewählte Zweig scheiterte; dessen Fehler stehen daneben.
    case 'if':
      return null;
    case 'required':
      return makeMessage('INCOMPLETE', error.instancePath + pointerStep(String(p.missingProperty)), 'Pflichtfeld fehlt');
    case 'additionalProperties':
      return unknownFieldMessage(error.instancePath + pointerStep(String(p.additionalProperty)));
    case 'errorMessage': {
      // ajv-errors: eigener Text aus dem Schema, Pfad und Code vom ersetzten Fehler.
      const cause = (p.errors as ErrorObject[] | undefined)?.[0];
      const replaced = cause ? fromError(cause) : null;
      return makeMessage(replaced?.shortmessage ?? 'IMPLAUSIBLE', replaced?.path ?? error.instancePath, error.message ?? 'ungültig');
    }
    case 'minItems':
    case 'minProperties':
      return makeMessage('INCOMPLETE', error.instancePath, describe(error));
    default:
      return makeMessage('IMPLAUSIBLE', error.instancePath, describe(error));
  }
}

/** Gleiche Meldungen (etwa aus zwei Zweigen) erscheinen einmal. */
export function fromAjvErrors(errors: readonly ErrorObject[]): ValidationMessage[] {
  const out = new Map<string, ValidationMessage>();
  for (const error of errors) {
    const message = fromError(error);
    if (message) out.set(`${message.path}\n${message.message}`, message);
  }
  return [...out.values()];
}
