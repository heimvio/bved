// Messdienst → billing-result-API: OutboundData (dieselben Daten, aus denen
// buildOutbound DTA/DTD/DTE835/DTE898 schreibt) als Antwort von
// getAvailableBillingresultsForPeriod.
//
// BR ist gröber als der D-Satz: Kosten je Kostenblock statt je Kostenart, CO2
// je Empfänger statt je Zeile, keine Währung. Was dabei zusammenfällt oder
// wegfällt, steht als Finding im Ergebnis.

import { codeLabel } from '../tables.js';
import type { OutboundData, OutboundDocument, OutboundLine, OutboundS35a, OutboundUser } from '../outbound.js';
import type { Finding, Severity } from '../types.js';
import { apiCostKey, fileCostKey } from './cost-keys.js';
import type {
  BillingBalance,
  BillingDocument,
  BillingResultResponse,
  Co2Costs,
  ConsumptionService,
  ConsumptionUnit,
  CostBlock,
  IndividualBillingResult,
  ReadingType,
  ResultAmount,
  ResultAmounts,
  ResultConsumption,
  ResultCostPosition,
  WageType,
} from './types-result.js';

// --- Zuordnungstabellen -------------------------------------------------------

/**
 * Kostenart des Ergebnisses (Tabelle K, D Feld 17) → Kostenblock. Was hier
 * fehlt (z. B. 250–258 Sonderkosten, 239 Oberflächenentwässerung), hat in BR
 * keinen passenden Block und wird als Fehler gemeldet.
 *
 * 232/233 (Kaltwasser für Warmwasser) stehen im D-Satz NEBEN 235 und sind dort
 * nicht enthalten. Der API-Kostenschlüssel dafür (5.1.4/5.1.5) gehört zur
 * Warmwassergruppe, HOT_WATER ist deshalb die Summe aus 235 und 232/233.
 */
export const COST_BLOCK_BY_KEY: Readonly<Record<string, CostBlock>> = {
  '230': 'OVERALL',
  '231': 'HEATING_HOT_WATER',
  '232': 'HOT_WATER',
  '233': 'HOT_WATER',
  '234': 'HEATING',
  '235': 'HOT_WATER',
  '236': 'COLD_WASTE_WATER',
  '237': 'COLD_WATER',
  '238': 'WASTE_WATER',
  '240': 'COLD_WATER',
  '241': 'COLD_WATER',
  '243': 'COLD_WATER',
  '244': 'ANCILLARY',
  '245': 'COLD_WASTE_WATER',
  '246': 'WASTE_WATER',
  '247': 'COLD_WATER',
  '248': 'COLD_WATER',
  '249': 'WASTE_WATER',
};

/** Kostenblock → Kostenart, die der Block als Ganzes bedeutet (Rückrichtung). */
export const COST_KEY_BY_BLOCK: Readonly<Record<CostBlock, string>> = {
  OVERALL: '230',
  HEATING_HOT_WATER: '231',
  HEATING: '234',
  HOT_WATER: '235',
  ANCILLARY: '244',
  COLD_WASTE_WATER: '236',
  COLD_WATER: '240',
  WASTE_WATER: '238',
};

/** In welchem Block ein Block enthalten ist. */
export const COST_BLOCK_PARENT: Readonly<Record<CostBlock, CostBlock | null>> = {
  OVERALL: null,
  HEATING_HOT_WATER: 'OVERALL',
  HEATING: 'HEATING_HOT_WATER',
  HOT_WATER: 'HEATING_HOT_WATER',
  ANCILLARY: 'OVERALL',
  COLD_WASTE_WATER: 'ANCILLARY',
  COLD_WATER: 'COLD_WASTE_WATER',
  WASTE_WATER: 'COLD_WASTE_WATER',
};

/** Die nächsten vorhandenen Blöcke, die in `block` enthalten sind (ohne deren eigene Teile). */
export function containedBlocks(block: CostBlock, present: Iterable<CostBlock>): CostBlock[] {
  const set = new Set(present);
  return [...set].filter((b) => {
    let p = COST_BLOCK_PARENT[b];
    while (p && p !== block && !set.has(p)) p = COST_BLOCK_PARENT[p];
    return p === block;
  });
}

