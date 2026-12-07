// Messdienst → billing-result-API → Hausverwaltung, ohne Netz und Datenbank.
//
//   fixtures/source/outbound_<szenario>.json   Ergebnis der Messdienst-Datenbank
//   resultFromOutbound                         → fixtures/bved-api/<szenario>/4-ergebnis.json
//   importFromResult                           → Payload der Übernahme
//   fixtures/source/payload_<szenario>.json    Soll: dieselben Daten über die Dateien
//
// 4-ergebnis.json erneuern: UPDATE_FIXTURES=1 npx vitest run test/api-result.test.ts

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { OutboundData } from '../src/outbound.js';
import { resultFromOutbound } from '../src/api/result.js';
import { importFromResult } from '../src/api/result-import.js';
import type { BillingResultResponse } from '../src/api/types-result.js';
import { loadValidatorFromEnv } from './schema/specs.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const SCENARIOS = ['gas', 'oel', 'waermepumpe', 'hybrid'] as const;
type Scenario = (typeof SCENARIOS)[number];

const validator = loadValidatorFromEnv();
const RESPONSE = { api: 'br', operationId: 'getAvailableBillingresultsForPeriod', part: 'response', status: 200 } as const;

const source = <T>(name: string): T => JSON.parse(readFileSync(join(FIXTURES, 'source', name), 'utf8')) as T;
const resultPath = (s: Scenario) => join(FIXTURES, 'bved-api', s, '4-ergebnis.json');
const readResult = (s: Scenario) => JSON.parse(readFileSync(resultPath(s), 'utf8')) as BillingResultResponse;
const convert = (s: Scenario) =>
  resultFromOutbound(source<OutboundData>(`outbound_${s}.json`), {
    billingDate: '2026-01-15',
    updated: '2026-01-15T10:30:00Z',
  });

type Row = Record<string, unknown>;
type Payload = Row & { unit_refs: Row[]; lines: Row[]; s35a: Row[]; documents: Row[] };

/** Was nur der Aufrufer weiß, gibt er vor: die Kundennummer, wie sie auch in den Dateien steht. */
function viaApi(s: Scenario): Payload {
  const customerNo = source<Payload>(`payload_${s}.json`)['customer_no'] as string;
  return importFromResult(readResult(s), { customerNo }) as unknown as Payload;
}

/**
 * Jede Abweichung als „Pfad: Soll → Ist“. Zeilen heißen nach Wohnung und
 * Kostenart bzw. Text. Nicht verglichen: `files` und `source` (Herkunft aus
 * Datei und Satz, die es hier nicht gibt) und `findings` (eigener Test).
 */
function deviations(expected: Payload, actual: Payload): string[] {
  const out: string[] = [];
  const show = (v: unknown) => JSON.stringify(v ?? null);
  const fields = (path: string, e: Row, a: Row, skip: string[]) => {
    for (const k of [...new Set([...Object.keys(e), ...Object.keys(a)])].sort()) {
      if (!skip.includes(k) && show(e[k]) !== show(a[k])) out.push(`${path}${k}: ${show(e[k])} → ${show(a[k])}`);
    }
  };
  const lists = ['unit_refs', 'lines', 's35a', 'documents'] as const;
  fields('', expected, actual, [...lists, 'files', 'findings']);
  for (const list of lists) {
    const name = (r: Row) => [r['unit_no'], r['cost_key'], r['cost_label']].filter((x) => x != null).join('/');
    const a = new Map(actual[list].map((r) => [name(r), r]));
    expect(a.size, `${list}: Namen eindeutig`).toBe(actual[list].length);
    for (const e of expected[list]) {
      const hit = a.get(name(e));
      a.delete(name(e));
      if (hit) fields(`${list}[${name(e)}].`, e, hit, ['source']);
      else out.push(`${list}[${name(e)}]: fehlt (gross ${show(e['gross'])})`);
    }
    for (const k of a.keys()) out.push(`${list}[${k}]: zusätzlich`);
  }
  return out.sort();
}

/** In jedem Szenario gleich. */
const COMMON = [
  // BR nennt den Abrechnungszeitraum, die Dateien nicht (dort leitet ihn die Verwaltung ab).
  'period_start: null → "2025-01-01"',
  'period_end: null → "2025-12-31"',
  // Herkunft: Version der API statt der Satzversion.
  'standard_version: "03.10" → "BR 1.0.3"',
  'lines[1/234].version: "03.10" → "BR 1.0.3"',
  'lines[1/235].version: "03.10" → "BR 1.0.3"',
  'lines[1/240].version: "03.10" → "BR 1.0.3"',
  'lines[2/234].version: "03.10" → "BR 1.0.3"',
  'lines[2/235].version: "03.10" → "BR 1.0.3"',
  'lines[2/240].version: "03.10" → "BR 1.0.3"',
  // Kaltwasser für Warmwasser hat keinen eigenen Block und steht in HOT_WATER (siehe 235 je Szenario).
  'lines[1/232]: fehlt (gross 60)',
  'lines[2/232]: fehlt (gross 20)',
];

