// REST-Operationen ↔ Dateien: ein ZIP mit DTM/DTK nach Dateistandard 3.10 lesen und
// schreiben. Das ZIP darf die Nachrichten auch selbst als JSON enthalten (Testdaten,
// Ablage eines Aufrufs): erkannt wird am Inhalt, nicht am Namen.
//
// Lesen wirft nicht: Unlesbares und Fremdes wird ein Befund. Ist nichts Brauchbares
// dabei, ist `operations` null.

import { unzipSync } from 'fflate';
import { BvedFormatError, isBvedFileName, parseBvedFile } from '../codec.js';
import { decodeUtf8Strict, isLatin9 } from '../encoding.js';
import { buildExport, type BvedExportData, type BvedExportRecord, type ExportResult } from '../export.js';
import { sha256Hex } from '../sha256.js';
import type { BvedRecord, Finding, RecordType, Severity, SourceRef } from '../types.js';
import { exportFromOperations, operationsFromRecords, type BvedOperations, type OperationsContext } from './operations.js';
import type { BillingInput, SendOnSiteRoles, SetupRequest } from './types-input.js';

export interface OperationsFromFiles {
  /** null, wenn die Dateien keine Liegenschaft ergeben; den Grund nennt ein Fehler in `findings`. */
  operations: BvedOperations | null;
  /** Was nur in der Datei steht; passt als `ctx` für den Rückweg. */
  context: { customerNo: string; providerKey: string | null } | null;
  findings: Finding[];
}

type InputFile = { name: string; bytes: Uint8Array };

/** Grenze für den entpackten Inhalt: DTM und DTK einer Liegenschaft sind wenige hundert kB. */
const MAX_UNPACKED = 50 * 1024 * 1024;
const MAX_FILES = 200;

const finding = (severity: Severity, code: string, message: string, source?: SourceRef): Finding => ({
  severity,
  code: `bved_api_${code}`,
  message,
  ...(source ? { source } : {}),
});

/** ZIP mit DTM/DTK oder JSON → Operationen. */
export function operationsFromZip(bytes: Uint8Array): OperationsFromFiles {
  let size = 0;
  let count = 0;
  let files: InputFile[];
  try {
    const entries = unzipSync(bytes, {
      filter: (f) => {
        if (f.name.endsWith('/') || f.name.startsWith('__MACOSX/')) return false;
        size += f.originalSize;
        count++;
        // über der Grenze nichts mehr entpacken; gemeldet wird danach
        return size <= MAX_UNPACKED && count <= MAX_FILES;
      },
    });
    files = Object.entries(entries).map(([name, b]) => ({ name, bytes: b }));
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    return { operations: null, context: null, findings: [finding('error', 'zip_unreadable', `Das ZIP ist nicht lesbar: ${reason}`)] };
  }
  if (size > MAX_UNPACKED || count > MAX_FILES) {
    return {
      operations: null,
      context: null,
      findings: [finding('error', 'zip_too_large', `Das ZIP ist zu groß (${count} Dateien, entpackt ${Math.round(size / 1024 / 1024)} MB)`)],
    };
  }
  return operationsFromFiles(files);
}

/** Einzelne Dateien (DTM, DTK, JSON) → Operationen einer Liegenschaft. */
export function operationsFromFiles(files: InputFile[]): OperationsFromFiles {
  const findings: Finding[] = [];
  const records: { rec: BvedRecord; source: SourceRef }[] = [];
  const messages: Messages = { setup: [], roles: [], input: [], whole: [] };
  const seen = new Map<string, string>();
  for (const f of files) {
    const hash = sha256Hex(f.bytes);
    const twin = seen.get(hash);
    if (twin !== undefined) {
      findings.push(finding('warning', 'file_duplicate', `Die Datei hat denselben Inhalt wie ${twin} und zählt nicht doppelt`, { file: f.name }));
      continue;
    }
    seen.set(hash, f.name);
    if (looksLikeJson(f)) readJson(f, messages, findings);
    else readDat(f, records, findings);
  }

  let operations: BvedOperations | null = null;
  let context: OperationsFromFiles['context'] = null;
  if (records.length > 0) {
    const read = fromRecords(records, findings);
    if (read) ({ operations, context } = read);
  }
  operations = addMessages(operations, messages, findings);
  if (operations && !context) context = { customerNo: operations.setup.customerMscnumber, providerKey: null };
  if (!operations && !findings.some((f) => f.severity === 'error')) {
    findings.push(finding('error', 'nothing_found', 'Weder DTM oder DTK noch eine Nachricht als JSON gefunden'));
  }
  return { operations, context, findings };
}

// --- DTM und DTK -----------------------------------------------------------------------

