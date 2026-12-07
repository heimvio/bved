// bved-REST-Operationen ↔ Sätze L/M/B/K (`BvedExportData`).
//
//   L + M → BUD (Wohnungen) und OSR (Nutzer je Wohnung)
//   L + M + B + K → BI (Kosten, Bestände, Angaben je Nutzer)
//
// Reine Umwandlung: Sie kennt weder VALIDATE/SEND noch den Stand beim Messdienst;
// beides ist Sache des Aufrufers. Was die andere Seite nicht kennt, wird ein Befund
// `bved_api_*`:
// - error: ein Betrag oder ein Nutzer geht nicht mit
// - warning: eine Angabe mit Wirkung auf Abrechnung oder Anschrift geht nicht oder
//   verändert mit
// - info: die Schnittstelle hat dafür kein Feld, weil der Messdienst die Angabe
//   selbst führt (Warmwasser, Hauptzähler), oder eine Angabe wurde ergänzt
//
// Partnernummern: Die Datei kennt je Nutzer nur einen Ordnungsbegriff (M Feld 6). Er
// gehört dem Abrechnungsempfänger. Weitere Personen desselben Satzes (Eigentümer neben
// dem Nutzer, Leistungsgeber) und Nutzer, die sich einen Ordnungsbegriff teilen,
// bekommen eine abgeleitete Nummer `#<Wohnung>-<n>`; der Rückweg erkennt sie daran.

import { bundleFromBved, deriveVatRate, type MasterDataBundle } from '../bundle.js';
import { exportRecords, type BvedExportData, type BvedExportRecord } from '../export.js';
import { TABLES, codeLabel } from '../tables.js';
import type { BvedRecord, FieldValue, Finding, Severity, SourceRef } from '../types.js';
import {
  apiAllocation,
  apiCostKey,
  apiFuel,
  apiMixCarrier,
  costMarker,
  fileAllocation,
  fileCostKey,
  fileCostKeyFor,
  fileFuel,
  fileMixCarrier,
  normalizeApiCostKey,
} from './cost-keys.js';
import type {
  AncillaryInvoice,
  BillingContract,
  BillingInput,
  BillingRecipientInput,
  BudgetPaymentType,
  Co2Configuration,
  Co2Emission,
  EnergySource,
  EnergySourceStock,
  HeatingSystemInvoice,
  InputAddress,
  InputAmount,
  InputCost,
  OnSitePartner,
  RecipientAllocation,
  SendOnSiteRoles,
  SetupRequest,
  SetupResidentialUnit,
  WageCosts,
} from './types-input.js';

/** Alle Nachrichten einer Liegenschaft für einen Abrechnungszeitraum. */
export interface BvedOperations {
  /** Liegenschaftsnummer des Messdienstes, 9 Stellen (Pfad aller Aufrufe). */
  billingUnit: string;
  setup: SetupRequest;
  onSiteRoles: { residentialUnit: string; body: SendOnSiteRoles }[];
  /** null, wenn die Daten keine Kosten enthalten (nur DTM). */
  billingInput: { periodTo: string; body: BillingInput } | null;
}

/** Was die Operationen nicht enthalten, die Datei aber braucht. */
export interface OperationsContext {
  /** Kundennummer der Verwaltung beim Messdienst. */
  customerNo: string;
  /** Schlüssel des Messdienstes aus Tabelle U. */
  providerKey?: string | null;
  /** Abrechnungszeitraum, falls er nicht aus dem Auftrag hervorgeht (ISO). */
  periodStart?: string;
  periodEnd?: string;
}

// --- Hilfen ------------------------------------------------------------------------

type Fields = Record<string, FieldValue>;

const round = (n: number, d: number): number => {
  const r = Number(Math.round(Number(`${n}e${d}`)) + `e-${d}`);
  return Number.isFinite(r) ? (r === 0 ? 0 : r) : Math.round(n * 10 ** d) / 10 ** d;
};

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const minOf = (a: string, b: string): string => (a < b ? a : b);
const maxOf = (a: string, b: string): string => (a > b ? a : b);
const unitNo = (n: string | undefined): string => (n ?? '').padStart(4, '0');

/** Objekt ohne undefined-Felder. */
function clean<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

/** Vergleich unabhängig von der Reihenfolge der Schlüssel. */
function same(a: unknown, b: unknown): boolean {
  const norm = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(norm)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.entries(v)
              .filter(([, x]) => x !== undefined)
              .sort(([x], [y]) => (x < y ? -1 : 1))
              .map(([k, x]) => [k, norm(x)]),
          )
        : v;
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

class Findings {
  readonly list: Finding[] = [];
  add(severity: Severity, code: string, message: string, source?: SourceRef): void {
    this.list.push({ severity, code: `bved_api_${code}`, message, ...(source ? { source } : {}) });
  }
}

/** Ein Satz, der sich merkt, welche Felder gelesen wurden; der Rest wird gemeldet. */
class Rec {
  private readonly used = new Set(['customerNo', 'providerKey', 'providerRef', 'currency']);
  readonly fields: Fields;
  constructor(
    rec: BvedRecord,
    readonly source: SourceRef,
  ) {
    this.fields = rec.fields;
  }
  str(key: string): string | undefined {
    this.used.add(key);
    const v = this.fields[key];
    const s = v === null || v === undefined ? '' : String(v).trim();
    return s === '' ? undefined : s;
  }
  num(key: string): number | undefined {
    this.used.add(key);
    const v = this.fields[key];
    if (typeof v === 'number') return v;
    return typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined;
  }
  flag(key: string): boolean | undefined {
    const n = this.num(key);
    return n === undefined ? undefined : n === 1;
  }
  period(key: string): { start: string; end: string } | undefined {
    const [start, end] = (this.str(key) ?? '').split('/');
    return start && end ? { start, end } : undefined;
  }
  /** Gefüllte, nicht gelesene Felder; mit `only` nur diese. */
  rest(only?: readonly string[]): string[] {
    const keys = Object.keys(this.fields).filter(
      (k) => !this.used.has(k) && this.fields[k] !== null && this.fields[k] !== undefined && this.fields[k] !== '' && (!only || only.includes(k)),
    );
    keys.forEach((k) => this.used.add(k));
    return keys;
  }
  describe(keys: string[]): string {
    return keys.map((k) => `${k} = ${this.fields[k]}`).join(', ');
  }
}

function reportRest(rec: Rec, what: string, out: Findings): void {
  for (const k of rec.rest()) {
    out.add('warning', 'field_lost', `${what}: ${k} = ${rec.fields[k]} hat in der API kein Feld`, { ...rec.source, field: k });
  }
}

// --- Beträge -------------------------------------------------------------------------

function amount(gross: number | undefined, net: number | undefined, text?: string): InputAmount {
  const rate = gross !== undefined && net !== undefined ? deriveVatRate(gross, net).rate : null;
  return clean({
    grossamount: gross,
    vatamount: gross !== undefined && net !== undefined ? round(gross - net, 2) : undefined,
    netamount: net,
    vatrate: rate !== null && rate >= 0 && rate <= 100 ? rate : undefined,
    text,
  });
}

/** Brutto und netto; fehlt eines, wird es aus Steuerbetrag oder Steuersatz ergänzt. */
function grossNet(a: InputAmount | undefined, where: SourceRef, out: Findings): { gross: number | null; net: number | null } {
  if (!a) return { gross: null, net: null };
  let gross = a.grossamount ?? null;
  let net = a.netamount ?? null;
  const { vatamount: vat, vatrate: rate } = a;
  if (gross !== null && net === null) {
    if (vat !== undefined) net = gross - vat;
    else if (rate !== undefined) net = gross / (1 + rate / 100);
  } else if (net !== null && gross === null) {
    if (vat !== undefined) gross = net + vat;
    else if (rate !== undefined) gross = net * (1 + rate / 100);
  } else if (gross !== null && net !== null && vat !== undefined && Math.abs(gross - net - vat) > 0.005) {
    out.add('info', 'vat_inconsistent', `Brutto ${gross} − netto ${net} ergibt nicht den Steuerbetrag ${vat}; es gelten brutto und netto`, where);
  }
  gross = gross === null ? null : round(gross, 2);
  net = net === null ? null : round(net, 2);
  const derived = deriveVatRate(gross, net).rate;
  if (rate !== undefined && derived !== null && Math.abs(derived - rate) > 0.5) {
    out.add('info', 'vat_inconsistent', `Steuersatz ${rate} % passt nicht zu brutto ${gross} und netto ${net}; die Datei kennt nur die Beträge`, where);
  }
  return { gross, net };
}

// --- Grundanteile und Umlagen (M 27–41, 69, 70 ↔ allocations) ----------------------------

interface Shares {
  heating?: { value: number; unit?: string };
  hotWater?: { value: number; unit?: string };
  coldWater?: number;
  other: { key: string; value: number }[];
}

const COLD_WATER = 'Kaltwasser';
/** Grundanteil ohne nähere Bestimmung: die Beschreibung nennt die Einheit aus Tabelle E. */
const V_SHARE = 'V04.01';
const V_SHARE_HEATING = 'V04.01.01';
const V_SHARE_HOT_WATER = 'V04.01.02';
const V_AREA_HOT_WATER = 'V02.03';
const AREA_UNITS = ['010', '011', '017'];
/** Reihenfolge, in der eine Fläche oder ein Raum als Grundanteil Heizung gilt. */
const HEATING_KEYS = ['V02.02', 'V02.01', 'V02.04', 'V01.02', 'V01.01'];

const unitLabel = (unit: string | undefined): string | undefined => (unit ? (codeLabel('E', unit) ?? unit) : undefined);
const unitByLabel = (label: string | undefined): string | undefined => TABLES.E.find((e) => e.label === label)?.code;

function toAllocations(s: Shares, explicit: boolean): RecipientAllocation[] {
  const out: RecipientAllocation[] = [];
  const push = (key: string, value: number, description: string | undefined) => out.push(clean({ key, value, description }));
  if (s.heating) {
    const { unit, value } = s.heating;
    const v = unit ? apiAllocation(unit) : undefined;
    push(!explicit && v && HEATING_KEYS.includes(v) ? v : V_SHARE_HEATING, value, unitLabel(unit));
  }
  if (s.hotWater) {
    const { unit, value } = s.hotWater;
    if (!explicit && unit && AREA_UNITS.includes(unit)) push(V_AREA_HOT_WATER, value, unitLabel(unit));
    else push(V_SHARE_HOT_WATER, value, unitLabel(unit));
  }
  if (s.coldWater !== undefined) push(V_SHARE, s.coldWater, COLD_WATER);
  for (const o of s.other) push(apiAllocation(o.key) ?? V_SHARE, o.value, unitLabel(o.key));
  return out;
}

function fromAllocations(list: RecipientAllocation[]): { shares: Shares; unknown: RecipientAllocation[] } {
  const rest = [...list];
  const take = (key: string): RecipientAllocation | undefined => {
    const i = rest.findIndex((a) => a.key === key);
    return i < 0 ? undefined : rest.splice(i, 1)[0];
  };
  const shares: Shares = { other: [] };
  const direct = take(V_SHARE_HEATING);
  if (direct) shares.heating = clean({ value: direct.value, unit: unitByLabel(direct.description) });
  else {
    const key = HEATING_KEYS.find((k) => rest.some((a) => a.key === k));
    if (key) shares.heating = { value: take(key)!.value, unit: fileAllocation(key)! };
  }
  const hot = take(V_SHARE_HOT_WATER);
  const hotArea = hot ? undefined : take(V_AREA_HOT_WATER);
  if (hot) shares.hotWater = clean({ value: hot.value, unit: unitByLabel(hot.description) });
  else if (hotArea) shares.hotWater = { value: hotArea.value, unit: unitByLabel(hotArea.description) ?? '010' };
  const unknown: RecipientAllocation[] = [];
  for (const a of rest) {
    const unit = a.key === V_SHARE ? unitByLabel(a.description) : fileAllocation(a.key);
    if (a.key === V_SHARE && a.description === COLD_WATER && shares.coldWater === undefined) shares.coldWater = a.value;
    else if (unit) shares.other.push({ key: unit, value: a.value });
    else unknown.push(a);
  }
  return { shares, unknown };
}

