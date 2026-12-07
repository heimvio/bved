import { describe, expect, it } from 'vitest';
import { BvedSchemaError, createValidator, openApiToJsonSchema, parseJsonBody, toBvedMessages } from '../src/schema/index.js';
import type { ValidationTarget } from '../src/schema/index.js';
import { garden, openApi, ref } from './schema/docs.js';

const validator = createValidator([openApiToJsonSchema(garden(), { api: 'garden' })]);
const put: ValidationTarget = { api: 'garden', operationId: 'putGarden', part: 'request' };
const valid = () => ({ name: 'Nord', beds: [{ area: 3 }] });
const check = (data: unknown, mode: 'in' | 'out' = 'out', target: ValidationTarget = put) => validator.validate(target, data, { mode });
const brief = (data: unknown, mode: 'in' | 'out' = 'out') => check(data, mode).messages.map((m) => `${m.shortmessage} ${m.message}`);

/** Validator für ein einzelnes Schema X. */
const single = (schemas: Record<string, unknown>) => {
  const v = createValidator([openApiToJsonSchema(openApi(schemas), { api: 't' })]);
  return (data: unknown, mode: 'in' | 'out' = 'out') => v.validate({ api: 't', schema: 'X' }, data, { mode });
};

describe('createValidator', () => {
  it('trennt gleichnamige Schemas mehrerer APIs', () => {
    const v = createValidator(['string', 'number'].map((type) => openApiToJsonSchema(openApi({ X: { type }, Y: ref('X') }), { api: type })));
    for (const schema of ['X', 'Y']) {
      expect(v.validate({ api: 'string', schema }, 'a', { mode: 'in' }).ok).toBe(true);
      expect(v.validate({ api: 'number', schema }, 'a', { mode: 'in' }).ok).toBe(false);
      expect(v.validate({ api: 'number', schema }, 1, { mode: 'in' }).ok).toBe(true);
    }
  });

  it('nimmt gespeicherte Schemas (JSON) und ungewöhnliche Namen', () => {
    const converted = openApiToJsonSchema(openApi({ 'a/b ü%': { type: 'string' }, X: { $ref: '#/components/schemas/a~1b%20%C3%BC%25' } }), { api: 'GROSS 1.2' });
    const v = createValidator([JSON.parse(JSON.stringify(converted))]);
    expect(v.validate({ api: 'GROSS 1.2', schema: 'X' }, 1, { mode: 'out' }).ok).toBe(false);
    expect(v.validate({ api: 'GROSS 1.2', schema: 'a/b ü%' }, 'a', { mode: 'out' }).ok).toBe(true);
  });

  it.each([
    ['toter Verweis', ref('fehlt')],
    ['falscher type', { type: 'strnig' }],
    ['Tippfehler im Schlüsselwort', { type: 'string', maxLenght: 3 }],
    ['ungültiges Muster', { type: 'string', pattern: '(' }],
    ['required als Wahrheitswert', { type: 'string', required: true }],
  ])('wirft beim Erzeugen: %s', (_, schema) => {
    expect(() => single({ X: { type: 'object', properties: { a: schema } } })).toThrow(BvedSchemaError);
  });

  it('nennt alle defekten Schemas auf einmal', () => {
    try {
      single({ A: { type: 'x' }, B: ref('C'), D: { type: 'string' } });
      expect.unreachable();
    } catch (error) {
      const details = (error as BvedSchemaError).details;
      expect(details.map((d) => d.split(':')[0])).toEqual(['t/A', 't/B']);
    }
  });

  it('wirft bei doppelter API und fehlendem Schema einer Operation', () => {
    const api = openApiToJsonSchema(garden(), { api: 'garden' });
    expect(() => createValidator([api, api])).toThrow('doppelt');
    const { Garden, ...schemas } = api.schemas;
    expect(Garden).toBeDefined();
    expect(() => createValidator([{ ...api, schemas }])).toThrow('Schema Garden fehlt');
  });
});

