// Einzelfälle des Abrechnungsergebnisses mit eigenen kleinen Daten und das
// Beispiel aus dem Leitfaden der API (zur Laufzeit aus BVED_SPEC_DIR gelesen).

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { OutboundData, OutboundLine, OutboundUser } from '../src/outbound.js';
import { containedBlocks, COST_BLOCK_BY_KEY, COST_KEY_BY_BLOCK, resultFromOutbound } from '../src/api/result.js';
import { importFromResult, resultDocuments } from '../src/api/result-import.js';
import type { BillingBalance, BillingResultResponse, CostBlock, IndividualBillingResult } from '../src/api/types-result.js';
import type { Finding } from '../src/types.js';
import { loadValidatorFromEnv, SPEC_DIR } from './schema/specs.js';

const validator = loadValidatorFromEnv();
const RESPONSE = { api: 'br', operationId: 'getAvailableBillingresultsForPeriod', part: 'response', status: 200 } as const;

/** Streng gegen das echte Schema, wenn es da ist. */
function checked(r: BillingResultResponse): BillingResultResponse {
  if (validator) expect(validator.validate(RESPONSE, r, { mode: 'out' }).messages).toEqual([]);
  return r;
}

const line = (cost_key: string, gross: number | null, more: Partial<OutboundLine> = {}): OutboundLine => ({
  cost_key,
  gross,
  net: null,
  consumption: null,
  consumption_unit_key: null,
  estimate_flag: null,
  ...more,
});
const user = (more: Partial<OutboundUser> = {}): OutboundUser => ({
  bved_unit_no: 1,
  external_ref: 'A-1',
  period_end: '2025-12-31',
  name: 'Muster',
  lines: [],
  s35a: [],
  documents: [],
  ...more,
});
const outbound = (users: OutboundUser[], more: Partial<OutboundData> = {}): OutboundData => ({
  customer_no: '1',
  property_no: 42,
  period_start: '2025-01-01',
  period_end: '2025-12-31',
  users,
  ...more,
});
const convert = (users: OutboundUser[], opts: Parameters<typeof resultFromOutbound>[1] = {}) => {
  const r = resultFromOutbound(outbound(users), { billingDate: '2026-01-15', ...opts });
  checked(r.result);
  return r;
};

const balance = (costblock: CostBlock, gross: number, prepaid?: number): BillingBalance => ({
  costblock,
  totalcosts: { amounts: { grossamount: gross } },
  ...(prepaid !== undefined ? { budgetpayments: { costblock, amounts: { grossamount: prepaid } } } : {}),
  balances: { amounts: { grossamount: Math.round((gross - (prepaid ?? 0)) * 100) / 100 } },
});
const individual = (billingbalances: BillingBalance[], more: Partial<IndividualBillingResult> = {}): IndividualBillingResult => ({
  residentialunitMscnumber: '0001',
  billingrecipient: { partnerPmnumber: 'A-1' },
  usageperiod: { from: '2025-01-01', to: '2025-12-31' },
  billingbalances,
  ...more,
});
const response = (individualbillingresults: IndividualBillingResult[]): BillingResultResponse =>
  checked({
    billingunitMscnumber: '000000042',
    billingdate: '2026-01-15',
    billingperiod: { from: '2025-01-01', to: '2025-12-31' },
    individualbillingresults,
    totalbillingresult: {},
  });

const codes = (f: Finding[]) => f.map((x) => `${x.severity} ${x.code}`);
const amounts = (p: ReturnType<typeof importFromResult>) => p.lines.map((l) => [l.cost_key, l.gross]);

