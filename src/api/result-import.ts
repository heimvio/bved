// billing-result-API → Hausverwaltung: das Abrechnungsergebnis eines
// Messdienstes als dieselbe Payload, die der Dateiweg aus DTA/DTD/DTE835/DTE898
// baut. Gelesen werden auch Antworten fremder Messdienste: fehlende Felder sind
// kein Abbruch, sondern null oder ein Finding.
//
// Ohne Platz in der Payload und deshalb nicht übertragen: billingdate,
// billingperiod.updated, billingunitPmnumber, residentialunitPmnumber sowie
// Beginn, Kalender- und Gradtage des Nutzungszeitraums. Wer sie braucht, liest
// sie aus der Antwort selbst.

import type { FileKind, Finding, Severity } from '../types.js';
import { fileCostKey } from './cost-keys.js';
import {
  cents,
  CONSUMPTION_UNIT_BY_KEY,
  containedBlocks,
  COST_KEY_BY_BLOCK,
  WAGE_TYPE_BY_KEY,
  wageUserShare,
} from './result.js';
import { BR_API_VERSION } from './types-result.js';
import type {
  BillingDocument,
  BillingResultResponse,
  ConsumptionService,
  CostBlock,
  IndividualBillingResult,
  ResultAmount,
  ResultConsumption,
  ResultCostPosition,
} from './types-result.js';

// --- Payload der Übernahme (gemeinsam mit dem Dateiweg) -------------------------

/** Herkunft einer Zeile: Datei und Satz bzw. Antwort und Nummer des Einzelergebnisses (ab 1). */
export interface ImportSource {
  file: string;
  line: number;
}

/** Eine gelieferte Datei. */
export interface ImportFile {
  name: string;
  sha256: string;
  kind: FileKind | 'PDF';
  standard_version: string | null;
  encoding: string | null;
  records: number;
  document_id: string | null;
}

/** Ordnungsbegriff des Messdienstes ↔ der Verwaltung (A-Satz). */
export interface ImportUnitRef {
  /** 13 Stellen: 9 Liegenschaft + 4 Wohnung des Messdienstes. */
  provider_ref: string;
  property_no: string;
  /** NaN (in JSON null), wenn die Wohnungsnummer nicht numerisch ist. */
  unit_no: number;
  client_ref: string;
  customer_no: string | null;
  provider_key: string | null;
  source: ImportSource;
}

/** Ergebnis je Nutzer und Kostenart (D-Satz). */
export interface ImportLine {
  provider_ref: string;
  property_no: string;
  unit_no: number;
  client_ref: string;
  /** Letzter Tag des Nutzungszeitraums (ISO). */
  period_end: string | null;
  /** Tabelle K. */
  cost_key: string | null;
  gross: number | null;
  net: number | null;
  prepayment_gross: number | null;
  prepayment_net: number | null;
  /** Neue MONATLICHE Vorauszahlung. */
  new_prepayment_gross: number | null;
  new_prepayment_net: number | null;
  /** Umlageausfallwagnis, in `gross` enthalten. */
  risk_gross: number | null;
  balance_gross: number | null;
  balance_net: number | null;
  consumption: number | null;
  /** Tabelle E. */
  consumption_unit_key: string | null;
  /** Tabelle S. */
  estimate_flag: string | null;
  co2_allocated_gross: number | null;
  co2_allocated_net: number | null;
  co2_unallocated_gross: number | null;
  co2_unallocated_net: number | null;
  co2_tenant_gross: number | null;
  co2_tenant_net: number | null;
  name_info: string | null;
  currency: string | null;
  /** Satzversion ('03.10') bzw. 'BR <Version der API>'. */
  version: string;
  source: ImportSource;
}