describe('validate: Ziele', () => {
  it('findet Antworten nach Status, Statusgruppe und default', () => {
    const response = (operationId: string, status: number | string): ValidationTarget => ({ api: 'garden', operationId, part: 'response', status });
    expect(check(valid(), 'out', response('getGarden', 200)).ok).toBe(true);
    expect(check({ messages: [{}] }, 'out', response('getGarden', 404)).messages).toHaveLength(3);
    expect(check([{ area: 0 }], 'out', response('putGarden', '200')).messages[0]).toMatchObject({ path: '/0/area' });
    expect(check(undefined, 'out', response('putGarden', 500)).ok).toBe(true);
    expect(check({}, 'in', response('getGarden', 502))).toMatchObject({ ok: false, messages: [{ shortmessage: 'NOT_EXPECTED' }] });
  });

  it('behandelt fehlenden und überzähligen Inhalt', () => {
    expect(check(undefined)).toMatchObject({ ok: false, messages: [{ shortmessage: 'INCOMPLETE', path: '' }] });
    expect(check(undefined, 'in', { api: 'garden', operationId: 'postGarden', part: 'request' }).ok).toBe(true);
    const empty: ValidationTarget = { api: 'garden', operationId: 'getGarden', part: 'response', status: 204 };
    expect(check(null, 'out', empty).ok).toBe(true);
    expect(check({ a: 1 }, 'in', empty)).toEqual({ ok: true, messages: [], unknownFields: [''] });
    expect(check({ a: 1 }, 'out', empty).ok).toBe(false);
  });

  it('prüft Parameter über ihr Schema', () => {
    const limit: ValidationTarget = { api: 'garden', schema: 'getGarden.parameter.limit' };
    expect([0, 20, 30, 100, 120].map((n) => check(n, 'in', limit).ok)).toEqual([false, true, false, true, false]);
  });

  it('wirft bei Fehlern im Aufruf', () => {
    expect(() => check({}, 'in', { api: 'x', schema: 'Garden' })).toThrow('Unbekannte API');
    expect(() => check({}, 'in', { api: 'garden', schema: 'toString' })).toThrow('unbekanntes Schema');
    expect(() => check({}, 'in', { api: 'garden', operationId: 'toString', part: 'request' })).toThrow('unbekannte Operation');
    expect(() => check({}, 'in', { api: 'garden', operationId: 'getPhoto', part: 'response', status: 200 })).toThrow('kein JSON');
    expect(() => check({}, 'beide' as 'in')).toThrow('Modus');
  });
});

