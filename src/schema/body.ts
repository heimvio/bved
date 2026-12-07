// Nachrichtentext lesen: erst die Größe, dann der Zeichensatz, dann JSON.

import { decodeUtf8Strict } from '../encoding.js';
import { makeMessage } from './messages.js';
import { BvedSchemaError } from './types.js';
import type { ShortMessage, ValidationMessage } from './types.js';

export interface ParseJsonBodyOptions {
  /** Größte erlaubte Länge in Bytes. Begrenzt auch die Zahl möglicher Fehlermeldungen. */
  maxBytes: number;
}

export type ParsedJsonBody =
  | { ok: true; data: unknown }
  | { ok: false; reason: 'too_large' | 'empty' | 'encoding' | 'syntax'; messages: ValidationMessage[] };

export function parseJsonBody(bytes: Uint8Array, { maxBytes }: ParseJsonBodyOptions): ParsedJsonBody {
  // NaN oder undefined würden die Grenze unbemerkt abschalten.
  if (!(maxBytes > 0)) throw new BvedSchemaError('maxBytes muss größer als 0 sein');
  const fail = (reason: 'too_large' | 'empty' | 'encoding' | 'syntax', code: ShortMessage, text: string): ParsedJsonBody => ({
    ok: false, reason, messages: [makeMessage(code, '', text)],
  });
  if (bytes.length > maxBytes) return fail('too_large', 'IMPLAUSIBLE', `größer als die erlaubten ${maxBytes} Bytes`);
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const text = decodeUtf8Strict(bytes, bom ? 3 : 0);
  if (text === null) return fail('encoding', 'IMPLAUSIBLE', 'kein gültiges UTF-8');
  if (!text.trim()) return fail('empty', 'INCOMPLETE', 'ist leer');
  try {
    return { ok: true, data: JSON.parse(text) };
  } catch {
    // Der Text der Ausnahme zitiert den Inhalt und gehört deshalb nicht in die Antwort.
    return fail('syntax', 'IMPLAUSIBLE', 'kein gültiges JSON');
  }
}