describe('Zuordnung der Kosten', () => {
  it('jeder Block führt zu einer Kostenart, die wieder zu ihm gehört', () => {
    for (const [block, key] of Object.entries(COST_KEY_BY_BLOCK)) expect(COST_BLOCK_BY_KEY[key]).toBe(block);
  });

  it('containedBlocks nennt nur die nächste vorhandene Ebene', () => {
    expect(containedBlocks('OVERALL', ['OVERALL', 'HEATING_HOT_WATER', 'HEATING', 'COLD_WATER'])).toEqual([
      'HEATING_HOT_WATER',
      'COLD_WATER',
    ]);
    expect(containedBlocks('HEATING', ['OVERALL', 'HEATING'])).toEqual([]);
  });

  it('Kostenart ohne Block ist ein Fehler mit Betrag, nicht still weg', () => {
    const r = convert([user({ lines: [line('234', 100), line('251', 25)] })]);
    const f = r.findings.find((x) => x.code === 'bved_api_cost_key_unmapped');
    expect(f).toMatchObject({ severity: 'error' });
    expect(f!.message).toContain('25');
    expect(r.result.individualbillingresults[0]!.billingbalances).toHaveLength(1);
  });

  it('Saldo ist ohne Vorauszahlung gleich den Kosten, auch wenn Netto oder Brutto fehlt', () => {
    const r = convert([user({ lines: [line('235', 100, { net: 80 }), line('232', 10), line('234', null), line('240', 50, { net: 45, risk_gross: 1 })] })]);
    expect(r.result.individualbillingresults[0]!.billingbalances).toEqual([
      { costblock: 'HOT_WATER', totalcosts: { amounts: { grossamount: 110 } }, balances: { amounts: { grossamount: 110 } } },
      { costblock: 'HEATING', totalcosts: { amounts: {} }, balances: { amounts: {} } },
      {
        costblock: 'COLD_WATER',
        totalcosts: { amounts: { grossamount: 50, netamount: 45 } },
        riskallocation: { amounts: { grossamount: 1 } },
        balances: { amounts: { grossamount: 50, netamount: 45 } },
      },
    ]);
    expect(codes(r.findings)).toEqual(expect.arrayContaining(['warning bved_api_net_incomplete', 'warning bved_api_amount_missing']));
    expect(importFromResult(r.result).lines[2]).toMatchObject({ risk_gross: 1, balance_gross: null });
  });

  it('fremde Währung ist ein Fehler, ungültige Nummern werfen', () => {
    const opts = { billingDate: '2026-01-15' };
    expect(codes(resultFromOutbound(outbound([], { currency: 'CHF' }), opts).findings)).toEqual(['error bved_api_currency_lost']);
    expect(() => resultFromOutbound(outbound([], { property_no: '1234567890' }), opts)).toThrow(/property_no/);
    expect(() => convert([user({ bved_unit_no: 0 })])).toThrow(/bved_unit_no/);
    expect(() => convert([user({ external_ref: 'x'.repeat(21) })])).toThrow(/1–20 Zeichen/);
  });
});

describe('Nutzerwechsel', () => {
  const users = [
    user({ external_ref: 'A-1b', period_end: '2025-12-31', lines: [line('234', 60)] }),
    user({ external_ref: 'A-1a', period_end: '2025-02-28', lines: [line('234', 40)] }),
    user({ bved_unit_no: 2, external_ref: 'A-2', lines: [line('234', 70)] }),
  ];

  it('Beginn folgt aus dem Vornutzer derselben Wohnung, sonst aus dem Abrechnungszeitraum', () => {
    const r = convert(users);
    expect(r.result.individualbillingresults.map((x) => [x.billingrecipient.partnerPmnumber, x.usageperiod])).toEqual([
      ['A-1a', { from: '2025-01-01', to: '2025-02-28' }],
      ['A-1b', { from: '2025-03-01', to: '2025-12-31' }],
      ['A-2', { from: '2025-01-01', to: '2025-12-31' }],
    ]);
    expect(codes(r.findings)).toContain('info bved_api_usage_from_derived');
  });

  it('usageFrom geht vor; null heißt ableiten', () => {
    const r = convert(users, { usageFrom: (u) => (u.external_ref === 'A-1b' ? '2025-04-15' : null) });
    expect(r.result.individualbillingresults.map((x) => x.usageperiod.from)).toEqual(['2025-01-01', '2025-04-15', '2025-01-01']);
    expect(() => convert(users, { usageFrom: () => '2025-06-01' })).toThrow(/beginnt erst/);
  });

  it('die Übernahme trennt die Nutzer nach Ende, Ordnungsbegriff und Nutzer-Folge', () => {
    const docs = [{ file_name: 'b.pdf', kind: 'HKA' as const }];
    const p = importFromResult(convert(users.map((u, i) => (i === 0 ? { ...u, documents: docs } : u))).result);
    expect(p.lines.map((l) => [l.unit_no, l.client_ref, l.period_end, l.gross])).toEqual([
      [1, 'A-1a', '2025-02-28', 40],
      [1, 'A-1b', '2025-12-31', 60],
      [2, 'A-2', '2025-12-31', 70],
    ]);
    expect(p.unit_refs.map((u) => [u.provider_ref, u.client_ref])).toEqual([
      ['0000000420001', 'A-1a'],
      ['0000000420001', 'A-1b'],
      ['0000000420002', 'A-2'],
    ]);
    expect(p.documents[0]).toMatchObject({ user_seq: 2, provider_ref_ext: '000000042000000012', image_path: 'b.pdf' });
    expect(codes(p.findings)).not.toContain('warning bved_api_recipients_same_period');
  });

  it('mehrere Empfänger derselben Wohnung und Zeit bleiben getrennt und werden gemeldet', () => {
    const p = importFromResult(
      response([
        individual([balance('HEATING', 70)]),
        individual([balance('HEATING', 30)], { billingrecipient: { partnerPmnumber: 'E-1', name: 'Muster', firstname: 'Eva' } }),
      ]),
    );
    expect(p.lines.map((l) => [l.client_ref, l.gross, l.name_info])).toEqual([
      ['A-1', 70, null],
      ['E-1', 30, 'Eva Muster'],
    ]);
    expect(codes(p.findings)).toEqual(['warning bved_api_recipients_same_period']);
  });
});

