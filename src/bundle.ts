// Zwischenformat Stammdaten: MasterDataBundle — gemeinsames Ziel des bved-
// und des CSV-Lesers; die Datenbank (api.master_data_import) liest nur dieses.

import type { BvedRecord, Finding, FieldValue, ParsedBvedFile, SourceRef } from './types.js';

export type ShareCategory = 'heating' | 'hot_water' | 'cold_water' | 'other';

export interface BundleFile {
  name: string;
  sha256: string;
  kind: 'bved' | 'csv';
  preset?: string;
  standardVersion?: string;
}

export interface BundleProperty {
  externalRef?: string;
  name?: string;
  street?: string;
  postalCode?: string;
  city?: string;
  /** ISO 3166 alpha-3 */
  country?: string;
  customerNo?: string;
  providerKey?: string;
  /** 9 Stellen Liegenschaftsnummer des Abrechners (A/L Feld 5). */
  propertyNo?: string;
  /** ISO yyyy-mm-dd */
  billingPeriod?: { start: string; end: string };
  weg?: boolean;
  vatMode?: 'gross' | 'net' | 'per_user';
  riskAllocationPct?: number | null;
  totalArea?: number | null;
  co2?: Record<string, unknown>;
  source?: SourceRef;
}

export interface BundleUnit {
  /** Ordnungsbegriff des Auftraggebers / VE-Nummer — Pflicht, Schlüssel. */
  externalRef: string;
  label?: string;
  /** 4 Stellen Wohnungsnummer des Abrechners, falls geliefert. */
  bvedUnitNo?: number;
  areaSqm?: number | null;
  /** unitKey: Tabelle E ('' = Einheit nicht angegeben, z. B. M-Satz Feld 33). */
  shares: { category: ShareCategory; unitKey: string; value: number }[];
  source?: SourceRef;
}

export interface BundleOccupancy {
  /** = units[].externalRef */
  unitRef: string;
  externalRef?: string;
  kind: 'tenant' | 'owner' | 'vacancy';
  /** Name 1–4, ohne Anrede */
  names: string[];
  address?: { street?: string; postalCode?: string; city?: string; country?: string };
  /** E-Mail-Adresse des Nutzers (nur CSV; der bved-Standard kennt kein Mailfeld). */
  email?: string;
  /** ISO; to = null: offen */
  from: string;
  to: string | null;
  persons?: number | null;
  source?: SourceRef;
}

export interface BundleFuel {
  /** Tabelle B */
  fuelKey: string;
  /** B Feld 23: laufende Nummer der Brennstoffart (1–9) — Zuordnung zu K-Sätzen (K Feld 15). */
  seq: number;
  /** Summe der Liefermengen (K 201 derselben Folge); null ohne Lieferung. */
  quantity?: number | null;
  unitKey?: string;
  /** B Feld 9: Heizwert in kWh je Brennstoffeinheit bzw. Jahresarbeitszahl (Wärmepumpe). */
  calorificValue?: number | null;
  /** B Feld 10: Datum Anfangsbestand (ISO yyyy-mm-dd). */
  startStockDate?: string | null;
  /** B Feld 11: Anfangsbestand Menge. */
  startStock?: number | null;
  /** B Feld 12: Anfangsbestand brutto. */
  startStockGross?: number | null;
  /** B Feld 13: Anfangsbestand netto. */
  startStockNet?: number | null;
  /** B Feld 14: Datum Endbestand (ISO yyyy-mm-dd). */
  endStockDate?: string | null;
  /** B Feld 15: Endbestand Menge. */
  endStock?: number | null;
  /** B Feld 16: Endbestand brutto. */
  endStockGross?: number | null;
  /** B Feld 17: Endbestand netto. */
  endStockNet?: number | null;
  /** B Feld 18: Warmwassertemperatur in °C. */
  hotWaterTemp?: number | null;
  /** B Feld 19: Warmwassermenge in m³. */
  hotWaterVolume?: number | null;
  /** B Feld 20: Anteil Warmwasser am Brennstoff in % (§ 9 HeizkostenV). */
  hotWaterPct?: number | null;
  /** B Feld 30: Zählernummer. */
  meterNo?: string | null;
  /** B Feld 32: Zählerstand Anfang. */
  meterStart?: number | null;
  /** B Feld 33: Zählerstand Ende. */
  meterEnd?: number | null;
  /** B Feld 31: Verbrauch laut Zähler. */
  meterConsumption?: number | null;
  primaryEnergyFactor?: number | null;
  source?: SourceRef;
}

