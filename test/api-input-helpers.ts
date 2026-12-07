// Gemeinsames der Tests für den Hinweg (Hausverwaltung → Messdienst).

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import type { BvedOperations } from '../src/api/operations.js';
import { parseBvedFile } from '../src/codec.js';
import type { BvedExportData, ExportFile } from '../src/export.js';
import type { BvedRecord, Finding } from '../src/types.js';
import type { BvedValidator } from '../src/schema/index.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
export const SCENARIOS = ['gas', 'oel', 'waermepumpe', 'hybrid'] as const;

export const source = <T>(name: string): T => JSON.parse(readFileSync(join(FIXTURES, 'source', name), 'utf8')) as T;
export const apiFixture = (path: string): Uint8Array => new Uint8Array(readFileSync(join(FIXTURES, 'bved-api', path)));

/** Vergleicht mit der Datei im Repo; UPDATE_FIXTURES=1 schreibt sie neu. */
export function expectFixture(path: string, value: unknown): void {
  const file = join(FIXTURES, 'bved-api', path);
  const text = `${JSON.stringify(value, null, 2)}\n`;
  if (process.env['UPDATE_FIXTURES'] === '1') {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  expect(readFileSync(file, 'utf8')).toBe(text);
}

export const ctxOf = (d: BvedExportData) => ({ customerNo: d.customer_no, providerKey: d.provider_key ?? null });
export const recordsOf = (files: Pick<ExportFile, 'name' | 'bytes'>[]): BvedRecord[] => files.flatMap((f) => parseBvedFile(f.name, f.bytes).records);
export const codes = (findings: Finding[], severity?: Finding['severity']): string[] =>
  [...new Set(findings.filter((f) => !severity || f.severity === severity).map((f) => f.code))].sort();

/** Abweichungen Feld für Feld, z. B. `B1.hotWaterTemp: 60 → null`. */
export function recordDiff(a: BvedRecord[], b: BvedRecord[]): string[] {
  const out: string[] = [];
  for (const type of ['L', 'M', 'B', 'K'] as const) {
    const [x, y] = [a.filter((r) => r.type === type), b.filter((r) => r.type === type)];
    if (x.length !== y.length) out.push(`${type}: ${x.length} → ${y.length} Sätze`);
    x.forEach((r, i) => {
      const other = y[i]?.fields ?? {};
      for (const key of new Set([...Object.keys(r.fields), ...Object.keys(other)])) {
        const [v, w] = [r.fields[key] ?? null, other[key] ?? null];
        if (v !== w) out.push(`${type}${i + 1}.${key}: ${v} → ${w}`);
      }
    });
  }
  return out;
}

/** Meldungen des Schemas für alle Nachrichten; leer = alle gültig. */
export function schemaProblems(validator: BvedValidator, ops: BvedOperations): string[] {
  const check = (api: string, operationId: string, body: unknown): string[] => {
    const r = validator.validate({ api, operationId, part: 'request' }, body, { mode: 'out' });
    return r.ok && r.messages.length === 0 && r.unknownFields.length === 0 ? [] : [`${operationId}: ${JSON.stringify([r.messages, r.unknownFields])}`];
  };
  return [
    ...check('bud', 'sendSetup', ops.setup),
    ...ops.onSiteRoles.flatMap((r) => check('osr', 'sendOnSiteRoles', r.body)),
    ...(ops.billingInput ? check('bi', 'sendBillingInput', ops.billingInput.body) : []),
  ];
}
