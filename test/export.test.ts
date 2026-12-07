import { describe, expect, it } from 'vitest';
import { parseBvedFile } from '../src/codec.js';
import {
  HEIMVIO_PROVIDER_KEY,
  buildExport,
  exportZipName,
  fileProviderKey,
  fileSlug,
  hasErrors,
  type BvedExportData,
} from '../src/export.js';
import type { BvedRecord, RecordType } from '../src/types.js';
import { unzipFiles } from '../src/zip.js';
import { GOLDEN_AT, golden } from './helpers.js';

function dataFromGolden(providerKey: string | null, inRecords: string | null): BvedExportData {
  const read = (prefix: string) => {
    const f = golden(prefix);
    return parseBvedFile(f.name, f.bytes).records;
  };
  const [dtm, dtk] = [read('DTM310'), read('DTK310')];
  const pick = (recs: BvedRecord[], t: RecordType) =>
    recs.filter((r) => r.type === t).map((r) => ({ fields: { ...r.fields, providerKey: inRecords }, version: r.version }));
  return {
    standard_version: '03.10',
    property_id: '11111111-2222-3333-4444-555555555555',
    provider_id: '99999999-8888-7777-6666-555555555555',
    customer_no: '0000004711',
    provider_key: providerKey,
    property_ref: '123456789',
    currency: 'EUR',
    period_start: '2025-01-01',
    period_end: '2025-12-31',
    records: { L: pick(dtm, 'L'), M: pick(dtm, 'M'), B: pick(dtk, 'B'), K: pick(dtk, 'K') },
    findings: [],
  };
}

/** providerKey aller Sätze nach Schreiben und Wiederlesen. */
function keysOf(data: BvedExportData): unknown[] {
  const res = buildExport(data, GOLDEN_AT);
  expect(res.findings.filter((f) => f.severity === 'error')).toEqual([]);
  return unzipFiles(res.zip).flatMap((f) => parseBvedFile(f.name, f.bytes).records.map((r) => r.fields['providerKey'] ?? null));
}

describe('Export: Kennung des Abrechnungsunternehmens', () => {
  it('schreibt beim heimvio-Messdienst die Kennung leer, nie das Wort heimvio', () => {
    const keys = keysOf(dataFromGolden(HEIMVIO_PROVIDER_KEY, null));
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.every((k) => k === null || k === '')).toBe(true);
  });

  it('leert den Merker auch, wenn er schon in den Sätzen steht', () => {
    const keys = keysOf(dataFromGolden(HEIMVIO_PROVIDER_KEY, HEIMVIO_PROVIDER_KEY));
    expect(keys.every((k) => k === null || k === '')).toBe(true);
    const res = buildExport(dataFromGolden(null, HEIMVIO_PROVIDER_KEY), GOLDEN_AT);
    const text = res.files.map((f) => Buffer.from(f.bytes).toString('latin1')).join('');
    expect(text).not.toContain('heimvio');
  });

  it('schreibt einen Schlüssel aus Tabelle U wie bisher', () => {
    expect(keysOf(dataFromGolden('33', null)).every((k) => String(k) === '33')).toBe(true);
  });

  it('fileProviderKey lässt alles außer dem Merker unverändert', () => {
    expect(fileProviderKey('heimvio')).toBeNull();
    expect(fileProviderKey('40')).toBe('40');
    expect(fileProviderKey(null)).toBeNull();
    expect(fileProviderKey(undefined)).toBeUndefined();
  });
});

describe('Export: Dateien', () => {
  it('belegt Kundennummer, Liegenschaft und Währung vor, ohne gesetzte Werte zu ändern', () => {
    const data = dataFromGolden(null, null);
    for (const r of [...data.records.L, ...data.records.B, ...data.records.K]) {
      delete r.fields['providerRef'];
      delete r.fields['customerNo'];
      delete r.fields['currency'];
    }
    const records = buildExport(data, GOLDEN_AT).files.flatMap((f) => parseBvedFile(f.name, f.bytes).records);
    for (const r of records.filter((x) => x.type !== 'M')) {
      expect(r.fields['customerNo']).toBe('0000004711');
      expect(r.fields['providerRef']).toBe('1234567890000');
      if (r.type !== 'K') expect(r.fields['currency']).toBe('EUR');
    }
  });

  it('summiert die K-Sätze je Kostenart und zählt die Sätze', () => {
    const data = dataFromGolden(null, null);
    const res = buildExport(data, GOLDEN_AT);
    const total = data.records.K.reduce((s, r) => s + Number(r.fields['gross'] ?? 0), 0);
    expect(res.costSums.reduce((s, c) => s + c.gross, 0)).toBeCloseTo(total, 2);
    expect(res.costSums.reduce((s, c) => s + c.records, 0)).toBe(res.counts.K);
    expect(res.counts).toEqual({ L: 1, M: data.records.M.length, B: data.records.B.length, K: data.records.K.length });
  });

  it('meldet einen fehlenden L-Satz als Fehler', () => {
    const data = dataFromGolden(null, null);
    data.records.L = [];
    const { findings } = buildExport(data, GOLDEN_AT);
    expect(findings.map((f) => f.code)).toContain('bved_export_l_count');
    expect(hasErrors(findings)).toBe(true);
    expect(hasErrors(null)).toBe(false);
  });

  it('bildet Dateinamen aus dem Namen der Liegenschaft', () => {
    expect(fileSlug('WEG Größe & Söhne, Café', 'x')).toBe('weg-groesse-soehne-cafe');
    expect(fileSlug('***', 'ersatz')).toBe('ersatz');
    expect(exportZipName({ property_name: 'Müllerweg 3', property_id: 'abc' }, '2026-01-15')).toBe('messdienst-muellerweg-3-20260115.zip');
    expect(exportZipName({ property_name: null, property_id: '1234567890' }, '2026-01-15')).toBe('messdienst-12345678-20260115.zip');
  });
});