function readShares(m: Rec): Shares {
  const pair = (value: string, unit: string) => {
    const v = m.num(value);
    return v === undefined ? undefined : clean({ value: v, unit: m.str(unit) });
  };
  const shares: Shares = { other: [] };
  const heating = pair('heatingShares', 'heatingSharesUnit');
  const hotWater = pair('hotWaterShares', 'hotWaterSharesUnit');
  if (heating) shares.heating = heating;
  if (hotWater) shares.hotWater = hotWater;
  const cold = m.num('coldWaterShares');
  if (cold !== undefined) shares.coldWater = cold;
  for (let i = 1; i <= 3; i++) {
    if (typeof m.fields[`allocation${i}Shares`] !== 'number' || !m.fields[`allocation${i}Key`]) continue;
    shares.other.push({ key: m.str(`allocation${i}Key`)!, value: m.num(`allocation${i}Shares`)! });
  }
  return shares;
}

// --- Personen ----------------------------------------------------------------------------

type Role = 'user' | 'owner' | 'supplier';
type Person = Omit<OnSitePartner, 'partnerPmnumber'>;

function readAddress(r: Rec, prefix: string): InputAddress | undefined {
  const k = (s: string) => (prefix ? `${prefix}${s}` : s[0]!.toLowerCase() + s.slice(1));
  const a = clean({ street: r.str(k('Street')), postalcode: r.str(k('PostalCode')), city: r.str(k('City')), country: r.str(k('Country')) });
  return Object.keys(a).length > 0 ? a : undefined;
}

function writeAddress(f: Fields, prefix: string, a: InputAddress | undefined): void {
  const k = (s: string) => (prefix ? `${prefix}${s}` : s[0]!.toLowerCase() + s.slice(1));
  if (a?.street) f[k('Street')] = a.street;
  if (a?.postalcode) f[k('PostalCode')] = a.postalcode;
  if (a?.city) f[k('City')] = a.city;
  if (a?.country) f[k('Country')] = a.country;
}

/**
 * Namenszeilen 1–4 → name und additionalname. firstname bleibt frei: Die Datei trennt
 * Vor- und Nachnamen nicht, und Raten verfälscht Firmen und Paare.
 */
function readPerson(m: Rec, role: Role, out: Findings): Person | undefined {
  const lines = [1, 2, 3, 4].map((i) => m.str(`${role}Name${i}`)).filter((l): l is string => l !== undefined);
  if (lines.length === 0) return undefined;
  const more = lines.slice(1).join(', ');
  if (lines.length > 2) {
    const cut = more.length > 35;
    out.add(
      cut ? 'warning' : 'info',
      'name_lines',
      `Namenszeilen 2–4 von „${lines[0]}“ stehen in der API in einem Feld${cut ? ` und sind auf 35 Zeichen gekürzt: „${more}“` : ''}`,
      { ...m.source, field: `${role}Name3` },
    );
  }
  return clean({ name: lines[0]!, additionalname: more ? more.slice(0, 35).trim() : undefined, commercial: 'UNKNOWN' as const });
}

function writePerson(f: Fields, role: Role, p: OnSitePartner, address: InputAddress | undefined, extra: string[] = []): string[] {
  const full = p.firstname ? `${p.firstname} ${p.name}` : p.name;
  const lines = [...(full.length <= 35 ? [full] : [p.name, p.firstname!]), ...(p.additionalname ? [p.additionalname] : []), ...extra];
  lines.slice(0, 4).forEach((l, i) => (f[`${role}Name${i + 1}`] = l));
  writeAddress(f, role, address);
  return lines.slice(4);
}

/** Partner einer Wohnung; Nummern sind innerhalb der Nachricht eindeutig. */
class Partners {
  readonly list: OnSitePartner[] = [];
  private next = 1;
  constructor(
    private readonly unit: string,
    /** Ordnungsbegriffe aller Sätze der Wohnung: nie für andere Personen vergeben. */
    private readonly reserved: Set<string>,
  ) {}
  /** Nummer des Partners; `wanted` gilt, solange sie keiner anderen Person gehört. */
  add(p: Person, wanted?: string): string {
    const known = this.list.find((x) => {
      const { partnerPmnumber, ...rest } = x;
      return same(rest, p) && (wanted === undefined || partnerPmnumber === wanted);
    });
    if (known) return known.partnerPmnumber;
    let no = wanted;
    if (no === undefined || this.list.some((x) => x.partnerPmnumber === no)) {
      do no = derivedNumber(this.unit, this.next++);
      while (this.reserved.has(no));
    }
    this.list.push({ partnerPmnumber: no, ...p });
    return no;
  }
}

const derivedNumber = (unit: string, n: number | 'L'): string => `#${unit}-${n}`;
const isDerived = (no: string, unit: string): boolean => no.startsWith(`#${unit}-`);

const VACANCY_NAME = 'Leerstand';
const VAT_DISPLAY = ['NO_VAT_DISPLAY', 'COMMERCIAL_RENTAL', 'COMMERCIAL_OWNER', 'ON_BALANCE'] as const;
const VAT_TYPE = { 3: 'GROSS', 4: 'NET', 5: 'VAT' } as const;
const WAGE_TYPE: Record<string, WageCosts['wagetype']> = { '11': 'PAR35A_ABS1', '12': 'PAR35A_ABS2', '13': 'PAR35A_ABS3' };

// --- Sätze → Operationen --------------------------------------------------------------------

export type RecordSource = (type: 'L' | 'M' | 'B' | 'K', index: number) => SourceRef;

/**
 * Sätze einer Liegenschaft → BUD, OSR und BI. `data.findings` (Befunde der liefernden
 * Seite) bleiben beim Aufrufer; zurück kommen nur die Befunde der Umwandlung. Ein
 * Fehler darunter heißt: nicht senden.
 */
export function operationsFromExport(data: BvedExportData): { operations: BvedOperations; findings: Finding[] } {
  const before = { L: 0, M: data.records.L.length, B: 0, K: data.records.B.length };
  return operationsFromRecords(data, (type, i) => ({ file: type === 'L' || type === 'M' ? 'DTM' : 'DTK', row: before[type] + i + 1 }));
}

/** Wie `operationsFromExport`, mit eigener Herkunft je Satz (files.ts: Datei und Zeile). */
export function operationsFromRecords(data: BvedExportData, sourceOf: RecordSource): { operations: BvedOperations; findings: Finding[] } {
  const out = new Findings();
  const recs = exportRecords(data);
  const wrap = (type: 'L' | 'M' | 'B' | 'K') => recs[type].map((r, i) => new Rec(r, sourceOf(type, i)));
  const [Ls, Ms, Bs, Ks] = [wrap('L'), wrap('M'), wrap('B'), wrap('K')];
  const l = Ls[0];

  const propertyNos = new Set<string>();
  for (const r of [...Ls, ...Ms, ...Bs, ...Ks]) {
    const ref = r.str('providerRef');
    if (ref) propertyNos.add(ref.padStart(13, '0').slice(0, 9));
  }
  const billingUnit = (data.property_ref ?? [...propertyNos][0] ?? '').trim();
  if (Ls.length > 1 || [...propertyNos].some((n) => n !== billingUnit)) {
    out.add('error', 'multiple_properties', `Die Sätze gehören zu mehreren Liegenschaften (${[...propertyNos].join(', ')}); die Operationen gelten genau einer`);
  }
  if (!/^\d{9}$/.test(billingUnit)) {
    out.add('error', 'property_no_missing', `Liegenschaftsnummer des Messdienstes fehlt oder hat nicht 9 Stellen: „${billingUnit}“`);
  }
  const currencies = new Set([...Ls, ...Bs].map((r) => r.str('currency')).filter((c) => c !== undefined));
  if (currencies.size > 1) out.add('error', 'currency_mixed', `L- und B-Sätze nennen verschiedene Währungen (${[...currencies].join(', ')}); der Auftrag kennt eine`);

  const period = { start: data.period_start, end: data.period_end };
  const objectNo = l?.str('objectNo');
  const propertyAddress = l ? readAddress(l, '') : undefined;
  const withInput = Bs.length + Ks.length > 0;

  const { units, onSiteRoles, recipients } = readUsers(Ms, { billingUnit, objectNo, propertyAddress, period, withInput }, out);
  const operations: BvedOperations = {
    billingUnit,
    setup: clean({
      billingunitMscnumber: billingUnit,
      billingunitPmnumber: objectNo,
      customerMscnumber: data.customer_no,
      description: (data.property_name?.trim() || propertyAddress?.street)?.slice(0, 35).trim(),
      residentialunits: units,
    }),
    onSiteRoles,
    billingInput: withInput
      ? { periodTo: period.end, body: readBillingInput(l, Bs, Ks, recipients, { period, currency: [...currencies][0] ?? 'EUR' }, out) }
      : null,
  };
  if (units.length === 0) {
    out.add('warning', 'setup_empty', 'Keine M-Sätze: Das Setup nennt keine Wohnung und ist nicht sendbar; verwendbar ist nur der Abrechnungsauftrag');
  }
  if (!withInput) {
    l?.period('billingPeriod');
    const lost = [...new Set([...(l ? l.rest() : []), ...Ms.flatMap((m) => m.rest())])];
    out.add(
      'info',
      'no_billing_input',
      `Ohne B- und K-Sätze entsteht kein Abrechnungsauftrag. Angaben, die erst mit ihm gehen: Abrechnungszeitraum ${period.start} bis ${period.end}${lost.length ? `, ${lost.join(', ')}` : ''}`,
    );
  }
  return { operations, findings: out.list };
}

interface UserContext {
  billingUnit: string;
  objectNo: string | undefined;
  propertyAddress: InputAddress | undefined;
  period: { start: string; end: string };
  withInput: boolean;
}

