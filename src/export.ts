// Daten an den Messdienst als Dateien: aus `BvedExportData` (Sätze L/M/B/K in der
// Feldform der Bibliothek) `DTM310_…` (L + M) und `DTK310_…` (B + K) schreiben, sie
// zur Probe wieder lesen und zippen.
//
// Hier wird nur vorbelegt, was für jeden Satz gleich ist (Kundennummer, Tabelle U,
// Liegenschaftsnummer, Währung), und geschrieben. Gerechnet wird nichts. DTM und DTK
// schreibt nur dieser Weg; die REST-Operationen (api/operations.ts) benutzen dieselben
// Sätze.

import { STANDARD_VERSION, parseBvedFile, writeBvedFile } from './codec.js';
import { sha256Hex } from './sha256.js';
import type { BvedRecord, FieldValue, FileKind, Finding, RecordType } from './types.js';
import { zipFiles } from './zip.js';

/** Wert eines bved-Feldes: Text, Zahl (Dezimalstellen laut Feld) oder null = Blank. */
export type BvedFieldValue = FieldValue;

/** Ein Satz ohne Satzart (die ergibt sich aus dem Topf L/M/B/K). */
export interface BvedExportRecord {
  /**
   * Felder nach `FIELD_TABLES[<Satzart>]`, ohne die Strukturfelder (`recordType`,
   * `version`, `filler`, `end`). Darstellung wie in `FieldDef`: Datum ISO, Zeitraum
   * `yyyy-mm-dd/yyyy-mm-dd`, Ordnungsbegriffe und Tabellenschlüssel als Text, Beträge,
   * Mengen und Kennzeichen als Zahl.
   */
  fields: Record<string, BvedFieldValue>;
  /** Satzversion; Vorgabe `standard_version` der Daten bzw. '03.10'. */
  version?: string | null;
}

/**
 * Daten einer Liegenschaft und eines Abrechnungszeitraums für den Messdienst
 * (snake_case, wie sie aus einer Datenbank kommen).
 *
 * Vorbelegung beim Schreiben, nur wenn das Feld im Satz FEHLT oder null ist:
 * - `customerNo` aller Sätze ← `customer_no`
 * - `providerKey` aller Sätze ← `provider_key`
 * - `providerRef` der L-, B- und K-Sätze ← `property_ref` + '0000'
 * - `currency` der L- und B-Sätze ← `currency`
 * M-Sätze tragen `providerRef` (9 Stellen Liegenschaft + 4 Stellen Wohnung) und
 * `clientRef` immer selbst.
 */
export interface BvedExportData {
  /** Version der Sätze, Vorgabe '03.10'. */
  standard_version?: string | null;
  property_id: string;
  /** Für den Dateinamen des Zips (`messdienst-<name>-<yyyymmdd>.zip`). */
  property_name?: string | null;
  /** Kennung des Anschlusses an den Messdienst beim Aufrufer. */
  provider_id: string;
  /** Anzeigename des Messdienstes, nur informativ. */
  provider_name?: string | null;
  /** Kundennummer der Verwaltung beim Messdienst. */
  customer_no: string;
  /** Tabelle U, null = Blank; der Merker `'heimvio'` wird beim Schreiben ebenfalls Blank. */
  provider_key?: string | null;
  /** 9-stellige Liegenschaftsnummer des Messdienstes; null, wenn noch keine bekannt ist. */
  property_ref: string | null;
  /** ISO-Währung, Vorgabe 'EUR'. */
  currency?: string | null;
  period_start: string;
  period_end: string;
  records: {
    /** genau ein L-Satz */
    L: BvedExportRecord[];
    /** je Nutzer (Mietverhältnis, Eigentümerzeit, Leerstand) ein M-Satz */
    M: BvedExportRecord[];
    /** je Brennstoffart ein B-Satz */
    B: BvedExportRecord[];
    /** je Kostenzeile ein K-Satz */
    K: BvedExportRecord[];
  };
  /** Befunde der liefernden Seite; ein Fehler darunter sperrt den Export. */
  findings: Finding[];
}

/**
 * Merker in `provider_key` für „der Messdienst ist selbst heimvio“. heimvio steht
 * nicht in Tabelle U; seine Dateien tragen im Feld `providerKey` deshalb nichts —
 * nie das Wort.
 */
export const HEIMVIO_PROVIDER_KEY = 'heimvio';

/** Tabelle-U-Schlüssel für die Datei: der heimvio-Merker wird zu Blank. */
export function fileProviderKey(v: BvedFieldValue | undefined): BvedFieldValue | undefined {
  return v === HEIMVIO_PROVIDER_KEY ? null : v;
}

/** Ein Befund mit `severity = 'error'` sperrt den Export. */
export function hasErrors(findings: readonly Finding[] | null | undefined): boolean {
  return (findings ?? []).some((f) => f.severity === 'error');
}

const isBlank = (v: BvedFieldValue | undefined): boolean => v === undefined || v === null || v === '';

