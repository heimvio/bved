// Hinweg an kleinen eigenen Daten: Nutzerwechsel, Leerstand, Lücken, Kosten ohne
// Entsprechung, Angaben nur der API, defekte Dateien und die Eingaben für Fehlerfälle.
// fehler/** erneuern: UPDATE_FIXTURES=1 npx vitest run test/api-input

import { describe, expect, it } from 'vitest';
import { operationsFromFiles, operationsFromZip, zipFromOperations } from '../src/api/files.js';
import { bundleFromOperations, exportFromOperations, operationsFromExport, type BvedOperations } from '../src/api/operations.js';
import { encodeUtf8 } from '../src/encoding.js';
import { buildExport, type BvedExportData } from '../src/export.js';
import { FIELD_TABLES } from '../src/fields.js';
import { TABLES } from '../src/tables.js';
import type { FieldDef, FieldValue } from '../src/types.js';
import { zipFiles } from '../src/zip.js';
import { GOLDEN_AT, golden } from './helpers.js';
import { codes, ctxOf, expectFixture, recordDiff, recordsOf, schemaProblems, source } from './api-input-helpers.js';
import { loadValidatorFromEnv } from './schema/specs.js';

const validator = loadValidatorFromEnv();
type F = Record<string, FieldValue>;

const ADDRESS = { street: 'Beispielweg 1', postalCode: '12345', city: 'Musterstadt' };
const user = (unit: string, ref: string, period: string, more: F = {}): F => ({
  providerRef: `999000001${unit}`,
  clientRef: ref,
  addressFlag: 1,
  userName1: `Nutzer ${ref}`,
  userStreet: ADDRESS.street,
  userPostalCode: ADDRESS.postalCode,
  userCity: ADDRESS.city,
  occupancyPeriod: period,
  vatFlag: 0,
  riskFlag: 0,
  changeFeeFlag: 0,
  vacancyFlag: 0,
  heatingShares: 50,
  heatingSharesUnit: '010',
  ...more,
});
const cost = (costKey: string, costScope: string, gross: number, net: number, more: F = {}): F => ({
  costKey,
  costScope,
  gross,
  net,
  invoiceDate: '2025-06-30',
  taxServiceKey: '00',
  fuelSeq: 'AKB'.includes(costScope) ? 0 : 1,
  ...more,
});

function example(M: F[], K: F[] = [cost('201', 'E', 1190, 1000, { quantity: 10000 })], B: F[] = [{ billingPeriod: '2025-01-01/2025-12-31', fuelSeq: 1, fuelKey: '194' }]): BvedExportData {
  const wrap = (list: F[]) => list.map((fields) => ({ fields }));
  return {
    property_id: 'beispiel',
    property_name: 'Beispielhaus',
    provider_id: '',
    customer_no: '4711',
    provider_key: '33',
    property_ref: '999000001',
    currency: 'EUR',
    period_start: '2025-01-01',
    period_end: '2025-12-31',
    records: { L: wrap([{ ...ADDRESS, billingPeriod: '2025-01-01/2025-12-31', objectNo: 'OBJ-1', vatMode: 3, riskFlag: 0, laborFlag: 0 }]), M: wrap(M), B: wrap(B), K: wrap(K) },
    findings: [],
  };
}
const YEAR = '2025-01-01/2025-12-31';

/** Hin und zurück: Operationen, Befunde beider Richtungen, Abweichungen je Feld. */
function roundTrip(data: BvedExportData) {
  const there = operationsFromExport(data);
  const back = zipFromOperations(there.operations, ctxOf(data), GOLDEN_AT);
  if (validator && !there.findings.some((f) => f.severity === 'error')) expect(schemaProblems(validator, there.operations)).toEqual([]);
  return { ...there, back: back.findings, diff: recordDiff(recordsOf(buildExport(data, GOLDEN_AT).files), recordsOf(back.files)) };
}

