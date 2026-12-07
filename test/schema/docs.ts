// Kleine, erfundene OpenAPI-Dokumente für die Tests ohne Spezifikation.

type Json = Record<string, unknown>;

export const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

export const jsonBody = (schema: Json) => ({ content: { 'application/json': { schema } } });

export function openApi(schemas: Json, paths: Json = {}, components: Json = {}): Json {
  return { openapi: '3.0.3', info: { title: 'Garten', version: '1.2.3' }, paths, components: { schemas, ...components } };
}

/** Deckt die Umwandlungsregeln gemeinsam ab; auch Grundlage der Typ-Tests. */
export const garden = () =>
  openApi(
    {
      Garden: {
        type: 'object',
        required: ['name', 'beds'],
        properties: {
          name: { type: 'string', minLength: 2, maxLength: 10, description: 'Name des Gartens */ mit Kommentarende' },
          opened: { type: 'string', format: 'date' },
          note: { type: 'string', nullable: true },
          'soil-type': { type: 'string', enum: ['SAND', 'CLAY'] },
          beds: { type: 'array', minItems: 1, items: ref('Bed') },
          main: ref('plant-in'),
          animal: ref('Animal'),
          labels: { type: 'object', additionalProperties: ref('Label') },
          free: { type: 'object' },
        },
      },
      Bed: {
        required: ['area'],
        properties: {
          area: { type: 'number', format: 'double', minimum: 0, exclusiveMinimum: true, maximum: 50, exclusiveMaximum: false },
          neighbour: ref('Bed'),
        },
      },
      Label: { type: 'object', properties: { text: { type: 'string' } } },
      plant: { type: 'object', properties: { species: { type: 'string' }, origin: ref('Label') } },
      'plant-in': { allOf: [ref('plant'), { type: 'object', required: ['species'], properties: { count: { type: 'integer', format: 'int32' } } }] },
      plantIn: { type: 'string' },
      Animal: {
        oneOf: [ref('Hen'), ref('Bee')],
        discriminator: { propertyName: 'kind', mapping: { HEN: '#/components/schemas/Hen', BEE: 'Bee' } },
      },
      Hen: { type: 'object', required: ['kind', 'eggs'], properties: { kind: { type: 'string' }, eggs: { type: 'integer' } } },
      Bee: { type: 'object', required: ['kind', 'honey'], properties: { kind: { type: 'string' }, honey: { type: 'number' } } },
      ValidationMessage: {
        type: 'object',
        required: ['type', 'shortmessage', 'message'],
        properties: {
          type: { type: 'string', enum: ['ERROR', 'WARNING'] },
          shortmessage: { type: 'string', enum: ['INCOMPLETE', 'NOT_EXPECTED', 'IMPLAUSIBLE', 'MISSING'] },
          message: { type: 'string' },
          language: { type: 'string' },
        },
      },
    },
    {
      '/gardens/{id}': {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        get: {
          operationId: 'getGarden',
          parameters: [{ $ref: '#/components/parameters/Limit' }],
          responses: {
            200: jsonBody(ref('Garden')),
            204: { description: 'leer' },
            '4XX': { $ref: '#/components/responses/Failure' },
          },
        },
        put: {
          operationId: 'putGarden',
          requestBody: { required: true, ...jsonBody(ref('Garden')) },
          responses: { 200: jsonBody({ type: 'array', items: ref('Bed') }), default: { description: 'sonst' } },
        },
        post: { operationId: 'postGarden', requestBody: jsonBody(ref('Garden')), responses: { 201: { description: 'ok' } } },
      },
      '/gardens/{id}/photo': {
        get: {
          operationId: 'getPhoto',
          responses: { 200: { content: { 'image/png': { schema: { type: 'string', format: 'binary' } }, 'application/json': { schema: { type: 'string', format: 'binary' } } } } },
        },
      },
    },
    {
      parameters: { Limit: { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 0, exclusiveMinimum: true, maximum: 100, multipleOf: 20 } } },
      responses: { Failure: jsonBody({ type: 'object', properties: { messages: { type: 'array', items: ref('ValidationMessage') } } }) },
    },
  );
