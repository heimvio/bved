// Hinweg über die vier gemeinsamen Szenarien.
// 1-setup, 2-nutzer und 3-auftrag erneuern: UPDATE_FIXTURES=1 npx vitest run test/api-input

import { describe, expect, it } from 'vitest';
import { operationsFromFiles, operationsFromZip, zipFromOperations } from '../src/api/files.js';
import { bundleFromOperations, exportFromOperations, operationsFromExport } from '../src/api/operations.js';
import type { MasterDataBundle } from '../src/bundle.js';
import { buildExport, type BvedExportData } from '../src/export.js';
import { GOLDEN_AT, golden } from './helpers.js';
import { SCENARIOS, apiFixture, codes, ctxOf, expectFixture, recordDiff, recordsOf, schemaProblems, source } from './api-input-helpers.js';
import { loadValidatorFromEnv } from './schema/specs.js';

const validator = loadValidatorFromEnv();

// Was der Auftrag nicht kennt: Warmwasser und Hauptzähler je Brennstoff führt der Messdienst
// selbst. Jede Abweichung steht einzeln da.
const hotWater = (b: string, pct: number) => [`${b}.hotWaterTemp: 60 → null`, `${b}.hotWaterVolume: 40 → null`, `${b}.hotWaterPct: ${pct} → null`];
const meter = (b: string, type: string, no: string, end: number) => [
  `${b}.meterType: ${type} → null`,
  `${b}.meterUnit: 005 → null`,
  `${b}.meterNo: ${no} → null`,
  `${b}.meterConsumption: ${end} → null`,
  `${b}.meterStart: 0 → null`,
  `${b}.meterEnd: ${end} → null`,
];
const LOST: Record<(typeof SCENARIOS)[number], string[]> = {
  gas: [...hotWater('B1', 20), ...meter('B1', '402', 'RG-GAS-WMZ', 30000)],
  oel: hotWater('B1', 20),
  waermepumpe: [...hotWater('B1', 20), ...meter('B1', '412', 'RW-WP-STROM', 8000)],
  hybrid: [...hotWater('B1', 10), ...meter('B1', '402', 'RH-GAS-WMZ', 12000), ...hotWater('B2', 20), ...meter('B2', '412', 'RH-WP-STROM', 6000)],
};
/** Felder des Zwischenformats, die damit fehlen. */
const LOST_FUEL_FIELDS = ['hotWaterTemp', 'hotWaterVolume', 'hotWaterPct', 'meterNo', 'meterStart', 'meterEnd', 'meterConsumption'];

const cents = (n: number | undefined | null) => Math.round((n ?? 0) * 100);