/** § 35a-Anteil je Nutzer (E835-Satz). */
export interface ImportS35a {
  provider_ref: string;
  /** 18 Stellen: 9 Liegenschaft, 4 Nutzergruppe, 4 Nutzer, 1 Nutzer-Folge. */
  provider_ref_ext: string;
  property_no: string;
  unit_no: number;
  user_seq: number | null;
  client_ref: string;
  billing_seq: string | null;
  period_end: string | null;
  cost_key: string | null;
  cost_label: string | null;
  /** Tabelle L. */
  tax_service_key: string | null;
  invoice_gross: number | null;
  user_share: number | null;
  user_pct: number | null;
  labor_amount: number | null;
  user_labor_share: number | null;
  source: ImportSource;
}

/** Einzelabrechnung als Datei (E898-Satz). */
export interface ImportDocument {
  provider_ref: string;
  provider_ref_ext: string;
  property_no: string;
  unit_no: number;
  user_seq: number | null;
  client_ref: string;
  billing_seq: string | null;
  period_end: string | null;
  doc_kind: string | null;
  /** 0 = mehrseitige Datei. */
  page: number | null;
  image_path: string;
  document_id: string | null;
  source: ImportSource;
}

export interface ExternalBillingImportPayload {
  version: 1;
  standard_version: string | null;
  customer_no: string | null;
  provider_key: string | null;
  period_start: string | null;
  period_end: string | null;
  files: ImportFile[];
  unit_refs: ImportUnitRef[];
  lines: ImportLine[];
  s35a: ImportS35a[];
  documents: ImportDocument[];
  /** Ein Fehler darunter heißt: so nicht anwenden. */
  findings: Finding[];
}

// --- Dokumente ------------------------------------------------------------------

/** Was über die documents-API zu laden ist und wie die Payload es nennt. */
export interface ResultDocumentRef {
  /** Id für den Abruf. */
  id: string;
  doctype: string | null;
  /** Eindeutiger Dateiname, gleich `image_path` der Payload. */
  image_path: string;
  /** Nummer des Einzelergebnisses ab 1; null = Dokument der ganzen Liegenschaft. */
  individual: number | null;
}

/**
 * Alle Dokumente des Ergebnisses. Nennt der Messdienst verschiedene Dokumente
 * gleich („abrechnung.pdf“ für jeden Nutzer), bekommt der Name die Id
 * vorangestellt — sonst landete die Abrechnung des einen beim anderen.
 */
export function resultDocuments(result: BillingResultResponse): ResultDocumentRef[] {
  const all: { doc: BillingDocument; individual: number | null }[] = [
    ...(result.individualbillingresults ?? []).flatMap((r, i) =>
      (r.billingdocuments ?? []).map((doc) => ({ doc, individual: i + 1 })),
    ),
    ...(result.totalbillingresult?.billingdocuments ?? []).map((doc) => ({ doc, individual: null })),
  ].filter((x) => x.doc?.id);
  const safe = (s: string) => s.replace(/[\\/]/g, '_');
  const base = (d: BillingDocument) => (d.filename ?? '').split(/[\\/]/).pop()!.trim();

  const idsByName = new Map<string, Set<string>>();
  for (const { doc } of all) {
    const key = base(doc).toLowerCase();
    idsByName.set(key, (idsByName.get(key) ?? new Set()).add(doc.id));
  }
  const pathById = new Map<string, string>();
  const used = new Set<string>();
  return all.map(({ doc, individual }) => {
    let path = pathById.get(doc.id);
    if (!path) {
      const name = base(doc);
      const wanted = !name ? safe(doc.id) : idsByName.get(name.toLowerCase())!.size > 1 ? `${safe(doc.id)}_${name}` : name;
      path = wanted;
      for (let n = 2; used.has(path.toLowerCase()); n++) path = `${n}_${wanted}`;
      used.add(path.toLowerCase());
      pathById.set(doc.id, path);
    }
    return { id: doc.id, doctype: doc.doctype ?? null, image_path: path, individual };
  });
}

// --- Übernahme --------------------------------------------------------------------

