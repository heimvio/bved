// Schlüssel des Dateistandards 3.10 ↔ Schlüssel der REST-APIs.
//
// Quelle der Kostenarten ist der Anhang „Mapping alter Kostenarten“ zum
// Kostenschlüssel der billing-input-API 1.1 (Tabelle K je Kennzeichen K Feld 8).
// Wo der Anhang fehlerhaft oder unvollständig ist, steht die Entscheidung hier:
//
// - 240 „Kaltwasser Betrag“: Der Anhang nennt 2.1.1, das ist Abwasser. Gemeint ist
//   Kaltwasser, also 2.0.3 wie bei 237.
// - 247 „Trinkwasserprüfung“: Der Anhang nennt neben 2.0.8 auch 5.1.3, das ist
//   Betriebsstrom. Für Warmwasser gilt hier 5.1.6 (Prüfung auf Legionellen).
// - „5.17“ (Abwasser für Warmwasser) ist 5.1.7: Nur diese Schreibweise passt in
//   die Reihe 5.1.x und zum Muster der API. „5.17“ wird beim Lesen geduldet.
// - 228 (freier Text Heizung/Warmwasser) fehlt im Anhang. E → 6.2.7: allgemeine
//   Heiznebenkosten, von keiner anderen Kostenart belegt und damit umkehrbar; H und
//   W → 4.1.2 und 5.1.2 (Betriebskosten). Der Text steht im Auftrag.
// - 050–053, 055, 059–061, 063 (Preisbestandteile der Wärmelieferung) fehlen im
//   Anhang, sind aber die Energierechnung bei Fernwärme → x.0.1.
// - 223 bei B („9.x.x“) → 9.0.1, 248 (2.0.5/2.0.6/2.0.7) → 2.0.5: jeweils der erste.
// - Übrige Kostenarten ohne Zuordnung gehen bei E/H/W/K als freier Text mit; der
//   Name der alten Kostenart steht dann in cost.text (siehe `costMarker`). Bei B
//   gibt es keinen allgemeinen Schlüssel: null, der Aufrufer meldet einen Fehler.

import { TABLES, canonicalCode, codeLabel } from '../tables.js';
import type { EnergySourceType } from './types-input.js';

type Scope = 'E' | 'H' | 'W' | 'A' | 'K' | 'B';
type Columns = Partial<Record<Scope, string>>;

const ENERGY: Columns = { E: '6.0.1', H: '4.0.1', W: '5.0.1', A: '5.0.1' };
const SERVICE: Columns = { E: '6.2.16', H: '4.2.16', W: '5.2.16', A: '5.2.16' };
const DEVICE: Columns = { H: '4.2.1', W: '5.2.1', K: '3.2.1' };
/** Freier Text je Kennzeichen: Auffangschlüssel für nicht zugeordnete Kostenarten. */
const GENERIC: Columns = { E: '6.2.7', H: '4.1.2', W: '5.1.2', A: '5.1.2', K: '3.0.3' };

const COST_KEYS: Record<string, Columns> = {
  '050': ENERGY,
  '051': ENERGY,
  '052': ENERGY,
  '053': ENERGY,
  '055': ENERGY,
  '056': { E: '6.2.3', H: '4.1.3' },
  '058': { E: '6.2.18', H: '4.2.2' },
  '059': ENERGY,
  '060': ENERGY,
  '061': ENERGY,
  '063': ENERGY,
  '064': { E: '6.2.3', W: '5.1.3' },
  '066': { E: '6.2.18', W: '5.2.2' },
  '068': DEVICE,
  '069': DEVICE,
  '201': ENERGY,
  '203': ENERGY,
  '220': { E: '6.2.3', H: '4.1.3', W: '5.1.3' },
  '221': SERVICE,
  '222': { E: '6.2.2', H: '4.2.3' },
  '223': { E: '6.2.11', B: '9.0.1' },
  '224': { E: '6.2.5', H: '4.2.5' },
  '225': { E: '6.2.8', H: '4.2.8', B: '12.0.1' },
  '226': { E: '6.2.13', H: '4.2.13' },
  '227': { E: '6.2.18', H: '4.2.2', W: '5.2.2', K: '3.2.2' },
  '228': { E: GENERIC.E, H: GENERIC.H, W: GENERIC.W, A: GENERIC.A },
  '229': SERVICE,
  '232': { W: '5.1.4' },
  '233': { W: '5.1.5' },
  '236': { K: '3.0.1' },
  '237': { K: '2.0.3' },
  '238': { W: '5.1.7', K: '2.1.1' },
  '239': { B: '17.0.13' },
  '240': { K: '2.0.3' },
  '241': { K: '2.0.1' },
  '244': { K: '3.0.3' },
  '245': { K: '3.0.2' },
  '246': { K: '2.1.3' },
  '247': { W: '5.1.6', K: '2.0.8' },
  '248': { K: '2.0.5' },
  '249': { K: '2.1.1' },
  '300': { H: '4.2.1' },
  '301': { W: '5.2.1' },
  '302': { H: '4.2.1' },
  '303': { K: '3.2.1' },
  '305': { W: '5.2.1' },
  '306': { H: '4.2.1' },
  '307': { K: '3.2.1' },
  '309': { B: '17.2.1' },
  '310': { B: '17.2.2' },
  '400': { B: '11.0.4' },
};