export interface BundleEnergyMix {
  /** Tabelle M */
  carrier: string;
  /** Anteil am Energiemix in % (2,1 Stellen). */
  pct: number;
  /** CO2-Emissionsfaktor dieses Energieträgers in kg/kWh, falls geliefert. */
  factor?: number;
}

export interface BundleCost {
  /** Tabelle K */
  costKey: string;
  label?: string;
  gross: number;
  net?: number | null;
  /**
   * USt-Satz in %, abgeleitet aus gross/net (der Standard hat kein Feld):
   * (gross/net − 1)·100 auf eine Nachkommastelle; innerhalb ±0,5 von 0, 7
   * oder 19 dieser Satz, sonst der gerechnete Wert und Befund info
   * `bved_vat_rate_derived`. Ohne net (oder net = 0) null.
   */
  vatRate?: number | null;
  laborAmount?: number | null;
  /** Tabelle L */
  taxServiceKey?: string;
  invoiceDate?: string;
  fuelKey?: string;
  /** K Feld 15: laufende Nummer der Brennstoffart (B Feld 23); 0 = kein Brennstoff → null. */
  fuelSeq?: number | null;
  quantity?: number | null;
  /** K Feld 19: CO2-Emissionsmenge in kg. */
  co2Kg?: number | null;
  /** K Feld 17: Emissionsart ('01' = Faktor mit 3, '02' = mit 6 Nachkommastellen); fehlt, wenn leer. */
  emissionKind?: string;
  /** K Feld 18: CO2-Emissionsfaktor in kg/kWh; fehlt, wenn leer. */
  co2Factor?: number;
  /** K Feld 20: CO2-Kosten brutto in Euro (in 03.09 ohne brutto/netto); fehlt, wenn leer. */
  co2CostGross?: number;
  /** K Feld 21: CO2-Kosten netto in Euro; fehlt, wenn leer. */
  co2CostNet?: number;
  /**
   * K Felder 22–39: Energiemix (Energieträger Tabelle M, Anteil in %, optional
   * CO2-Faktor kg/kWh). Leere Paare sind weggelassen; ein einzelner Energieträger
   * ohne Anteil gilt als 100 % (der Standard verzichtet dann auf die Angabe).
   * Fehlt, wenn kein Paar gefüllt ist.
   */
  energyMix?: BundleEnergyMix[];
  /** Erweiterung: K-Satz Feld 8 (E, H, W, K, A, B). */
  scope?: string;
  /** Erweiterung: K-Satz Feld 16. */
  usageGroup?: string;
  source?: SourceRef;
}

export interface MasterDataBundle {
  version: 1;
  source: { kind: 'bved' | 'csv' | 'mixed'; files: BundleFile[] };
  property: BundleProperty;
  units: BundleUnit[];
  occupancies: BundleOccupancy[];
  fuels: BundleFuel[];
  costs: BundleCost[];
  findings: Finding[];
}

export function emptyBundle(kind: MasterDataBundle['source']['kind']): MasterDataBundle {
  return { version: 1, source: { kind, files: [] }, property: {}, units: [], occupancies: [], fuels: [], costs: [], findings: [] };
}

// --- bved → Bundle ---------------------------------------------------------

const str = (v: FieldValue | undefined): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined);
const num = (v: FieldValue | undefined): number | null => (typeof v === 'number' ? v : null);
const stripZeros = (s: string): string => s.replace(/^0+(?=\d)/, '');

function period(v: FieldValue | undefined): { start: string; end: string } | undefined {
  if (typeof v !== 'string') return undefined;
  const [start, end] = v.split('/');
  return start && end ? { start, end } : undefined;
}

/** Einheiten (Tabelle E), deren Grundanteile eine Fläche in m² sind. */
const AREA_KEYS = new Set(['010', '011', '017']);
const PERSON_KEY = '035';

function names(fields: Record<string, FieldValue>, prefix: string): string[] {
  const out: string[] = [];
  for (let i = 1; i <= 4; i++) {
    const n = str(fields[`${prefix}Name${i}`]);
    if (n) out.push(n);
  }
  return out;
}