describe('validate: Meldungen', () => {
  it('nennt jeden Fehler mit Pfad auf Deutsch', () => {
    const data = { name: 'N', opened: '2024-02-30', note: null, 'soil-type': 'MUD', beds: [{ area: 1 }, { area: 0 }, {}, 'x'], main: { count: 1.5 } };
    expect(brief(data)).toEqual(expect.arrayContaining([
      'IMPLAUSIBLE Feld name: mindestens 2 Zeichen',
      'IMPLAUSIBLE Feld opened: erwartet wird Datum JJJJ-MM-TT',
      'IMPLAUSIBLE Feld soil-type: erlaubt sind SAND, CLAY',
      'IMPLAUSIBLE Feld beds[1].area: der Wert muss größer als 0 sein',
      'INCOMPLETE Feld beds[2].area: Pflichtfeld fehlt',
      'IMPLAUSIBLE Feld beds[3]: erwartet wird Objekt',
      'INCOMPLETE Feld main.species: Pflichtfeld fehlt',
      'IMPLAUSIBLE Feld main.count: erwartet wird ganze Zahl',
    ]));
    expect(check(data).messages.map((m) => m.path)).toContain('/beds/2/area');
    expect(brief({ name: 'Nord', beds: [] })).toEqual(['INCOMPLETE Feld beds: mindestens 1 Einträge']);
    expect(brief([])).toEqual(['IMPLAUSIBLE Nachrichtentext: erwartet wird Objekt']);
  });

  it('nennt beim discriminator nur Fehler des gewählten Zweigs', () => {
    expect(brief({ ...valid(), animal: { kind: 'HEN' } })).toEqual(['INCOMPLETE Feld animal.eggs: Pflichtfeld fehlt']);
    expect(brief({ ...valid(), animal: { kind: 'CAT' } })).toEqual(['IMPLAUSIBLE Feld animal.kind: erlaubt sind HEN, Hen, BEE, Bee']);
    expect(brief({ ...valid(), animal: { kind: 'BEE', honey: 1 } })).toEqual([]);
  });

  it('zitiert keine gesendeten Werte', () => {
    expect(JSON.stringify(check({ name: 'Geheimer langer Name', beds: 'Geheim', opened: 'Geheim' }))).not.toContain('Geheim');
  });

  it('liefert Meldungen, die das Meldungsschema bestehen', () => {
    const messages = toBvedMessages(check({ extra: 1 }).messages);
    expect(messages.length).toBe(3);
    for (const message of messages) {
      expect(Object.keys(message)).toEqual(['type', 'shortmessage', 'message', 'language']);
      expect(check(message, 'out', { api: 'garden', schema: 'ValidationMessage' }).ok).toBe(true);
    }
  });

  it('nutzt eigene Texte aus x-error-message (ajv-errors)', () => {
    const run = single({ X: { type: 'object', properties: { plz: { type: 'string', pattern: '^\\d{5}$', 'x-error-message': 'fünf Ziffern' } } } });
    expect(run({ plz: 'a' }).messages).toMatchObject([{ path: '/plz', message: 'Feld plz: fünf Ziffern', shortmessage: 'IMPLAUSIBLE' }]);
  });

  it('prüft Formate und Muster ohne Unicode-Modus', () => {
    const run = single({ X: { type: 'object', properties: {
      b: { type: 'string', format: 'byte' }, i: { type: 'integer', format: 'int32' }, t: { type: 'string', format: 'date-time' },
      raw: { type: 'string', format: 'binary' }, p: { type: 'string', pattern: '^a\\-b$' },
    } } });
    expect(run({ b: 'QUJD', i: 1, t: '2024-01-01T00:00:00Z', raw: '\u0000', p: 'a-b' }).messages).toEqual([]);
    expect(run({ b: '%%\nQUJD', i: 2 ** 31, t: '2024-01-01', p: 'ab' }).messages.map((m) => m.path)).toEqual(['/b', '/i', '/t', '/p']);
  });

  it('lässt null nur bei nullable zu', () => {
    const run = single({ X: { type: 'object', properties: { a: { nullable: true, allOf: [ref('Y')] }, b: ref('Y') } }, Y: { type: 'object', properties: { c: { type: 'string' } } } });
    expect(run({ a: null }).ok).toBe(true);
    expect(run({ b: null }).ok).toBe(false);
    expect(run({ a: { c: 1 } }).messages.map((m) => m.message)).toEqual(['Feld a.c: erwartet wird Text']);
    expect(run({ a: { d: 1 } }).unknownFields).toEqual(['/a/d']);
  });
});