/** Bestände, Summen, Kosten einzelner Nutzer und Preisbremsen sind keine Rechnungen des Auftrags. */
const NO_INVOICE = /^(200|202|230|231|234|235|25\d|260|9\d\d)$/;

/** Ersatzspalten, wenn der Anhang für das Kennzeichen nichts nennt. */
const FALLBACK: Record<Scope, Scope[]> = { E: ['H', 'W', 'K'], A: ['W', 'K'], H: [], W: [], K: [], B: [] };
const SCOPES: Scope[] = ['E', 'H', 'W', 'K', 'B', 'A'];
const isScope = (s: string): s is Scope => (SCOPES as string[]).includes(s);

/**
 * Kostenart (Tabelle K) und Kennzeichen (K Feld 8) → Kostenschlüssel der API.
 * Ohne Kennzeichen gilt die erste belegte Spalte. null = keine Entsprechung.
 */
export function apiCostKey(k: string, scope?: string | null): string | null {
  const key = canonicalCode('K', k.trim());
  if (key === undefined || NO_INVOICE.test(key)) return null;
  const cols = COST_KEYS[key] ?? {};
  const s = (scope ?? '').trim().toUpperCase();
  if (s === '') {
    const first = SCOPES.find((c) => cols[c] !== undefined);
    return first ? cols[first]! : null;
  }
  if (!isScope(s)) return null;
  for (const c of [s, ...FALLBACK[s]]) if (cols[c] !== undefined) return cols[c];
  return GENERIC[s] ?? null;
}

/** Schlüssel, deren Umkehrung nicht eindeutig ist oder die der Anhang nicht nennt. */
const FILE_KEYS: Record<string, string> = {
  '2.0.1': '241',
  '2.0.3': '237',
  '2.0.5': '248',
  '2.0.6': '248',
  '2.0.7': '248',
  '2.0.8': '247',
  '2.0.9': '244',
  '2.1.1': '238',
  '2.1.3': '246',
  '3.0.1': '236',
  '3.0.2': '245',
  '3.0.3': '244',
  '3.2.1': '068',
  '3.2.2': '227',
  '4.0.1': '201',
  '4.1.2': '228',
  '4.1.3': '220',
  '4.2.1': '068',
  '4.2.2': '227',
  '4.2.3': '222',
  '4.2.5': '224',
  '4.2.8': '225',
  '4.2.13': '226',
  '4.2.16': '221',
  '5.0.1': '201',
  '5.1.2': '228',
  '5.1.3': '220',
  '5.1.4': '232',
  '5.1.5': '233',
  '5.1.6': '247',
  '5.1.7': '238',
  '5.2.1': '068',
  '5.2.2': '227',
  '5.2.16': '221',
  '6.0.1': '201',
  '6.2.2': '222',
  '6.2.3': '220',
  '6.2.4': '220',
  '6.2.5': '224',
  '6.2.7': '228',
  '6.2.8': '225',
  '6.2.11': '223',
  '6.2.13': '226',
  '6.2.16': '221',
  '6.2.18': '227',
  '11.0.4': '400',
  '12.0.1': '225',
  '17.0.13': '239',
  '17.2.1': '309',
  '17.2.2': '310',
};

/** Schreibweise des Schlüssels richtigstellen („5.17“ → 5.1.7). */
export function normalizeApiCostKey(api: string): string {
  const t = api.trim();
  return t === '5.17' ? '5.1.7' : t;
}

/**
 * Kostenschlüssel der API → Kostenart und Kennzeichen der Datei. Teilen sich
 * mehrere Kostenarten einen Schlüssel, ist es die Vorgabe (x.0.1 → 201);
 * `fileCostKeyFor` wertet zusätzlich den Text aus. Schlüssel ohne eigene Kostenart
 * werden zum freien Text (Heizung 228, sonst 242). null: Bestände (x.0.4),
 * reine Ergebnisschlüssel (Gruppe 18) und alles außerhalb der Gruppen 1–17.
 */
