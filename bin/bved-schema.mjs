#!/usr/bin/env node
// Erzeugt aus selbst bezogenen bved-OpenAPI-Dateien JSON-Schemas, Typen und ein
// Manifest. Lädt nichts herunter.

import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { apiIdOf, createValidator, generateTypes, openApiToJsonSchema, parseOpenApi } from '../dist/schema/index.js';

const USAGE = `Usage: bved-schema <specDir> --out <dir>

Reads all OpenAPI 3.0 files (.yaml, .yml, .json) below <specDir> and writes per API
<api>.schema.json and <api>.types.ts, plus manifest.json with version and SHA-256 of each source.
Download the specifications from bved.info yourself; do not redistribute the generated files.`;

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { out: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) return console.log(USAGE);
  const [specDir] = positionals;
  if (positionals.length !== 1 || !values.out) throw new Error(USAGE);

  const sources = new Map();
  const files = readdirSync(specDir, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(ya?ml|json)$/i.test(f)).sort();
  for (const file of files) {
    const bytes = readFileSync(join(specDir, file));
    let doc;
    try {
      doc = parseOpenApi(bytes.toString('utf8'));
    } catch (error) {
      throw new Error(`${file}: ${error.message}`);
    }
    if (!('openapi' in doc)) {
      console.error(`skipped ${file}: not an OpenAPI 3 document`);
      continue;
    }
    const api = apiIdOf(doc);
    if (sources.has(api)) throw new Error(`${file} and ${sources.get(api).file} both describe API "${api}"; keep one of them`);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    sources.set(api, { file, doc, sha256, converted: openApiToJsonSchema(doc, { api }) });
  }
  if (!sources.size) throw new Error(`no OpenAPI files found below ${specDir}`);

  // Erst prüfen, dann schreiben: ein defektes Schema hinterlässt keine halbe Ausgabe.
  createValidator([...sources.values()].map((s) => s.converted));

  mkdirSync(values.out, { recursive: true });
  const write = (name, text) => writeFileSync(join(values.out, name), text);
  const manifest = { apis: [] };
  for (const [api, { file, doc, sha256, converted }] of sources) {
    const { findings, ...schemas } = converted;
    write(`${api}.schema.json`, JSON.stringify(schemas, null, 2) + '\n');
    write(`${api}.types.ts`, generateTypes(doc, { api }));
    manifest.apis.push({
      api, version: converted.version, openapi: doc.openapi, source: file.split(sep).join('/'), sha256,
      files: [`${api}.schema.json`, `${api}.types.ts`],
      findings: findings.map(({ severity, code, message }) => ({ severity, code, message })),
    });
    console.log(`${api} ${converted.version}: ${Object.keys(converted.schemas).length} schemas, ${findings.length} findings`);
  }
  write('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
