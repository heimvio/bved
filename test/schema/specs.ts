// Lädt die echten bved-Spezifikationen aus BVED_SPEC_DIR. Sie liegen nicht im
// Repo; ohne die Variable überspringen die Tests diesen Teil.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { apiIdOf, createValidator, openApiToJsonSchema, parseOpenApi } from '../../src/schema/index.js';
import type { BvedValidator } from '../../src/schema/index.js';

export const SPEC_DIR = process.env.BVED_SPEC_DIR || null;

export interface SpecDoc {
  api: string;
  file: string;
  doc: object;
}

let docs: SpecDoc[] | undefined;
let validator: BvedValidator | undefined;

export function loadSpecDocs(dir: string): SpecDoc[] {
  if (docs) return docs;
  docs = readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.ya?ml$/i.test(file))
    .sort()
    .map((file) => {
      const doc = parseOpenApi(readFileSync(join(dir, file), 'utf8'));
      return { api: apiIdOf(doc), file, doc };
    });
  if (!docs.length) throw new Error(`BVED_SPEC_DIR=${dir} enthält keine YAML-Dateien`);
  return docs;
}

/**
 * Validator für alle APIs aus BVED_SPEC_DIR, oder null ohne die Variable.
 * Kennungen: bud, osr, osr-1, bi, br, documents, consumption-data.
 *
 *   const validator = loadValidatorFromEnv();
 *   it.skipIf(!validator)('… (braucht BVED_SPEC_DIR)', () => {
 *     validator!.validate({ api: 'bud', operationId: 'sendSetup', part: 'request' }, data, { mode: 'out' });
 *   });
 */
export function loadValidatorFromEnv(): BvedValidator | null {
  if (!SPEC_DIR) return null;
  validator ??= createValidator(loadSpecDocs(SPEC_DIR).map(({ api, doc }) => openApiToJsonSchema(doc, { api })));
  return validator;
}
