// Prüft das Werkzeug gegen die echten Spezifikationen; braucht BVED_SPEC_DIR.

import { describe, expect, it } from 'vitest';
import { createValidator, generateTypes, openApiToJsonSchema, toBvedMessages } from '../src/schema/index.js';
import type { ValidationTarget } from '../src/schema/index.js';
import { compileErrors } from './schema/compile.js';
import { loadGuideExamples } from './schema/guides.js';
import { loadSpecDocs, loadValidatorFromEnv, SPEC_DIR } from './schema/specs.js';

const request = (api: string, operationId: string): ValidationTarget => ({ api, operationId, part: 'request' });
const response = (api: string, operationId: string, status = 200): ValidationTarget => ({ api, operationId, part: 'response', status });

const roles = request('osr', 'sendOnSiteRoles');
const GUIDES: Record<string, Record<string, ValidationTarget>> = {
  'billing-input-1-1': {
    '4.1#1': response('bi', 'getBillingPeriods'),
    '4.3#1': response('bi', 'sendBillingInput'),
    '8.1#1': response('bi', 'getBillingPeriods'),
    '8.2#1': response('bi', 'getBillingTemplate'),
    '8.3#1': request('bi', 'sendBillingInput'),
    '8.4#1': response('bi', 'sendBillingInput'),
    '8.5#1': response('bi', 'sendBillingInput', 400),
  },
  'billing-result-1-0': {
    '4.1#1': response('br', 'getAvailableBillingPeriods'),
    '4.2#1': response('br', 'getAvailableBillingunitsForPeriod'),
    '8.1#1': response('br', 'getAvailableBillingPeriods'),
    '8.2#1': response('br', 'getAvailableBillingunitsForPeriod'),
    '8.3#1': response('br', 'getAvailableBillingresultsForPeriod'),
  },
  'billing-unit-data-1-0': {
    '4.1#1': response('bud', 'getBillingUnits'),
    '4.2#1': response('bud', 'sendSetup'),
    '4.2#2': response('bud', 'sendSetup', 400),
    '4.3#1': response('bud', 'getSetupResult'),
    '8.1#1': response('bud', 'getBillingUnits'),
    '8.2#1': request('bud', 'sendSetup'),
    '8.3#1': response('bud', 'sendSetup'),
    '8.4#1': response('bud', 'getSetupResult'),
    '8.5#1': response('bud', 'sendSetup', 400),
  },
  'osr-2-0': {
    '4.1#1': response('osr', 'getOnSiteRoles'),
    '4.2#1': response('osr', 'sendOnSiteRoles'),
    '4.2#2': response('osr', 'sendOnSiteRoles', 400),
    ...Object.fromEntries(['8.1', '8.2', '8.3', '8.4', '8.5', '8.6', '8.7', 'A.2', 'A.3', 'A.4', 'A.5', 'A.6'].map((s) => [`${s}#1`, roles])),
  },
};

/** Beispiele, die von der Spezifikation abweichen: Code und Pfad je erwarteter Meldung. */
const DEVIATIONS: Record<string, string[]> = {};

const examples = SPEC_DIR
  ? loadGuideExamples(SPEC_DIR).map((e) => ({ ...e, guide: Object.keys(GUIDES).find((g) => e.guide.includes(g)) ?? e.guide }))
  : [];

describe.skipIf(!SPEC_DIR)('bved-Spezifikationen (BVED_SPEC_DIR)', () => {
  it('kompiliert alle APIs', () => {
    expect(loadValidatorFromEnv()!.apis.map((a) => `${a.api} ${a.version}`).sort()).toEqual([
      'bi 1.1.0', 'br 1.0.3', 'bud 1.0.3', 'consumption-data 1.2.1', 'documents 1.3', 'osr 2.0.3', 'osr-1 1.2',
    ]);
  });

  it('kompiliert jede API auch einzeln und ohne Warnungen', () => {
    for (const { api, doc } of loadSpecDocs(SPEC_DIR!)) {
      const converted = openApiToJsonSchema(doc, { api });
      expect(converted.findings.filter((f) => f.severity !== 'info')).toEqual([]);
      expect(() => createValidator([converted])).not.toThrow();
    }
  });

  it('erzeugt übersetzbare Typen', () => {
    const files = Object.fromEntries(loadSpecDocs(SPEC_DIR!).map(({ api, doc }) => [`${api}.ts`, generateTypes(doc, { api })]));
    expect(compileErrors(files)).toEqual([]);
  }, 60_000);

  it('liefert Meldungen nach dem Schema ValidationMessage der APIs', () => {
    const validator = loadValidatorFromEnv()!;
    const { messages } = validator.validate(request('bud', 'sendSetup'), { extra: 1 }, { mode: 'out' });
    expect(messages.length).toBeGreaterThan(1);
    for (const api of ['bud', 'osr', 'bi'])
      for (const message of toBvedMessages(messages))
        expect(validator.validate({ api, schema: 'ValidationMessage' }, message, { mode: 'out' }).messages).toEqual([]);
  });

  it('kennt jedes Beispiel der Leitfäden', () => {
    const expected = Object.entries(GUIDES).flatMap(([guide, ids]) => Object.keys(ids).map((id) => `${guide} ${id}`));
    expect(examples.map((e) => `${e.guide} ${e.id}`).sort()).toEqual(expected.sort());
  });

  it.each(examples)('Leitfaden $guide, Beispiel $id', ({ guide, id, json }) => {
    const { messages } = loadValidatorFromEnv()!.validate(GUIDES[guide]![id]!, JSON.parse(json), { mode: 'out' });
    expect(messages.map((m) => `${m.shortmessage} ${m.path}`).sort()).toEqual(DEVIATIONS[`${guide} ${id}`] ?? []);
  });
});