const SERVICE_BY_BLOCK: Partial<Record<CostBlock, ConsumptionService>> = {
  HEATING: 'HEATING',
  HOT_WATER: 'HOT_WATER',
  COLD_WATER: 'COLD_WATER',
  WASTE_WATER: 'WASTE_WATER',
};

/** Tabelle E ↔ Einheit; andere Einheiten kennt BR nicht. */
export const CONSUMPTION_UNIT_BY_KEY: Readonly<Record<string, ConsumptionUnit>> = {
  '001': 'GJ',
  '002': 'MWH',
  '003': 'M3',
  '005': 'KWH',
  '030': 'HCU',
};

/** Tabelle S → Ableseart. 10, 13 und 14 haben keine Entsprechung. */
const READING_TYPE_BY_FLAG: Readonly<Record<string, ReadingType>> = {
  '1': 'ESTIMATION',
  '2': 'ESTIMATION_LASTYEAR',
  '3': 'ESTIMATION_ETC',
  '4': 'ESTIMATION_ETC',
  '5': 'ESTIMATION_ETC',
  '6': 'ESTIMATION_ETC',
  '7': 'ESTIMATION_ETC',
  '8': 'ESTIMATION_ETC',
  '11': 'READING_MAIN',
  '12': 'READING_INTERMEDIATE',
  '15': 'ESTIMATION_ETC',
};

/** Tabelle L ↔ Absatz des § 35a EStG. */
export const WAGE_TYPE_BY_KEY: Readonly<Record<string, WageType>> = {
  '11': 'PAR35A_ABS1',
  '12': 'PAR35A_ABS2',
  '13': 'PAR35A_ABS3',
};

// --- Rechnen ------------------------------------------------------------------

/** Kaufmännisch auf Cent. */
export function cents(x: number): number {
  const r = (Math.sign(x) * Math.round(Math.abs(x) * 100 + 1e-7)) / 100;
  return r === 0 ? 0 : r;
}

/**
 * Nutzeranteil einer § 35a-Position. BR nennt Rechnung, Lohn der Rechnung und
 * Lohnanteil des Nutzers; der Anteil am Lohn ist zugleich der an der Rechnung.
 */
export function wageUserShare(
  invoiceGross: number | null,
  labor: number | null,
  userLabor: number | null,
): { pct: number; share: number | null } | null {
  if (!labor || userLabor === null) return null;
  const pct = cents((userLabor / labor) * 100);
  return { pct, share: invoiceGross === null ? null : cents((invoiceGross * pct) / 100) };
}

type MaybeNumber = number | null | undefined;
const isNum = (v: MaybeNumber): v is number => typeof v === 'number' && Number.isFinite(v);

/** Summe der vorhandenen Werte; null, wenn keiner vorhanden ist. */
function sum(values: MaybeNumber[]): number | null {
  const v = values.filter(isNum);
  return v.length === 0 ? null : cents(v.reduce((a, b) => a + b, 0));
}

function amount(gross: MaybeNumber, net: MaybeNumber): ResultAmount {
  return { ...(isNum(gross) ? { grossamount: gross } : {}), ...(isNum(net) ? { netamount: net } : {}) };
}

function nextDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

// --- Umwandlung -----------------------------------------------------------------

/** Dokument, wie es die Datenbank liefert: mit Id, sobald die Datei abgelegt ist. */
type DocumentWithId = OutboundDocument & { document_id?: string | null };