describe('Nutzer', () => {
  it('Nutzerwechsel mit Leerstand: ein vollständiger Stand je Wohnung', () => {
    const r = roundTrip(
      example([
        user('0001', 'A-1', '2025-01-01/2025-03-31'),
        user('0001', 'A-2', '2025-04-01/2025-05-31', { vacancyFlag: 1, addressFlag: 2, userName1: null, userStreet: null, userPostalCode: null, userCity: null, ownerName1: 'Eigentum GbR', ownerStreet: 'Allee 9', ownerPostalCode: '54321', ownerCity: 'Eigenheim' }),
        user('0001', 'A-3', '2025-06-01/2025-12-31'),
        user('0002', 'B-1', YEAR),
      ]),
    );
    expect(r.findings).toEqual([]);
    expect(r.diff).toEqual([]);
    expect(r.operations.setup.residentialunits.map((u) => u.currentbillingrecipient?.partnerPmnumber)).toEqual(['A-3', 'B-1']);
    expect(r.operations.onSiteRoles).toHaveLength(2);
    const first = r.operations.onSiteRoles[0]!.body;
    expect(first.partners.map((p) => p.partnerPmnumber)).toEqual(['A-1', 'A-2', 'A-3']);
    expect(first.billingcontracts!.map((c) => [c.validfrom, c.validto, c.vacancy, c.billingrecipient.owner])).toEqual([
      ['2025-01-01', '2025-03-31', false, false],
      ['2025-04-01', '2025-05-31', true, true],
      ['2025-06-01', undefined, false, false],
    ]);
  });

  it('Lücken werden als Leerstand gemeldet und verschwinden auf dem Rückweg', () => {
    const r = roundTrip(example([user('0001', 'A-1', '2025-02-01/2025-03-31'), user('0001', 'A-2', '2025-05-01/2025-11-30')]));
    expect(r.findings.map((f) => f.code)).toEqual(Array(3).fill('bved_api_occupancy_gap'));
    expect(r.operations.onSiteRoles[0]!.body.billingcontracts!.filter((c) => c.vacancy).map((c) => [c.validfrom, c.validto])).toEqual([
      ['2025-01-01', '2025-01-31'],
      ['2025-04-01', '2025-04-30'],
      ['2025-12-01', undefined],
    ]);
    expect(r.diff).toEqual([]);
  });

  it('Überschneidung wird in beiden Richtungen gemeldet', () => {
    const r = roundTrip(example([user('0001', 'A-1', '2025-01-01/2025-06-30'), user('0001', 'A-2', '2025-06-01/2025-12-31')]));
    expect(codes(r.findings)).toEqual(['bved_api_occupancy_overlap']);
    expect(codes(r.back)).toEqual(['bved_api_occupancy_overlap']);
    expect(r.diff).toEqual([]);
  });

  it('zwei Nutzer mit demselben Ordnungsbegriff bleiben zwei Nutzer', () => {
    const r = roundTrip(example([user('0001', 'WE1', '2025-01-01/2025-06-30', { userName1: 'Erste' }), user('0001', 'WE1', '2025-07-01/2025-12-31', { userName1: 'Zweite' })]));
    expect(r.operations.onSiteRoles[0]!.body.residentialunitPmnumber).toBe('WE1');
    expect(r.operations.onSiteRoles[0]!.body.partners.map((p) => p.name)).toEqual(['Erste', 'Zweite']);
    expect(new Set(r.operations.onSiteRoles[0]!.body.partners.map((p) => p.partnerPmnumber)).size).toBe(2);
    expect(r.diff).toEqual([]);
  });

  it('Gewerbe mit Leistungsgeber, Vorauszahlungen und allen Anteilen geht hin und zurück', () => {
    const r = roundTrip(
      example([
        user('0001', 'A-1', YEAR, {
          userName2: 'Laden im Erdgeschoss',
          vatFlag: 1,
          riskFlag: 1,
          changeFeeFlag: 1,
          supplierName1: 'Vermietung Muster',
          supplierStreet: 'Allee 9',
          supplierPostalCode: '54321',
          supplierCity: 'Eigenheim',
          supplierTaxIdFlag: 1,
          supplierTaxId: 'DE000000000',
          heatingPrepayGross: 1190,
          heatingPrepayNet: 1000,
          hotWaterPrepayGross: 238,
          hotWaterPrepayNet: 200,
          coldWaterPrepayGross: 107,
          coldWaterPrepayNet: 100,
          hotWaterShares: 40,
          hotWaterSharesUnit: '011',
          coldWaterShares: 3,
          allocation1Key: '010',
          allocation1Shares: 55,
          allocation2Key: '035',
          allocation2Shares: 2,
        }),
      ]),
    );
    expect(r.diff).toEqual([]);
    expect(codes(r.findings, 'error')).toEqual([]);
    expect(codes(r.findings, 'warning')).toEqual([]);
    expect(r.operations.billingInput!.body.billingrecipients![0]!.budgetpayments!.map((p) => p.type)).toEqual(['HEATING', 'HOT_WATER', 'ANCILLARY']);
  });

  it('Wohnung ohne Nummer des Messdienstes steht nur im Setup und sperrt', () => {
    const { operations, findings } = operationsFromExport(example([user('0000', 'A-1', YEAR), user('0000', 'B-1', YEAR)]));
    expect(operations.setup.residentialunits.map((u) => [u.residentialunitMscnumber, u.residentialunitPmnumber])).toEqual([
      [undefined, 'A-1'],
      [undefined, 'B-1'],
    ]);
    expect(operations.onSiteRoles).toEqual([]);
    expect(codes(findings, 'error')).toEqual(['bved_api_unit_no_missing']);
  });
});