function address(fields: Record<string, FieldValue>, prefix: string): BundleOccupancy['address'] | undefined {
  const a = {
    street: str(fields[`${prefix}Street`]),
    postalCode: str(fields[`${prefix}PostalCode`]),
    city: str(fields[`${prefix}City`]),
    country: str(fields[`${prefix}Country`]),
  };
  const clean = Object.fromEntries(Object.entries(a).filter(([, v]) => v !== undefined)) as NonNullable<BundleOccupancy['address']>;
  return Object.keys(clean).length > 0 ? clean : undefined;
}

const sameNames = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((n, i) => n.toLocaleLowerCase('de') === b[i]!.toLocaleLowerCase('de'));

/**
 * Baut das Bundle aus gelesenen DTM/DTK-Dateien (L/M/B/K). Weitere Dateien
 * (DTA, DTD, …) werden nur als Quelle vermerkt.
 *
 * Wohnungen: gruppiert nach der Wohnungsnummer des Abrechners (M Feld 5, Stellen
 * 10–13); ist sie 0000, nach dem Ordnungsbegriff des Auftraggebers (Feld 6).
 * Schlüssel `externalRef` = Feld 6; tragen mehrere Nutzer derselben Wohnung
 * verschiedene Ordnungsbegriffe, gilt der des frühesten Nutzers (Befund).
 */