export function fileCostKey(api: string): { costKey: string; scope: string } | null {
  const key = normalizeApiCostKey(api);
  const m = /^(\d{1,2})\.(\d{1,3})\.(\d{1,3})$/.exec(key);
  if (!m) return null;
  const group = Number(m[1]);
  if (group < 1 || group > 17) return null;
  const scope: Scope = group === 6 ? 'E' : group === 4 ? 'H' : group === 5 ? 'W' : group === 2 || group === 3 ? 'K' : 'B';
  const known = FILE_KEYS[key] ?? (group === 9 ? '223' : undefined);
  if (known) return { costKey: known, scope };
  if (group >= 4 && group <= 6) return m[2] === '0' ? null : { costKey: '228', scope };
  return { costKey: '242', scope };
}

const MAX_TEXT = 25;
const cutLabel = (k: string): string => (codeLabel('K', k) ?? k).slice(0, MAX_TEXT).trim();
/** Name der Kostenart in 25 Zeichen; sind gekürzte Namen gleich, steht die Nummer dahinter. */
function shortLabel(k: string): string {
  const cut = cutLabel(k);
  const twin = TABLES.K.some((e) => e.code !== k && cutLabel(e.code) === cut);
  return twin ? `${cut.slice(0, MAX_TEXT - k.length - 1).trim()} ${k}` : cut;
}

/**
 * Text für cost.text, wenn der Schlüssel allein die Kostenart nicht trägt (203 und
 * 201 sind beide x.0.1): der Name der Kostenart aus Tabelle K. Sonst undefined.
 */
export function costMarker(k: string, api: string): string | undefined {
  const code = canonicalCode('K', k) ?? k;
  return fileCostKey(api)?.costKey === code ? undefined : shortLabel(code);
}

/** Wie `fileCostKey`, beachtet aber den Namen der Kostenart in cost.text. */
export function fileCostKeyFor(api: string, text?: string): { costKey: string; scope: string; marker: boolean } | null {
  const base = fileCostKey(api);
  if (!base || !text) return base ? { ...base, marker: false } : null;
  const key = normalizeApiCostKey(api);
  const hit = TABLES.K.find(
    (e) => e.code !== base.costKey && shortLabel(e.code) === text.trim() && SCOPES.some((s) => apiCostKey(e.code, s) === key),
  );
  return hit ? { costKey: hit.code, scope: base.scope, marker: true } : { ...base, marker: false };
}

// --- Brennstoffe (Tabelle B ↔ Energieträger und Einheit) -------------------------

/** Einheiten nach der bved-Liste der ISO-Codes; GV = GJ, SRM = Schüttraummeter. */
const FUELS: [code: string, type: EnergySourceType, unit: string][] = [
  // je Energieträger steht die Vorgabe ohne Einheit zuerst
  ['111', 'LIGHT_FUEL_OIL', 'LTR'],
  ['112', 'LIGHT_FUEL_OIL', 'KGM'],
  ['119', 'LIGHT_FUEL_OIL', 'LTR'],
  ['122', 'COKE', 'KGM'],
  ['123', 'WOOD_PELLETS', 'KGM'],
  ['124', 'WOOD_PELLETS', 'TNE'],
  ['125', 'WOOD_PELLETS', 'KWH'],
  ['134', 'LIGHT_NATURAL_GAS', 'KWH'],
  ['133', 'LIGHT_NATURAL_GAS', 'MTQ'],
  ['135', 'LIGHT_NATURAL_GAS', 'MWH'],
  ['136', 'LIGHT_NATURAL_GAS', 'GV'],
  ['142', 'LOCAL_HEAT', 'KWH'],
  ['143', 'LOCAL_HEAT', 'MWH'],
  ['144', 'DISTRICT_HEATING', 'KWH'],
  ['145', 'DISTRICT_HEATING', 'MWH'],
  ['146', 'DISTRICT_HEATING', 'GV'],
  ['147', 'DISTRICT_HEATING', 'TNE'],
  ['148', 'DISTRICT_HEATING', 'MTQ'],
  ['151', 'LIQUID_GAS', 'LTR'],
  ['152', 'LIQUID_GAS', 'KGM'],
  ['153', 'LIQUID_GAS', 'MTQ'],
  ['154', 'LIQUID_GAS', 'KWH'],
  ['164', 'ELECTRICITY', 'KWH'],
  ['165', 'ELECTRICITY', 'MWH'],
  ['194', 'HEAVY_NATURAL_GAS', 'KWH'],
  ['193', 'HEAVY_NATURAL_GAS', 'MTQ'],
  ['195', 'HEAVY_NATURAL_GAS', 'MWH'],
  ['196', 'HEAVY_NATURAL_GAS', 'GV'],
  // Ster (Raummeter) hat keinen eigenen Code; MTQ ist die nächste Einheit
  ['197', 'WOOD', 'MTQ'],
  ['198', 'WOOD_AIRDRY', 'KGM'],
  ['199', 'WOOD_CHIPS', 'SRM'],
  ['211', 'WOOD_CHIPS', 'KGM'],
  ['200', 'GEOTHERMAL', 'KWH'],
  ['201', 'HEAVY_FUEL_OIL', 'LTR'],
  ['202', 'BROWN_COAL', 'KGM'],
  ['202', 'LIGNITE', 'KGM'],
  ['203', 'HARD_COAL', 'KGM'],
  ['205', 'BIO_GAS', 'KWH'],
  ['204', 'BIO_GAS', 'MTQ'],
  ['206', 'ELECTRICITY_FOR_HEAT_PUMP', 'KWH'],
  ['207', 'ELECTRICITY_FOR_HEAT_PUMP', 'MWH'],
  ['208', 'ELECTRICITY_FOR_HEAT_PUMP', 'GV'],
  ['209', 'SOLAR_ENERGY', 'KWH'],
];
/** Kokereigas kennt die API nicht: OTHER, nur die Einheit bleibt. */
const COKE_GAS: Record<string, string> = { '173': 'MTQ', '174': 'KWH', '175': 'MWH', '176': 'GV' };