describe('§ 35a EStG', () => {
  const s35a = (more: object = {}) => ({
    cost_key: '221',
    cost_label: 'Wartung',
    tax_service_key: '13',
    invoice_gross: 200,
    user_share: 50,
    user_pct: 25,
    labor_amount: 120,
    user_labor_share: 30,
    ...more,
  });
  const through = (more: object = {}, opts: Parameters<typeof resultFromOutbound>[1] = {}) => {
    const out = convert([user({ lines: [line('234', 100)], s35a: [s35a(more)] })], opts);
    return { out, back: importFromResult(out.result) };
  };

  it('Rechnung, Lohn und Lohnanteil kommen an, der Nutzeranteil wird errechnet', () => {
    const { out, back } = through();
    expect(out.result.individualbillingresults[0]!.wagecosts).toEqual([
      {
        costkey: '6.2.16',
        costtext: 'Wartung',
        amounts: { grossamount: 200 },
        totalwageamount: { amount: 120, wagetype: 'PAR35A_ABS3' },
        individualwageamount: { amount: 30, wagetype: 'PAR35A_ABS3' },
      },
    ]);
    expect(back.s35a[0]).toMatchObject({ ...s35a(), period_end: '2025-12-31' });
    expect(codes(back.findings)).toEqual(['info bved_api_s35a_share_derived']);
  });

  it.each([
    ['11', 'PAR35A_ABS1'],
    ['12', 'PAR35A_ABS2'],
  ])('Leistungsart %s ↔ %s', (tax_service_key, wagetype) => {
    const { out, back } = through({ tax_service_key });
    expect(out.result.individualbillingresults[0]!.wagecosts![0]!.individualwageamount.wagetype).toBe(wagetype);
    expect(back.s35a[0]!.tax_service_key).toBe(tax_service_key);
  });

  it('meldet, wenn der Nutzeranteil nicht aus dem Lohn folgt', () => {
    expect(codes(through({ user_share: 70, user_pct: 35 }).out.findings)).toContain('warning bved_api_s35a_share_lost');
  });

  it('242 hat keinen API-Schlüssel: entfällt mit Meldung, außer der Aufrufer nennt einen', () => {
    const lost = through({ cost_key: '242' });
    expect(lost.back.s35a).toEqual([]);
    expect(codes(lost.out.findings)).toContain('warning bved_api_s35a_lost');
    const given = through({ cost_key: '242' }, { wageCostKey: () => '2.0.3' });
    expect(given.out.result.individualbillingresults[0]!.wagecosts![0]!.costkey).toBe('2.0.3');
    expect(given.back.s35a[0]).toMatchObject({ cost_key: '237', cost_label: 'Wartung' });
    expect(codes(given.out.findings)).toContain('info bved_api_s35a_key_changed');
  });

  it('liest fremde Schlüssel: Messdienstkosten, nach Gruppe, unbekannt, unvollständig', () => {
    const w = (costkey: string) => ({
      costkey,
      costtext: 'Text',
      amounts: { grossamount: 100 },
      totalwageamount: { amount: 50, wagetype: 'PAR35A_ABS3' as const },
      individualwageamount: { amount: 5, wagetype: 'PAR35A_ABS3' as const },
    });
    const p = importFromResult(
      response([
        individual([balance('HEATING', 1)], {
          wagecosts: [w('18.0.1'), w('6.99.1'), w('10.99.1'), w('99.0.1'), { ...w('18.0.1'), individualwageamount: {}, totalwageamount: {} }],
        }),
      ]),
    );
    expect(p.s35a.map((s) => [s.cost_key, s.tax_service_key, s.user_labor_share, s.user_share])).toEqual([
      ['227', '13', 5, 10],
      ['228', '13', 5, 10],
      ['242', '13', 5, 10],
      [null, '13', 5, 10],
      ['227', null, null, null],
    ]);
    expect(codes(p.findings).filter((c) => !c.endsWith('share_derived'))).toEqual([
      'warning bved_api_cost_key_generic',
      'warning bved_api_cost_key_unknown',
      'warning bved_api_s35a_incomplete',
    ]);
  });
});

