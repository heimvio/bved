import { describe, expect, it } from 'vitest';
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
} from '../src/api/cost-keys.js';
import { TABLES } from '../src/tables.js';

const SCOPES = ['E', 'H', 'W', 'A', 'K', 'B'];

describe('Kostenschlüssel', () => {
  it.each([
    ['201', 'E', '6.0.1'],
    ['203', 'E', '6.0.1'],
    ['203', 'H', '4.0.1'],
    ['221', 'E', '6.2.16'],
    ['228', 'E', '6.2.7'],
    ['228', 'W', '5.1.2'],
    ['237', 'K', '2.0.3'],
    ['240', 'K', '2.0.3'], // Anhang: 2.1.1 (Abwasser)
    ['247', 'W', '5.1.6'], // Anhang: 5.1.3 (Betriebsstrom)
    ['238', 'W', '5.1.7'], // Anhang: „5.17“
    ['310', 'B', '17.2.2'],
  ])('%s mit Kennzeichen %s → %s', (k, scope, api) => {
    expect(apiCostKey(k, scope)).toBe(api);
  });

  it('kennt ohne Entsprechung keinen Ersatz', () => {
    expect(apiCostKey('221', 'B')).toBeNull();
    expect(apiCostKey('202', 'E')).toBeNull(); // Bestand, keine Rechnung
    expect(apiCostKey('xyz', 'E')).toBeNull();
    expect(fileCostKey('6.0.4')).toBeNull();
    expect(fileCostKey('18.0.1')).toBeNull();
    expect(fileCostKey('6.0')).toBeNull();
  });

  it('liest die Schreibweise 5.17 des Anhangs als 5.1.7', () => {
    expect(normalizeApiCostKey('5.17')).toBe('5.1.7');
    expect(fileCostKey('5.17')).toEqual({ costKey: '238', scope: 'W' });
  });

  it('macht Schlüssel ohne eigene Kostenart zum freien Text', () => {
    expect(fileCostKey('10.0.1')).toEqual({ costKey: '242', scope: 'B' });
    expect(fileCostKey('6.2.99')).toEqual({ costKey: '228', scope: 'E' });
  });

  it('x.0.1 ist 201, mit dem Namen der Kostenart 203', () => {
    expect(fileCostKeyFor('6.0.1')?.costKey).toBe('201');
    expect(fileCostKeyFor('6.0.1', costMarker('203', '6.0.1'))?.costKey).toBe('203');
    expect(fileCostKeyFor('6.0.1', 'Abschlag Mai')).toEqual({ costKey: '201', scope: 'E', marker: false });
  });

  it('führt jede zugeordnete Kostenart auf sich selbst zurück', () => {
    const wrong: string[] = [];
    let checked = 0;
    for (const { code } of TABLES.K) {
      for (const scope of SCOPES) {
        const api = apiCostKey(code, scope);
        if (!api) continue;
        checked++;
        const marker = costMarker(code, api);
        if (marker && marker.length > 25) wrong.push(`${code}/${scope}: Text zu lang`);
        const back = fileCostKeyFor(api, marker)?.costKey;
        if (back !== code) wrong.push(`${code}/${scope} → ${api} „${marker ?? ''}“ → ${back}`);
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect(wrong).toEqual([]);
  });
});

describe('Brennstoffe, Energiemix, Verteilschlüssel', () => {
  it('führt jeden Brennstoff zurück; die Ausnahmen sind benannt', () => {
    const lost = TABLES.B.filter(({ code }) => {
      const { type, unit } = apiFuel(code);
      return fileFuel(type, unit)?.fuelKey !== code;
    }).map((e) => e.code);
    // 119 ist ebenfalls Heizöl in Litern; 173–176 Kokereigas kennt die API nicht
    expect(lost).toEqual(['119', '173', '174', '175', '176']);
  });

  it('meldet eine Einheit, die Tabelle B nicht kennt', () => {
    expect(fileFuel('LIGHT_FUEL_OIL', 'MWH')).toEqual({ fuelKey: '111', exact: false });
    expect(fileFuel('OTHER', 'KWH')).toBeNull();
  });

  it('führt Energiemix und Verteilschlüssel zurück', () => {
    for (const { code } of TABLES.M) expect(fileMixCarrier(apiMixCarrier(code))).toBe(code);
    for (const { code } of TABLES.E) {
      const v = apiAllocation(code);
      if (v) expect(fileAllocation(v)).toBe(code);
    }
  });
});