export function apiFuel(fuelKey: string | undefined): { type: EnergySourceType; unit: string } {
  const hit = FUELS.find(([code]) => code === fuelKey);
  if (hit) return { type: hit[1], unit: hit[2] };
  return { type: 'OTHER', unit: COKE_GAS[fuelKey ?? ''] ?? 'KWH' };
}

/** Schlüssel aus Tabelle B; ohne Einheit die Vorgabe. `exact` = Einheit passt. */
export function fileFuel(type: string, unit?: string): { fuelKey: string; exact: boolean } | null {
  const all = FUELS.filter(([, t]) => t === type);
  if (all.length === 0) return null;
  const hit = unit ? all.find(([, , u]) => u === unit.toUpperCase()) : all[0];
  return { fuelKey: (hit ?? all[0]!)[0], exact: hit !== undefined };
}

/** Tabelle M ↔ Energieträger im Energiemix; der erste Eintrag ist die Vorgabe. */
const MIX: Record<string, EnergySourceType[]> = {
  '01': ['BROWN_COAL', 'LIGNITE'],
  '02': ['HARD_COAL', 'COKE'],
  '03': ['LIGHT_FUEL_OIL', 'HEAVY_FUEL_OIL'],
  '04': ['HEAVY_NATURAL_GAS', 'LIGHT_NATURAL_GAS'],
  '05': ['NUCLEAR_ENERGY'],
  '06': ['RENEWABLE', 'BIO_GAS', 'WOOD', 'WOOD_AIRDRY', 'WOOD_CHIPS', 'WOOD_PELLETS', 'GEOTHERMAL', 'SOLAR_ENERGY'],
};
export const apiMixCarrier = (code: string): EnergySourceType => MIX[code]?.[0] ?? 'OTHER';
export const fileMixCarrier = (type: string): string =>
  Object.entries(MIX).find(([, types]) => (types as string[]).includes(type))?.[0] ?? '99';

// --- Verteilschlüssel (Tabelle E ↔ V-Schlüssel) ------------------------------------

const ALLOCATIONS: [unitKey: string, v: string][] = [
  ['010', 'V02.01'],
  ['011', 'V02.02'],
  ['017', 'V02.04'],
  ['012', 'V01.01'],
  ['014', 'V01.02'],
  ['016', 'V04.02'],
  ['021', 'V03.01'],
  ['046', 'V03.02'],
  ['022', 'V03.04'],
  ['035', 'V03.06'],
  ['034', 'V03.08.02'],
  ['041', 'V03.09'],
  ['042', 'V03.08'],
  ['042', 'V03.08.01'],
  ['043', 'V03.07'],
  ['043', 'V03.07.01'],
  ['044', 'V03.07.02'],
];
export const apiAllocation = (unitKey: string): string | undefined => ALLOCATIONS.find(([e]) => e === unitKey)?.[1];
export const fileAllocation = (v: string): string | undefined => ALLOCATIONS.find(([, key]) => key === v)?.[0];