describe('CO2', () => {
  it('Summe je Empfänger; eine Summenzeile neben ihren Teilen zählt nicht doppelt', () => {
    const c = (a: number, n: number, t?: number) => ({
      co2_allocated_gross: a,
      co2_not_allocated_gross: n,
      ...(t !== undefined ? { co2_tenant_gross: t } : {}),
    });
    const r = convert([user({ lines: [line('231', 150, c(15, 5, 3)), line('234', 100, c(10, 3, 2)), line('235', 50, c(5, 2, 1))] })]).result;
    expect(r.individualbillingresults[0]!.co2costs).toEqual({
      allocatedcosts: { amounts: { grossamount: 15 } },
      unallocatedcosts: { amounts: { grossamount: 5 } },
      tenantshare: { amounts: { grossamount: 3 } },
    });
    const p = importFromResult(r);
    expect(amounts(p)).toEqual([
      ['234', 100],
      ['235', 50],
    ]);
    expect(p.lines[0]).toMatchObject({ co2_allocated_gross: 15, co2_unallocated_gross: 5, co2_tenant_gross: 3 });
    expect(p.lines[1]).toMatchObject({ co2_allocated_gross: null, co2_unallocated_gross: null, co2_tenant_gross: null });
  });

  it('fehlender Betrag bleibt leer statt 0, ohne CO2 gibt es kein co2costs', () => {
    const r = convert([user({ lines: [line('234', 100, { co2_allocated_gross: 10 })] }), user({ bved_unit_no: 2, lines: [line('234', 1)] })]).result;
    expect(r.individualbillingresults[0]!.co2costs).toEqual({ allocatedcosts: { amounts: { grossamount: 10 } }, unallocatedcosts: {} });
    expect(r.individualbillingresults[1]).not.toHaveProperty('co2costs');
    expect(importFromResult(r).lines[0]).toMatchObject({ co2_allocated_gross: 10, co2_unallocated_gross: null });
  });
});