export interface ResultFromOutboundOptions {
  /** Erstellungsdatum der Abrechnung (ISO). Fehlt es, gilt der heutige Tag (UTC) mit Finding. */
  billingDate?: string;
  /** Letzte Änderung des Ergebnisses, ISO mit Zeitzone. */
  updated?: string;
  /** Nummer der Liegenschaft bei der Verwaltung (1–15 Zeichen). */
  billingUnitPmNumber?: string;
  /**
   * Beginn des Nutzungszeitraums. Ohne Angabe (oder null): Tag nach dem Ende
   * des Vornutzers derselben Wohnung, sonst Beginn des Abrechnungszeitraums.
   */
  usageFrom?: (user: OutboundUser) => string | null | undefined;
  /** Id des Dokuments in der documents-API. Vorgabe: `document_id`, sonst der Dateiname (mit Finding). */
  documentId?: (user: OutboundUser, doc: OutboundDocument) => string | null | undefined;
  /** API-Kostenschlüssel einer § 35a-Position; null/undefined = eingebaute Zuordnung. */
  wageCostKey?: (line: OutboundS35a) => string | null | undefined;
}

/**
 * Baut das Abrechnungsergebnis der API. Vorauszahlungen kennt der Messdienst
 * nicht, der Saldo ist deshalb gleich den Kosten. Wirft bei Nummern und
 * Ordnungsbegriffen, mit denen keine gültige Antwort entstehen kann.
 */
export function resultFromOutbound(
  data: OutboundData,
  opts: ResultFromOutboundOptions = {},
): { result: BillingResultResponse; findings: Finding[] } {
  const findings: Finding[] = [];
  const unitNumber = String(data.property_no).padStart(9, '0');
  if (!/^\d{9}$/.test(unitNumber)) throw new Error(`property_no „${data.property_no}“ ist keine 9-stellige Nummer`);

  if (data.currency && data.currency !== 'EUR') {
    findings.push({
      severity: 'error',
      code: 'bved_api_currency_lost',
      message: `Die API kennt keine Währung; Beträge in ${data.currency} würden als Euro gelesen`,
    });
  }
  let billingDate = opts.billingDate;
  if (!billingDate) {
    billingDate = new Date().toISOString().slice(0, 10);
    findings.push({
      severity: 'info',
      code: 'bved_api_billing_date_default',
      message: `Kein Datum der Abrechnung angegeben, eingesetzt ist ${billingDate}`,
    });
  }

  const users = [...data.users].sort((a, b) => a.bved_unit_no - b.bved_unit_no || a.period_end.localeCompare(b.period_end));
  const derivedFrom: string[] = [];
  const individualbillingresults = users.map((u): IndividualBillingResult => {
    if (!Number.isInteger(u.bved_unit_no) || u.bved_unit_no < 1 || u.bved_unit_no > 9999) {
      throw new Error(`bved_unit_no ${u.bved_unit_no} außerhalb 1–9999`);
    }
    const unitNo = String(u.bved_unit_no).padStart(4, '0');
    if (!u.external_ref || u.external_ref.length > 20) {
      throw new Error(`Ordnungsbegriff „${u.external_ref}“ der Wohnung ${unitNo} muss 1–20 Zeichen haben`);
    }
    const where = `Wohnung ${unitNo}, Nutzer bis ${u.period_end}`;
    const add: Add = (severity, code, message) => findings.push({ severity, code, message: `${where}: ${message}` });

    let from = opts.usageFrom?.(u);
    if (!from) {
      const before = users
        .filter((o) => o.bved_unit_no === u.bved_unit_no && o.period_end < u.period_end)
        .map((o) => o.period_end)
        .sort()
        .pop();
      from = before && before >= data.period_start ? nextDay(before) : data.period_start;
      derivedFrom.push(`${unitNo} ab ${from}`);
    }
    if (from > u.period_end) throw new Error(`${where}: Nutzungszeitraum beginnt erst am ${from}`);

    const seq = users.filter((o) => o.bved_unit_no === u.bved_unit_no).indexOf(u) + 1;
    if (u.user_seq && u.user_seq !== seq) {
      add('info', 'bved_api_user_seq_lost', `Nutzer-Folge ${u.user_seq} gibt es in der API nicht, aus der Reihenfolge ergibt sich ${seq}`);
    }

    const name = u.name?.trim();
    if (name && name.length > 35) add('info', 'bved_api_name_clipped', 'Name auf 35 Zeichen gekürzt');
    const { balances, consumptions } = costs(u.lines, add);
    const wagecosts = u.s35a.flatMap((s) => wageCost(s, opts, add));
    const co2costs = co2(u.lines);
    const billingdocuments = u.documents.map((d, i) => document(u, d, i, opts, add));
    return {
      residentialunitMscnumber: unitNo,
      billingrecipient: { partnerPmnumber: u.external_ref, ...(name ? { name: name.slice(0, 35) } : {}) },
      usageperiod: { from, to: u.period_end },
      billingbalances: balances,
      ...(consumptions.length > 0 ? { consumptions } : {}),
      ...(wagecosts.length > 0 ? { wagecosts } : {}),
      ...(co2costs ? { co2costs } : {}),
      ...(billingdocuments.length > 0 ? { billingdocuments } : {}),
    };
  });
  if (derivedFrom.length > 0) {
    findings.push({
      severity: 'info',
      code: 'bved_api_usage_from_derived',
      message: `Beginn der Nutzung aus Vornutzer bzw. Abrechnungszeitraum abgeleitet (ein Leerstand davor ist nicht erkennbar): ${derivedFrom.join(', ')}`,
    });
  }

  return {
    result: {
      billingunitMscnumber: unitNumber,
      ...(opts.billingUnitPmNumber ? { billingunitPmnumber: opts.billingUnitPmNumber } : {}),
      billingdate: billingDate,
      billingperiod: {
        from: data.period_start,
        to: data.period_end,
        ...(opts.updated ? { updated: opts.updated } : {}),
      },
      individualbillingresults,
      // Gesamtwerte der Liegenschaft stehen nicht in OutboundData.
      totalbillingresult: {},
    },
    findings,
  };
}