export function bundleFromBved(files: ParsedBvedFile[]): MasterDataBundle {
  const b = emptyBundle('bved');
  const findings = b.findings;
  for (const f of files) {
    b.source.files.push({
      name: f.name,
      sha256: f.sha256 ?? '',
      kind: 'bved',
      ...(f.standardVersion ? { standardVersion: f.standardVersion } : {}),
    });
    findings.push(...f.findings);
  }
  const all: { rec: BvedRecord; file: string }[] = files.flatMap((f) => f.records.map((rec) => ({ rec, file: f.name })));
  const src = (x: { rec: BvedRecord; file: string }): SourceRef => ({ file: x.file, row: x.rec.line });

  // Liegenschaft
  const ls = all.filter((x) => x.rec.type === 'L');
  const propNos = new Set(
    all
      .filter((x) => ['L', 'M', 'B', 'K'].includes(x.rec.type))
      .map((x) => str(x.rec.fields['providerRef'])?.padStart(13, '0').slice(0, 9))
      .filter((v): v is string => v !== undefined),
  );
  if (propNos.size > 1) {
    findings.push({
      severity: 'error',
      code: 'bved_multiple_properties',
      message: `Die Dateien enthalten mehrere Liegenschaften (${[...propNos].join(', ')}); eine Übernahme gilt genau einer`,
    });
  }
  if (ls.length > 1) {
    findings.push({ severity: 'warning', code: 'bved_multiple_properties', message: `${ls.length} L-Sätze; übernommen wird der erste`, source: src(ls[1]!) });
  }
  const l = ls[0];
  const bRecs = all.filter((x) => x.rec.type === 'B');
  if (l) {
    const lf = l.rec.fields;
    const vm = num(lf['vatMode']);
    const co2Entries: [string, unknown][] = [
      ['nonResidential', num(lf['nonResidential'])],
      ['restriction1', num(lf['co2Restriction1'])],
      ['restriction2', num(lf['co2Restriction2'])],
      ['landlordPct', num(lf['landlordCo2Pct'])],
      ['heatConnectedSince2023', num(lf['heatConnectedSince2023'])],
    ];
    const co2 = Object.fromEntries(co2Entries.filter(([, v]) => v !== null));
    const ref = str(lf['providerRef']);
    b.property = {
      ...(str(lf['objectNo']) ? { externalRef: str(lf['objectNo'])! } : {}),
      ...(str(lf['street']) ? { street: str(lf['street'])! } : {}),
      ...(str(lf['postalCode']) ? { postalCode: str(lf['postalCode'])! } : {}),
      ...(str(lf['city']) ? { city: str(lf['city'])! } : {}),
      ...(str(lf['country']) ? { country: str(lf['country'])! } : {}),
      ...(str(lf['customerNo']) ? { customerNo: stripZeros(str(lf['customerNo'])!) } : {}),
      ...(str(lf['providerKey']) ? { providerKey: str(lf['providerKey'])! } : {}),
      ...(ref ? { propertyNo: ref.padStart(13, '0').slice(0, 9) } : {}),
      ...(period(lf['billingPeriod']) ? { billingPeriod: period(lf['billingPeriod'])! } : {}),
      ...(lf['weg'] !== undefined && lf['weg'] !== null ? { weg: lf['weg'] === 1 } : {}),
      ...(vm === 3 ? { vatMode: 'gross' as const } : vm === 4 ? { vatMode: 'net' as const } : vm === 5 ? { vatMode: 'per_user' as const } : {}),
      riskAllocationPct: num(lf['riskFlag']) === 1 ? num(lf['riskPct']) : null,
      totalArea: num(lf['totalArea'] ?? null),
      ...(Object.keys(co2).length > 0 ? { co2 } : {}),
      source: src(l),
    };
  } else if (bRecs[0]) {
    const bf = bRecs[0].rec.fields;
    const ref = str(bf['providerRef']);
    b.property = {
      ...(str(bf['customerNo']) ? { customerNo: stripZeros(str(bf['customerNo'])!) } : {}),
      ...(ref ? { propertyNo: ref.padStart(13, '0').slice(0, 9) } : {}),
      ...(period(bf['billingPeriod']) ? { billingPeriod: period(bf['billingPeriod'])! } : {}),
      source: src(bRecs[0]),
    };
  }
  if (!b.property.billingPeriod && bRecs[0]) {
    const p = period(bRecs[0].rec.fields['billingPeriod']);
    if (p) b.property.billingPeriod = p;
  }
  const billingEnd = b.property.billingPeriod?.end;

  // Wohnungen und Nutzer
  const ms = all.filter((x) => x.rec.type === 'M');
  const groups = new Map<string, typeof ms>();
  for (const m of ms) {
    const ref = str(m.rec.fields['providerRef'])?.padStart(13, '0');
    const flat = ref ? Number(ref.slice(9)) : 0;
    const cref = str(m.rec.fields['clientRef']);
    if (!cref) continue; // Mussfeld-Befund kommt aus dem Codec
    const key = flat > 0 ? `#${flat}` : `@${cref}`;
    const g = groups.get(key) ?? [];
    g.push(m);
    groups.set(key, g);
  }
  const ownerSeen = new Map<string, BundleOccupancy>();
  for (const [key, g] of groups) {
    g.sort((x, y) => String(period(x.rec.fields['occupancyPeriod'])?.start ?? '').localeCompare(String(period(y.rec.fields['occupancyPeriod'])?.start ?? '')));
    const first = g[0]!;
    const refs = [...new Set(g.map((x) => str(x.rec.fields['clientRef'])!))];
    const unitRef = refs[0]!;
    if (refs.length > 1) {
      findings.push({
        severity: 'warning',
        code: 'bved_unit_ref_ambiguous',
        message: `Wohnung ${key.slice(1)}: mehrere Ordnungsbegriffe (${refs.join(', ')}); Schlüssel der Wohnung ist „${unitRef}“`,
        source: src(first),
      });
    }
    const unit: BundleUnit = { externalRef: unitRef, shares: [], source: src(first) };
    if (key.startsWith('#')) unit.bvedUnitNo = Number(key.slice(1));
    const latest = g[g.length - 1]!.rec.fields;
    const addShare = (category: ShareCategory, unitKey: string, value: number | null): void => {
      if (value === null) return;
      unit.shares.push({ category, unitKey, value });
    };
    const hk = str(latest['heatingSharesUnit']) ?? '';
    addShare('heating', hk, num(latest['heatingShares']));
    addShare('hot_water', str(latest['hotWaterSharesUnit']) ?? '', num(latest['hotWaterShares']));
    addShare('cold_water', '', num(latest['coldWaterShares']));
    for (let i = 1; i <= 3; i++) {
      const k = str(latest[`allocation${i}Key`]);
      if (k && k !== PERSON_KEY) addShare('other', k, num(latest[`allocation${i}Shares`]));
    }
    if (AREA_KEYS.has(hk) && num(latest['heatingShares']) !== null) unit.areaSqm = num(latest['heatingShares']);
    for (const x of g) {
      if (x === g[g.length - 1]) continue;
      const a = num(x.rec.fields['heatingShares']);
      if (a !== null && a !== num(latest['heatingShares'])) {
        findings.push({
          severity: 'info',
          code: 'bved_shares_changed',
          message: `Wohnung ${unitRef}: Grundanteile Heizung ändern sich im Zeitraum; übernommen wird der letzte Wert`,
          source: src(x),
        });
        break;
      }
    }
    b.units.push(unit);

    for (const x of g) {
      const f = x.rec.fields;
      const p = period(f['occupancyPeriod']);
      if (!p) continue;
      const to = billingEnd && p.end === billingEnd ? null : p.end;
      let persons: number | null = null;
      for (let i = 1; i <= 3; i++) if (str(f[`allocation${i}Key`]) === PERSON_KEY) persons = num(f[`allocation${i}Shares`]);
      const user = names(f, 'user');
      const owner = names(f, 'owner');
      const cref = str(f['clientRef'])!;
      if (num(f['vacancyFlag']) === 1) {
        b.occupancies.push({ unitRef, externalRef: cref, kind: 'vacancy', names: user, from: p.start, to, source: src(x) });
      } else if (user.length > 0 && !(owner.length > 0 && sameNames(user, owner))) {
        const addr = address(f, 'user');
        b.occupancies.push({
          unitRef,
          externalRef: cref,
          kind: 'tenant',
          names: user,
          ...(addr ? { address: addr } : {}),
          from: p.start,
          to,
          ...(persons !== null ? { persons } : {}),
          source: src(x),
        });
      } else if (user.length === 0 && owner.length === 0) {
        findings.push({ severity: 'warning', code: 'bved_user_without_name', message: `Nutzer ${cref}: weder Nutzer- noch Eigentümername`, source: src(x) });
      }
      if (owner.length > 0) {
        const ok = `${unitRef}|${owner.join('|').toLocaleLowerCase('de')}`;
        const prev = ownerSeen.get(ok);
        const selfUse = user.length > 0 && sameNames(user, owner);
        if (prev && (prev.to === null || prev.to >= p.start || dayAfter(prev.to) === p.start)) {
          if (prev.to !== null && (to === null || to > prev.to)) prev.to = to;
          if (selfUse && persons !== null) prev.persons = persons;
        } else {
          const addr = address(f, 'owner');
          const occ: BundleOccupancy = {
            unitRef,
            ...(selfUse ? { externalRef: cref } : {}),
            kind: 'owner',
            names: owner,
            ...(addr ? { address: addr } : {}),
            from: p.start,
            to,
            ...(selfUse && persons !== null ? { persons } : {}),
            source: src(x),
          };
          b.occupancies.push(occ);
          ownerSeen.set(ok, occ);
        }
      }
    }
  }

  // Brennstoffe und Kosten
  const ks = all.filter((x) => x.rec.type === 'K');
  const fuelBySeq = new Map<number, string>();
  for (const x of bRecs) {
    const f = x.rec.fields;
    const seq = num(f['fuelSeq']);
    const key = str(f['fuelKey']);
    if (!seq || !key) continue;
    fuelBySeq.set(seq, key);
    const delivered = ks
      .filter((k) => num(k.rec.fields['fuelSeq']) === seq && str(k.rec.fields['costKey']) === '201')
      .map((k) => num(k.rec.fields['quantity']))
      .filter((q): q is number => q !== null);
    b.fuels.push({
      fuelKey: key,
      seq,
      quantity: delivered.length > 0 ? round(delivered.reduce((a, c) => a + c, 0), 3) : null,
      calorificValue: num(f['calorificValue']),
      startStockDate: str(f['startStockDate']) ?? null,
      startStock: num(f['startStockQty']),
      startStockGross: num(f['startStockGross']),
      startStockNet: num(f['startStockNet']),
      endStockDate: str(f['endStockDate']) ?? null,
      endStock: num(f['endStockQty']),
      endStockGross: num(f['endStockGross']),
      endStockNet: num(f['endStockNet']),
      hotWaterTemp: num(f['hotWaterTemp']),
      hotWaterVolume: num(f['hotWaterVolume']),
      hotWaterPct: num(f['hotWaterPct']),
      meterNo: str(f['meterNo'] ?? null) ?? null,
      meterStart: num(f['meterStart'] ?? null),
      meterEnd: num(f['meterEnd'] ?? null),
      meterConsumption: num(f['meterConsumption'] ?? null),
      primaryEnergyFactor: num(f['primaryEnergyFactor'] ?? null),
      source: src(x),
    });
  }
  for (const x of ks) {
    const f = x.rec.fields;
    const costKey = str(f['costKey']);
    if (!costKey) continue;
    let gross = num(f['gross']);
    const net = num(f['net']);
    if (gross === null) {
      if (net === null) {
        findings.push({ severity: 'warning', code: 'bved_cost_amount_missing', message: `Kostenart ${costKey}: weder Brutto- noch Nettobetrag`, source: src(x) });
      }
      gross = net ?? 0;
    }
    const seq = num(f['fuelSeq']);
    const fuelKey = seq ? fuelBySeq.get(seq) : undefined;
    const vat = deriveVatRate(gross, net);
    if (vat.derived) {
      findings.push({
        severity: 'info',
        code: 'bved_vat_rate_derived',
        message: `Kostenart ${costKey}: USt-Satz aus brutto ${gross} / netto ${net} gerechnet (${vat.rate} %), kein Regelsatz 0/7/19`,
        source: src(x),
      });
    }
    const mix = energyMix(f, costKey, src(x), findings);
    b.costs.push({
      costKey,
      ...(str(f['costLabel']) ? { label: str(f['costLabel'])! } : {}),
      gross,
      net,
      vatRate: vat.rate,
      laborAmount: num(f['laborAmount']),
      ...(str(f['taxServiceKey']) ? { taxServiceKey: str(f['taxServiceKey'])! } : {}),
      ...(str(f['invoiceDate']) ? { invoiceDate: str(f['invoiceDate'])! } : {}),
      ...(fuelKey ? { fuelKey } : {}),
      fuelSeq: seq ? seq : null,
      quantity: num(f['quantity']),
      co2Kg: num(f['co2Kg'] ?? null),
      ...(str(f['emissionKind'] ?? null) ? { emissionKind: str(f['emissionKind'])! } : {}),
      ...(num(f['co2Factor'] ?? null) !== null ? { co2Factor: num(f['co2Factor'])! } : {}),
      ...(num(f['co2CostGross'] ?? null) !== null ? { co2CostGross: num(f['co2CostGross'])! } : {}),
      ...(num(f['co2CostNet'] ?? null) !== null ? { co2CostNet: num(f['co2CostNet'])! } : {}),
      ...(mix.length > 0 ? { energyMix: mix } : {}),
      ...(str(f['costScope']) ? { scope: str(f['costScope'])! } : {}),
      ...(str(f['usageGroup'] ?? null) ? { usageGroup: str(f['usageGroup'])! } : {}),
      source: src(x),
    });
  }
  return b;
}