const EXPECTED: Record<Scenario, string[]> = {
  gas: [
    // 235 enthält 232: 443,98 + 60 und 168,41 + 20, netto 373,09 + 56,07 und 141,52 + 18,69.
    'lines[1/235].gross: 443.98 → 503.98',
    'lines[1/235].net: 373.09 → 429.16',
    'lines[2/235].gross: 168.41 → 188.41',
    'lines[2/235].net: 141.52 → 160.21',
    // CO2 gibt es nur je Empfänger: die Summe aus Heizung und Warmwasser steht an der Heizung.
    'lines[1/234].co2_allocated_gross: 88.33 → 114.15',
    'lines[1/234].co2_unallocated_gross: 88.33 → 114.15',
    'lines[1/235].co2_allocated_gross: 25.82 → null',
    'lines[1/235].co2_unallocated_gross: 25.82 → null',
    'lines[2/234].co2_allocated_gross: 54.14 → 63.93',
    'lines[2/234].co2_unallocated_gross: 54.14 → 63.93',
    'lines[2/235].co2_allocated_gross: 9.79 → null',
    'lines[2/235].co2_unallocated_gross: 9.79 → null',
  ],
  oel: [
    // 235 enthält 232: 370,30 + 60 und 140,46 + 20, netto 311,18 + 56,07 und 118,03 + 18,69.
    'lines[1/235].gross: 370.3 → 430.3',
    'lines[1/235].net: 311.18 → 367.25',
    'lines[2/235].gross: 140.46 → 160.46',
    'lines[2/235].net: 118.03 → 136.72',
    // CO2 je Empfänger an der Heizung.
    'lines[1/234].co2_allocated_gross: 12.95 → 16.74',
    'lines[1/234].co2_unallocated_gross: 246.11 → 318.06',
    'lines[1/235].co2_allocated_gross: 3.79 → null',
    'lines[1/235].co2_unallocated_gross: 71.95 → null',
    'lines[2/234].co2_allocated_gross: 7.94 → 9.38',
    'lines[2/234].co2_unallocated_gross: 150.83 → 178.12',
    'lines[2/235].co2_allocated_gross: 1.44 → null',
    'lines[2/235].co2_unallocated_gross: 27.29 → null',
  ],
  waermepumpe: [
    // 235 enthält 232: 446,60 + 60 und 169,40 + 20, netto 375,29 + 56,07 und 142,35 + 18,69. Kein CO2.
    'lines[1/235].gross: 446.6 → 506.6',
    'lines[1/235].net: 375.29 → 431.36',
    'lines[2/235].gross: 169.4 → 189.4',
    'lines[2/235].net: 142.35 → 161.04',
  ],
  hybrid: [
    // 235 enthält 232: 390,47 + 60 und 148,11 + 20, netto 328,12 + 56,07 und 124,46 + 18,69.
    'lines[1/235].gross: 390.47 → 450.47',
    'lines[1/235].net: 328.12 → 384.19',
    'lines[2/235].gross: 148.11 → 168.11',
    'lines[2/235].net: 124.46 → 143.15',
    // CO2 je Empfänger an der Heizung.
    'lines[1/234].co2_allocated_gross: 73.08 → 82.35',
    'lines[1/234].co2_unallocated_gross: 8.12 → 9.15',
    'lines[1/235].co2_allocated_gross: 9.27 → null',
    'lines[1/235].co2_unallocated_gross: 1.03 → null',
    'lines[2/234].co2_allocated_gross: 42.3 → 45.81',
    'lines[2/234].co2_unallocated_gross: 4.7 → 5.09',
    'lines[2/235].co2_allocated_gross: 3.51 → null',
    'lines[2/235].co2_unallocated_gross: 0.39 → null',
  ],
};

describe.each(SCENARIOS)('Abrechnungsergebnis über die API — %s', (s) => {
  it('4-ergebnis.json ist aktuell', () => {
    const text = JSON.stringify(convert(s).result, null, 2) + '\n';
    if (process.env['UPDATE_FIXTURES'] === '1') {
      mkdirSync(dirname(resultPath(s)), { recursive: true });
      writeFileSync(resultPath(s), text);
    }
    expect(readFileSync(resultPath(s), 'utf8')).toBe(text);
  });

  it.skipIf(!validator)('4-ergebnis.json besteht das Schema im strengen Modus (braucht BVED_SPEC_DIR)', () => {
    const r = validator!.validate(RESPONSE, readResult(s), { mode: 'out' });
    expect(r.messages).toEqual([]);
    expect(r.unknownFields).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it('je Wohnung dieselben Kosten und dasselbe CO2 wie über die Dateien (höchstens 1 Cent)', () => {
    const totals = (p: Payload) => {
      const out: Record<string, number> = {};
      for (const l of p.lines) {
        for (const f of ['gross', 'net', 'co2_allocated_gross', 'co2_unallocated_gross']) {
          const k = `${String(l['unit_no'])} ${f}`;
          out[k] = (out[k] ?? 0) + Number(l[f] ?? 0);
        }
      }
      return out;
    };
    const expected = totals(source<Payload>(`payload_${s}.json`));
    const actual = totals(viaApi(s));
    expect(Object.keys(actual)).toEqual(Object.keys(expected));
    for (const [k, v] of Object.entries(expected)) expect(Math.abs(actual[k]! - v), k).toBeLessThanOrEqual(0.01 + 1e-9);
  });

  it('weicht Feld für Feld nur in den begründeten Punkten vom Dateiweg ab', () => {
    expect(deviations(source<Payload>(`payload_${s}.json`), viaApi(s))).toEqual([...COMMON, ...EXPECTED[s]].sort());
  });

  it('meldet, was zusammengefasst wird, und keinen Verlust', () => {
    const wage = s === 'gas' || s === 'waermepumpe';
    const out = convert(s).findings;
    expect(new Set(out.map((f) => f.severity))).toEqual(new Set(['info']));
    expect([...new Set(out.map((f) => f.code))].sort()).toEqual([
      'bved_api_cost_lines_merged',
      'bved_api_document_id_from_name',
      'bved_api_usage_from_derived',
    ]);
    const back = importFromResult(readResult(s)).findings;
    expect([...new Set(back.map((f) => `${f.severity} ${f.code}`))].sort()).toEqual([
      ...(s !== 'waermepumpe' ? ['info bved_api_co2_on_heating'] : []),
      ...(wage ? ['info bved_api_s35a_share_derived'] : []),
    ]);
  });
});