describe('Verbrauch', () => {
  const back = (more: Partial<OutboundLine>) => {
    const out = convert([user({ lines: [line('234', 100, more)] })]);
    return { c: out.result.individualbillingresults[0]!.consumptions, l: importFromResult(out.result).lines[0]!, f: codes(out.findings) };
  };

  it.each([
    ['1', 'ESTIMATION', '1'],
    ['2', 'ESTIMATION_LASTYEAR', '2'],
    ['7', 'ESTIMATION_ETC', '1'], // Methode geht verloren, gemeldet
    ['011', 'READING_MAIN', '11'],
    ['12', 'READING_INTERMEDIATE', '12'],
    [null, 'READING', null],
  ])('Kennzeichen %s → %s → %s', (estimate_flag, readingtype, again) => {
    const r = back({ consumption: 12.345, consumption_unit_key: '030', estimate_flag });
    expect(r.c).toEqual([{ service: 'HEATING', amount: 12.345, unitofmeasure: 'HCU', readingtype }]);
    expect(r.l).toMatchObject({ consumption: 12.345, consumption_unit_key: '030', estimate_flag: again });
    expect(r.f.includes('info bved_api_estimate_method_lost')).toBe(estimate_flag === '7');
  });

  it('Einheit ohne Entsprechung und Aufteilung nach Gradtagen werden gemeldet', () => {
    const r = back({ consumption: 5, consumption_unit_key: '032', estimate_flag: '14' });
    expect(r.c).toBeUndefined();
    expect(r.f).toEqual(expect.arrayContaining(['warning bved_api_consumption_lost', 'info bved_api_estimate_method_lost']));
  });

  it('liest mehrere Angaben je Art: gleiche Einheit addiert, teils geschätzt = Teilschätzung', () => {
    const p = importFromResult(
      response([
        individual([balance('HEATING', 1), balance('HOT_WATER', 1)], {
          consumptions: [
            { service: 'HEATING', amount: 10.1, unitofmeasure: 'HCU', readingtype: 'READING' },
            { service: 'HEATING', amount: 20.2, unitofmeasure: 'HCU', readingtype: 'ESTIMATION' },
            { service: 'HOT_WATER', amount: 500, unitofmeasure: 'KWH' },
            { service: 'HOT_WATER', amount: 9, unitofmeasure: 'M3' },
            { service: 'COLD_WATER', amount: 30, unitofmeasure: 'M3' },
          ],
        }),
      ]),
    );
    expect(p.lines.map((l) => [l.consumption, l.consumption_unit_key, l.estimate_flag])).toEqual([
      [30.3, '030', '5'],
      [9, '003', null],
    ]);
    expect(codes(p.findings)).toEqual([
      'info bved_api_consumption_summed',
      'info bved_api_consumption_unit_ignored',
      'info bved_api_consumption_unassigned',
    ]);
  });
});

describe('Blöcke, die einander enthalten', () => {
  const read = (b: BillingBalance[]) => {
    const p = importFromResult(response([individual(b)]));
    return { lines: amounts(p), codes: codes(p.findings), p };
  };

  it('nur Gesamtblock: der Betrag kommt an, als Fehler gemeldet', () => {
    const out = convert([user({ lines: [line('230', 900, { net: 800, co2_allocated_gross: 5 })] })]).result;
    expect(out.individualbillingresults[0]!.billingbalances.map((b) => b.costblock)).toEqual(['OVERALL']);
    const p = importFromResult(out);
    expect(p.lines).toHaveLength(1);
    expect(p.lines[0]).toMatchObject({ cost_key: '230', gross: 900, net: 800, co2_allocated_gross: 5 });
    expect(codes(p.findings)).toEqual(['error bved_api_costs_undivided']);
  });

  it('Gesamtblock neben allen Teilen entfällt', () => {
    const r = read([balance('OVERALL', 180), balance('HEATING_HOT_WATER', 150), balance('HEATING', 100), balance('HOT_WATER', 50), balance('COLD_WATER', 30)]);
    expect(r.lines).toEqual([['234', 100], ['235', 50], ['240', 30]]);
    expect(r.codes).toEqual([]);
  });

  it('was die Teile nicht erklären, bleibt als Rest', () => {
    const r = read([balance('OVERALL', 200), balance('HEATING', 100), balance('HOT_WATER', 50)]);
    expect(r.lines).toEqual([['230', 50], ['234', 100], ['235', 50]]);
    expect(r.codes).toEqual(['warning bved_api_block_remainder']);
    // Ohne Warmwasser steckt Wärme im Rest: so nicht abrechenbar.
    expect(read([balance('HEATING_HOT_WATER', 150), balance('HEATING', 100)]).codes).toEqual(['error bved_api_block_remainder']);
  });

  it('Teile größer als das Ganze: die Teile gelten, Fehler', () => {
    const r = read([balance('ANCILLARY', 20), balance('COLD_WATER', 30)]);
    expect(r.lines).toEqual([['240', 30]]);
    expect(r.codes).toEqual(['error bved_api_block_sum_mismatch']);
  });

  it('wiederholter Block wird addiert, unbekannter gemeldet', () => {
    expect(read([balance('HEATING', 60), balance('HEATING', 40)])).toMatchObject({
      lines: [['234', 100]],
      codes: ['warning bved_api_cost_block_repeated'],
    });
    const foreign = response([individual([balance('HEATING', 60)])]);
    foreign.individualbillingresults[0]!.billingbalances.push(balance('GARDEN' as CostBlock, 5));
    expect(codes(importFromResult(foreign).findings)).toEqual(['error bved_api_cost_block_unknown']);
  });

  it('Vorauszahlung und Saldo des Messdienstes kommen mit, ein falscher Saldo wird gemeldet', () => {
    const r = read([balance('HEATING', 100, 120)]);
    expect(r.p.lines[0]).toMatchObject({ gross: 100, prepayment_gross: 120, balance_gross: -20 });
    expect(r.codes).toEqual([]);
    const wrong = { ...balance('HEATING', 100, 120), balances: { amounts: { grossamount: 20 } } };
    expect(read([wrong]).codes).toEqual(['warning bved_api_balance_mismatch']);
  });

  it('neue Vorauszahlung: auf den Monat umgerechnet, ohne passende Zeile gemeldet', () => {
    const pay = (costblock: CostBlock, grossamount: number, period?: number) => ({ costblock, amounts: { grossamount }, ...(period ? { period } : {}) });
    const p = importFromResult(
      response([individual([balance('HEATING', 100), balance('HOT_WATER', 10)], { newbudgetpayments: [pay('HEATING', 30, 4), pay('HOT_WATER', 5, 12), pay('OVERALL', 15, 12)] })]),
    );
    expect(p.lines.map((l) => l.new_prepayment_gross)).toEqual([10, 5]);
    expect(codes(p.findings)).toEqual(['info bved_api_new_prepayment_converted', 'info bved_api_new_prepayment_ignored']);
  });
});