type Add = (severity: Severity, code: string, message: string) => void;

function costs(lines: OutboundLine[], add: Add): { balances: BillingBalance[]; consumptions: ResultConsumption[] } {
  const groups = new Map<CostBlock, OutboundLine[]>();
  for (const l of lines) {
    const block = COST_BLOCK_BY_KEY[l.cost_key];
    if (!block) {
      add(
        'error',
        'bved_api_cost_key_unmapped',
        `Kostenart ${l.cost_key} (${codeLabel('K', l.cost_key) ?? 'unbekannt'}) hat keinen Kostenblock, ${l.gross ?? 0} brutto fehlen im Ergebnis`,
      );
      continue;
    }
    groups.set(block, [...(groups.get(block) ?? []), l]);
  }

  const balances: BillingBalance[] = [];
  const consumptions: ResultConsumption[] = [];
  const gross = new Map<CostBlock, number>();
  for (const [block, group] of groups) {
    if (group.length > 1) {
      add(
        'info',
        'bved_api_cost_lines_merged',
        `Kostenarten ${group.map((l) => `${l.cost_key} (${l.gross ?? '–'})`).join(' + ')} stehen zusammen im Block ${block}`,
      );
    }
    const g = sum(group.map((l) => l.gross));
    // Netto nur, wenn jede Zeile eines hat — sonst wäre es eine Teilsumme.
    const n = group.every((l) => isNum(l.net)) ? sum(group.map((l) => l.net)) : null;
    if (n === null && group.some((l) => isNum(l.net))) {
      add('warning', 'bved_api_net_incomplete', `Block ${block} ohne Nettobetrag, weil er nicht für alle Kostenarten vorliegt`);
    }
    if (g === null) add('warning', 'bved_api_amount_missing', `Block ${block} ohne Bruttobetrag`);
    else gross.set(block, g);
    const risk = sum(group.map((l) => l.risk_gross));
    balances.push({
      costblock: block,
      totalcosts: { amounts: amount(g, n) },
      ...(risk !== null ? { riskallocation: { amounts: amount(risk, null) } } : {}),
      balances: { amounts: amount(g, n) },
    });
    const c = consumption(block, group, add);
    if (c) consumptions.push(c);
  }

  for (const [block, total] of gross) {
    const parts = containedBlocks(block, gross.keys());
    if (parts.length === 0) continue;
    const rest = cents(total - parts.reduce((a, b) => a + (gross.get(b) ?? 0), 0));
    if (Math.abs(rest) > 0.01 * parts.length + 1e-9) {
      add('warning', 'bved_api_block_sum_mismatch', `Block ${block} enthält ${parts.join(', ')}, weicht aber um ${rest} von deren Summe ab`);
    }
  }
  return { balances, consumptions };
}