function readUsers(ms: Rec[], ctx: UserContext, out: Findings) {
  const groups = new Map<string, { unit: string; rows: { m: Rec; start: string; end: string; ref: string }[] }>();
  for (const m of ms) {
    const unit = (m.str('providerRef') ?? '').padStart(13, '0').slice(9);
    const ref = m.str('clientRef');
    const p = m.period('occupancyPeriod');
    if (!ref || !p) {
      out.add('error', 'user_incomplete', `Nutzer der Wohnung ${unit} ohne ${ref ? 'Wohnzeitraum' : 'Ordnungsbegriff'}: nicht übernommen`, m.source);
      continue;
    }
    // Wohnung 0000 = Nummer unbekannt: dann trennt der Ordnungsbegriff die Wohnungen
    const key = unit === '0000' ? `@${ref}` : unit;
    const g = groups.get(key) ?? { unit, rows: [] };
    g.rows.push({ m, ref, ...p });
    groups.set(key, g);
  }

  const units: SetupResidentialUnit[] = [];
  const onSiteRoles: BvedOperations['onSiteRoles'] = [];
  const recipients: BillingRecipientInput[] = [];
  for (const { unit, rows } of groups.values()) {
    rows.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    const partners = new Partners(unit, new Set(rows.map((r) => r.ref)));
    const contracts: BillingContract[] = [];
    let shared: string | undefined;
    let shares: Shares = { other: [] };
    const first = recipients.length;
    for (const { m, ref, start, end } of rows) {
      const contract = readContract(m, ref, partners, ctx, out);
      const no = contract.billingrecipient.partnerPmnumber;
      if (no !== ref) {
        if (shared !== undefined && shared !== ref) {
          out.add('warning', 'client_ref_lost', `Ordnungsbegriff ${ref} gehört in Wohnung ${unit} mehreren Nutzern; einer davon heißt in der API ${no}`, { ...m.source, field: 'clientRef' });
        } else shared = ref;
      }
      // Endet der Wohnzeitraum mit dem Abrechnungszeitraum, wohnt der Nutzer weiter dort
      contracts.push(clean({ validfrom: start, validto: end >= ctx.period.end ? undefined : end, ...contract }));
      if (ctx.withInput) {
        shares = readShares(m);
        recipients.push(readRecipient(m, shares, { unit, partner: no, start, end }, out));
        reportRest(m, `Nutzer ${ref}`, out);
      } else {
        // Fläche geht über das Setup mit; Übriges nennt der Befund no_billing_input
        const value = m.fields['heatingShares'];
        const u = m.fields['heatingSharesUnit'];
        shares = typeof value === 'number' && typeof u === 'string' && SPACE_FIELDS[u] ? { heating: { value: m.num('heatingShares')!, unit: m.str('heatingSharesUnit')! }, other: [] } : { other: [] };
      }
    }
    const last = contracts[contracts.length - 1]!;
    const current = partners.list.find((p) => p.partnerPmnumber === last.billingrecipient.partnerPmnumber)!;
    const space = shares.heating?.unit ? SPACE_FIELDS[shares.heating.unit] : undefined;
    const known = unit !== '0000';
    const pm = known ? shared : rows[0]!.ref;
    units.push(
      clean({
        residentialunitMscnumber: known ? unit : undefined,
        residentialunitPmnumber: pm,
        address: ctx.propertyAddress,
        ...(space ? { [space]: shares.heating!.value } : {}),
        currentbillingrecipient: clean({ partnerPmnumber: current.partnerPmnumber, name: current.name, additionalname: current.additionalname }),
      }),
    );
    if (!known) {
      recipients.length = first;
      out.add('error', 'unit_no_missing', `Wohnung „${pm}“ hat keine Nummer des Messdienstes: Sie steht im Setup, ihre Nutzer lassen sich noch nicht senden`, rows[0]!.m.source);
      continue;
    }
    if (pm !== undefined) for (const r of recipients.slice(first)) r.residentialunitPmnumber = pm;
    onSiteRoles.push({
      residentialUnit: unit,
      body: clean({
        billingunitMscnumber: ctx.billingUnit,
        billingunitPmnumber: ctx.objectNo,
        residentialunitMscnumber: unit,
        residentialunitPmnumber: pm,
        partners: partners.list,
        billingcontracts: fillGaps(contracts, unit, partners, ctx.period, out),
        terminateallbillingcontracts: false,
      }),
    });
  }
  return { units, onSiteRoles, recipients };
}

/** Einheit der Grundanteile Heizung → Feld der Wohnung im Setup. */
const SPACE_FIELDS: Record<string, 'totalfloorspace' | 'heatedfloorspace' | 'totalenclosedspace' | 'heatedenclosedspace'> = {
  '010': 'totalfloorspace',
  '011': 'heatedfloorspace',
  '012': 'totalenclosedspace',
  '014': 'heatedenclosedspace',
};

/**
 * Kennzeichen Adressfeld (M 7) → Empfänger, nach Anhang A des OSR-Leitfadens:
 * 1 Nutzer · 2 Eigentümer · 3 Eigentümer, Nutzer zusätzlich genannt.
 */
function readContract(m: Rec, ref: string, partners: Partners, ctx: UserContext, out: Findings): Omit<BillingContract, 'validfrom' | 'validto'> {
  const vacancy = m.num('vacancyFlag') === 1;
  const flag = m.num('addressFlag') ?? 1;
  const vat = m.num('vatFlag');
  let user = readPerson(m, 'user', out);
  const owner = readPerson(m, 'owner', out);
  const userAddress = readAddress(m, 'user');
  const ownerAddress = readAddress(m, 'owner');
  for (const [role, person, address] of [['Eigentümers', owner, ownerAddress], ['Nutzers', user ?? (owner ? undefined : m), userAddress]] as const) {
    if (address && !person) out.add('warning', 'address_lost', `Nutzer ${ref}: Anschrift des ${role} ohne Namen geht nicht mit (${Object.values(address).join(', ')})`, m.source);
  }
  if (flag === 4) out.add('warning', 'address_flag', `Nutzer ${ref}: Adressfeld 4 (Leistungsnehmer) kennt die API nicht; Empfänger ist ${user ? 'der Nutzer' : 'der Eigentümer'}`, { ...m.source, field: 'addressFlag' });
  if (!user && !owner) {
    user = { name: vacancy ? VACANCY_NAME : ref, commercial: 'UNKNOWN' };
    out.add(vacancy ? 'info' : 'warning', 'name_missing', `Nutzer ${ref} ohne Namen; die API verlangt einen, gesendet wird „${user.name}“`, m.source);
  }
  const ownerFirst = owner !== undefined && (flag === 2 || flag === 3 || !user);
  if (ownerFirst && flag === 1) out.add('info', 'address_flag', `Nutzer ${ref}: Adressfeld 1 ohne Nutzernamen; Empfänger ist der Eigentümer`, { ...m.source, field: 'addressFlag' });
  if (!ownerFirst && (flag === 2 || flag === 3)) out.add('warning', 'address_flag', `Nutzer ${ref}: Adressfeld ${flag} ohne Eigentümer; Empfänger ist der Nutzer`, { ...m.source, field: 'addressFlag' });
  if (ownerFirst && flag === 2 && user) out.add('info', 'address_flag', `Nutzer ${ref}: Der Nutzer geht als zusätzlicher Empfänger mit und wird auf der Abrechnung genannt (Adressfeld 3 statt 2)`, { ...m.source, field: 'addressFlag' });
  if (!ownerFirst && owner) out.add('info', 'owner_additional', `Nutzer ${ref}: Der Eigentümer geht als zusätzlicher Empfänger mit und wird auf der Abrechnung genannt`, m.source);

  const main = (ownerFirst ? owner : user)!;
  const mainAddress = ownerFirst ? ownerAddress : userAddress;
  // Ohne abweichende Anschrift gilt beim Empfänger die der Wohnung
  if (mainAddress && !same(mainAddress, ctx.propertyAddress)) main.alternativeaddress = mainAddress;
  if (!mainAddress && ctx.propertyAddress) out.add('info', 'address_assumed', `Nutzer ${ref} ohne Anschrift: In der API gilt die Anschrift der Wohnung`, m.source);
  if (vat === 1 || vat === 2) main.commercial = 'COMMERCIAL';
  const second = ownerFirst ? user : owner;
  const secondAddress = ownerFirst ? userAddress : ownerAddress;
  if (second && secondAddress) second.alternativeaddress = secondAddress;

  const supplier = readPerson(m, 'supplier', out);
  if (supplier) {
    const address = readAddress(m, 'supplier');
    if (address) supplier.alternativeaddress = address;
    const tax = m.str('supplierTaxId');
    const taxFlag = m.num('supplierTaxIdFlag');
    if (tax) supplier.taxnumber = tax;
    if (tax && taxFlag !== undefined && taxFlag !== taxIdFlag(tax)) {
      out.add('info', 'tax_id_flag', `Nutzer ${ref}: Ob „${tax}“ USt-ID oder Steuernummer ist, sagt die API nicht`, { ...m.source, field: 'supplierTaxIdFlag' });
    }
  }
  return clean({
    vacancy,
    billingrecipient: { owner: ownerFirst, partnerPmnumber: partners.add(main, ref) },
    additionalbillingrecipient: second ? { owner: !ownerFirst, partnerPmnumber: partners.add(second) } : undefined,
    sender: supplier ? { partnerPmnumber: partners.add(supplier) } : undefined,
  });
}

const taxIdFlag = (id: string): number => (/^[A-Z]{2}/.test(id) ? 1 : 2);

/**
 * OSR verlangt je Wohnung einen lückenlosen Stand; Zeiten ohne Nutzer sind Leerstand.
 * Die Datei darf Lücken haben. Der ergänzte Leerstand trägt die Nummer `#<Wohnung>-L`;
 * der Rückweg lässt ihn wieder weg.
 */
function fillGaps(contracts: BillingContract[], unit: string, partners: Partners, period: { start: string; end: string }, out: Findings): BillingContract[] {
  const no = derivedNumber(unit, 'L');
  const list: BillingContract[] = [];
  const gap = (from: string, to: string | undefined) => {
    if (!partners.list.some((p) => p.partnerPmnumber === no)) partners.list.push({ partnerPmnumber: no, name: VACANCY_NAME, commercial: 'UNKNOWN' });
    list.push(clean({ validfrom: from, validto: to, vacancy: true, billingrecipient: { owner: false, partnerPmnumber: no } }));
    out.add('warning', 'occupancy_gap', `Wohnung ${unit}: kein Nutzer vom ${from} bis ${to ?? period.end}; gemeldet als Leerstand`, { file: 'OSR', field: unit });
  };
  let next: string | undefined = period.start;
  for (const c of contracts) {
    if (next === undefined || c.validfrom < next) {
      if (list.length > 0) out.add('warning', 'occupancy_overlap', `Wohnung ${unit}: Der Nutzer ab ${c.validfrom} überschneidet sich mit dem vorigen`, { file: 'OSR', field: unit });
    } else if (c.validfrom > next) gap(next, addDays(c.validfrom, -1));
    list.push(c);
    const after: string | undefined = c.validto === undefined ? undefined : addDays(c.validto, 1);
    next = next === undefined || after === undefined ? undefined : maxOf(next, after);
  }
  if (next !== undefined && next <= period.end) gap(next, undefined);
  return list;
}

function readRecipient(m: Rec, shares: Shares, id: { unit: string; partner: string; start: string; end: string }, out: Findings): BillingRecipientInput {
  let allocations = toAllocations(shares, false);
  if (!same(fromAllocations(allocations).shares, shares)) allocations = toAllocations(shares, true);
  if (!same(fromAllocations(allocations).shares, shares)) {
    out.add('warning', 'shares_changed', `Wohnung ${id.unit}: Grundanteile und Umlagen sind in der API nicht eindeutig abbildbar`, m.source);
  }
  const budgetpayments: NonNullable<BillingRecipientInput['budgetpayments']> = [];
  const pay = (prefix: string): InputAmount | undefined => {
    const [g, n] = [m.num(`${prefix}PrepayGross`), m.num(`${prefix}PrepayNet`)];
    return g === undefined && n === undefined ? undefined : amount(g, n);
  };
  const [heating, hot, cold] = [pay('heating'), pay('hotWater'), pay('coldWater')];
  // M 28 allein ist die Gesamtvorauszahlung
  if (heating) budgetpayments.push({ type: heatingPaymentType(hot !== undefined, cold !== undefined), amounts: heating });
  if (hot) budgetpayments.push({ type: 'HOT_WATER', amounts: hot });
  if (cold) budgetpayments.push({ type: 'ANCILLARY', amounts: cold });
  return clean({
    residentialunitMscnumber: id.unit,
    partnerPmnumber: id.partner,
    validfrom: id.start,
    validto: id.end,
    allocations: allocations.length > 0 ? allocations : undefined,
    riskallocation: m.flag('riskFlag'),
    vatdisplay: VAT_DISPLAY[m.num('vatFlag') ?? -1],
    allocatebillingrecipientchangefee: m.flag('changeFeeFlag'),
    budgetpayments: budgetpayments.length > 0 ? budgetpayments : undefined,
  });
}