function withDefaults(
  type: RecordType,
  rec: BvedExportRecord,
  data: BvedExportData,
  version: string,
): BvedRecord {
  const fields: Record<string, BvedFieldValue> = { ...(rec.fields ?? {}) };
  if (fields['providerKey'] === HEIMVIO_PROVIDER_KEY) fields['providerKey'] = null;
  const fill = (key: string, value: BvedFieldValue | undefined) => {
    if (isBlank(fields[key]) && !isBlank(value)) fields[key] = value ?? null;
  };
  fill('customerNo', data.customer_no);
  fill('providerKey', fileProviderKey(data.provider_key ?? null));
  if (type === 'L' || type === 'B' || type === 'K') {
    fill('providerRef', data.property_ref ? `${data.property_ref}0000` : null);
  }
  if (type === 'L' || type === 'B') fill('currency', data.currency ?? 'EUR');
  const v = rec.version && rec.version.trim() !== '' ? rec.version : version;
  return { type, version: v, line: 0, fields };
}

export interface ExportFile {
  kind: FileKind;
  name: string;
  bytes: Uint8Array;
  sha256: string;
  records: number;
}

export interface CostSum {
  cost_key: string;
  gross: number;
  net: number;
  records: number;
}

export interface ExportResult {
  files: ExportFile[];
  /** Zip mit beiden Dateien. */
  zip: Uint8Array;
  /**
   * Befunde der Probe-Lesung der eigenen Dateien. Fehler darunter heißen: Die Daten
   * ergeben keine gültige Datei (Mussfeld leer); der Export ist dann gesperrt wie bei
   * einem Fehler in `BvedExportData.findings`.
   */
  findings: Finding[];
  /** Summen der K-Sätze je Kostenart, zum Abgleich mit dem Ergebnis. */
  costSums: CostSum[];
  counts: Record<'L' | 'M' | 'B' | 'K', number>;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function costSums(k: BvedRecord[]): CostSum[] {
  const by = new Map<string, CostSum>();
  for (const r of k) {
    const key = String(r.fields['costKey'] ?? '');
    const s = by.get(key) ?? { cost_key: key, gross: 0, net: 0, records: 0 };
    const g = r.fields['gross'];
    const n = r.fields['net'];
    s.gross = round2(s.gross + (typeof g === 'number' ? g : 0));
    s.net = round2(s.net + (typeof n === 'number' ? n : 0));
    s.records += 1;
    by.set(key, s);
  }
  return [...by.values()].sort((a, b) => a.cost_key.localeCompare(b.cost_key));
}

/** Die Sätze mit Vorbelegung — gemeinsamer Kern von Datei und REST-Operationen. */
export function exportRecords(data: BvedExportData): Record<'L' | 'M' | 'B' | 'K', BvedRecord[]> {
  const version = data.standard_version?.trim() || STANDARD_VERSION;
  const recs = (type: 'L' | 'M' | 'B' | 'K') =>
    (data.records?.[type] ?? []).map((r) => withDefaults(type, r, data, version));
  return { L: recs('L'), M: recs('M'), B: recs('B'), K: recs('K') };
}

/**
 * Schreibt DTM und DTK. Wirft `BvedWriteError`, wenn ein Wert nicht in sein Feld
 * passt — das ist ein Fehler in den Daten, kein Befund.
 */
export function buildExport(data: BvedExportData, at: Date): ExportResult {
  const { L, M, B, K } = exportRecords(data);

  const out: ExportFile[] = [];
  const findings: Finding[] = [];
  const parts: [FileKind, BvedRecord[]][] = [
    ['DTM', [...L, ...M]],
    ['DTK', [...B, ...K]],
  ];
  for (const [kind, records] of parts) {
    const file = writeBvedFile(kind, records, at);
    // Probe: was wir schreiben, muss die Bibliothek wieder lesen können —
    // `writeBvedFile` prüft Längen, aber keine Mussfelder.
    const back = parseBvedFile(file.name, file.bytes);
    findings.push(...back.findings);
    out.push({ kind, name: file.name, bytes: file.bytes, sha256: sha256Hex(file.bytes), records: records.length });
  }
  if (L.length !== 1) {
    findings.push({
      severity: 'error',
      code: 'bved_export_l_count',
      message: `Genau ein L-Satz erwartet, geliefert: ${L.length}`,
    });
  }
  const zip = zipFiles(out.map((f) => ({ name: f.name, bytes: f.bytes })));
  return {
    files: out,
    zip,
    findings,
    costSums: costSums(K),
    counts: { L: L.length, M: M.length, B: B.length, K: K.length },
  };
}

/** Teil des Dateinamens aus dem Namen der Liegenschaft (ASCII, Bindestriche). */
export function fileSlug(name: string | null | undefined, fallback: string): string {
  const s = (name ?? '')
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return s || fallback;
}

/** `messdienst-<liegenschaft>-<yyyymmdd>.zip` (Tag in der Zone der Verwaltung). */
export function exportZipName(data: Pick<BvedExportData, 'property_name' | 'property_id'>, today: string): string {
  const slug = fileSlug(data.property_name, data.property_id.slice(0, 8));
  return `messdienst-${slug}-${today.replace(/-/g, '')}.zip`;
}