export interface ImportFromResultOptions {
  /** Kundennummer der Verwaltung beim Messdienst; BR nennt sie nicht. */
  customerNo?: string | null;
  /** Tabelle U; BR nennt das Abrechnungsunternehmen nicht. */
  providerKey?: string | null;
  /** Version aus dem Antwortkopf X-API-VERSION, Vorgabe BR_API_VERSION. */
  apiVersion?: string | null;
  /** Name der Antwort in `source.file`, Vorgabe 'billingresult'. */
  sourceName?: string;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s === '' ? null : s;
};

/** Brutto und Netto; das fehlende folgt aus dem Steuerbetrag, wenn er da ist. */
function money(a: ResultAmount | undefined): { gross: number | null; net: number | null } {
  const gross = num(a?.grossamount);
  const net = num(a?.netamount);
  const vat = num(a?.vatamount);
  return {
    gross: gross ?? (net !== null && vat !== null ? cents(net + vat) : null),
    net: net ?? (gross !== null && vat !== null ? cents(gross - vat) : null),
  };
}

const plus = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : cents(a + b));
/** Teilsummen vermeiden: fehlt ein Wert, fehlt die Summe. */
const plusStrict = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : cents(a + b));

const UNIT_KEY = new Map<string, string>(Object.entries(CONSUMPTION_UNIT_BY_KEY).map(([k, u]) => [u, k]));
const TAX_KEY = new Map<string, string>(Object.entries(WAGE_TYPE_BY_KEY).map(([k, w]) => [w, k]));
/** Ableseart → Tabelle S; „andere Schätzung“ ist nur noch „Schätzung“. */
const FLAG_BY_READING: Readonly<Record<string, string | null>> = {
  READING: null,
  READING_MAIN: '11',
  READING_INTERMEDIATE: '12',
  ESTIMATION: '1',
  ESTIMATION_LASTYEAR: '2',
  ESTIMATION_ETC: '1',
};
/** Zeilen, die den Verbrauch einer Art tragen können, die passendste zuerst. */
const BLOCKS_BY_SERVICE: Readonly<Record<ConsumptionService, CostBlock[]>> = {
  HEATING: ['HEATING'],
  HOT_WATER: ['HOT_WATER'],
  COLD_WATER: ['COLD_WATER', 'COLD_WASTE_WATER'],
  WASTE_WATER: ['WASTE_WATER'],
};
/** Zeile, die CO2 trägt: BR nennt es je Empfänger, die Payload je Zeile. */
const CO2_BLOCKS: CostBlock[] = ['HEATING', 'HOT_WATER', 'HEATING_HOT_WATER', 'OVERALL'];

type Add = (severity: Severity, code: string, message: string) => void;
type LineValues = Omit<
  ImportLine,
  'provider_ref' | 'property_no' | 'unit_no' | 'client_ref' | 'period_end' | 'name_info' | 'currency' | 'version' | 'source'
>;

/**
 * Übersetzt ein Abrechnungsergebnis in die Payload der Übernahme. Die Summe der
 * Zeilen je Nutzer ist die Summe der Kosten: Blöcke, die andere enthalten,
 * stehen nur mit dem Rest darin, den ihre Teile nicht erklären.
 */