const heatingPaymentType = (hot: boolean, cold: boolean): BudgetPaymentType => (hot ? 'HEATING' : cold ? 'HEATING_AND_HOT_WATER' : 'OVERALL');

const HOT_WATER_FIELDS = ['hotWaterTemp', 'hotWaterVolume', 'hotWaterPct', 'hotWaterMeterStart', 'hotWaterMeterEnd'];
const METER_FIELDS = ['meterType', 'meterUnit', 'meterNo', 'meterConsumption', 'meterStart', 'meterEnd'];
const isHeatPump = (type: string): boolean => type === 'ELECTRICITY_FOR_HEAT_PUMP';

interface Source {
  seq: number;
  unit: string;
  body: EnergySource;
}

function readBillingInput(
  l: Rec | undefined,
  bs: Rec[],
  ks: Rec[],
  recipients: BillingRecipientInput[],
  ctx: { period: { start: string; end: string }; currency: string },
  out: Findings,
): BillingInput {
  const vatMode = l?.num('vatMode');
  const expectedvat = VAT_TYPE[vatMode as 3 | 4 | 5];
  if (!expectedvat) out.add('warning', 'vat_mode_assumed', 'Darstellung der MwSt (L Feld 6) fehlt; angenommen wird brutto', l?.source);

  // Brennstoffe in der Reihenfolge ihrer laufenden Nummer: Die Stelle in der Liste ist die Nummer
  const sources: Source[] = [];
  const ordered = [...bs].sort((a, b) => (a.num('fuelSeq') ?? 0) - (b.num('fuelSeq') ?? 0));
  for (const b of ordered) {
    const seq = b.num('fuelSeq') ?? 0;
    if (seq > 0) sources.push(readSource(b, seq, ks, ctx.period, out));
    else {
      const p = b.period('billingPeriod');
      if (p && (p.start !== ctx.period.start || p.end !== ctx.period.end)) out.add('warning', 'period_mismatch', `B-Satz mit anderem Abrechnungszeitraum (${p.start} bis ${p.end})`, b.source);
      reportRest(b, 'B-Satz ohne Brennstoff', out);
    }
  }
  if (sources.some((s, i) => s.seq !== i + 1)) {
    out.add('info', 'fuel_seq_renumbered', `Laufende Nummern der Brennstoffe (${sources.map((s) => s.seq).join(', ')}) gehen nicht mit; es zählt die Reihenfolge`);
  }

  const heating: HeatingSystemInvoice[] = [];
  const ancillary: AncillaryInvoice[] = [];
  const known = sources.length;
  for (const k of ks) readCost(k, sources, known, heating, ancillary, out);

  let co2configuration: Co2Configuration | undefined;
  let risk: number | undefined;
  if (l) {
    const since2023 = l.flag('heatConnectedSince2023');
    co2configuration = clean({
      condominium: l.flag('weg'),
      totalfloorspace: l.num('totalArea'),
      nonresidential: l.flag('nonResidential'),
      energyimprovementnotpossible: l.flag('co2Restriction1'),
      heatandhotwaterimprovementnotpossible: l.flag('co2Restriction2'),
      co2sharelandlord: l.num('landlordCo2Pct'),
      districtheatingconnection: since2023 ? HEAT_CUTOFF : undefined,
    });
    if (since2023 !== undefined) {
      out.add(
        'info',
        'heat_connection_date',
        since2023
          ? `Die Datei kennt nur „Wärmeanschluss seit 2023“, die API ein Datum; gesendet wird der Stichtag ${HEAT_CUTOFF}`
          : 'Kennzeichen „kein Wärmeanschluss seit 2023“ geht nicht mit: Die API kennt nur das Datum des Anschlusses',
        { ...l.source, field: 'heatConnectedSince2023' },
      );
    }
    if (l.num('riskFlag') === 1) {
      risk = l.num('riskPct');
      if (risk === undefined) out.add('warning', 'risk_pct_missing', 'Umlageausfallwagnis ohne Prozentsatz: nicht übernommen', l.source);
    }
    const labor = l.flag('laborFlag');
    const derived = [...heating, ...ancillary].some((i) => i.wagecosts !== undefined);
    if (labor !== undefined && labor !== derived) {
      out.add('info', 'labor_flag', `Ausweis der Lohnanteile (L Feld 15 = ${labor ? 1 : 0}) geht nicht mit; in der API folgt er aus den Lohnkosten der Rechnungen`, { ...l.source, field: 'laborFlag' });
    }
    l.period('billingPeriod');
    reportRest(l, 'Liegenschaft', out);
  }
  return clean({
    currency: ctx.currency,
    expectedvat: expectedvat ?? 'GROSS',
    energysources: sources.length > 0 ? sources.map((s) => s.body) : undefined,
    co2configuration: co2configuration && Object.keys(co2configuration).length > 0 ? co2configuration : undefined,
    heatingsysteminvoices: heating.length > 0 ? heating : undefined,
    ancillaryinvoices: ancillary.length > 0 ? ancillary : undefined,
    billingrecipients: recipients.length > 0 ? recipients : undefined,
    riskallocationdefaultpercentage: risk,
  });
}

/** Stichtag des CO2KostAufG für Wärmelieferungen. */
const HEAT_CUTOFF = '2023-01-01';

function readSource(b: Rec, seq: number, ks: Rec[], period: { start: string; end: string }, out: Findings): Source {
  const fuelKey = b.str('fuelKey');
  const { type, unit } = apiFuel(fuelKey);
  const own = ks.filter((k) => k.num('fuelSeq') === seq);
  const p = b.period('billingPeriod') ?? period;
  if (p.start !== period.start || p.end !== period.end) out.add('warning', 'period_mismatch', `Brennstoff ${seq}: Zeitraum ${p.start} bis ${p.end} weicht vom Abrechnungszeitraum ab`, b.source);

  const body: EnergySource = { begin: p.start, end: p.end, energysourcetype: type };
  const value = b.num('calorificValue');
  if (value !== undefined) {
    if (!isHeatPump(type)) body.caloricvalue = value;
    else if (value >= 1) body.performancefactor = value;
    else out.add('warning', 'field_lost', `Brennstoff ${seq}: Jahresarbeitszahl ${value} ist kleiner als 1 und in der API nicht zulässig`, { ...b.source, field: 'calorificValue' });
  }
  const pef = b.num('primaryEnergyFactor');
  if (pef !== undefined) body.primaryenergyfactor = pef;

  // Bestände: Anlage (Gruppe 4/5/6) wie die Rechnungen dieses Brennstoffs
  const group = own.map((k) => apiCostKey(k.str('costKey') ?? '', k.str('costScope'))).find((a) => a && /^[456]\.0\./.test(a))?.[0] ?? '6';
  const stock: EnergySourceStock[] = [];
  for (const kind of ['start', 'end'] as const) {
    const [date, qty, gross, net] = [b.str(`${kind}StockDate`), b.num(`${kind}StockQty`), b.num(`${kind}StockGross`), b.num(`${kind}StockNet`)];
    if (qty === undefined && gross === undefined && net === undefined) {
      if (date) out.add('info', 'stock_empty', `Brennstoff ${seq}: Datum des Bestands ${date} ohne Menge und Betrag`, { ...b.source, field: `${kind}StockDate` });
      continue;
    }
    if (qty === undefined) out.add('warning', 'stock_quantity_missing', `Brennstoff ${seq}: Bestand ohne Menge; die API verlangt eine, gesendet wird 0`, { ...b.source, field: `${kind}StockQty` });
    // Der Restbestand mindert den Verbrauch und steht wie im Leitfaden negativ
    const sign = kind === 'end' ? -1 : 1;
    const signed = (n: number | undefined) => (n === undefined ? undefined : n === 0 ? 0 : sign * n);
    stock.push(
      clean({
        cost: { key: `${group}.0.4` },
        type: kind === 'start' ? ('INITIAL' as const) : ('REMAINING' as const),
        date,
        quantity: signed(qty) ?? 0,
        unit,
        amounts: gross === undefined && net === undefined ? undefined : amount(signed(gross), signed(net)),
      }),
    );
  }
  if (stock.length > 0) body.stock = stock;

  // Rückweg ohne Hinweis auf den Verlust wäre still: Energieträger und Einheit prüfen
  const carriesUnit = stock.length > 0 || own.some((k) => /^[456]\.0\./.test(apiCostKey(k.str('costKey') ?? '', k.str('costScope')) ?? ''));
  const back = fileFuel(type, carriesUnit ? unit : undefined)?.fuelKey;
  if (back !== fuelKey) {
    out.add('warning', 'fuel_key_changed', `Brennstoff ${seq}: ${fuelKey ? `${codeLabel('B', fuelKey) ?? fuelKey} (${fuelKey})` : 'ohne Schlüssel'} heißt in der API nur ${type}${carriesUnit ? ` in ${unit}` : ' ohne Einheit'}`, { ...b.source, field: 'fuelKey' });
  }
  const hot = b.rest(HOT_WATER_FIELDS);
  if (hot.length > 0) out.add('info', 'hot_water_lost', `Brennstoff ${seq}: Angaben zum Warmwasser führt der Messdienst, die API hat dafür kein Feld (${b.describe(hot)})`, { ...b.source, field: hot[0]! });
  const meter = b.rest(METER_FIELDS);
  if (meter.length > 0) out.add('info', 'meter_lost', `Brennstoff ${seq}: Zähler und Stände führt der Messdienst, die API hat dafür kein Feld (${b.describe(meter)})`, { ...b.source, field: meter[0]! });
  // Versorgung über den ganzen Zeitraum ist in der API der Normalfall
  const supply = ['heatingSupply1', 'hotWaterSupply1'].filter((k) => b.fields[k] === `${p.start}/${p.end}`);
  if (supply.length > 0) out.add('info', 'supply_period', `Brennstoff ${seq}: Versorgungszeitraum gleich Abrechnungszeitraum (${b.rest(supply).join(', ')}); die API nennt nur den Zeitraum des Brennstoffs`, { ...b.source, field: supply[0]! });
  reportRest(b, `Brennstoff ${seq}`, out);
  return { seq, unit, body };
}

/** Freier Text, der einen Schlüssel der API trägt: „10.0.1 Gartenpflege“ (Rückweg, `writeCostKey`). */
const API_KEY_LABEL = /^(\d{1,2}\.\d{1,3}\.\d{1,3})(?: (.*))?$/;