describe('Kosten', () => {
  const one = [user('0001', 'A-1', YEAR)];

  it('gleicher Schlüssel, verschiedene Kostenart: Der Text trägt sie', () => {
    const K = [
      cost('201', 'E', 119, 100, { quantity: 10 }),
      cost('203', 'E', 238, 200, { quantity: 20, costLabel: 'Abschlag' }),
      cost('228', 'E', 119, 100, { costLabel: 'Notdienst', taxServiceKey: '13', laborAmount: 59.5 }),
      cost('221', 'E', 119, 100),
      cost('229', 'E', 119, 100),
      cost('237', 'K', 107, 100),
      cost('240', 'K', 107, 100),
      cost('241', 'A', 107, 100),
      cost('310', 'B', 119, 100),
    ];
    const data = example(one, K);
    data.records.L[0]!.fields['laborFlag'] = 1;
    const r = roundTrip(data);
    expect(r.diff).toEqual([]);
    expect(codes(r.findings)).toEqual(['bved_api_allocation_assumed']);
  });

  it('Kosten ohne Schlüssel sind ein Fehler mit Betrag, kein stiller Verlust', () => {
    const r = roundTrip(example(one, [cost('201', 'E', 119, 100, { quantity: 10 }), cost('221', 'B', 77.77, 65.35)]));
    const f = r.findings.filter((x) => x.severity === 'error');
    expect(f.map((x) => x.code)).toEqual(['bved_api_cost_key_unmapped']);
    expect(f[0]!.message).toContain('77.77');
  });

  it('Restbestand: negativ wie im Leitfaden oder positiv, in der Datei dieselbe Menge', () => {
    const B = [{ billingPeriod: YEAR, fuelSeq: 1, fuelKey: '111', startStockDate: '2025-01-01', startStockQty: 4000, startStockGross: 3600, startStockNet: 3025.21, endStockDate: '2025-12-31', endStockQty: 3000, endStockGross: 3050, endStockNet: 2563.03 }];
    const data = example(one, undefined, B);
    const r = roundTrip(data);
    expect(r.diff).toEqual([]);
    const stock = r.operations.billingInput!.body.energysources![0]!.stock!;
    expect(stock.map((s) => [s.type, s.quantity, s.amounts?.grossamount])).toEqual([
      ['INITIAL', 4000, 3600],
      ['REMAINING', -3000, -3050],
    ]);
    const positive = structuredClone(r.operations);
    const rest = positive.billingInput!.body.energysources![0]!.stock![1]!;
    rest.quantity = 3000;
    rest.amounts = { grossamount: 3050, netamount: 2563.03 };
    expect(exportFromOperations(positive, ctxOf(data)).data.records.B).toEqual(exportFromOperations(r.operations, ctxOf(data)).data.records.B);
  });

  it('Energiemix: ganze Prozente mit gleicher Summe, Rundung wird gemeldet', () => {
    const mix = { co2Kg: 100, co2CostGross: 11.9, co2CostNet: 10, co2Factor: 0.2, emissionKind: '02', mix1Carrier: '04', mix1Pct: 33.4, mix1Factor: 0.2, mix2Carrier: '06', mix2Pct: 33.3, mix2Factor: 0, mix3Carrier: '02', mix3Pct: 33.3, mix3Factor: 0.4 };
    const r = roundTrip(example(one, [cost('201', 'E', 119, 100, { quantity: 10, ...mix })]));
    expect(r.operations.billingInput!.body.energysources![0]!.energysourceinvoices![0]!.co2emission!.energymix!.map((m) => m.share)).toEqual([34, 33, 33]);
    expect(codes(r.findings)).toEqual(['bved_api_energy_mix_changed']);
    expect(r.diff).toEqual(['K1.mix1Pct: 33.4 → 34', 'K1.mix2Pct: 33.3 → 33', 'K1.mix3Pct: 33.3 → 33']);
  });
});