describe('leeres und lückenhaftes Ergebnis', () => {
  it('ohne Nutzer: gültige Antwort, leere Payload, Meldung', () => {
    const p = importFromResult(convert([]).result);
    expect(p).toMatchObject({ period_start: '2025-01-01', period_end: '2025-12-31', unit_refs: [], lines: [], s35a: [], documents: [] });
    expect(codes(p.findings)).toEqual(['warning bved_api_result_empty']);
  });

  it('fehlende Pflichtfelder brechen das Lesen nicht ab', () => {
    const p = importFromResult({
      billingunitMscnumber: '000000042',
      individualbillingresults: [{}, { residentialunitMscnumber: '0001', billingbalances: [{ costblock: 'HEATING' }] }],
    } as unknown as BillingResultResponse);
    expect(p.lines).toHaveLength(1);
    expect(p.lines[0]).toMatchObject({ unit_no: 1, cost_key: '234', gross: null, period_end: null });
    expect(codes(p.findings)).toEqual([
      'error bved_api_unit_missing',
      'warning bved_api_recipient_ref_missing',
      'error bved_api_usage_period_missing',
      'error bved_api_amount_missing',
    ]);
    expect(importFromResult({} as BillingResultResponse).lines).toEqual([]);
  });

  it('Brutto oder Netto folgt aus dem Steuerbetrag', () => {
    const b = balance('HEATING', 119);
    b.totalcosts = { amounts: { netamount: 100, vatamount: 19 } };
    expect(importFromResult(response([individual([b])])).lines[0]).toMatchObject({ gross: 119, net: 100 });
  });
});

describe('Dokumente', () => {
  it('Id vom Aufrufer oder aus den Daten, andere Arten als OTHER', () => {
    const docs = [
      { file_name: 'a.pdf', kind: 'HKA' as const, document_id: 'id-a' },
      { file_name: 'b.pdf', kind: 'BKA' as const },
    ];
    const r = convert([user({ lines: [line('234', 1)], documents: docs })], {
      documentId: (_u, d) => (d.file_name === 'b.pdf' ? 'id-b' : null),
    });
    expect(r.result.individualbillingresults[0]!.billingdocuments).toEqual([
      { number: 1, doctype: 'HKA-E', filename: 'a.pdf', id: 'id-a' },
      { number: 2, doctype: 'OTHER', filename: 'b.pdf', id: 'id-b' },
    ]);
    expect(codes(r.findings)).toContain('info bved_api_document_kind_lost');
    expect(importFromResult(r.result).documents.map((d) => [d.doc_kind, d.image_path, d.page])).toEqual([
      ['HKA', 'a.pdf', 0],
      [null, 'b.pdf', 0],
    ]);
  });

  it('gleiche Dateinamen verschiedener Nutzer bleiben unterscheidbar', () => {
    const doc = (id: string, filename?: string) => ({ id, doctype: 'HKA-E', ...(filename ? { filename } : {}) });
    const r = response([
      individual([balance('HEATING', 1)], { billingdocuments: [doc('x/1', 'Abrechnung.pdf'), doc('n')] }),
      individual([balance('HEATING', 1)], { residentialunitMscnumber: '0002', billingdocuments: [doc('x2', 'abrechnung.pdf')] }),
    ]);
    r.totalbillingresult = { billingdocuments: [{ id: 'g', doctype: 'HKA-G', filename: 'gesamt.pdf' }] };
    expect(resultDocuments(r).map((d) => [d.id, d.image_path, d.individual])).toEqual([
      ['x/1', 'x_1_Abrechnung.pdf', 1],
      ['n', 'n', 1],
      ['x2', 'x2_abrechnung.pdf', 2],
      ['g', 'gesamt.pdf', null],
    ]);
    const p = importFromResult(r);
    expect(p.documents.map((d) => [d.unit_no, d.image_path])).toEqual([
      [1, 'x_1_Abrechnung.pdf'],
      [1, 'n'],
      [2, 'x2_abrechnung.pdf'],
    ]);
    expect(codes(p.findings)).toContain('info bved_api_result_total_ignored');
  });
});