function consumption(block: CostBlock, group: OutboundLine[], add: Add): ResultConsumption | null {
  const withValue = group.filter((l) => isNum(l.consumption) || l.estimate_flag);
  if (withValue.length === 0) return null;
  const service = SERVICE_BY_BLOCK[block];
  if (!service) {
    add('warning', 'bved_api_consumption_lost', `Verbrauch zum Block ${block} hat in der API keine Verbrauchsart`);
    return null;
  }
  // Mehrere Kostenarten eines Blocks (235 und 232) nennen denselben Verbrauch:
  // einmal übernehmen, nicht addieren. Die Kostenart des ganzen Blocks geht vor.
  const main = withValue.find((l) => l.cost_key === COST_KEY_BY_BLOCK[block]) ?? withValue[0]!;
  for (const l of withValue) {
    if (
      l !== main &&
      (l.consumption !== main.consumption ||
        l.consumption_unit_key !== main.consumption_unit_key ||
        (l.estimate_flag ?? null) !== (main.estimate_flag ?? null))
    ) {
      add('warning', 'bved_api_consumption_lost', `abweichender Verbrauch der Kostenart ${l.cost_key} entfällt, es gilt der von ${main.cost_key}`);
    }
  }

  const unit = main.consumption_unit_key ? CONSUMPTION_UNIT_BY_KEY[main.consumption_unit_key] : undefined;
  const hasAmount = isNum(main.consumption);
  if (hasAmount && !unit) {
    add(
      'warning',
      'bved_api_consumption_lost',
      `Verbrauch ${main.consumption} entfällt, Einheit ${main.consumption_unit_key ?? 'leer'} gibt es in der API nicht`,
    );
  }
  let readingtype: ReadingType | undefined;
  if (!main.estimate_flag) {
    // Tabelle S kennzeichnet nur Besonderheiten; ohne Kennzeichen ist abgelesen.
    readingtype = 'READING';
  } else {
    const flag = main.estimate_flag.replace(/^0+(?=\d)/, '');
    readingtype = READING_TYPE_BY_FLAG[flag];
    if (!readingtype || readingtype === 'ESTIMATION_ETC') {
      add(
        'info',
        'bved_api_estimate_method_lost',
        `Kennzeichen ${flag} (${codeLabel('S', flag) ?? 'unbekannt'}) ${readingtype ? 'ist in der API nur „andere Schätzung“' : 'hat in der API keine Entsprechung'}`,
      );
    }
  }
  const value = hasAmount && unit ? { amount: main.consumption!, unitofmeasure: unit } : null;
  if (!value && (!main.estimate_flag || !readingtype)) return null;
  return { service, ...(value ?? {}), ...(readingtype ? { readingtype } : {}) };
}