describe('Nichts geht still verloren', () => {
  const base = (): BvedExportData => {
    const d = example([user('0001', 'A-1', YEAR)], [cost('201', 'E', 119, 100, { quantity: 10, co2Kg: 100, co2CostGross: 11.9, co2CostNet: 10, co2Factor: 0.2, emissionKind: '02' })]);
    return d;
  };
  const sample = (f: FieldDef): FieldValue => {
    if (f.kind === 'date') return '2025-05-05';
    if (f.kind === 'period') return '2025-02-01/2025-03-31';
    if (f.kind === 'code') return f.table && f.table in TABLES ? (TABLES[f.table as keyof typeof TABLES]?.[1]?.code ?? '1') : '1'.padStart(f.length, '0');
    if (f.kind === 'id') return '7'.padStart(f.length, '0');
    return f.form === 'N' ? (f.length - (f.decimals ?? 0) > 1 ? 12 : 1) : 'X'.repeat(Math.min(f.length, 3));
  };
  const SKIP = new Set(['customerNo', 'providerRef', 'providerKey', 'currency', 'billingPeriod', 'occupancyPeriod', 'clientRef']);
  const fields = (['L', 'M', 'B', 'K'] as const).flatMap((type) =>
    FIELD_TABLES[type].filter((f) => !['recordType', 'version', 'filler', 'end'].includes(f.kind ?? '') && !SKIP.has(f.key)).map((f) => ({ type, f, name: `${type} ${f.no} ${f.key}` })),
  );

  it.each(fields)('$name', ({ type, f }) => {
    const data = base();
    const before = operationsFromExport(data).findings.length;
    data.records[type][0]!.fields[f.key] = sample(f);
    const { operations, findings } = operationsFromExport(data);
    const back = exportFromOperations(operations, ctxOf(data));
    const rec = back.data.records[type][0]?.fields ?? {};
    // Namenszeilen rücken auf, wenn davor eine leer ist; der Text bleibt
    const lines = /^(user|owner|supplier)Name\d$/.exec(f.key);
    const got = (lines ? [1, 2, 3, 4].map((i) => rec[`${lines[1]}Name${i}`]).find((v) => v === sample(f)) : rec[f.key]) ?? null;
    if (got !== sample(f)) expect(findings.length + back.findings.length, `${String(sample(f))} → ${String(got)} ohne Befund`).toBeGreaterThan(before);
  });
});