function readDat(f: InputFile, records: { rec: BvedRecord; source: SourceRef }[], findings: Finding[]): void {
  try {
    const parsed = parseBvedFile(f.name, f.bytes);
    if (parsed.kind !== 'DTM' && parsed.kind !== 'DTK') {
      findings.push(finding('warning', 'file_ignored', `${parsed.kind} gehört nicht zu den Daten an den Messdienst und wird übergangen`, { file: f.name }));
      return;
    }
    findings.push(...parsed.findings);
    for (const rec of parsed.records) records.push({ rec, source: { file: f.name, row: rec.line } });
  } catch (e) {
    if (!(e instanceof BvedFormatError)) throw e;
    // Eine Datei mit bved-Namen fehlt im Ergebnis, eine fremde nicht
    const own = isBvedFileName(f.name);
    findings.push(finding(own ? 'error' : 'warning', own ? 'file_unreadable' : 'file_ignored', `Keine lesbare bved-Datei: ${e.message}`, { file: f.name }));
  }
}

function fromRecords(
  records: { rec: BvedRecord; source: SourceRef }[],
  findings: Finding[],
): { operations: BvedOperations; context: { customerNo: string; providerKey: string | null } } | null {
  const text = (rec: BvedRecord | undefined, key: string): string | undefined => {
    const v = rec?.fields[key];
    return v === null || v === undefined || String(v).trim() === '' ? undefined : String(v).trim();
  };
  const of = (type: RecordType) => records.filter((r) => r.rec.type === type);
  const [L, M, B, K] = [of('L'), of('M'), of('B'), of('K')];
  const all = [...L, ...M, ...B, ...K];
  const distinct = (key: string) => [...new Set(all.map((r) => text(r.rec, key)).filter((v): v is string => v !== undefined))];

  const period = [...L, ...B].map((r) => text(r.rec, 'billingPeriod')?.split('/')).find((p) => p?.[0] && p[1]);
  if (!period) {
    findings.push(finding('error', 'period_missing', 'Kein L- oder B-Satz nennt den Abrechnungszeitraum'));
    return null;
  }
  // Die Datei füllt die Kundennummer mit Nullen auf, die API kennt sie ohne
  const customers = [...new Set(distinct('customerNo').map((n) => n.replace(/^0+(?=.)/, '')))];
  if (customers.length > 1) findings.push(finding('error', 'multiple_customers', `Die Sätze nennen mehrere Kundennummern: ${customers.join(', ')}`));
  if (customers.length === 0) findings.push(finding('error', 'customer_no_missing', 'Kein Satz nennt die Kundennummer'));
  const providers = distinct('providerKey');
  if (providers.length > 1) findings.push(finding('warning', 'multiple_providers', `Die Sätze nennen mehrere Abrechnungsunternehmen: ${providers.join(', ')}; es gilt das erste`));

  const plain = (list: typeof records): BvedExportRecord[] => list.map(({ rec }) => ({ fields: rec.fields, version: rec.version }));
  const ref = text(all[0]?.rec, 'providerRef');
  const context = { customerNo: customers[0] ?? '', providerKey: providers[0] ?? null };
  const data: BvedExportData = {
    property_id: '',
    provider_id: '',
    customer_no: context.customerNo,
    provider_key: context.providerKey,
    property_ref: ref ? ref.padStart(13, '0').slice(0, 9) : null,
    currency: text([...L, ...B].find((r) => text(r.rec, 'currency'))?.rec, 'currency') ?? null,
    period_start: period[0]!,
    period_end: period[1]!,
    records: { L: plain(L), M: plain(M), B: plain(B), K: plain(K) },
    findings: [],
  };
  const lists = { L, M, B, K };
  const res = operationsFromRecords(data, (type, i) => lists[type][i]!.source);
  findings.push(...res.findings);
  return { operations: res.operations, context };
}

// --- JSON --------------------------------------------------------------------------------