export function importFromResult(
  result: BillingResultResponse,
  opts: ImportFromResultOptions = {},
): ExternalBillingImportPayload {
  const file = opts.sourceName ?? 'billingresult';
  const version = `BR ${opts.apiVersion ?? BR_API_VERSION}`;
  const customer_no = opts.customerNo ?? null;
  const provider_key = opts.providerKey ?? null;
  const findings: Finding[] = [];
  const unit_refs: ImportUnitRef[] = [];
  const lines: ImportLine[] = [];
  const s35a: ImportS35a[] = [];
  const documents: ImportDocument[] = [];

  const property_no = (str(result.billingunitMscnumber) ?? '').padStart(9, '0');
  const results = result.individualbillingresults ?? [];
  if (results.length === 0) {
    findings.push({ severity: 'warning', code: 'bved_api_result_empty', message: 'Das Ergebnis enthält keinen Nutzer', source: { file } });
  }
  const docs = resultDocuments(result);
  const seqs = userSequence(results);
  const seenRefs = new Set<string>();
  const seenPeriods = new Map<string, number>();

  results.forEach((r, i) => {
    const row = i + 1;
    const source: ImportSource = { file, line: row };
    const unit = str(r.residentialunitMscnumber);
    const client_ref = str(r.billingrecipient?.partnerPmnumber) ?? '';
    const period_end = str(r.usageperiod?.to);
    const where = `Wohnung ${unit ?? '?'}, „${client_ref}“`;
    const add: Add = (severity, code, message) =>
      findings.push({ severity, code, message: `${where}: ${message}`, source: { file, row } });
    if (!unit) {
      add('error', 'bved_api_unit_missing', 'Einzelergebnis ohne Wohnungsnummer des Messdienstes, nicht übernommen');
      return;
    }
    const unitNo = unit.padStart(4, '0');
    const provider_ref = property_no + unitNo;
    const unit_no = /^\d+$/.test(unitNo) ? Number(unitNo) : NaN;
    if (!client_ref) add('warning', 'bved_api_recipient_ref_missing', 'Empfänger ohne Ordnungsbegriff der Verwaltung');
    if (!period_end) add('error', 'bved_api_usage_period_missing', 'Nutzungszeitraum ohne Ende');

    const periodKey = `${provider_ref}|${period_end}`;
    const other = seenPeriods.get(periodKey);
    if (other !== undefined) {
      add(
        'warning',
        'bved_api_recipients_same_period',
        `mehrere Empfänger mit demselben Nutzungsende (auch Einzelergebnis ${other}); wer nur nach Wohnung und Ende zuordnet, zählt sie zusammen`,
      );
    } else seenPeriods.set(periodKey, row);
    if (r.additionalbillingrecipient) {
      add('info', 'bved_api_additional_recipient_ignored', 'zusätzlicher Empfänger hat keinen Platz in der Übernahme');
    }

    const refKey = `${provider_ref}|${client_ref}`;
    if (!seenRefs.has(refKey)) {
      seenRefs.add(refKey);
      unit_refs.push({ provider_ref, property_no, unit_no, client_ref, customer_no, provider_key, source });
    }

    const base = { provider_ref, property_no, unit_no, client_ref };
    const name_info = [str(r.billingrecipient?.firstname), str(r.billingrecipient?.name)].filter(Boolean).join(' ') || null;
    for (const values of costLines(r, add)) {
      lines.push({ ...base, period_end, ...values, name_info, currency: null, version, source });
    }

    const user_seq = seqs[i]!;
    const ext = {
      ...base,
      provider_ref_ext: `${property_no}0000${unitNo}${user_seq ?? 0}`,
      user_seq,
      billing_seq: null,
      period_end,
    };
    for (const w of r.wagecosts ?? []) s35a.push({ ...ext, ...wage(w, add), source });
    for (const d of docs) {
      if (d.individual !== row) continue;
      documents.push({
        ...ext,
        doc_kind: d.doctype === 'HKA-E' ? 'HKA' : d.doctype === 'OTHER' ? null : d.doctype,
        page: 0,
        image_path: d.image_path,
        document_id: null,
        source,
      });
    }
    if ((r.billingdocuments ?? []).some((d) => !d?.id)) {
      add('warning', 'bved_api_document_id_missing', 'Dokument ohne Id ist nicht abrufbar und entfällt');
    }
  });

  const total = result.totalbillingresult;
  const ignored = [
    total?.consumptions?.length ? 'Verbräuche' : null,
    total?.co2costs ? 'CO2-Kosten' : null,
    total?.billingdocuments?.length ? `${total.billingdocuments.length} Dokument(e)` : null,
  ].filter(Boolean);
  if (ignored.length > 0) {
    findings.push({
      severity: 'info',
      code: 'bved_api_result_total_ignored',
      message: `Gesamtwerte der Liegenschaft haben keinen Platz in der Übernahme: ${ignored.join(', ')}`,
      source: { file },
    });
  }

  return {
    version: 1,
    standard_version: version,
    customer_no,
    provider_key,
    period_start: str(result.billingperiod?.from),
    period_end: str(result.billingperiod?.to),
    files: [],
    unit_refs,
    lines,
    s35a,
    documents,
    findings,
  };
}