function readCost(k: Rec, sources: Source[], known: number, heating: HeatingSystemInvoice[], ancillary: AncillaryInvoice[], out: Findings): void {
  const costKey = k.str('costKey') ?? '';
  const scope = k.str('costScope');
  const label = k.str('costLabel');
  const [gross, net, quantity] = [k.num('gross'), k.num('net'), k.num('quantity')];
  const seq = k.num('fuelSeq') ?? 0;
  const name = `Kostenart ${costKey}${label ? ` „${label}“` : ''}`;
  const at = (field: string): SourceRef => ({ ...k.source, field });

  const own = costKey === '228' || costKey === '242' ? API_KEY_LABEL.exec(label ?? '') : null;
  const key = own && fileCostKey(own[1]!) ? own[1]! : apiCostKey(costKey, scope);
  if (key === null) {
    out.add('error', 'cost_key_unmapped', `${name} mit Kennzeichen ${scope ?? '–'} (${gross ?? net ?? 0} ${gross === undefined ? 'netto' : 'brutto'}) hat keinen Kostenschlüssel in der API: nicht übernommen`, at('costKey'));
    return;
  }
  const text = own ? own[2]?.trim() || undefined : label;
  const marker = own ? undefined : costMarker(costKey, key);
  const group = k.str('usageGroup');
  const cost: InputCost = clean({
    key,
    accountinggroup: group !== undefined && /^\d+$/.test(group) ? Number(group) : undefined,
    text: marker ?? text,
  });
  if (group !== undefined && group !== usageGroup(cost.accountinggroup)) {
    out.add('warning', 'usage_group_changed', `${name}: Verwendungsgruppe „${group}“ ist in der API eine Zahl`, at('usageGroup'));
  }
  const invoicedate = k.str('invoiceDate');
  const amounts = amount(gross, net, text);
  const energy = /^[456]\.0\./.test(key);

  // Kennzeichen: folgt aus der Gruppe, beim Wasser aus dem Verteilschlüssel
  const water = /^[23]\./.test(key);
  const backScope = water && scope === 'A' ? 'A' : fileCostKey(key)!.scope;
  if (scope !== backScope) out.add('warning', 'cost_scope_changed', `${name}: Kennzeichen ${scope ?? '–'} wird mit Schlüssel ${key} zu ${backScope}`, at('costScope'));

  const wageKey = k.str('taxServiceKey');
  const labor = k.num('laborAmount');
  const wagetype = WAGE_TYPE[wageKey ?? ''];
  if (wageKey !== undefined && wageKey !== '00' && (!wagetype || energy)) {
    out.add('warning', 'labor_lost', `${name}: steuerliche Leistungsart ${wageKey}${labor !== undefined ? ` mit Lohnanteil ${labor}` : ''} geht nicht mit`, at('taxServiceKey'));
  } else if (labor !== undefined && !wagetype) {
    out.add('warning', 'labor_lost', `${name}: Lohnanteil ${labor} ohne steuerliche Leistungsart geht nicht mit`, at('laborAmount'));
  }

  if (energy) {
    let source = sources.find((s) => s.seq === seq && seq > 0);
    if (!source && known === 1) {
      source = sources[0]!;
      out.add('info', 'fuel_seq_changed', `${name}: Brennstoff ${seq} gibt es nicht; zugeordnet dem einzigen Brennstoff`, at('fuelSeq'));
    }
    if (!source) {
      source = { seq, unit: 'KWH', body: { energysourcetype: 'OTHER' } };
      sources.push(source);
      out.add('warning', 'fuel_missing', `${name}: kein B-Satz zu Brennstoff ${seq}; gesendet als sonstiger Energieträger`, at('fuelSeq'));
    }
    // Menge ist Pflicht; ein Grundpreis hat keine. 0 steht für „ohne Menge“.
    (source.body.energysourceinvoices ??= []).push(clean({ cost, quantity: quantity ?? 0, invoicedate, amounts, unit: source.unit, co2emission: readCo2(k, name, out) }));
    reportRest(k, name, out);
    return;
  }

  const invoice: HeatingSystemInvoice = clean({
    cost,
    invoicedate,
    amounts,
    wagecosts: wagetype ? { wagetype, amounts: amount(labor, undefined) } : undefined,
  });
  if (/^[456]\./.test(key)) {
    heating.push(invoice);
    if (seq !== heatingFuelSeq(known)) {
      out.add(known > 1 ? 'warning' : 'info', 'fuel_seq_changed', `${name}: Zuordnung zu Brennstoff ${seq} geht nicht mit; Heiznebenkosten gelten in der API für die ganze Anlage`, at('fuelSeq'));
    }
  } else {
    const allocationkey = defaultAllocation(key, scope);
    ancillary.push({ ...invoice, allocationkey });
    out.add('info', 'allocation_assumed', `${name}: Die API verlangt einen Verteilschlüssel, die Datei hat keinen; gesendet wird ${allocationkey}`, at('costKey'));
    if (seq !== 0) out.add('info', 'fuel_seq_changed', `${name}: Zuordnung zu Brennstoff ${seq} geht nicht mit`, at('fuelSeq'));
  }
  if (quantity !== undefined) out.add('info', 'quantity_lost', `${name}: Menge ${quantity} geht nicht mit; nur Energierechnungen haben in der API eine Menge`, at('quantity'));
  reportRest(k, name, out);
}

/** Heiznebenkosten ohne Brennstoff in der API: bei genau einem gehören sie ihm. */
const heatingFuelSeq = (sources: number): number => (sources === 1 ? 1 : 0);
const usageGroup = (n: number | undefined): string | undefined => (n === undefined ? undefined : String(n).padStart(4, '0'));

const V_COLD = 'V05.01';
const V_COLD_AND_HOT = 'V05.03';
/** Wasser nach Verbrauch, Rauchwarnmelder nach Anzahl, übrige Betriebskosten nach Wohnfläche. */
function defaultAllocation(key: string, scope: string | undefined): string {
  if (/^[23]\./.test(key)) return scope === 'A' ? V_COLD_AND_HOT : V_COLD;
  return key.startsWith('17.2.') ? 'V03.02' : 'V02.01';
}

function readCo2(k: Rec, name: string, out: Findings): Co2Emission | undefined {
  const [kg, gross, net, kind] = [k.num('co2Kg'), k.num('co2CostGross'), k.num('co2CostNet'), k.str('emissionKind')];
  let factor = k.num('co2Factor');
  const mix: { carrier: string; pct: number | undefined; factor: number | undefined }[] = [];
  for (let i = 1; i <= 6; i++) {
    const carrier = k.str(`mix${i}Carrier`);
    const [pct, f] = [k.num(`mix${i}Pct`), k.num(`mix${i}Factor`)];
    if (carrier) mix.push({ carrier, pct, factor: f });
    else if (pct !== undefined || f !== undefined) out.add('warning', 'energy_mix_changed', `${name}: Energiemix ${i} ohne Energieträger geht nicht mit`, { ...k.source, field: `mix${i}Carrier` });
  }
  if (kg === undefined) {
    if (gross !== undefined || net !== undefined || factor !== undefined || mix.length > 0) {
      out.add('warning', 'co2_incomplete', `${name}: CO2-Angaben ohne Emissionsmenge; die API verlangt sie, deshalb gehen Faktor, CO2-Kosten und Energiemix nicht mit`, { ...k.source, field: 'co2Kg' });
    }
    return undefined;
  }
  if (factor !== undefined && factor > 9.999) {
    out.add('warning', 'co2_incomplete', `${name}: CO2-Faktor ${factor} kg/kWh ist größer, als die API zulässt`, { ...k.source, field: 'co2Factor' });
    factor = undefined;
  }
  const back = factor !== undefined || mix.some((m) => m.factor !== undefined) ? '02' : undefined;
  if (kind !== back) out.add('info', 'emission_kind', `${name}: Emissionsart ${kind ?? '–'} geht nicht mit (sie bestimmt nur die Nachkommastellen des Faktors)`, { ...k.source, field: 'emissionKind' });
  return clean({
    factor,
    quantity: kg,
    cost: amount(gross, net),
    energymix: mix.length > 0 ? readMix(mix, name, k.source, out) : undefined,
  });
}

/** Ganze Prozente mit Summe wie vorher (größte Reste), mindestens 1. */
function wholePercent(values: number[]): number[] {
  const floor = values.map((v) => Math.max(1, Math.floor(v)));
  let left = Math.round(values.reduce((a, b) => a + b, 0)) - floor.reduce((a, b) => a + b, 0);
  const order = values.map((v, i) => ({ i, r: v - Math.floor(v) })).sort((a, b) => b.r - a.r);
  for (let n = 0; left > 0; n++, left--) floor[order[n % order.length]!.i]!++;
  while (left < 0 && Math.max(...floor) > 1) {
    floor[floor.indexOf(Math.max(...floor))]!--;
    left++;
  }
  return floor;
}

function readMix(mix: { carrier: string; pct: number | undefined; factor: number | undefined }[], name: string, source: SourceRef, out: Findings): NonNullable<Co2Emission['energymix']> {
  const at = { ...source, field: 'mix1Carrier' };
  const single = mix.length === 1 && mix[0]!.pct === undefined;
  const usable = single ? [{ ...mix[0]!, pct: 100 }] : mix.filter((m): m is typeof m & { pct: number } => m.pct !== undefined);
  if (usable.length < mix.length) out.add('warning', 'energy_mix_changed', `${name}: Energieträger ohne Anteil gehen nicht mit`, at);
  const shares = wholePercent(usable.map((m) => m.pct));
  if (usable.some((m, i) => m.pct !== shares[i])) {
    out.add('warning', 'energy_mix_changed', `${name}: Anteile im Energiemix sind in der API ganze Prozente (${usable.map((m, i) => `${m.carrier}: ${m.pct} → ${shares[i]}`).join(', ')})`, at);
  }
  if (usable.some((m) => m.factor === undefined)) {
    out.add('warning', 'energy_mix_factor', `${name}: Die API verlangt je Energieträger einen CO2-Faktor; wo er fehlt, wird 0 gesendet`, at);
  }
  return usable.map((m, i) => ({ energysourcetype: apiMixCarrier(m.carrier), share: shares[i]!, emissionfactor: m.factor ?? 0 }));
}

// --- Operationen → Sätze --------------------------------------------------------------------

/** Meldet gefüllte JSON-Felder, die nicht in `handled` stehen. */
function reportLost(o: object, handled: string[], what: string, where: SourceRef, out: Findings, severity: Severity = 'info', code = 'field_lost'): void {
  for (const [k, v] of Object.entries(o)) {
    if (handled.includes(k) || v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)) continue;
    const shown = typeof v === 'object' ? '' : ` = ${String(v)}`;
    out.add(severity, code, `${what}: ${k}${shown} hat in der Datei kein Feld`, { ...where, field: where.field ? `${where.field}.${k}` : k });
  }
}

function resolvePeriod(ops: BvedOperations, ctx: OperationsContext, out: Findings): { start: string; end: string } {
  const bi = ops.billingInput;
  const contracts = ops.onSiteRoles.flatMap((r) => r.body.billingcontracts ?? []);
  let end = ctx.periodEnd ?? bi?.periodTo;
  let assumed = false;
  if (!end) {
    const latest = contracts.map((c) => c.validto ?? c.validfrom).sort().pop();
    end = `${(latest ?? new Date().toISOString()).slice(0, 4)}-12-31`;
    assumed = true;
  }
  let start = ctx.periodStart;
  if (!start && bi) {
    const starts = [...(bi.body.energysources ?? []).map((s) => s.begin), ...(bi.body.billingrecipients ?? []).map((r) => r.validfrom)];
    start = starts.filter((d): d is string => d !== undefined && d <= end).sort()[0];
  }
  if (!start) {
    start = `${Number(end.slice(0, 4)) - 1}${addDays(end, 1).slice(4)}`;
    if (end.endsWith('12-31')) start = `${end.slice(0, 4)}-01-01`;
    assumed = true;
  }
  if (assumed) out.add('warning', 'period_assumed', `Der Abrechnungszeitraum geht aus den Nachrichten nicht hervor; angenommen ist ${start} bis ${end}`);
  return { start, end };
}