describe.each(SCENARIOS)('Szenario %s', (name) => {
  const data = source<BvedExportData>(`export_${name}.json`);
  const { operations: ops, findings } = operationsFromExport(data);
  const original = buildExport(data, GOLDEN_AT);

  it('ergibt die Nachrichten im Repo', () => {
    expectFixture(`${name}/1-setup.json`, ops.setup);
    expectFixture(`${name}/2-nutzer.json`, ops.onSiteRoles);
    expectFixture(`${name}/3-auftrag.json`, ops.billingInput);
  });

  it('meldet nur, was der Messdienst selbst führt', () => {
    expect(codes(findings, 'error')).toEqual([]);
    expect(codes(findings, 'warning')).toEqual([]);
    expect(codes(findings)).toEqual(name === 'oel' ? ['bved_api_hot_water_lost'] : ['bved_api_hot_water_lost', 'bved_api_meter_lost']);
  });

  it('ZIP → Operationen → ZIP: gleich bis auf die benannten Felder', () => {
    const read = operationsFromZip(original.zip);
    expect(codes(read.findings, 'error')).toEqual([]);
    const back = zipFromOperations(read.operations!, read.context!, GOLDEN_AT);
    expect(back.findings).toEqual([]);
    expect(recordDiff(recordsOf(original.files), recordsOf(back.files)).sort()).toEqual([...LOST[name]].sort());
    expect(back.costSums).toEqual(original.costSums);
    expect(back.counts).toEqual(original.counts);
  });

  it('ergibt aus ZIP und Export dieselben Nachrichten; der Name der Liegenschaft steht nicht in der Datei', () => {
    const read = operationsFromZip(original.zip).operations!;
    expect({ ...read, setup: { ...read.setup, description: ops.setup.description } }).toEqual(ops);
    expect(read.setup.description).toBe(data.records.L[0]!.fields['street']);
  });

  it('Beträge und Mengen stimmen auf den Cent', () => {
    const body = ops.billingInput!.body;
    const energy = (body.energysources ?? []).flatMap((s) => s.energysourceinvoices ?? []);
    const invoices = [...energy, ...(body.heatingsysteminvoices ?? []), ...(body.ancillaryinvoices ?? [])];
    const K = data.records.K.map((r) => r.fields as Record<string, number | undefined>);
    const sum = (list: (number | undefined | null)[]) => list.reduce<number>((s, n) => s + cents(n), 0);
    expect(sum(invoices.map((i) => i.amounts.grossamount))).toBe(sum(K.map((k) => k['gross'])));
    expect(sum(invoices.map((i) => i.amounts.netamount))).toBe(sum(K.map((k) => k['net'])));
    expect(sum(energy.map((i) => i.quantity))).toBe(sum(K.map((k) => k['quantity'])));
    expect(sum(energy.map((i) => i.co2emission?.quantity))).toBe(sum(K.map((k) => k['co2Kg'])));
    expect(sum(energy.map((i) => i.co2emission?.cost.grossamount))).toBe(sum(K.map((k) => k['co2CostGross'])));
  });

  it('die Dateien im Repo ergeben als JSON wieder dieselben Operationen', () => {
    const files = ['1-setup', '2-nutzer', '3-auftrag'].map((f) => ({ name: `${f}.json`, bytes: apiFixture(`${name}/${f}.json`) }));
    const read = operationsFromFiles(files);
    expect(read.findings).toEqual([]);
    expect(read.operations).toEqual(ops);
  });

  it('ergibt dasselbe Zwischenformat wie der Dateiweg', () => {
    const plain = (b: MasterDataBundle) =>
      JSON.parse(JSON.stringify({ ...b, source: undefined }, (k, v: unknown) => (k === 'source' ? undefined : v))) as MasterDataBundle;
    const want = plain(source<MasterDataBundle>(`bundle_${name}.json`));
    for (const fuel of want.fuels as unknown as Record<string, unknown>[]) for (const k of LOST_FUEL_FIELDS) if (k in fuel) fuel[k] = null;
    expect(plain(bundleFromOperations(ops, ctxOf(data)))).toEqual(want);
  });

  it('Operationen → Export → Operationen ändert nichts', () => {
    const again = operationsFromExport(exportFromOperations(ops, ctxOf(data)).data);
    expect(again.operations).toEqual(ops);
  });

  it.skipIf(!validator)('erfüllt die Schemas im strengen Modus (braucht BVED_SPEC_DIR)', () => {
    expect(schemaProblems(validator!, ops)).toEqual([]);
  });
});

describe('Golden DTM/DTK', () => {
  const files = [golden('DTM310'), golden('DTK310')];
  const read = operationsFromFiles(files);

  it('Eigentümer, Nutzerwechsel, Leerstand, Gutschrift und Energiemix gehen hin und zurück', () => {
    expect(codes(read.findings, 'error')).toEqual([]);
    const back = zipFromOperations(read.operations!, read.context!, GOLDEN_AT);
    expect(recordDiff(recordsOf(files), recordsOf(back.files))).toEqual([
      'L1.heatConnectedSince2023: 0 → null', // API kennt nur das Datum eines Anschlusses
      'B1.hotWaterTemp: 55 → null', // führt der Messdienst
      'B1.heatingSupply1: 2025-01-01/2025-12-31 → null', // gleich dem Zeitraum des Brennstoffs
      'B1.hotWaterSupply1: 2025-01-01/2025-12-31 → null',
      'K1.emissionKind: 01 → 02', // nur Darstellung des Faktors, der Wert ist gleich
      'K6.quantity: 420 → null', // Menge haben in der API nur Energierechnungen
    ]);
  });

  it('nennt zu jedem Befund Datei und Zeile', () => {
    expect(read.findings.find((f) => f.code === 'bved_api_quantity_lost')?.source).toEqual({ file: files[1]!.name, row: 7, field: 'quantity' });
  });

  it.skipIf(!validator)('erfüllt die Schemas im strengen Modus (braucht BVED_SPEC_DIR)', () => {
    expect(schemaProblems(validator!, read.operations!)).toEqual([]);
  });
});