/** Nutzer-Folge je Wohnung nach Nutzungsende, wie buildOutbound sie vergibt; ab dem zehnten null. */
function userSequence(results: IndividualBillingResult[]): (number | null)[] {
  const end = (r: IndividualBillingResult) => str(r.usageperiod?.to) ?? '';
  const unit = (r: IndividualBillingResult) => (str(r.residentialunitMscnumber) ?? '').padStart(4, '0');
  const out: (number | null)[] = results.map(() => null);
  const count = new Map<string, number>();
  const order = results.map((_, i) => i).sort((a, b) => end(results[a]!).localeCompare(end(results[b]!)) || a - b);
  for (const i of order) {
    const n = (count.get(unit(results[i]!)) ?? 0) + 1;
    count.set(unit(results[i]!), n);
    out[i] = n <= 9 ? n : null;
  }
  return out;
}

function costLines(r: IndividualBillingResult, add: Add): LineValues[] {
  const blocks = new Map<CostBlock, LineValues>();
  for (const b of r.billingbalances ?? []) {
    const total = money(b.totalcosts?.amounts);
    if (!Object.hasOwn(COST_KEY_BY_BLOCK, b.costblock)) {
      add('error', 'bved_api_cost_block_unknown', `unbekannter Kostenblock ${String(b.costblock)} mit ${total.gross ?? '?'} brutto nicht übernommen`);
      continue;
    }
    const prepay = money(b.budgetpayments?.amounts);
    let balance = money(b.balances?.amounts);
    if (total.gross === null) add('error', 'bved_api_amount_missing', `Block ${b.costblock} ohne Bruttobetrag`);
    if (total.gross !== null && balance.gross !== null) {
      const expected = cents(total.gross - (prepay.gross ?? 0));
      if (Math.abs(expected - balance.gross) > 0.0101) {
        add(
          'warning',
          'bved_api_balance_mismatch',
          `Block ${b.costblock}: Saldo ${balance.gross} ist nicht Kosten minus Vorauszahlungen (${expected})`,
        );
      } else if (!b.budgetpayments) {
        // Pflichtfeld ohne eigene Aussage: ohne Vorauszahlungen ist es eine Kopie der Kosten.
        balance = { gross: null, net: null };
      }
    }
    const line: LineValues = {
      cost_key: COST_KEY_BY_BLOCK[b.costblock],
      gross: total.gross,
      net: total.net,
      prepayment_gross: prepay.gross,
      prepayment_net: prepay.net,
      new_prepayment_gross: null,
      new_prepayment_net: null,
      risk_gross: money(b.riskallocation?.amounts).gross,
      balance_gross: balance.gross,
      balance_net: balance.net,
      consumption: null,
      consumption_unit_key: null,
      estimate_flag: null,
      co2_allocated_gross: null,
      co2_allocated_net: null,
      co2_unallocated_gross: null,
      co2_unallocated_net: null,
      co2_tenant_gross: null,
      co2_tenant_net: null,
    };
    const prev = blocks.get(b.costblock);
    if (prev) {
      add('warning', 'bved_api_cost_block_repeated', `Block ${b.costblock} kommt mehrfach vor, die Beträge sind addiert`);
      line.gross = plus(prev.gross, line.gross);
      line.net = plusStrict(prev.net, line.net);
      line.prepayment_gross = plus(prev.prepayment_gross, line.prepayment_gross);
      line.prepayment_net = plusStrict(prev.prepayment_net, line.prepayment_net);
      line.risk_gross = plus(prev.risk_gross, line.risk_gross);
      line.balance_gross = plusStrict(prev.balance_gross, line.balance_gross);
      line.balance_net = plusStrict(prev.balance_net, line.balance_net);
    }
    blocks.set(b.costblock, line);
  }
  if (blocks.size === 0) add('warning', 'bved_api_costs_missing', 'Einzelergebnis ohne Kosten');

  resolveContained(blocks, add);
  newPrepayments(r, blocks, add);
  consumptions(r.consumptions ?? [], blocks, add);
  co2(r, blocks, add);
  return [...blocks.values()];
}