function co2(lines: OutboundLine[]): Co2Costs | null {
  const carrying = lines.filter((l) =>
    [
      l.co2_allocated_gross,
      l.co2_allocated_net,
      l.co2_not_allocated_gross,
      l.co2_not_allocated_net,
      l.co2_tenant_gross,
      l.co2_tenant_net,
    ].some(isNum),
  );
  if (carrying.length === 0) return null;
  // Eine Summenzeile (230/231) neben ihren Teilen würde CO2 doppelt zählen.
  const blocks = carrying.flatMap((l) => COST_BLOCK_BY_KEY[l.cost_key] ?? []);
  const use = carrying.filter((l) => {
    const b = COST_BLOCK_BY_KEY[l.cost_key];
    return !b || containedBlocks(b, blocks).length === 0;
  });
  const part = (g: (l: OutboundLine) => MaybeNumber, n: (l: OutboundLine) => MaybeNumber): ResultAmounts => {
    const a = amount(sum(use.map(g)), sum(use.map(n)));
    return Object.keys(a).length > 0 ? { amounts: a } : {};
  };
  const tenantshare = part((l) => l.co2_tenant_gross, (l) => l.co2_tenant_net);
  return {
    allocatedcosts: part((l) => l.co2_allocated_gross, (l) => l.co2_allocated_net),
    unallocatedcosts: part((l) => l.co2_not_allocated_gross, (l) => l.co2_not_allocated_net),
    ...(tenantshare.amounts ? { tenantshare } : {}),
  };
}

function wageCost(s: OutboundS35a, opts: ResultFromOutboundOptions, add: Add): ResultCostPosition[] {
  const label = s.cost_label?.trim() || codeLabel('K', s.cost_key) || s.cost_key;
  const wagetype = WAGE_TYPE_BY_KEY[s.tax_service_key];
  if (!wagetype) {
    add('warning', 'bved_api_s35a_lost', `„${label}“ entfällt, Leistungsart ${s.tax_service_key} ist keine nach § 35a EStG`);
    return [];
  }
  // E835 hat kein Kennzeichen wie der K-Satz: es gilt die erste Spalte der Zuordnung.
  const costkey = opts.wageCostKey?.(s) || apiCostKey(s.cost_key);
  if (!costkey) {
    add('warning', 'bved_api_s35a_lost', `„${label}“ (${s.user_labor_share} Lohnanteil) entfällt, Kostenart ${s.cost_key} hat keinen API-Schlüssel`);
    return [];
  }
  const again = fileCostKey(costkey)?.costKey ?? null;
  if (again !== s.cost_key) {
    add('info', 'bved_api_s35a_key_changed', `„${label}“: Kostenart ${s.cost_key} geht als ${costkey} hinaus und kommt als ${again ?? 'unbekannt'} zurück`);
  }
  if (s.billing_seq) add('info', 'bved_api_billing_seq_lost', `„${label}“: Abrechnungsfolgenummer ${s.billing_seq} gibt es in der API nicht`);
  const back = wageUserShare(s.invoice_gross, s.labor_amount, s.user_labor_share);
  if (!back || Math.abs(back.pct - s.user_pct) > 0.0101 || Math.abs((back.share ?? 0) - s.user_share) > 0.0101) {
    add(
      'warning',
      'bved_api_s35a_share_lost',
      `„${label}“: Nutzeranteil ${s.user_share} (${s.user_pct} %) ist in der API nicht vorgesehen und folgt nicht aus den Lohnanteilen`,
    );
  }
  return [
    {
      costkey,
      costtext: label.slice(0, 25),
      amounts: { grossamount: s.invoice_gross },
      totalwageamount: { amount: s.labor_amount, wagetype },
      individualwageamount: { amount: s.user_labor_share, wagetype },
    },
  ];
}

function document(
  u: OutboundUser,
  d: DocumentWithId,
  index: number,
  opts: ResultFromOutboundOptions,
  add: Add,
): BillingDocument {
  let id = opts.documentId?.(u, d) || d.document_id;
  if (!id) {
    id = d.file_name;
    add('info', 'bved_api_document_id_from_name', `Dokument ${d.file_name} ohne Id, der Dateiname dient als Id`);
  }
  if (d.kind !== 'HKA') {
    add('info', 'bved_api_document_kind_lost', `Dokument ${d.file_name}: Art ${d.kind ?? 'leer'} gibt es in der API nicht, gesendet als OTHER`);
  }
  if (d.page) add('info', 'bved_api_document_page_lost', `Dokument ${d.file_name}: Seitenzahl ${d.page} entfällt`);
  return { number: index + 1, doctype: d.kind === 'HKA' ? 'HKA-E' : 'OTHER', filename: d.file_name, id };
}