/** BUD, OSR und BI → Sätze L/M/B/K. `buildExport` schreibt daraus DTM und DTK. */
export function exportFromOperations(ops: BvedOperations, ctx: OperationsContext): { data: BvedExportData; findings: Finding[] } {
  const out = new Findings();
  const { setup } = ops;
  const bi = ops.billingInput?.body;
  const period = resolvePeriod(ops, ctx, out);
  const stripped = (s: string) => s.trim().replace(/^0+(?=.)/, '');
  if (setup.customerMscnumber && stripped(setup.customerMscnumber) !== stripped(ctx.customerNo)) {
    out.add('warning', 'customer_no_mismatch', `Kundennummer im Setup (${setup.customerMscnumber}) ist nicht ${ctx.customerNo}; in die Datei geht ${ctx.customerNo}`, { file: 'BUD', field: 'customerMscnumber' });
  }
  for (const [where, no] of [['BUD', setup.billingunitMscnumber] as const, ...ops.onSiteRoles.map((r) => ['OSR', r.body.billingunitMscnumber] as const)]) {
    if (no !== ops.billingUnit) out.add('error', 'multiple_properties', `${where} gilt der Liegenschaft ${no}, erwartet ist ${ops.billingUnit}`, { file: where, field: 'billingunitMscnumber' });
  }
  reportLost(setup, ['billingunitMscnumber', 'billingunitPmnumber', 'customerMscnumber', 'description', 'residentialunits'], 'Setup', { file: 'BUD' }, out);

  const invoices = [...(bi?.heatingsysteminvoices ?? []), ...(bi?.ancillaryinvoices ?? [])];
  const currency = bi?.currency ?? 'EUR';
  const L: Fields = {
    vatMode: bi?.expectedvat === 'NET' ? 4 : bi?.expectedvat === 'VAT' ? 5 : 3,
    billingPeriod: `${period.start}/${period.end}`,
    riskFlag: bi?.riskallocationdefaultpercentage === undefined ? 0 : 1,
    laborFlag: invoices.some((i) => i.wagecosts) ? 1 : 0,
  };
  if (setup.billingunitPmnumber) L['objectNo'] = setup.billingunitPmnumber;
  if (bi?.riskallocationdefaultpercentage !== undefined) L['riskPct'] = round(bi.riskallocationdefaultpercentage, 2);
  const addresses = setup.residentialunits.map((u) => u.address).filter((a): a is InputAddress => a !== undefined);
  writeAddress(L, '', addresses[0]);
  if (addresses.some((a) => !same(a, addresses[0]))) {
    out.add('info', 'address_differs', 'Die Wohnungen haben verschiedene Anschriften; der L-Satz nennt die der ersten', { file: 'BUD', field: 'residentialunits' });
  }
  if (bi?.co2configuration) writeCo2Configuration(L, bi.co2configuration, out);

  const M = writeUsers(ops, period, out);
  const { B, K } = bi ? writeCosts(bi, period, out) : { B: [], K: [] };
  if (bi) {
    reportLost(
      bi,
      ['currency', 'expectedvat', 'energysources', 'co2configuration', 'heatingsysteminvoices', 'ancillaryinvoices', 'billingrecipients', 'riskallocationdefaultpercentage'],
      'Auftrag',
      { file: 'BI' },
      out,
    );
  }
  const wrap = (list: Fields[]): BvedExportRecord[] => list.map((fields) => ({ fields }));
  return {
    data: {
      standard_version: null,
      property_id: ops.billingUnit,
      property_name: setup.description ?? null,
      provider_id: '',
      customer_no: ctx.customerNo,
      provider_key: ctx.providerKey ?? null,
      property_ref: ops.billingUnit,
      currency,
      period_start: period.start,
      period_end: period.end,
      records: { L: wrap([L]), M: wrap(M), B: wrap(B), K: wrap(K) },
      findings: [],
    },
    findings: out.list,
  };
}

function writeCo2Configuration(L: Fields, c: Co2Configuration, out: Findings): void {
  const flag = (key: string, v: boolean | undefined) => {
    if (v !== undefined) L[key] = v ? 1 : 0;
  };
  flag('weg', c.condominium);
  if (c.totalfloorspace !== undefined) L['totalArea'] = round(c.totalfloorspace, 2);
  flag('nonResidential', c.nonresidential);
  flag('co2Restriction1', c.energyimprovementnotpossible);
  flag('co2Restriction2', c.heatandhotwaterimprovementnotpossible);
  if (c.co2sharelandlord !== undefined) L['landlordCo2Pct'] = c.co2sharelandlord;
  const since = c.districtheatingconnection;
  flag('heatConnectedSince2023', since === undefined ? undefined : since >= HEAT_CUTOFF);
  if (since !== undefined && since !== HEAT_CUTOFF) {
    out.add('info', 'heat_connection_date', `Vom Wärmeanschluss am ${since} bleibt in der Datei nur, ob er seit ${HEAT_CUTOFF} besteht`, { file: 'BI', field: 'co2configuration.districtheatingconnection' });
  }
}

/** OSR-Stand je Wohnung: Nachrichten für Abrechnung und Monatsinfo kommen getrennt. */
function rolesByUnit(ops: BvedOperations, out: Findings): Map<string, SendOnSiteRoles> {
  const units = new Map<string, SendOnSiteRoles>();
  for (const { residentialUnit, body } of ops.onSiteRoles) {
    const at = { file: 'OSR', field: residentialUnit };
    if (unitNo(body.residentialunitMscnumber) !== unitNo(residentialUnit)) {
      out.add('error', 'unit_mismatch', `Nachricht für Wohnung ${residentialUnit} nennt im Inhalt ${body.residentialunitMscnumber}: nicht übernommen`, at);
      continue;
    }
    if ((body.consumptioninformationcontracts ?? []).length > 0) out.add('info', 'consumption_info_lost', `Wohnung ${residentialUnit}: Empfänger der Monatsinfo kennt die Datei nicht`, at);
    if (body.terminateallbillingcontracts || body.terminateallconsumptioninformationcontracts) {
      out.add('warning', 'termination_lost', `Wohnung ${residentialUnit}: Beenden aller Verträge kennt die Datei nicht`, at);
    }
    if ((body.billingcontracts ?? []).length === 0) continue;
    if (units.has(unitNo(residentialUnit))) out.add('warning', 'roles_duplicate', `Wohnung ${residentialUnit}: zwei vollständige Stände; es gilt der letzte`, at);
    units.set(unitNo(residentialUnit), body);
  }
  return units;
}

function writeUsers(ops: BvedOperations, period: { start: string; end: string }, out: Findings): Fields[] {
  const roles = rolesByUnit(ops, out);
  const recipients = new Set(ops.billingInput?.body.billingrecipients ?? []);
  const M: Fields[] = [];
  const seen = new Set<string>();
  for (const [i, u] of ops.setup.residentialunits.entries()) {
    const at = { file: 'BUD', field: `residentialunits[${i}]` };
    const no = u.residentialunitMscnumber ?? [...roles].find(([, r]) => u.residentialunitPmnumber && r.residentialunitPmnumber === u.residentialunitPmnumber)?.[0];
    const name = no ?? u.residentialunitPmnumber ?? `${i + 1}`;
    if (no && roles.has(unitNo(no))) seen.add(unitNo(no));
    else out.add('warning', 'unit_without_roles', `Wohnung ${name} ohne Nutzer: Die Datei kennt Wohnungen nur über ihre Nutzer`, at);
    if (u.positiontext) out.add('info', 'position_lost', `Wohnung ${name}: Lage „${u.positiontext}“ hat in der Datei kein Feld`, { ...at, field: `${at.field}.positiontext` });
    const handled = ['residentialunitMscnumber', 'residentialunitPmnumber', 'address', 'positiontext', 'currentbillingrecipient'];
    reportLost(u, [...handled, ...Object.values(SPACE_FIELDS)], `Wohnung ${name}`, at, out);
  }
  for (const [unit, body] of roles) {
    const setup = ops.setup.residentialunits.find((u) => unitNo(u.residentialunitMscnumber) === unit || (u.residentialunitPmnumber !== undefined && u.residentialunitPmnumber === body.residentialunitPmnumber));
    if (!seen.has(unit) && ops.setup.residentialunits.length > 0) out.add('warning', 'unit_unknown', `Wohnung ${unit} steht nicht im Setup`, { file: 'OSR', field: unit });
    M.push(...writeUnit(ops.billingUnit, unit, body, setup, recipients, period, ops.billingInput !== null, out));
  }
  for (const r of recipients) {
    out.add('error', 'recipient_unknown', `Angaben zu Nutzer ${r.partnerPmnumber} in Wohnung ${r.residentialunitMscnumber} ab ${r.validfrom} ohne passenden Vertrag: nicht übernommen`, { file: 'BI', field: 'billingrecipients' });
  }
  return M;
}

function writeUnit(
  billingUnit: string,
  unit: string,
  body: SendOnSiteRoles,
  setup: SetupResidentialUnit | undefined,
  recipients: Set<BillingRecipientInput>,
  period: { start: string; end: string },
  hasInput: boolean,
  out: Findings,
): Fields[] {
  const at = { file: 'OSR', field: unit };
  const M: Fields[] = [];
  const contracts = [...(body.billingcontracts ?? [])].sort((a, b) => (a.validfrom < b.validfrom ? -1 : a.validfrom > b.validfrom ? 1 : 0));
  const partner = (no: string): OnSitePartner => {
    const p = body.partners.find((x) => x.partnerPmnumber === no);
    if (!p) out.add('error', 'partner_missing', `Wohnung ${unit}: Partner ${no} steht im Vertrag, aber nicht in der Partnerliste`, at);
    return p ?? { partnerPmnumber: no, name: no, commercial: 'UNKNOWN' };
  };
  let outside = 0;
  let next = period.start;
  for (const c of contracts) {
    const start = maxOf(c.validfrom, period.start);
    const end = minOf(c.validto ?? period.end, period.end);
    if (start > end) {
      outside++;
      continue;
    }
    if (start > next) out.add('warning', 'occupancy_gap', `Wohnung ${unit}: kein Nutzer vom ${next} bis ${addDays(start, -1)}`, at);
    if (start < next) out.add('warning', 'occupancy_overlap', `Wohnung ${unit}: Der Nutzer ab ${c.validfrom} überschneidet sich mit dem vorigen`, at);
    next = maxOf(next, addDays(end, 1));
    const main = c.billingrecipient.partnerPmnumber;
    if (main === derivedNumber(unit, 'L')) continue; // ergänzter Leerstand (fillGaps)

    const own = [...recipients].filter(
      (r) => unitNo(r.residentialunitMscnumber) === unit && r.partnerPmnumber === main && r.validfrom <= end && (r.validto ?? period.end) >= start,
    );
    own.forEach((r) => recipients.delete(r));
    const f: Fields = { providerRef: `${billingUnit}${unit}`, vacancyFlag: c.vacancy ? 1 : 0, clientRef: main };
    if (isDerived(main, unit) && body.residentialunitPmnumber) f['clientRef'] = body.residentialunitPmnumber;
    writeRecipients(f, c, partner, setup?.address, unit, out);
    reportLost(c, ['validfrom', 'validto', 'vacancy', 'billingrecipient', 'additionalbillingrecipient', 'sender'], `Nutzer ${main}`, at, out);

    if (own.length === 0 && hasInput) out.add('info', 'recipient_without_input', `Nutzer ${main} in Wohnung ${unit}: keine Angaben im Auftrag`, at);
    const slices: (BillingRecipientInput | undefined)[] = own.length > 0 ? own.sort((a, b) => (a.validfrom < b.validfrom ? -1 : 1)) : [undefined];
    for (const r of slices) {
      const from = r && slices.length > 1 ? maxOf(r.validfrom, start) : start;
      const to = r && slices.length > 1 ? minOf(r.validto ?? end, end) : end;
      if (r && slices.length === 1 && (maxOf(r.validfrom, period.start) !== start || minOf(r.validto ?? end, period.end) !== end)) {
        out.add('warning', 'recipient_period', `Nutzer ${main} in Wohnung ${unit}: Zeitraum im Auftrag (${r.validfrom} bis ${r.validto ?? '–'}) weicht vom Vertrag ab; es gilt der Vertrag`, { file: 'BI', field: 'billingrecipients' });
      }
      M.push({ ...f, occupancyPeriod: `${from}/${to}`, ...writeRecipientInput(r, setup, out) });
    }
  }
  if (next <= period.end) out.add('warning', 'occupancy_gap', `Wohnung ${unit}: kein Nutzer vom ${next} bis ${period.end}`, at);
  if (outside > 0) out.add('info', 'contracts_outside_period', `Wohnung ${unit}: ${outside} Verträge außerhalb des Abrechnungszeitraums stehen nicht in der Datei`, at);
  for (const p of body.partners) {
    if (p.email) out.add('info', 'email_lost', `Partner ${p.partnerPmnumber}: E-Mail-Adresse hat in der Datei kein Feld`, at);
    // Gewerblich folgt in der Datei nur aus dem Kennzeichen MwSt des Nutzers (1 oder 2)
    const shown = M.some((f) => f['clientRef'] === p.partnerPmnumber && (f['vatFlag'] === 1 || f['vatFlag'] === 2));
    if (p.commercial !== 'UNKNOWN' && !(shown && p.commercial === 'COMMERCIAL')) {
      out.add('info', 'commercial_lost', `Partner ${p.partnerPmnumber}: ${p.commercial === 'COMMERCIAL' ? 'gewerblich' : 'nicht gewerblich'} hat in der Datei kein Feld`, at);
    }
    const sender = contracts.some((c) => c.sender?.partnerPmnumber === p.partnerPmnumber);
    reportLost({ phonenumbers: p.phonenumbers, bankaccount: p.bankaccount, ...(sender ? {} : { taxnumber: p.taxnumber && 'angegeben' }) }, [], `Partner ${p.partnerPmnumber}`, at, out);
  }
  return M;
}