/** Kürzt Blöcke, die andere vorhandene Blöcke enthalten, auf den Rest; gedeckte entfallen. */
function resolveContained(blocks: Map<CostBlock, LineValues>, add: Add): void {
  const original = new Map([...blocks].map(([b, l]) => [b, { ...l }]));
  for (const [block, line] of original) {
    const parts = containedBlocks(block, original.keys());
    const heat = block === 'OVERALL' || block === 'HEATING_HOT_WATER';
    if (parts.length === 0) {
      if (heat) {
        add('error', 'bved_api_costs_undivided', `nur Gesamtblock ${block} (${line.gross ?? '?'}), keine Aufteilung in Heizung und Warmwasser`);
      } else if (block === 'ANCILLARY' || block === 'COLD_WASTE_WATER') {
        add('warning', 'bved_api_costs_undivided', `Block ${block} (${line.gross ?? '?'}) ist nicht weiter aufgeteilt`);
      }
      continue;
    }
    if (line.prepayment_gross !== null || line.risk_gross !== null) {
      add(
        'info',
        'bved_api_block_details_ignored',
        `Vorauszahlung, Wagnis und Saldo des Blocks ${block} entfallen, es gelten die Werte seiner Teile ${parts.join(', ')}`,
      );
    }
    const of = (k: 'gross' | 'net') =>
      parts.map((p) => original.get(p)![k]).reduce<number | null>((a, b) => plusStrict(a, b), 0);
    const gross = of('gross');
    const net = of('net');
    if (line.gross === null || gross === null) {
      // Fehlender Betrag ist schon als Fehler gemeldet; ohne ihn gibt es keinen Rest.
      blocks.delete(block);
      continue;
    }
    const rest = cents(line.gross - gross);
    if (Math.abs(rest) <= 0.01 * parts.length + 1e-9) {
      if (rest !== 0) add('info', 'bved_api_block_rounding', `Block ${block} weicht um ${rest} von seinen Teilen ab, es gelten die Teile`);
      blocks.delete(block);
      continue;
    }
    if (Math.sign(rest) !== Math.sign(line.gross)) {
      add('error', 'bved_api_block_sum_mismatch', `Block ${block} (${line.gross}) ist kleiner als seine Teile ${parts.join(', ')} (${gross}), er entfällt`);
      blocks.delete(block);
      continue;
    }
    // Fehlt Heizung oder Warmwasser als Teil, steckt im Rest Wärme ohne Kostenart.
    const covers = (b: CostBlock) => original.has(b);
    const heatDivided = covers('HEATING_HOT_WATER') || (covers('HEATING') && covers('HOT_WATER'));
    add(
      heat && (block === 'HEATING_HOT_WATER' || !heatDivided) ? 'error' : 'warning',
      'bved_api_block_remainder',
      `Block ${block} enthält ${rest}, die keiner seiner Teile ${parts.join(', ')} erklärt; nur dieser Rest steht unter Kostenart ${line.cost_key}`,
    );
    Object.assign(blocks.get(block)!, {
      gross: rest,
      net: line.net === null || net === null ? null : cents(line.net - net),
      prepayment_gross: null,
      prepayment_net: null,
      risk_gross: null,
      balance_gross: null,
      balance_net: null,
    });
  }
}