describe('Angaben, die nur die API kennt', () => {
  const data = example([user('0001', 'A-1', YEAR), user('0002', 'B-1', YEAR)]);
  const ctx = ctxOf(data);
  const build = (change: (o: BvedOperations) => void): BvedOperations => {
    const o = structuredClone(operationsFromExport(data).operations);
    change(o);
    return o;
  };

  it('Direktkosten und fremde Schlüssel sind Fehler', () => {
    const ops = build((o) => {
      const bi = o.billingInput!.body;
      bi.billingrecipients![0]!.directinvoices = [{ cost: { key: '6.2.7' }, amounts: { grossamount: 12.34 } }];
      bi.ancillaryinvoices = [{ cost: { key: '18.0.1' }, amounts: { grossamount: 5 }, allocationkey: 'V02.01' }];
    });
    expect(codes(exportFromOperations(ops, ctx).findings, 'error')).toEqual(['bved_api_cost_key_unmapped', 'bved_api_direct_invoice_lost']);
  });

  it('Auftrag für einen Nutzer ohne Vertrag ist ein Fehler', () => {
    const ops = build((o) => void (o.billingInput!.body.billingrecipients![0]!.partnerPmnumber = 'fremd'));
    expect(codes(exportFromOperations(ops, ctx).findings, 'error')).toEqual(['bved_api_recipient_unknown']);
  });

  it('Schlüssel ohne eigene Kostenart bleibt im Text erhalten', () => {
    const ops = build((o) => {
      o.billingInput!.body.ancillaryinvoices = [{ cost: { key: '10.0.1', text: 'Hecke' }, invoicedate: '2025-05-05', amounts: { grossamount: 119, netamount: 100, vatamount: 19, vatrate: 19, text: 'Hecke' }, allocationkey: 'V02.01' }];
    });
    const there = exportFromOperations(ops, ctx);
    expect(there.data.records.K.at(-1)!.fields).toMatchObject({ costKey: '242', costScope: 'B', costLabel: '10.0.1 Hecke' });
    expect(operationsFromExport(there.data).operations).toEqual(ops);
  });

  it('ergänzt brutto oder netto aus Steuerbetrag und Steuersatz', () => {
    const ops = build((o) => {
      o.billingInput!.body.heatingsysteminvoices = [
        { cost: { key: '6.2.16' }, amounts: { grossamount: 119, vatrate: 19 } },
        { cost: { key: '6.2.16' }, amounts: { netamount: 100, vatamount: 19 } },
      ];
    });
    const { data: d, findings } = exportFromOperations(ops, ctx);
    expect(d.records.K.slice(-2).map((k) => [k.fields['gross'], k.fields['net'], k.fields['invoiceDate']])).toEqual([
      [119, 100, '2025-12-31'],
      [119, 100, '2025-12-31'],
    ]);
    expect(codes(findings)).toEqual(['bved_api_invoice_date_assumed']);
  });

  it('Verträge außerhalb des Zeitraums bleiben draußen, laufende werden begrenzt', () => {
    const ops = build((o) => {
      const body = o.onSiteRoles[0]!.body;
      body.partners.push({ partnerPmnumber: 'A-0', name: 'Früher', commercial: 'UNKNOWN' });
      body.billingcontracts![0]!.validfrom = '2021-06-01';
      body.billingcontracts!.unshift({ validfrom: '2019-01-01', validto: '2021-05-31', vacancy: false, billingrecipient: { owner: false, partnerPmnumber: 'A-0' } });
    });
    const { data: d, findings } = exportFromOperations(ops, ctx);
    expect(d.records.M.map((m) => m.fields['occupancyPeriod'])).toEqual([YEAR, YEAR]);
    expect(codes(findings)).toEqual(['bved_api_contracts_outside_period']);
  });

  it('das Zwischenformat behält Kennung und Lage der Wohnung, E-Mail und Wohnungen ohne Nutzer', () => {
    const ops = build((o) => {
      o.setup.residentialunits[0]!.residentialunitPmnumber = 'WE-1';
      o.setup.residentialunits[0]!.positiontext = '1. OG links';
      o.onSiteRoles[0]!.body.residentialunitPmnumber = 'WE-1';
      o.onSiteRoles[0]!.body.partners[0]!.email = 'nutzer@example.org';
      o.setup.residentialunits.push({ residentialunitMscnumber: '0003', residentialunitPmnumber: 'WE-3', totalfloorspace: 70 });
    });
    const b = bundleFromOperations(ops, ctx);
    expect(b.units.map((u) => [u.externalRef, u.bvedUnitNo])).toEqual([
      ['WE-1', 1],
      ['B-1', 2],
      ['WE-3', 3],
    ]);
    expect(b.units[0]!.label).toBe('1. OG links');
    expect(b.units[2]!.areaSqm).toBe(70);
    expect(b.occupancies.map((o) => [o.unitRef, o.externalRef, o.email])).toEqual([
      ['WE-1', 'A-1', 'nutzer@example.org'],
      ['B-1', 'B-1', undefined],
    ]);
  });

  it('Zeichen außerhalb ISO 8859-15 werden in der Datei ersetzt und gemeldet, im Zwischenformat nicht', () => {
    const ops = build((o) => void (o.onSiteRoles[0]!.body.partners[0]!.name = 'Łucja Kovačić'));
    const z = zipFromOperations(ops, ctx, GOLDEN_AT);
    expect(codes(z.findings)).toEqual(['bved_api_charset']);
    expect(recordsOf(z.files).find((r) => r.type === 'M')!.fields['userName1']).toBe('Lucja Kovacic');
    expect(bundleFromOperations(ops, ctx).occupancies[0]!.names).toEqual(['Łucja Kovačić']);
  });
});