/**
 * Energiemix aus den sechs Gruppen K 22–39 (Energieträger, Anteil, Faktor).
 * Gruppen ohne Energieträger fallen weg. Ein einzelner Energieträger ohne
 * Anteil gilt als 100 %; bei mehreren ist ein fehlender Anteil ein Befund
 * (`bved_energy_mix_pct_missing`, die Gruppe fällt weg), eine Summe ungleich
 * 100 ebenfalls (`bved_energy_mix_sum`, die Werte bleiben).
 */
function energyMix(f: Record<string, FieldValue>, costKey: string, source: SourceRef, findings: Finding[]): BundleEnergyMix[] {
  const raw: { carrier: string; pct: number | null; factor: number | null }[] = [];
  for (let i = 1; i <= 6; i++) {
    const carrier = str(f[`mix${i}Carrier`] ?? null);
    if (!carrier) continue;
    raw.push({ carrier, pct: num(f[`mix${i}Pct`] ?? null), factor: num(f[`mix${i}Factor`] ?? null) });
  }
  const out: BundleEnergyMix[] = [];
  for (const r of raw) {
    let pct = r.pct;
    if (pct === null) {
      if (raw.length === 1) pct = 100;
      else {
        findings.push({
          severity: 'warning',
          code: 'bved_energy_mix_pct_missing',
          message: `Kostenart ${costKey}: Energieträger ${r.carrier} ohne Anteil im Energiemix`,
          source,
        });
        continue;
      }
    }
    out.push({ carrier: r.carrier, pct, ...(r.factor !== null ? { factor: r.factor } : {}) });
  }
  const sum = round(out.reduce((a, c) => a + c.pct, 0), 1);
  if (out.length > 0 && sum !== 100) {
    findings.push({
      severity: 'warning',
      code: 'bved_energy_mix_sum',
      message: `Kostenart ${costKey}: Anteile im Energiemix ergeben ${sum} % statt 100 %`,
      source,
    });
  }
  return out;
}