function newPrepayments(r: IndividualBillingResult, blocks: Map<CostBlock, LineValues>, add: Add): void {
  for (const p of r.newbudgetpayments ?? []) {
    const m = money(p.amounts);
    const line = blocks.get(p.costblock);
    const perYear = num(p.period);
    if (!line || !perYear || line.new_prepayment_gross !== null) {
      const why = !line ? 'keine Kostenzeile dazu' : !perYear ? 'ohne Zahlungsrhythmus' : 'mehrere für denselben Block';
      add('info', 'bved_api_new_prepayment_ignored', `neue Vorauszahlung ${p.costblock} ${m.gross ?? '?'} nicht übernommen (${why})`);
      continue;
    }
    const monthly = (v: number | null) => (v === null ? null : cents((v * perYear) / 12));
    line.new_prepayment_gross = monthly(m.gross);
    line.new_prepayment_net = monthly(m.net);
    if (perYear !== 12) {
      add('info', 'bved_api_new_prepayment_converted', `neue Vorauszahlung ${p.costblock} (${perYear} × ${m.gross ?? '?'} im Jahr) auf den Monat umgerechnet`);
    }
  }
}

function consumptions(list: ResultConsumption[], blocks: Map<CostBlock, LineValues>, add: Add): void {
  const byService = new Map<ConsumptionService, ResultConsumption[]>();
  for (const c of list) {
    if (!c.service || !Object.hasOwn(BLOCKS_BY_SERVICE, c.service)) {
      add('warning', 'bved_api_consumption_unassigned', `Verbrauch ${c.amount ?? '?'} ${c.unitofmeasure ?? ''} ohne bekannte Verbrauchsart`);
      continue;
    }
    byService.set(c.service, [...(byService.get(c.service) ?? []), c]);
  }
  for (const [service, all] of byService) {
    const block = BLOCKS_BY_SERVICE[service].find((b) => blocks.has(b));
    if (!block) {
      add('info', 'bved_api_consumption_unassigned', `Verbrauch ${service} nicht übernommen, es gibt keine Kostenzeile dazu`);
      continue;
    }
    // Eine Zeile trägt eine Einheit. Wasser in m³ (daneben ist auch Wärme in kWh
    // möglich), sonst die zuerst genannte.
    const unit = service !== 'HEATING' && all.some((c) => c.unitofmeasure === 'M3') ? 'M3' : all[0]!.unitofmeasure;
    const use = all.filter((c) => c.unitofmeasure === unit);
    if (use.length < all.length) {
      add('info', 'bved_api_consumption_unit_ignored', `Verbrauch ${service} in mehreren Einheiten, übernommen ist nur ${unit ?? 'ohne Einheit'}`);
    }
    const amounts = use.map((c) => num(c.amount)).filter((v) => v !== null);
    const line = blocks.get(block)!;
    if (amounts.length > 0) {
      const key = unit ? UNIT_KEY.get(unit) : undefined;
      if (!key) add('warning', 'bved_api_consumption_unit_unknown', `Verbrauch ${service} ohne bekannte Einheit (${unit ?? 'leer'})`);
      line.consumption = Math.round(amounts.reduce((a, b) => a + b, 0) * 1000) / 1000;
      line.consumption_unit_key = key ?? null;
      if (amounts.length > 1) add('info', 'bved_api_consumption_summed', `Verbrauch ${service} aus ${amounts.length} Angaben addiert`);
    }
    const flags = new Set(use.map((c) => (c.readingtype ? (FLAG_BY_READING[c.readingtype] ?? null) : null)));
    const estimated = [...flags].filter((f) => f === '1' || f === '2');
    if (flags.size === 1) line.estimate_flag = [...flags][0]!;
    // Verschiedene Schätzungen: „Schätzung“; Schätzung neben Ablesung: „Teilschätzung“.
    else if (estimated.length > 0) line.estimate_flag = estimated.length === flags.size ? '1' : '5';
  }
}