describe('Jeder Wert der Nachrichten wirkt auf Sätze oder Befunde', () => {
  const data = example(
    [user('0001', 'A-1', YEAR, { addressFlag: 3, ownerName1: 'Eigentum GbR', ownerStreet: 'Allee 9', supplierName1: 'Vermietung', supplierTaxId: 'DE000000000', heatingPrepayGross: 119, heatingPrepayNet: 100 })],
    [
      cost('203', 'E', 119, 100, { quantity: 10, costLabel: 'Abschlag', co2Kg: 100, co2CostGross: 11.9, co2CostNet: 10, co2Factor: 0.2, emissionKind: '02', mix1Carrier: '04', mix1Pct: 60, mix1Factor: 0.2, mix2Carrier: '06', mix2Pct: 40, mix2Factor: 0.1, usageGroup: '0001' }),
      cost('221', 'E', 119, 100, { taxServiceKey: '13', laborAmount: 50 }),
      cost('237', 'K', 107, 100),
    ],
    [{ billingPeriod: YEAR, fuelSeq: 1, fuelKey: '111', calorificValue: 10, primaryEnergyFactor: 1.1, startStockDate: '2025-01-01', startStockQty: 40, startStockGross: 36, startStockNet: 30.25, endStockDate: '2025-12-31', endStockQty: 30, endStockGross: 35.7, endStockNet: 30 }],
  );
  const ops = operationsFromExport(data).operations;
  // dazu Angaben, die nur die API kennt
  const unit = ops.setup.residentialunits[0]!;
  Object.assign(unit, { positiontext: 'links', floornumber: 2, doornumber: '7', description: 'Wohnung' });
  const roles = ops.onSiteRoles[0]!.body;
  Object.assign(roles.partners[0]!, { email: 'a@example.org', firstname: 'Vor', phonenumbers: [{ number: '000', type: 'OTHER' }], bankaccount: { iban: 'DE00' } });
  roles.consumptioninformationcontracts = [{ validfrom: '2025-01-01', partnerPmnumber: 'A-1' }];
  const bi = ops.billingInput!.body;
  bi.riskallocationdefaultpercentage = 2;
  bi.co2configuration = { condominium: true, totalfloorspace: 50, nonresidential: false, energyimprovementnotpossible: false, heatandhotwaterimprovementnotpossible: false, co2sharelandlord: 50, districtheatingconnection: '2024-05-01' };
  Object.assign(bi.energysources![0]!, { totalheatoutput: 5, performancefactor: 2 });
  bi.energysources![0]!.stock![0]!.co2emission = { quantity: 7, cost: { grossamount: 1 } };

  // Ohne Wirkung, und warum:
  const IGNORED = [
    /^setup\.residentialunits\.0\.currentbillingrecipient\./, // Hilfe beim Zuordnen, verbindlich ist OSR
    /^setup\.residentialunits\.0\.(total|heated)(floor|enclosed)space$/, // der Auftrag nennt die Anteile selbst
    /\.billingunitPmnumber$/, // Wiederholung aus dem Setup
    /\.email$|\.phonenumbers\.|\.bankaccount\.|\.consumptioninformationcontracts\./, // als Ganzes gemeldet
    /\.allocations\.\d\.description$/, // Erläuterung des Schlüssels
    /\.stock\.\d\.cost\.key$/, // Bestand gilt in der Datei dem Brennstoff
    /\.co2emission\.cost\.(vatrate|vatamount)$|\.(vatrate|vatamount)$/, // folgt aus brutto und netto
    /\.stock\.0\.co2emission\.cost\./, // mit der Menge als Ganzes gemeldet
  ];
  const leaves: string[] = [];
  const walk = (v: unknown, path: string): void => {
    if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k);
    else if (v !== undefined) leaves.push(path);
  };
  walk(ops, '');
  const result = (o: BvedOperations) => JSON.stringify(exportFromOperations(o, ctxOf(data)));
  const before = result(ops);

  it.each(leaves.filter((p) => !IGNORED.some((r) => r.test(p))))('%s', (path) => {
    const changed = structuredClone(ops);
    const keys = path.split('.');
    const last = keys.pop()!;
    const parent = keys.reduce<Record<string, unknown>>((o, k) => o[k] as Record<string, unknown>, changed as unknown as Record<string, unknown>);
    const v = parent[last];
    const iso = typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v);
    parent[last] = typeof v === 'number' ? v + 1 : typeof v === 'boolean' ? !v : iso ? '2025-02-03' : last === 'commercial' ? 'COMMERCIAL' : last === 'expectedvat' ? 'NET' : `${String(v)}9`;
    expect(result(changed)).not.toBe(before);
  });
});

