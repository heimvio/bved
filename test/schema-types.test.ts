import { describe, expect, it } from 'vitest';
import { generateTypes } from '../src/schema/index.js';
import { compileErrors } from './schema/compile.js';
import { garden, openApi, ref } from './schema/docs.js';

const use = (types: string, code: string) => compileErrors({ 'api.ts': types, 'use.ts': `import type * as Api from './api.js';\n${code}\n` });

describe('generateTypes', () => {
  const types = generateTypes(garden());

  it('übersetzt unter strict und nimmt gültige Daten an', () => {
    expect(use(types, `
      export const g: Api.Garden = { name: 'a', note: null, 'soil-type': 'CLAY', beds: [{ area: 1, neighbour: { area: 2 } }],
        main: { species: 'x', count: 1, origin: { text: 'a' } }, animal: { kind: 'HEN', eggs: 1 }, labels: { a: { text: 'b' } }, free: { a: 1 } };
      export const s: Api.PlantIn_2 = 'Text';
      export const r: Api.Operations['putGarden']['request'] = g;
      export const none: Api.Operations['getGarden']['responses'][204] = undefined;
      export const beds: Api.Operations['putGarden']['responses'][200] = [{ area: 1 }];`)).toEqual([]);
  });

  it.each([
    ['fehlendes Pflichtfeld', `Api.Garden = { name: 'a' }`],
    ['falscher enum-Wert', `Api.Garden = { name: 'a', beds: [], 'soil-type': 'MUD' }`],
    ['null ohne nullable', `Api.Garden = { name: null, beds: [] }`],
    ['Pflichtfeld aus anderem allOf-Teil', `Api.PlantIn = { count: 1 }`],
    ['Feld des anderen Zweigs', `Api.Animal = { kind: 'HEN', honey: 1 }`],
    ['unbekanntes Feld', `Api.Bed = { area: 1, farbe: 'rot' }`],
  ])('weist ab: %s', (_, code) => {
    const errors = use(types, `export const x: ${code};`);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/not assignable|is missing|does not exist|only specify known/);
  });

  it('übersetzt schwierige Namen, Texte und Kompositionen', () => {
    const odd = generateTypes(openApi({
      '1st': { type: 'string' }, Record: { type: 'object', properties: { 'a"b\n': ref('Operations') } }, Operations: { type: 'integer', nullable: true },
      Array: { type: 'array', items: { type: 'string', enum: ['a', 'b'], nullable: true } }, Any: { description: 'a\n*/ b c' },
      Tree: { type: 'array', items: ref('Tree') }, Map: { type: 'object', properties: { a: { type: 'string' } }, additionalProperties: true },
      Mixed: { nullable: true, anyOf: [ref('Tree'), { allOf: [ref('Map'), { type: 'object' }] }] }, Empty: { type: 'object', additionalProperties: false },
    }));
    expect(use(odd, `
      export const a: Api.Array = ['a', null]; export const m: Api.Mixed = { a: 'x', b: 1 }; export const n: Api.Mixed = null;
      export const t: Api.Tree = [[], [[]]]; export const o: Api.Operations = null; export const f: Api._1st = 'x'; export type P = Api.Operations_2;`)).toEqual([]);
  });

  it('lässt Kommentare auf Wunsch weg', () => {
    expect(types).toContain('/** Name des Gartens');
    expect(generateTypes(garden(), { comments: false })).not.toContain('Name des Gartens');
  });
});
