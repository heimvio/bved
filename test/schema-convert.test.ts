import { describe, expect, it } from 'vitest';
import { apiIdOf, openApiToJsonSchema, parseOpenApi } from '../src/schema/index.js';
import type { JsonSchema } from '../src/schema/index.js';
import { garden, jsonBody, openApi, ref } from './schema/docs.js';

const convert = (schemas: Record<string, unknown>) => openApiToJsonSchema(openApi(schemas), { api: 't' });
/** Umgewandeltes Schema ohne $schema und $id. */
const one = (schema: Record<string, unknown>, others: Record<string, unknown> = {}) => {
  const { schemas, findings } = convert({ X: schema, ...others });
  const { $schema, $id, ...rest } = schemas.X as JsonSchema;
  expect($schema).toBe('https://json-schema.org/draft/2020-12/schema');
  expect($id).toBe('bved:/t/X');
  return { schema: rest, codes: findings.map((f) => `${f.severity} ${f.code}`) };
};

describe('openApiToJsonSchema: Schemas', () => {
  it('macht aus booleschen Grenzen Zahlen', () => {
    expect(one({ type: 'number', minimum: 1, exclusiveMinimum: true, maximum: 9, exclusiveMaximum: true }).schema)
      .toEqual({ type: 'number', exclusiveMinimum: 1, exclusiveMaximum: 9 });
    expect(one({ type: 'number', minimum: 0, exclusiveMinimum: false, maximum: 9, exclusiveMaximum: false }).schema)
      .toEqual({ type: 'number', minimum: 0, maximum: 9 });
    expect(one({ type: 'number', exclusiveMinimum: true })).toEqual({ schema: { type: 'number' }, codes: ['warning bved_api_schema_exclusive'] });
  });

  it('wandelt nullable um, auch mit enum und Komposition', () => {
    expect(one({ type: 'string', nullable: true }).schema).toEqual({ type: ['string', 'null'] });
    expect(one({ type: 'string', nullable: false }).schema).toEqual({ type: 'string' });
    expect(one({ type: 'string', nullable: true, enum: ['A'] }).schema).toEqual({ type: ['string', 'null'], enum: ['A', null] });
    expect(one({ nullable: true, allOf: [ref('Y')] }, { Y: { type: 'string' } }).schema)
      .toEqual({ if: { type: 'null' }, else: { allOf: [{ $ref: 'bved:/t/Y' }] } });
  });

  it('macht Verweise absolut und meldet wirkungslose Nachbarn', () => {
    const other = { 'a/b ü': { type: 'string' } };
    expect(one({ $ref: '#/components/schemas/a~1b%20%C3%BC', nullable: true, description: 'x' }, other))
      .toEqual({ schema: { $ref: 'bved:/t/a%2Fb%20%C3%BC' }, codes: ['warning bved_api_schema_ref_siblings'] });
    expect(one(ref('fehlt')).codes).toEqual(['error bved_api_schema_ref']);
    expect(one({ $ref: 'andere.yaml#/X' }).codes).toEqual(['error bved_api_schema_ref']);
  });

  it('ergänzt fehlenden type bei properties und items', () => {
    expect(one({ properties: { a: { items: {} } } })).toEqual({
      schema: { type: 'object', properties: { a: { type: 'array', items: {} } } },
      codes: ['info bved_api_schema_type_inferred', 'info bved_api_schema_type_inferred'],
    });
  });

  it('wählt beim discriminator den Zweig über den Wert', () => {
    const { schema } = one({ oneOf: [ref('A'), ref('B')], discriminator: { propertyName: 'k', mapping: { a1: '#/components/schemas/A' } } },
      { A: { type: 'object' }, B: { type: 'object' } });
    const select = (values: string[]) => ({ type: 'object', required: ['k'], properties: { k: { type: 'string', enum: values } } });
    expect(schema).toEqual({
      allOf: [{
        ...select(['a1', 'A', 'B']),
        allOf: [{ if: select(['a1', 'A']), then: { $ref: 'bved:/t/A' } }, { if: select(['B']), then: { $ref: 'bved:/t/B' } }],
      }],
    });
  });

  it('meldet einen discriminator, den es nicht abbilden kann', () => {
    expect(one({ type: 'object', discriminator: { propertyName: 'k' } }).codes).toEqual(['warning bved_api_schema_discriminator']);
    const inline = one({ oneOf: [{ type: 'object' }], discriminator: { propertyName: 'k' } });
    expect(inline).toEqual({ schema: { oneOf: [{ type: 'object' }] }, codes: ['warning bved_api_schema_discriminator'] });
    expect(one({ oneOf: [ref('A')], discriminator: { propertyName: 'k', mapping: { z: 'Z' } } }, { A: { type: 'object' } }).codes)
      .toEqual(['error bved_api_schema_discriminator']);
  });

  it('lässt Beispiele und Erweiterungen weg, auch ungültige', () => {
    expect(one({ type: 'string', example: 5, xml: {}, externalDocs: {}, 'x-foo': 1 })).toEqual({ schema: { type: 'string' }, codes: [] });
    // Felder dürfen heißen wie Schlüsselwörter.
    expect(one({ type: 'object', properties: { example: { type: 'string' }, nullable: { type: 'string' } } }).schema)
      .toEqual({ type: 'object', properties: { example: { type: 'string' }, nullable: { type: 'string' } } });
  });

  it('macht Datumswerte des YAML-Parsers wieder zu Text', () => {
    const dates = [new Date('2024-12-31'), new Date('2024-12-31T10:00:00Z')];
    expect(one({ type: 'string', enum: dates, default: dates[0] }).schema)
      .toEqual({ type: 'string', enum: ['2024-12-31', '2024-12-31T10:00:00Z'], default: '2024-12-31' });
  });

  it('meldet unbekannte Formate, Schlüsselwörter und Muster', () => {
    expect(one({ type: 'string', format: 'mond' })).toEqual({ schema: { type: 'string' }, codes: ['warning bved_api_schema_format'] });
    expect(one({ type: 'string', maxLenght: 3 }).codes).toEqual(['error bved_api_schema_keyword']);
    expect(one({ type: 'string', pattern: '^a\\-b$' }).codes).toEqual(['info bved_api_schema_pattern']);
    expect(one({ type: 'string', pattern: '(' }).codes).toEqual(['error bved_api_schema_pattern']);
    expect(one({ type: 'string', readOnly: true }).codes).toEqual(['info bved_api_schema_direction']);
  });

  it('verändert die Eingabe nicht', () => {
    const doc = garden();
    const before = structuredClone(doc);
    openApiToJsonSchema(doc, { api: 'garden' });
    expect(doc).toEqual(before);
  });

  it('lehnt andere OpenAPI-Versionen ab', () => {
    expect(() => openApiToJsonSchema({ openapi: '3.1.0' }, { api: 't' })).toThrow('erwartet wird OpenAPI 3.0');
    expect(() => openApiToJsonSchema({ swagger: '2.0' }, { api: 't' })).toThrow('erwartet wird OpenAPI 3.0');
  });
});