describe('Dateien', () => {
  const dtm = golden('DTM310');
  const dtk = golden('DTK310');
  const text = (name: string, s: string) => ({ name, bytes: encodeUtf8(s) });

  it('defektes ZIP und defekte Dateien werfen nicht', () => {
    for (const bytes of [new Uint8Array(), encodeUtf8('kein zip'), zipFiles([dtm]).slice(0, 200)]) {
      const r = operationsFromZip(bytes);
      expect(r.operations).toBeNull();
      expect(codes(r.findings, 'error')).toEqual(['bved_api_zip_unreadable']);
    }
    const r = operationsFromZip(zipFiles([text('3-auftrag.json', '{"currency":'), text(dtm.name, 'Unsinn')]));
    expect(r.operations).toBeNull();
    expect(codes(r.findings, 'error')).toContain('bved_api_file_unreadable');
  });

  it('übergeht fremde Dateien und doppelte Inhalte mit Hinweis', () => {
    const clean = operationsFromFiles([dtm, dtk]);
    const r = operationsFromZip(zipFiles([dtm, dtk, golden('DTD310'), text('liesmich.txt', 'Hallo'), text('paket.json', '{"a":1}'), { name: 'kopie/' + dtm.name, bytes: dtm.bytes }]));
    expect(r.operations).toEqual(clean.operations);
    const extra = r.findings.filter((f) => f.code === 'bved_api_file_ignored' || f.code === 'bved_api_file_duplicate');
    expect(extra.map((f) => [f.severity, f.source?.file]).sort()).toEqual([
      ['warning', golden('DTD310').name],
      ['warning', 'kopie/' + dtm.name],
      ['warning', 'liesmich.txt'],
      ['warning', 'paket.json'],
    ].sort());
  });

  it('ein leeres oder nur fremdes ZIP ist ein Fehler', () => {
    const r = operationsFromZip(zipFiles([text('liesmich.txt', 'Hallo')]));
    expect(r.operations).toBeNull();
    expect(codes(r.findings, 'error')).toEqual(['bved_api_nothing_found']);
  });

  it('nur DTM: Stammdaten ohne Auftrag; nur DTK: Auftrag ohne sendbares Setup', () => {
    const m = operationsFromFiles([dtm]);
    expect(m.operations!.billingInput).toBeNull();
    expect(codes(m.findings)).toContain('bved_api_no_billing_input');
    const k = operationsFromFiles([dtk]);
    expect(k.operations!.setup.residentialunits).toEqual([]);
    expect(k.operations!.billingInput!.periodTo).toBe('2025-12-31');
    expect(codes(k.findings, 'warning')).toEqual(expect.arrayContaining(['bved_api_setup_empty', 'bved_api_vat_mode_assumed']));
  });

  it('zwei Liegenschaften in einem ZIP sind ein Fehler', () => {
    const other = buildExport(example([user('0001', 'A-1', YEAR)]), new Date(2026, 0, 16));
    expect(codes(operationsFromFiles([dtm, dtk, ...other.files]).findings, 'error')).toContain('bved_api_multiple_properties');
  });

  it('JSON: Auftrag ohne Umschlag und Nutzer als einzelne Nachrichten', () => {
    const { operations: ops } = operationsFromExport(example([user('0001', 'A-1', YEAR), user('0002', 'B-1', YEAR)]));
    const r = operationsFromFiles([text('a.json', JSON.stringify(ops.setup)), ...ops.onSiteRoles.map((o, i) => text(`n${i}.json`, JSON.stringify(o.body))), text('b.json', '﻿' + JSON.stringify(ops.billingInput!.body))]);
    expect(codes(r.findings)).toEqual(['bved_api_period_derived']);
    expect(r.operations).toEqual(ops);
    expect(operationsFromFiles([text('alles.json', JSON.stringify(ops))]).operations).toEqual(ops);
  });

  it('JSON: Auftrag allein nennt seine Liegenschaft nicht', () => {
    const { operations: ops } = operationsFromExport(example([user('0001', 'A-1', YEAR)]));
    const r = operationsFromFiles([text('b.json', JSON.stringify(ops.billingInput))]);
    expect(r.operations).toBeNull();
    expect(codes(r.findings, 'error')).toEqual(['bved_api_property_no_missing']);
  });
});