function co2(r: IndividualBillingResult, blocks: Map<CostBlock, LineValues>, add: Add): void {
  const c = r.co2costs;
  if (!c) return;
  const allocated = money(c.allocatedcosts?.amounts);
  const unallocated = money(c.unallocatedcosts?.amounts);
  const tenant = money(c.tenantshare?.amounts);
  const block = CO2_BLOCKS.find((b) => blocks.has(b));
  if (!block) {
    add('warning', 'bved_api_co2_unassigned', `CO2-Kosten (${allocated.gross ?? '?'} umgelegt) nicht übernommen, es gibt keine Wärmezeile`);
    return;
  }
  Object.assign(blocks.get(block)!, {
    co2_allocated_gross: allocated.gross,
    co2_allocated_net: allocated.net,
    co2_unallocated_gross: unallocated.gross,
    co2_unallocated_net: unallocated.net,
    co2_tenant_gross: tenant.gross,
    co2_tenant_net: tenant.net,
  });
  if (block === 'HEATING' && blocks.has('HOT_WATER')) {
    add('info', 'bved_api_co2_on_heating', 'CO2-Kosten für Heizung und Warmwasser stehen zusammen an der Heizung');
  }
  if (num(c.tenantpercentage) !== null && tenant.gross === null) {
    add('info', 'bved_api_co2_percentage_ignored', `Mieteranteil ${c.tenantpercentage} % ohne Betrag hat keinen Platz in der Übernahme`);
  }
}

type WageValues = Pick<
  ImportS35a,
  'cost_key' | 'cost_label' | 'tax_service_key' | 'invoice_gross' | 'user_share' | 'user_pct' | 'labor_amount' | 'user_labor_share'
>;

function wage(w: ResultCostPosition, add: Add): WageValues {
  const cost_label = str(w.costtext);
  const invoice_gross = money(w.amounts).gross;
  const labor_amount = num(w.totalwageamount?.amount);
  const user_labor_share = num(w.individualwageamount?.amount);
  const type = w.individualwageamount?.wagetype ?? w.totalwageamount?.wagetype;
  const tax_service_key = (type && TAX_KEY.get(type)) ?? null;
  if (user_labor_share === null || tax_service_key === null) {
    add('warning', 'bved_api_s35a_incomplete', `§ 35a-Position „${cost_label ?? '?'}“ ohne ${user_labor_share === null ? 'Lohnanteil des Nutzers' : 'Leistungsart'}`);
  }
  const derived = wageUserShare(invoice_gross, labor_amount, user_labor_share);
  if (derived) {
    add('info', 'bved_api_s35a_share_derived', `§ 35a-Position „${cost_label ?? '?'}“: Nutzeranteil ${derived.share ?? '?'} (${derived.pct} %) aus den Lohnanteilen errechnet`);
  }
  return {
    cost_key: wageCostKey(str(w.costkey), cost_label, add),
    cost_label,
    tax_service_key,
    invoice_gross,
    user_share: derived?.share ?? null,
    user_pct: derived?.pct ?? null,
    labor_amount,
    user_labor_share,
  };
}

/**
 * API-Schlüssel → Tabelle K. Schlüssel ohne eigene Kostenart werden dort zum
 * freien Text (228 Wärme, 242 Betriebskosten); der Text steht in `costtext`.
 */
function wageCostKey(raw: string | null, label: string | null, add: Add): string | null {
  const key = raw?.replace(/\.$/, '') ?? '';
  // 18.0.1: Kosten des Messdienstes selbst, gibt es nur im Ergebnis.
  const cost = key === '18.0.1' ? '227' : (fileCostKey(key)?.costKey ?? null);
  if (cost === null) {
    add('warning', 'bved_api_cost_key_unknown', `§ 35a-Position „${label ?? '?'}“ mit unbekanntem Kostenschlüssel ${raw ?? 'leer'}`);
  } else if (cost === '242') {
    add('warning', 'bved_api_cost_key_generic', `§ 35a-Position „${label ?? '?'}“: Kostenschlüssel ${key} hat keine eigene Kostenart, übernommen als 242 (freier Text Betriebskosten)`);
  }
  return cost;
}