describe('openApiToJsonSchema: Operationen', () => {
  it('löst Verweise auf und benennt eingebettete Schemas', () => {
    const { operations, schemas, version, findings } = openApiToJsonSchema(garden(), { api: 'garden' });
    expect(version).toBe('1.2.3');
    expect(operations.getGarden).toEqual({
      method: 'get',
      path: '/gardens/{id}',
      parameters: [
        { name: 'id', in: 'path', required: true, schema: 'getGarden.parameter.id' },
        { name: 'limit', in: 'query', required: false, schema: 'getGarden.parameter.limit' },
      ],
      request: null,
      responses: {
        200: { schema: 'Garden', contentTypes: ['application/json'] },
        204: { schema: null, contentTypes: [] },
        '4XX': { schema: 'getGarden.response.4XX', contentTypes: ['application/json'] },
      },
    });
    expect(schemas['getGarden.parameter.limit']).toMatchObject({ exclusiveMinimum: 0, maximum: 100 });
    expect(operations.getPhoto!.responses['200']).toEqual({ schema: null, contentTypes: ['image/png', 'application/json'] });
    expect(findings.filter((f) => f.code === 'bved_api_schema_request_optional').map((f) => f.source?.field)).toEqual(['postGarden']);
  });

  it('überschreibt kein Schema mit dem Namen eines eingebetteten', () => {
    const doc = openApi({ 'op.request': { type: 'string' } }, { '/x': { post: { operationId: 'op', requestBody: jsonBody({ type: 'number' }), responses: {} } } });
    const { operations, schemas } = openApiToJsonSchema(doc, { api: 't' });
    expect(operations.op!.request!.schema).toBe('op.request.2');
    expect(schemas['op.request']).toMatchObject({ type: 'string' });
  });

  it('wirft bei doppelter operationId und totem Verweis', () => {
    const op = { operationId: 'a', responses: {} };
    expect(() => openApiToJsonSchema(openApi({}, { '/x': { get: op, put: op } }), { api: 't' })).toThrow('doppelt');
    const dead = { operationId: 'a', responses: { 200: { $ref: '#/components/responses/Nein' } } };
    expect(() => openApiToJsonSchema(openApi({}, { '/x': { get: dead } }), { api: 't' })).toThrow('nicht auflösbar');
  });
});

describe('parseOpenApi und apiIdOf', () => {
  it('liest YAML und JSON und meldet defekte Dateien', () => {
    expect(parseOpenApi('openapi: 3.0.3\nday: 2024-12-31\n')).toEqual({ openapi: '3.0.3', day: '2024-12-31' });
    expect(parseOpenApi('{"openapi":"3.0.1"}')).toEqual({ openapi: '3.0.1' });
    expect(() => parseOpenApi('a: [1')).toThrow('nicht lesbar');
    expect(() => parseOpenApi('nur Text')).toThrow('kein Objekt');
  });

  it('erkennt die API an ihrer Operation, sonst am Titel', () => {
    const roles = (version: string) => ({ info: { title: 'x', version }, paths: { '/r': { post: { operationId: 'sendOnSiteRoles' } } } });
    expect(apiIdOf(roles('2.0.3'))).toBe('osr');
    expect(apiIdOf(roles('1.2'))).toBe('osr-1');
    expect(apiIdOf({ info: { title: 'Mein Garten!' } })).toBe('mein-garten');
    expect(apiIdOf({})).toBe('api');
  });
});