// Eingaben, die ein Server fachlich ablehnen soll; Ausgangsstand ist das Szenario gas.
describe('Eingaben für Fehlerfälle', () => {
  const gas = operationsFromExport(source<BvedExportData>('export_gas.json')).operations;
  const make = <T>(v: T, change: (c: T) => void): T => {
    const c = structuredClone(v);
    change(c);
    return c;
  };
  const CASES = [
    {
      name: 'zu-viele-wohnungen',
      file: '1-setup.json',
      schemaValid: true,
      expected: 'Das Setup nennt drei Wohnungen, die Liegenschaft hat zwei.',
      body: make(gas.setup, (s) => void s.residentialunits.push({ ...structuredClone(s.residentialunits[1]!), residentialunitMscnumber: '0003', currentbillingrecipient: { partnerPmnumber: 'UEBERZAEHLIG', name: 'Dritte Wohnung' } })),
    },
    {
      name: 'unbekannte-wohnung',
      file: '2-nutzer.json',
      schemaValid: true,
      expected: 'Wohnung 0099 gibt es in der Liegenschaft nicht.',
      body: [make(gas.onSiteRoles[0]!, (r) => void ((r.residentialUnit = '0099'), (r.body.residentialunitMscnumber = '0099')))],
    },
    {
      name: 'luecke-zwischen-nutzern',
      file: '2-nutzer.json',
      schemaValid: true,
      expected: 'In Wohnung 0001 fehlt vom 2025-04-01 bis 2025-04-30 ein Nutzer oder Leerstand.',
      body: [
        make(gas.onSiteRoles[0]!, (r) => {
          r.body.partners.push({ partnerPmnumber: 'NACHMIETER', name: 'Familie Nachmieter', commercial: 'UNKNOWN' });
          r.body.billingcontracts![0]!.validto = '2025-03-31';
          r.body.billingcontracts!.push({ validfrom: '2025-05-01', vacancy: false, billingrecipient: { owner: false, partnerPmnumber: 'NACHMIETER' } });
        }),
      ],
    },
    {
      name: 'falsche-kostengruppe',
      file: '3-auftrag.json',
      schemaValid: false,
      expected: 'Kaltwasser (2.0.3) steht bei den Heiznebenkosten; erlaubt sind dort nur die Gruppen 4, 5 und 6.',
      body: make(gas.billingInput!, (i) => void (i.body.heatingsysteminvoices![0]!.cost = { key: '2.0.3', text: 'Kaltwasser' })),
    },
    {
      name: 'zweites-send',
      file: '3-auftrag.json',
      schemaValid: true,
      expected: 'Nach gas/3-auftrag.json gesendet: Für den Zeitraum liegt schon ein Auftrag vor, dieser hat einen anderen Betrag.',
      body: make(gas.billingInput!, (i) => void (i.body.energysources![0]!.energysourceinvoices![0]!.amounts = { grossamount: 3100, vatamount: 494.96, netamount: 2605.04, vatrate: 19 })),
    },
  ];

  it.each(CASES)('$name', ({ name, file, body, schemaValid }) => {
    expectFixture(`fehler/${name}/${file}`, body);
    if (!validator) return;
    const roles = Array.isArray(body) ? body : [];
    const ops: BvedOperations = {
      ...gas,
      ...(file === '1-setup.json' ? { setup: body as BvedOperations['setup'] } : {}),
      ...(file === '2-nutzer.json' ? { onSiteRoles: roles } : {}),
      ...(file === '3-auftrag.json' ? { billingInput: body as BvedOperations['billingInput'] } : {}),
    };
    expect(schemaProblems(validator, ops).length === 0).toBe(schemaValid);
  });

  it('Übersicht der Fälle', () => {
    expectFixture('fehler/index.json', CASES.map(({ name, file, schemaValid, expected }) => ({ case: name, file: `${name}/${file}`, base: 'gas', schemaValid, expected })));
  });

  it('die Umwandlung in Dateien meldet Lücke und unbekannte Wohnung', () => {
    const ctx = { customerNo: '12801' };
    const of = (n: number) => exportFromOperations({ ...gas, onSiteRoles: CASES[n]!.body as BvedOperations['onSiteRoles'] }, ctx).findings;
    expect(codes(of(1))).toContain('bved_api_unit_unknown');
    expect(codes(of(2))).toContain('bved_api_occupancy_gap');
  });
});

it.skipIf(validator)('Schemaprüfung übersprungen: BVED_SPEC_DIR zeigt auf keinen Ordner mit den Spezifikationen', () => {
  expect(validator).toBeNull();
});