describe('validate: unbekannte Felder', () => {
  const data = () => ({
    ...valid(), zusatz: { tief: 1 }, beds: [{ area: 1, neighbour: { area: 1, farbe: 'rot' } }],
    main: { species: 'Rose', count: 1, origin: { text: 'a', land: 'b' }, duft: true },
    animal: { kind: 'BEE', honey: 1, eggs: 3 }, labels: { beliebig: { text: 'a', x: 1 } }, free: { alles: { geht: 1 } },
  });
  const unknown = ['/zusatz', '/beds/0/neighbour/farbe', '/main/origin/land', '/main/duft', '/animal/eggs', '/labels/beliebig/x'];

  it('meldet sie im Eingang nur', () => {
    const result = check(data(), 'in');
    expect(result).toMatchObject({ ok: true, messages: [] });
    expect([...result.unknownFields].sort()).toEqual([...unknown].sort());
  });

  it('lehnt sie im Ausgang ab', () => {
    const result = check(data(), 'out');
    expect(result.ok).toBe(false);
    expect(result.messages.map((m) => m.path).sort()).toEqual([...unknown].sort());
    expect(new Set(result.messages.map((m) => m.shortmessage))).toEqual(new Set(['NOT_EXPECTED']));
  });

  it('hält bekannte Felder auch bei anderen Fehlern für bekannt', () => {
    expect(check({ ...valid(), main: { count: 'x', origin: {} } }).unknownFields).toEqual([]);
  });

  it('beachtet bei oneOf und anyOf die passenden Zweige', () => {
    const A = { type: 'object', required: ['a'], properties: { a: { type: 'string' }, s: { type: 'string' } } };
    const B = { type: 'object', required: ['b'], properties: { b: { type: 'string' }, t: { type: 'string' } } };
    const oneOf = single({ X: { type: 'object', properties: { base: { type: 'string' } }, oneOf: [ref('A'), ref('B')] }, A, B });
    expect(oneOf({ base: 'x', a: '1', s: '2' })).toMatchObject({ ok: true, unknownFields: [] });
    expect(oneOf({ a: '1', t: '2' })).toMatchObject({ ok: false, unknownFields: ['/t'] });
    expect(oneOf({ s: '1', t: '2', u: '3' }).unknownFields).toEqual(['/u']);
    expect(oneOf({ a: '1', b: '2' }).messages.map((m) => m.message)).toEqual(['Nachrichtentext: passt auf mehrere Varianten, erlaubt ist genau eine']);
    const anyOf = single({ X: { anyOf: [ref('A'), ref('B')] }, A, B });
    expect(anyOf({ a: '1', b: '2', s: '3', t: '4' })).toMatchObject({ ok: true, unknownFields: [] });
    const open = single({ X: { anyOf: [ref('A'), { type: 'object' }] }, A });
    expect(open({ a: '1', z: 1 })).toMatchObject({ ok: true, unknownFields: [] });
  });

  it('meldet additionalProperties: false einmal und achtet additionalProperties: true', () => {
    const closed = single({ X: { type: 'object', properties: { a: {} }, additionalProperties: false } });
    expect(closed({ b: 1 }).messages).toHaveLength(1);
    expect(closed({ b: 1 }, 'in').ok).toBe(false);
    expect(single({ X: { type: 'object', properties: { a: {} }, additionalProperties: true } })({ b: 1 }).ok).toBe(true);
  });

  it('übersieht keine Felder mit Namen aus Object.prototype und keine Sonderzeichen', () => {
    expect(check({ ...valid(), toString: 1, 'a/b~c': 1 }).unknownFields).toEqual(['/toString', '/a~1b~0c']);
    expect(check(JSON.parse('{"name":"Nord","beds":[{"area":1}],"__proto__":{}}')).unknownFields).toEqual(['/__proto__']);
  });

  it('übergeht undefined, weil es nicht gesendet wird', () => {
    expect(check({ ...valid(), zusatz: undefined, note: undefined }).ok).toBe(true);
  });
});

describe('parseJsonBody', () => {
  const bytes = (text: string) => new TextEncoder().encode(text);

  it('liest UTF-8 mit und ohne BOM', () => {
    expect(parseJsonBody(bytes('{"a":"ü€"}'), { maxBytes: 100 })).toEqual({ ok: true, data: { a: 'ü€' } });
    expect(parseJsonBody(bytes('﻿[1]'), { maxBytes: 100 })).toEqual({ ok: true, data: [1] });
  });

  it('prüft die Größe in Bytes vor dem Lesen', () => {
    expect(parseJsonBody(bytes('"ü"'), { maxBytes: 4 }).ok).toBe(true);
    expect(parseJsonBody(bytes('"ü"'), { maxBytes: 3 })).toMatchObject({ ok: false, reason: 'too_large' });
    // Zugriff auf den Inhalt wäre ein Fehler: Nur die Länge darf gelesen werden.
    const trap = new Proxy(new Uint8Array(10), { get: (t, k) => { if (k !== 'length') throw new Error('gelesen'); return t.length; } });
    expect(parseJsonBody(trap, { maxBytes: 9 })).toMatchObject({ reason: 'too_large' });
  });

  it('meldet leeren, falsch kodierten und defekten Inhalt ohne Zitat', () => {
    expect(parseJsonBody(bytes(' \n'), { maxBytes: 100 })).toMatchObject({ reason: 'empty', messages: [{ shortmessage: 'INCOMPLETE' }] });
    expect(parseJsonBody(Uint8Array.of(0x22, 0xfc, 0x22), { maxBytes: 100 })).toMatchObject({ reason: 'encoding' });
    const broken = parseJsonBody(bytes('{"name": Geheim}'), { maxBytes: 100 });
    expect(broken).toMatchObject({ ok: false, reason: 'syntax' });
    expect(JSON.stringify(broken)).not.toContain('Geheim');
  });

  it('verlangt eine gültige Grenze', () => {
    for (const maxBytes of [NaN, 0, -1, undefined as unknown as number]) expect(() => parseJsonBody(bytes('1'), { maxBytes })).toThrow('maxBytes');
  });
});