function writeRecipients(f: Fields, c: BillingContract, partner: (no: string) => OnSitePartner, unitAddress: InputAddress | undefined, unit: string, out: Findings): void {
  const at = { file: 'OSR', field: unit };
  const main = partner(c.billingrecipient.partnerPmnumber);
  const role: Role = c.billingrecipient.owner ? 'owner' : 'user';
  const extra = c.additionalbillingrecipient;
  const second = extra ? partner(extra.partnerPmnumber) : undefined;
  // Zwei Nutzer oder zwei Eigentümer: Der zweite wird eine Namenszeile des ersten
  const joined = second && extra!.owner === c.billingrecipient.owner && second !== main;
  const over = writePerson(f, role, main, main.alternativeaddress ?? unitAddress, joined ? [second.firstname ? `${second.firstname} ${second.name}`.slice(0, 35) : second.name] : []);
  if (second && !joined) over.push(...writePerson(f, role === 'owner' ? 'user' : 'owner', second, second.alternativeaddress));
  if (joined) out.add('info', 'additional_joined', `Wohnung ${unit}: Der zusätzliche Empfänger ${extra!.partnerPmnumber} steht in der Datei als weitere Namenszeile`, at);
  f['addressFlag'] = role === 'user' ? 1 : second && !joined ? 3 : 2;
  if (c.sender) {
    const s = partner(c.sender.partnerPmnumber);
    over.push(...writePerson(f, 'supplier', s, s.alternativeaddress));
    if (s.taxnumber) {
      f['supplierTaxId'] = s.taxnumber;
      f['supplierTaxIdFlag'] = taxIdFlag(s.taxnumber);
    }
  }
  if (over.length > 0) out.add('warning', 'name_lines', `Wohnung ${unit}: mehr als vier Namenszeilen; es fehlt „${over.join(', ')}“`, at);
}

function writeRecipientInput(r: BillingRecipientInput | undefined, setup: SetupResidentialUnit | undefined, out: Findings): Fields {
  const at: SourceRef = { file: 'BI', field: `billingrecipients ${r?.residentialunitMscnumber ?? ''}/${r?.partnerPmnumber ?? ''}` };
  const who = `Nutzer ${r?.partnerPmnumber ?? ''}`;
  const f: Fields = {
    vatFlag: r?.vatdisplay ? VAT_DISPLAY.indexOf(r.vatdisplay) : 0,
    riskFlag: r?.riskallocation ? 1 : 0,
    changeFeeFlag: r?.allocatebillingrecipientchangefee ? 1 : 0,
  };
  let list = r?.allocations ?? [];
  if (list.some((a) => a.validfrom || a.validto)) {
    out.add('warning', 'shares_changed', `${who}: Verteilwerte, die sich im Zeitraum ändern, kennt die Datei nicht; es gilt der letzte Wert je Schlüssel`, at);
    const last = new Map<string, RecipientAllocation>();
    for (const a of [...list].sort((x, y) => ((x.validfrom ?? '') < (y.validfrom ?? '') ? -1 : 1))) last.set(`${a.key}|${a.key === V_SHARE ? (a.description ?? '') : ''}`, a);
    list = [...last.values()];
  }
  if (list.length === 0 && setup) {
    // ohne Verteilwerte im Auftrag gilt die Fläche aus dem Setup
    list = Object.entries(SPACE_FIELDS).flatMap(([unit, field]) => (setup[field] === undefined ? [] : [{ key: apiAllocation(unit)!, value: setup[field]! }]));
  }
  const { shares, unknown } = fromAllocations(list);
  const put = (key: string, s: { value: number; unit?: string } | undefined) => {
    if (!s) return;
    f[key] = round(s.value, 2);
    if (s.unit) f[`${key}Unit`] = s.unit;
  };
  put('heatingShares', shares.heating);
  put('hotWaterShares', shares.hotWater);
  if (shares.coldWater !== undefined) f['coldWaterShares'] = round(shares.coldWater, 2);
  shares.other.slice(0, 3).forEach((o, i) => {
    f[`allocation${i + 1}Key`] = o.key;
    f[`allocation${i + 1}Shares`] = round(o.value, 2);
  });
  const lost = [...shares.other.slice(3).map((o) => `${unitLabel(o.key)} = ${o.value}`), ...unknown.map((a) => `${a.key} = ${a.value}`)];
  if (lost.length > 0) out.add('warning', 'shares_changed', `${who}: Diese Verteilwerte haben in der Datei keinen Platz: ${lost.join(', ')}`, at);
  if (!r) return f;

  const payments = r.budgetpayments ?? [];
  const types = new Set(payments.map((p) => p.type));
  for (const p of payments) {
    const prefix = p.type === 'HOT_WATER' ? 'hotWater' : p.type === 'ANCILLARY' ? 'coldWater' : 'heating';
    const { gross, net } = grossNet(p.amounts, at, out);
    for (const [key, v] of [[`${prefix}PrepayGross`, gross] as const, [`${prefix}PrepayNet`, net] as const]) {
      if (v !== null) f[key] = round(((f[key] as number | undefined) ?? 0) + v, 2);
    }
    if (prefix === 'heating' && p.type !== heatingPaymentType(types.has('HOT_WATER'), types.has('ANCILLARY'))) {
      out.add('info', 'prepayment_type', `${who}: Vorauszahlung ${p.type} steht in der Datei im Feld der Heizung`, at);
    }
  }
  for (const d of r.directinvoices ?? []) {
    out.add('error', 'direct_invoice_lost', `${who}: Direktkosten ${d.cost.key} (${d.amounts.grossamount ?? d.amounts.netamount ?? 0}) kennt die Datei nicht: nicht übernommen`, at);
  }
  if ((r.exceptedcosts ?? []).length > 0) out.add('warning', 'excepted_costs_lost', `${who}: ausgenommene Kosten (${r.exceptedcosts!.map((e) => e.cost.key).join(', ')}) kennt die Datei nicht`, at);
  return f;
}

function writeCosts(bi: BillingInput, period: { start: string; end: string }, out: Findings): { B: Fields[]; K: Fields[] } {
  const B: Fields[] = [];
  const K: Fields[] = [];
  const sources = bi.energysources ?? [];
  const billingPeriod = `${period.start}/${period.end}`;
  // B ist auch ohne Brennstoff nötig: Er trägt Währung und Zeitraum der K-Sätze
  if (sources.length === 0) B.push({ billingPeriod, fuelSeq: 0 });
  sources.forEach((s, i) => {
    const seq = i + 1;
    const at = { file: 'BI', field: `energysources[${i}]` };
    if (seq > 9) {
      out.add('error', 'too_many_fuels', `Die Datei kennt höchstens neun Brennstoffe; ${s.energysourcetype} mit seinen Rechnungen ist nicht übernommen`, at);
      return;
    }
    const invoices = s.energysourceinvoices ?? [];
    const units = [...new Set([...invoices, ...(s.stock ?? [])].map((x) => x.unit.toUpperCase()))];
    if (units.length > 1) out.add('error', 'unit_mixed', `${s.energysourcetype}: Mengen in verschiedenen Einheiten (${units.join(', ')}); die Datei kennt je Brennstoff eine`, at);
    const fuel = fileFuel(s.energysourcetype, units[0]);
    if (!fuel) out.add('warning', 'fuel_key_changed', `${s.energysourcetype} hat in Tabelle B keinen Schlüssel`, at);
    else if (!fuel.exact) out.add('error', 'unit_mixed', `${s.energysourcetype} in ${units[0]} kennt Tabelle B nicht; gesetzt ist ${codeLabel('B', fuel.fuelKey)}`, at);

    const b: Fields = { billingPeriod, fuelSeq: seq };
    if (fuel) b['fuelKey'] = fuel.fuelKey;
    const [from, to] = [s.begin ?? period.start, s.end ?? period.end];
    if (from !== period.start || to !== period.end) {
      b['heatingSupply1'] = `${from}/${to}`;
      out.add('info', 'supply_period', `${s.energysourcetype}: Lieferzeitraum ${from} bis ${to} steht in der Datei als Versorgungszeitraum Heizung`, at);
    }
    const pump = isHeatPump(s.energysourcetype);
    const value = pump ? s.performancefactor : s.caloricvalue;
    if (value !== undefined) b['calorificValue'] = round(value, 4);
    const other = pump ? s.caloricvalue : s.performancefactor;
    // Nutzungsfaktor 1 ist neutral und braucht keinen Hinweis
    if (other !== undefined && other !== 1) out.add('info', 'field_lost', `${s.energysourcetype}: ${pump ? 'Heizwert' : 'Nutzungsfaktor'} ${other} hat in der Datei kein Feld`, at);
    if (s.primaryenergyfactor !== undefined) b['primaryEnergyFactor'] = round(s.primaryenergyfactor, 2);
    reportLost(s, ['begin', 'end', 'energysourcetype', 'caloricvalue', 'performancefactor', 'primaryenergyfactor', 'energysourceinvoices', 'stock'], s.energysourcetype, at, out);
    writeStock(b, s.stock ?? [], at, out);
    B.push(b);

    for (const inv of invoices) {
      const k = writeInvoice(inv, period.end, at, out);
      if (!k) continue;
      // 0 steht für „ohne Menge“ (readCost)
      if (inv.quantity !== 0) k['quantity'] = round(inv.quantity, 3);
      if (inv.co2emission) writeCo2(k, inv.co2emission, at, out);
      K.push({ ...k, fuelSeq: seq });
    }
  });
  (bi.heatingsysteminvoices ?? []).forEach((inv, i) => {
    const k = writeInvoice(inv, period.end, { file: 'BI', field: `heatingsysteminvoices[${i}]` }, out);
    if (k) K.push({ ...k, fuelSeq: heatingFuelSeq(sources.length) });
  });
  (bi.ancillaryinvoices ?? []).forEach((inv, i) => {
    const at = { file: 'BI', field: `ancillaryinvoices[${i}]` };
    const k = writeInvoice(inv, period.end, at, out);
    if (!k) return;
    if (k['costScope'] === 'K' && inv.allocationkey === V_COLD_AND_HOT) k['costScope'] = 'A';
    const standard = defaultAllocation(normalizeApiCostKey(inv.cost.key), k['costScope'] as string);
    if (inv.allocationkey !== standard) out.add('warning', 'allocation_lost', `Kosten ${inv.cost.key}: Verteilschlüssel ${inv.allocationkey} hat in der Datei kein Feld`, at);
    K.push({ ...k, fuelSeq: 0 });
  });
  return { B, K };
}