/** Das vollständige Ergebnis aus dem Textauszug des Leitfadens: Seitenfuß und Umbrüche in Texten entfernt. */
function guideExample(dir: string): BillingResultResponse {
  const name = readdirSync(dir, { recursive: true, encoding: 'utf8' }).find((f) => /leitfaden.*billing-result.*\.txt$/i.test(f));
  if (!name) throw new Error(`Leitfaden billing-result (.txt) fehlt in ${dir}`);
  const text = readFileSync(join(dir, name), 'utf8')
    .replace(/\f/g, '\n')
    .split('\n')
    .filter((l) => !/^\s*(bved e\.V\. ·|ERP-Implementierungsleitfaden —)/.test(l))
    .join('\n');
  const start = text.lastIndexOf('{', text.indexOf('"individualbillingresults": ['));
  // Vor der Liste steht billingperiod {…}: bis zur Klammer der Antwort zurück.
  const open = text.lastIndexOf('{', start - 1);
  let depth = 0;
  let quoted = false;
  let json = '';
  for (let i = open; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') quoted = !quoted;
    if (quoted && ch === '\n') {
      while (/\s/.test(text[i + 1] ?? '')) i++;
      continue;
    }
    json += ch;
    if (quoted) continue;
    if (ch === '{') depth++;
    if (ch === '}' && --depth === 0) break;
  }
  return JSON.parse(json) as BillingResultResponse;
}

describe.skipIf(!SPEC_DIR)('Beispiel des Leitfadens (braucht BVED_SPEC_DIR)', () => {
  it('besteht das Schema und lässt sich übernehmen', () => {
    const r = checked(guideExample(SPEC_DIR!));
    const one = r.individualbillingresults[0]!;
    const p = importFromResult(r);
    expect(p.lines.map((l) => l.cost_key)).toEqual(['234', '244']);
    expect(p.lines.map((l) => l.gross)).toEqual(one.billingbalances.map((b) => b.totalcosts.amounts!.grossamount));
    expect(p.lines.map((l) => l.balance_gross)).toEqual(one.billingbalances.map((b) => b.balances.amounts!.grossamount));
    expect(p.lines[0]).toMatchObject({
      client_ref: one.billingrecipient.partnerPmnumber,
      period_end: one.usageperiod.to,
      consumption: one.consumptions![0]!.amount,
      consumption_unit_key: '005',
      co2_allocated_gross: one.co2costs!.allocatedcosts.amounts!.grossamount,
    });
    expect(p.s35a).toHaveLength(1);
    expect(p.s35a[0]).toMatchObject({ tax_service_key: '11', user_labor_share: one.wagecosts![0]!.individualwageamount.amount });
    expect(p.documents.map((d) => [d.doc_kind, d.image_path])).toEqual([['HKA', one.billingdocuments![0]!.filename]]);
    expect(codes(p.findings).sort()).toEqual([
      'info bved_api_consumption_unassigned', // Warmwasser in m³, aber kein Block Warmwasser
      'info bved_api_new_prepayment_ignored', // für OVERALL, Kosten nur je Teilblock
      'info bved_api_result_total_ignored',
      'info bved_api_s35a_share_derived',
      'warning bved_api_cost_key_generic', // der Schlüssel des Beispiels steht in keiner Liste
      'warning bved_api_costs_undivided', // Nebenkosten als ein Block
    ]);
  });
});