const VAT_RATES = [0, 7, 19];

/**
 * USt-Satz aus brutto/netto: (gross/net − 1)·100 auf eine Nachkommastelle.
 * Liegt der Wert innerhalb ±0,5 von 0, 7 oder 19, gilt dieser Satz; sonst
 * der gerechnete Wert (`derived = true`, der Aufrufer meldet einen Befund).
 * Ohne net (null) oder mit net = 0 ist der Satz unbestimmt (null).
 */
export function deriveVatRate(gross: number | null, net: number | null): { rate: number | null; derived: boolean } {
  if (gross === null || net === null || net === 0) return { rate: null, derived: false };
  const raw = round((gross / net - 1) * 100, 1);
  const std = VAT_RATES.find((r) => Math.abs(raw - r) <= 0.5);
  if (std !== undefined) return { rate: std, derived: false };
  return { rate: raw === 0 ? 0 : raw, derived: true };
}

function round(n: number, d: number): number {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}

function dayAfter(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

// --- Zusammenführen --------------------------------------------------------

/**
 * Führt mehrere Bundles (z. B. bved + CSV) zusammen: Liegenschaftsfelder —
 * das erste Bundle gewinnt, Abweichungen sind Befunde; Wohnungen über
 * `externalRef`; Nutzer werden dedupliziert (Wohnung, Art, Beginn, Namen).
 */
export function mergeBundles(parts: MasterDataBundle[]): MasterDataBundle {
  const kinds = new Set(parts.map((p) => p.source.kind));
  const out = emptyBundle(kinds.size === 1 ? [...kinds][0]! : 'mixed');
  const units = new Map<string, BundleUnit>();
  const occKeys = new Set<string>();
  for (const p of parts) {
    out.source.files.push(...p.source.files);
    out.findings.push(...p.findings);
    for (const [k, v] of Object.entries(p.property) as [keyof BundleProperty, unknown][]) {
      if (v === undefined) continue;
      const cur = out.property[k];
      if (cur === undefined || cur === null) {
        (out.property as Record<string, unknown>)[k] = v;
      } else if (k !== 'source' && v !== null && JSON.stringify(cur) !== JSON.stringify(v)) {
        out.findings.push({
          severity: 'warning',
          code: 'bundle_property_conflict',
          message: `Liegenschaft ${k}: „${JSON.stringify(cur)}“ und „${JSON.stringify(v)}“ — es gilt der erste Wert`,
          ...(p.property.source ? { source: p.property.source } : {}),
        });
      }
    }
    for (const u of p.units) {
      const cur = units.get(u.externalRef);
      if (!cur) {
        const copy: BundleUnit = { ...u, shares: [...u.shares] };
        units.set(u.externalRef, copy);
        out.units.push(copy);
        continue;
      }
      if (cur.label === undefined && u.label !== undefined) cur.label = u.label;
      if (cur.bvedUnitNo === undefined && u.bvedUnitNo !== undefined) cur.bvedUnitNo = u.bvedUnitNo;
      if ((cur.areaSqm === undefined || cur.areaSqm === null) && u.areaSqm !== undefined) cur.areaSqm = u.areaSqm;
      else if (u.areaSqm !== undefined && u.areaSqm !== null && cur.areaSqm !== u.areaSqm) {
        out.findings.push({
          severity: 'warning',
          code: 'bundle_unit_conflict',
          message: `Wohnung ${u.externalRef}: Fläche ${cur.areaSqm} und ${u.areaSqm} — es gilt der erste Wert`,
          ...(u.source ? { source: u.source } : {}),
        });
      }
      for (const s of u.shares) {
        if (!cur.shares.some((c) => c.category === s.category && c.unitKey === s.unitKey)) cur.shares.push(s);
      }
    }
    for (const o of p.occupancies) {
      const k = `${o.unitRef}|${o.kind}|${o.from}|${o.names.join('|').toLocaleLowerCase('de')}`;
      if (occKeys.has(k)) continue;
      occKeys.add(k);
      out.occupancies.push(o);
    }
    out.fuels.push(...p.fuels);
    out.costs.push(...p.costs);
  }
  return out;
}