function writeStock(b: Fields, stock: EnergySourceStock[], at: SourceRef, out: Findings): void {
  for (const [type, prefix] of [['INITIAL', 'startStock'], ['REMAINING', 'endStock']] as const) {
    const list = stock.filter((s) => s.type === type);
    if (list.length === 0) continue;
    if (list.length > 1) out.add('info', 'stock_summed', `${list.length} Bestände ${type} sind in der Datei einer; Mengen und Beträge sind addiert`, at);
    // Restbestand: Der Leitfaden setzt ihn negativ, das Feld selbst erlaubt beides. In
    // der Datei ist er eine Menge, also positiv.
    const plain = (n: number) => (type === 'REMAINING' ? Math.abs(n) : n);
    let [qty, gross, net]: [number, number | null, number | null] = [0, null, null];
    for (const s of list) {
      qty += plain(s.quantity);
      const a = grossNet(s.amounts, at, out);
      if (a.gross !== null) gross = (gross ?? 0) + plain(a.gross);
      if (a.net !== null) net = (net ?? 0) + plain(a.net);
      if (s.co2emission) out.add('warning', 'stock_co2_lost', `Bestand ${type}: CO2-Angaben (${s.co2emission.quantity} kg) hat die Datei nur an Rechnungen`, at);
      if (type === 'INITIAL' && s.quantity < 0) out.add('warning', 'stock_negative', `Anfangsbestand ${s.quantity} ist negativ`, at);
    }
    const date = list[list.length - 1]!.date;
    if (date) b[`${prefix}Date`] = date;
    b[`${prefix}Qty`] = round(qty, 3);
    if (gross !== null) b[`${prefix}Gross`] = round(gross, 2);
    if (net !== null) b[`${prefix}Net`] = round(net, 2);
  }
}

/** Kostenart, Kennzeichen und Text. Ein gröberer Schlüssel behält den der API im Text. */
function writeCostKey(cost: InputCost, text: string | undefined, at: SourceRef, out: Findings): Fields | null {
  const key = normalizeApiCostKey(cost.key);
  // Steht derselbe Text an Kosten und Betrag, ist er frei gewählt und kein Name aus Tabelle K
  const hit = fileCostKeyFor(key, cost.text === text ? undefined : cost.text);
  if (!hit) return null;
  let label = hit.marker ? text : (cost.text ?? text);
  if (!hit.marker && cost.text && text && text !== cost.text) out.add('info', 'text_lost', `Kosten ${key}: Von „${cost.text}“ und „${text}“ bleibt der erste Text`, at);
  const free = hit.costKey === '228' || hit.costKey === '242';
  if (!hit.marker && free && apiCostKey(hit.costKey, hit.scope) !== key) label = `${key}${label ? ` ${label}` : ''}`;
  else if (!hit.marker && apiCostKey(hit.costKey, hit.scope) !== key) {
    out.add('info', 'cost_key_changed', `Kostenschlüssel ${key} wird zur Kostenart ${hit.costKey} (${codeLabel('K', hit.costKey)})`, at);
  }
  if (free && !label) label = codeLabel('K', hit.costKey)!;
  if (label && label.length > 25) {
    out.add('warning', 'text_cut', `Kosten ${key}: Text auf 25 Zeichen gekürzt: „${label}“`, at);
    label = label.slice(0, 25).trim();
  }
  return { costKey: hit.costKey, costScope: hit.scope, ...(label ? { costLabel: label } : {}) };
}

function writeInvoice(inv: HeatingSystemInvoice, periodEnd: string, at: SourceRef, out: Findings): Fields | null {
  const k = writeCostKey(inv.cost, inv.amounts.text, at, out);
  const { gross, net } = grossNet(inv.amounts, at, out);
  if (!k) {
    out.add('error', 'cost_key_unmapped', `Kostenschlüssel ${inv.cost.key} (${gross ?? net ?? 0}) hat in Tabelle K keine Entsprechung: nicht übernommen`, at);
    return null;
  }
  k['invoiceDate'] = inv.invoicedate ?? periodEnd;
  if (!inv.invoicedate) out.add('info', 'invoice_date_assumed', `Kosten ${inv.cost.key} ohne Rechnungsdatum; die Datei verlangt eines, gesetzt ist ${periodEnd}`, at);
  if (gross !== null) k['gross'] = gross;
  if (net !== null) k['net'] = net;
  const group = usageGroup(inv.cost.accountinggroup);
  if (group !== undefined && /^\d{4}$/.test(group)) k['usageGroup'] = group;
  else if (group !== undefined) out.add('warning', 'usage_group_changed', `Kosten ${inv.cost.key}: Abrechnungsgruppe ${inv.cost.accountinggroup} passt nicht in vier Stellen`, at);
  k['taxServiceKey'] = '00';
  if (inv.wagecosts) {
    k['taxServiceKey'] = Object.entries(WAGE_TYPE).find(([, t]) => t === inv.wagecosts!.wagetype)?.[0] ?? '00';
    const wage = grossNet(inv.wagecosts.amounts, at, out);
    // K 14 ist der im Bruttobetrag enthaltene Lohnanteil
    const labor = wage.gross ?? wage.net;
    if (labor !== null) k['laborAmount'] = labor;
    if (wage.gross === null && wage.net !== null) out.add('warning', 'labor_net', `Kosten ${inv.cost.key}: Lohnanteil nur netto angegeben (${wage.net})`, at);
  }
  return k;
}

function writeCo2(k: Fields, c: Co2Emission, at: SourceRef, out: Findings): void {
  k['co2Kg'] = round(c.quantity, 3);
  const { gross, net } = grossNet(c.cost, at, out);
  if (gross !== null) k['co2CostGross'] = gross;
  if (net !== null) k['co2CostNet'] = net;
  const mix = c.energymix ?? [];
  // 0 bei allen heißt „nicht angegeben“ (readMix)
  const factors = mix.some((m) => m.emissionfactor !== 0);
  // Emissionsart 02: Faktoren mit sechs Nachkommastellen
  if (c.factor !== undefined || factors) k['emissionKind'] = '02';
  if (c.factor !== undefined) k['co2Factor'] = round(c.factor, 6);
  mix.slice(0, 6).forEach((m, i) => {
    const carrier = fileMixCarrier(m.energysourcetype);
    k[`mix${i + 1}Carrier`] = carrier;
    // Ein einzelner Energieträger steht ohne Anteil (100 passt nicht ins Feld)
    if (m.share < 100) k[`mix${i + 1}Pct`] = round(m.share, 1);
    if (factors) k[`mix${i + 1}Factor`] = round(m.emissionfactor, 6);
    if (apiMixCarrier(carrier) !== m.energysourcetype) {
      out.add('info', 'energy_mix_changed', `Energiemix: ${m.energysourcetype} heißt in Tabelle M „${codeLabel('M', carrier)}“`, at);
    }
  });
}

// --- Operationen → Bundle ----------------------------------------------------------------------

/**
 * Operationen → Zwischenformat der Stammdaten, über dieselben Sätze wie der Dateiweg
 * (`bundleFromBved`). Was nur die API kennt, kommt dazu: Kennung und Lage der Wohnung,
 * Wohnungen ohne Nutzer, E-Mail-Adresse des Nutzers.
 */
export function bundleFromOperations(ops: BvedOperations, ctx: OperationsContext): MasterDataBundle {
  const { data, findings } = exportFromOperations(ops, ctx);
  const recs = exportRecords(data);
  const numbered = (list: BvedRecord[]) => list.map((r, i) => ({ ...r, line: i + 1 }));
  const bundle = bundleFromBved([
    { name: 'DTM', kind: 'DTM', records: numbered([...recs.L, ...recs.M]), findings: [] },
    { name: 'DTK', kind: 'DTK', records: numbered([...recs.B, ...recs.K]), findings: [] },
  ]);
  bundle.source.files = [];
  const carried = new Set(['bved_api_position_lost', 'bved_api_email_lost', 'bved_api_unit_without_roles']);
  bundle.findings.unshift(...findings.filter((f) => !carried.has(f.code)));

  const taken = new Set<string>();
  const unique = (ref: string, no: string | undefined): string => {
    const r = taken.has(ref) ? `${ops.billingUnit}${unitNo(no)}` : ref;
    taken.add(r);
    return r;
  };
  const roles = new Map(ops.onSiteRoles.filter((r) => (r.body.billingcontracts ?? []).length > 0).map((r) => [unitNo(r.residentialUnit), r.body]));
  const inSetup = (no: string) => ops.setup.residentialunits.find((u) => unitNo(u.residentialunitMscnumber) === no);
  // `bundleFromBved` legt die Nutzer je Wohnung in einem Stück ab, in der Reihenfolge der Wohnungen
  const queue = [...bundle.occupancies];
  for (const u of bundle.units) {
    const no = unitNo(String(u.bvedUnitNo ?? ''));
    const body = roles.get(no);
    const before = u.externalRef;
    const own: typeof queue = [];
    while (queue[0]?.unitRef === before && sameUnit(queue[0].source, u.source, recs.M, recs.L.length)) own.push(queue.shift()!);
    u.externalRef = unique(body?.residentialunitPmnumber ?? inSetup(no)?.residentialunitPmnumber ?? before, no);
    const position = inSetup(no)?.positiontext;
    if (position) u.label = position;
    for (const o of own) {
      o.unitRef = u.externalRef;
      const email = o.kind === 'tenant' ? body?.partners.find((p) => p.partnerPmnumber === o.externalRef)?.email : undefined;
      if (email) o.email = email;
    }
  }
  for (const s of ops.setup.residentialunits) {
    if (s.residentialunitMscnumber !== undefined && bundle.units.some((u) => u.bvedUnitNo === Number(s.residentialunitMscnumber))) continue;
    if (s.residentialunitMscnumber === undefined && bundle.units.some((u) => u.externalRef === s.residentialunitPmnumber)) continue;
    const { shares } = fromAllocations(Object.entries(SPACE_FIELDS).flatMap(([unit, field]) => (s[field] === undefined ? [] : [{ key: apiAllocation(unit)!, value: s[field]! }])));
    const ref = s.residentialunitPmnumber ?? `${ops.billingUnit}${unitNo(s.residentialunitMscnumber)}`;
    bundle.units.push({
      externalRef: unique(ref, s.residentialunitMscnumber),
      ...(s.positiontext ? { label: s.positiontext } : {}),
      ...(s.residentialunitMscnumber ? { bvedUnitNo: Number(s.residentialunitMscnumber) } : {}),
      ...(shares.heating?.unit && AREA_UNITS.includes(shares.heating.unit) ? { areaSqm: shares.heating.value } : {}),
      shares: shares.heating ? [{ category: 'heating', unitKey: shares.heating.unit ?? '', value: shares.heating.value }] : [],
    });
  }
  return bundle;
}

/** Gehören zwei Fundstellen (Zeilen in DTM) zu derselben Wohnung? */
function sameUnit(a: SourceRef | undefined, b: SourceRef | undefined, ms: BvedRecord[], offset: number): boolean {
  const ref = (s: SourceRef | undefined) => ms[(s?.row ?? 0) - 1 - offset]?.fields['providerRef'];
  return ref(a) === ref(b);
}