interface Messages {
  setup: { file: string; body: SetupRequest }[];
  roles: { file: string; residentialUnit: string; body: SendOnSiteRoles }[];
  input: { file: string; periodTo: string | undefined; body: BillingInput }[];
  whole: { file: string; body: BvedOperations }[];
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const isList = (v: unknown): v is Json[] => Array.isArray(v) && v.every(isObject);
const optionalList = (v: unknown): boolean => v === undefined || isList(v);

// Nur so viel Prüfung, dass die Umwandlung den Aufbau voraussetzen darf; die volle
// Prüfung macht das Schema.
const isSetup = (v: unknown): v is SetupRequest & Json =>
  isObject(v) && typeof v['billingunitMscnumber'] === 'string' && typeof v['customerMscnumber'] === 'string' && isList(v['residentialunits']);

const isRoles = (v: unknown): v is SendOnSiteRoles & Json =>
  isObject(v) &&
  typeof v['billingunitMscnumber'] === 'string' &&
  typeof v['residentialunitMscnumber'] === 'string' &&
  isList(v['partners']) &&
  optionalList(v['billingcontracts']) &&
  ((v['billingcontracts'] ?? []) as Json[]).every((c) => typeof c['validfrom'] === 'string' && isObject(c['billingrecipient']));

const hasCost = (list: unknown): boolean => optionalList(list) && ((list ?? []) as Json[]).every((i) => isObject(i['cost']) && typeof i['cost']['key'] === 'string');
const isInvoiceList = (list: unknown): boolean => hasCost(list) && ((list ?? []) as Json[]).every((i) => isObject(i['amounts']));

const isInput = (v: unknown): v is BillingInput & Json =>
  isObject(v) &&
  typeof v['currency'] === 'string' &&
  typeof v['expectedvat'] === 'string' &&
  isInvoiceList(v['heatingsysteminvoices']) &&
  isInvoiceList(v['ancillaryinvoices']) &&
  optionalList(v['energysources']) &&
  ((v['energysources'] ?? []) as Json[]).every(
    (s) =>
      typeof s['energysourcetype'] === 'string' &&
      isInvoiceList(s['energysourceinvoices']) &&
      hasCost(s['stock']) &&
      [...((s['energysourceinvoices'] ?? []) as Json[]), ...((s['stock'] ?? []) as Json[])].every((i) => typeof i['unit'] === 'string' && typeof i['quantity'] === 'number'),
  ) &&
  optionalList(v['billingrecipients']) &&
  ((v['billingrecipients'] ?? []) as Json[]).every(
    (r) => typeof r['validfrom'] === 'string' && typeof r['partnerPmnumber'] === 'string' && optionalList(r['allocations']) && optionalList(r['budgetpayments']) && isInvoiceList(r['directinvoices']) && hasCost(r['exceptedcosts']),
  );

const isRoleEntry = (v: unknown): v is { residentialUnit: string; body: SendOnSiteRoles } & Json =>
  isObject(v) && typeof v['residentialUnit'] === 'string' && isRoles(v['body']);
const isInputEntry = (v: unknown): v is { periodTo: string; body: BillingInput } & Json => isObject(v) && typeof v['periodTo'] === 'string' && isInput(v['body']);
const isWhole = (v: unknown): v is BvedOperations & Json =>
  isObject(v) &&
  typeof v['billingUnit'] === 'string' &&
  isSetup(v['setup']) &&
  Array.isArray(v['onSiteRoles']) &&
  v['onSiteRoles'].every(isRoleEntry) &&
  (v['billingInput'] === null || isInputEntry(v['billingInput']));

function looksLikeJson(f: InputFile): boolean {
  if (/\.json$/i.test(f.name)) return true;
  if (isBvedFileName(f.name)) return false;
  const start = f.bytes[0] === 0xef && f.bytes[1] === 0xbb && f.bytes[2] === 0xbf ? 3 : 0;
  const first = f.bytes.subarray(start).find((b) => b > 0x20);
  return first === 0x7b || first === 0x5b; // { oder [
}

function readJson(f: InputFile, out: Messages, findings: Finding[]): void {
  const file = f.name;
  let v: unknown;
  try {
    const text = decodeUtf8Strict(f.bytes, f.bytes[0] === 0xef ? 3 : 0);
    if (text === null) throw new Error('kein gültiges UTF-8');
    v = JSON.parse(text);
  } catch (e) {
    findings.push(finding('error', 'file_unreadable', `Kein lesbares JSON: ${e instanceof Error ? e.message : String(e)}`, { file }));
    return;
  }
  if (isWhole(v)) out.whole.push({ file, body: v });
  else if (isSetup(v)) out.setup.push({ file, body: v });
  else if (isInputEntry(v)) out.input.push({ file, periodTo: v.periodTo, body: v.body });
  else if (isInput(v)) out.input.push({ file, periodTo: undefined, body: v });
  else {
    const list = Array.isArray(v) ? v : [v];
    if (list.length > 0 && list.every((r) => isRoles(r) || isRoleEntry(r))) {
      for (const r of list) {
        if (isRoleEntry(r)) out.roles.push({ file, residentialUnit: r.residentialUnit, body: r.body });
        else if (isRoles(r)) out.roles.push({ file, residentialUnit: r.residentialunitMscnumber, body: r });
      }
    } else {
      findings.push(finding('warning', 'file_ignored', 'JSON ohne den Aufbau von Setup, Nutzern oder Abrechnungsauftrag wird übergangen', { file }));
    }
  }
}

/** Ergänzt, was die Dateien nicht enthalten. Steht etwas doppelt da, gilt das zuerst Gelesene. */
function addMessages(from: BvedOperations | null, m: Messages, findings: Finding[]): BvedOperations | null {
  let ops = from;
  const twice = (file: string, what: string) =>
    findings.push(finding('warning', 'message_duplicate', `${what} liegt schon vor; diese Datei wird übergangen`, { file }));

  for (const w of m.whole) {
    if (ops) twice(w.file, 'Die Liegenschaft');
    else ops = w.body;
  }
  for (const s of m.setup) {
    if (ops && ops.setup.residentialunits.length > 0) twice(s.file, 'Ein Setup');
    else ops = { ...(ops ?? { billingUnit: s.body.billingunitMscnumber, onSiteRoles: [], billingInput: null }), setup: s.body };
  }
  if (m.roles.length > 0) {
    if (ops && ops.onSiteRoles.length > 0) twice(m.roles[0]!.file, 'Ein Stand der Nutzer');
    else {
      const roles = m.roles.map(({ residentialUnit, body }) => ({ residentialUnit, body }));
      const billingUnit = ops?.billingUnit ?? roles[0]!.body.billingunitMscnumber;
      if (!ops) {
        findings.push(finding('warning', 'setup_empty', 'Nutzer ohne Setup: Wohnungen und Kundennummer fehlen', { file: m.roles[0]!.file }));
      }
      ops = { ...(ops ?? { billingUnit, setup: { billingunitMscnumber: billingUnit, customerMscnumber: '', residentialunits: [] }, billingInput: null }), onSiteRoles: roles };
    }
  }
  for (const i of m.input) {
    if (!ops) {
      findings.push(finding('error', 'property_no_missing', 'Der Abrechnungsauftrag nennt seine Liegenschaft nicht selbst; dazu gehört ein Setup', { file: i.file }));
    } else if (ops.billingInput) twice(i.file, 'Ein Abrechnungsauftrag');
    else {
      // Das Ende des Zeitraums steht nur im Pfad des Aufrufs
      const ends = [...(i.body.energysources ?? []).map((s) => s.end), ...(i.body.billingrecipients ?? []).map((r) => r.validto)];
      const periodTo = i.periodTo ?? ends.filter((d): d is string => typeof d === 'string').sort().pop();
      if (!periodTo) {
        findings.push(finding('error', 'period_missing', 'Der Abrechnungsauftrag lässt das Ende seines Zeitraums nicht erkennen', { file: i.file }));
        continue;
      }
      if (!i.periodTo) findings.push(finding('info', 'period_derived', `Ende des Abrechnungszeitraums aus dem Inhalt abgeleitet: ${periodTo}`, { file: i.file }));
      ops = { ...ops, billingInput: { periodTo, body: i.body } };
    }
  }
  return ops;
}

// --- Schreiben -----------------------------------------------------------------------------

/** Buchstaben, die sich nicht in Grundbuchstabe und Zeichen zerlegen lassen. */
const PLAIN: Record<string, string> = { ł: 'l', Ł: 'L', đ: 'd', Đ: 'D', ı: 'i', '’': "'", '‘': "'", '‚': ',', '“': '"', '”': '"', '„': '"', '–': '-', '—': '-', '…': '.' };

/** ISO 8859-15 ist Pflicht: andere Zeichen auf ihren Grundbuchstaben zurückführen, sonst „?“. */
function toLatin9(text: string): string {
  let out = '';
  for (const ch of text.normalize('NFC')) {
    if (ch.length === 1 && isLatin9(ch)) out += ch;
    else {
      const base = PLAIN[ch] ?? ch.normalize('NFD').charAt(0);
      out += isLatin9(base) ? base : '?';
    }
  }
  return out;
}

/**
 * Operationen → DTM und DTK als ZIP. `findings` enthält die Befunde der Umwandlung und
 * der Probe-Lesung. Wirft wie `buildExport` einen `BvedWriteError`, wenn ein Wert nicht
 * in sein Feld passt.
 */
export function zipFromOperations(ops: BvedOperations, ctx: OperationsContext, at: Date): ExportResult {
  const { data, findings } = exportFromOperations(ops, ctx);
  for (const type of ['L', 'M', 'B', 'K'] as const) {
    for (const { fields } of data.records[type]) {
      for (const [key, v] of Object.entries(fields)) {
        if (typeof v !== 'string') continue;
        const plain = toLatin9(v);
        if (plain === v) continue;
        fields[key] = plain;
        if (plain !== v.normalize('NFC')) {
          findings.push(finding('warning', 'charset', `„${v}“ enthält Zeichen, die ISO 8859-15 nicht kennt; in der Datei steht „${plain}“`, { file: type === 'L' || type === 'M' ? 'DTM' : 'DTK', field: key }));
        }
      }
    }
  }
  const res = buildExport(data, at);
  return { ...res, findings: [...findings, ...res.findings] };
}
