import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createValidator } from '../src/schema/index.js';
import { garden, openApi } from './schema/docs.js';

const root = resolve(import.meta.dirname, '..');
let dir: string;

// Eigener Build im Temp-Ordner: Der Test hängt nicht davon ab, ob dist/ aktuell ist.
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'bved-schema-'));
  cpSync(join(root, 'bin'), join(dir, 'bin'), { recursive: true });
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  ts.createProgram([join(root, 'src/schema/index.ts')], {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext,
    rootDir: join(root, 'src'), outDir: join(dir, 'dist'), skipLibCheck: true, types: [],
  }).emit();
}, 60_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const run = (...args: string[]) => spawnSync(process.execPath, [join(dir, 'bin/bved-schema.mjs'), ...args], { encoding: 'utf8' });
const specs = (name: string, files: Record<string, string>) => {
  const path = join(dir, name);
  mkdirSync(join(path, 'sub'), { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(join(path, file), text);
  return path;
};

describe('bved-schema', () => {
  it('schreibt Schemas, Typen und Manifest', () => {
    const text = JSON.stringify(garden());
    const out = join(dir, 'out');
    const result = run(specs('ok', { 'sub/garden.yaml': text, 'other.json': '{"a":1}' }), '--out', out);
    expect(result).toMatchObject({ status: 0 });
    expect(result.stderr).toContain('skipped other.json');
    expect(readdirSync(out).sort()).toEqual(['garten.schema.json', 'garten.types.ts', 'manifest.json']);
    const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
    expect(manifest.apis).toMatchObject([{
      api: 'garten', version: '1.2.3', openapi: '3.0.3', source: 'sub/garden.yaml', sha256: createHash('sha256').update(text).digest('hex'),
    }]);
    const validator = createValidator([JSON.parse(readFileSync(join(out, 'garten.schema.json'), 'utf8'))]);
    expect(validator.validate({ api: 'garten', schema: 'Bed' }, { area: 1 }, { mode: 'out' }).ok).toBe(true);
  });

  it.each([
    ['defektes Schema', { 'a.yaml': JSON.stringify(openApi({ X: { type: 'nein' } })) }, 'Schemas nicht verwendbar'],
    ['doppelte API', { 'a.yaml': JSON.stringify(garden()), 'b.yaml': JSON.stringify(garden()) }, 'both describe API'],
    ['kaputtes YAML', { 'a.yaml': 'a: [1' }, 'a.yaml'],
    ['keine Spezifikation', {}, 'no OpenAPI files'],
  ])('bricht ohne Ausgabe ab: %s', (name, files, message) => {
    const out = join(dir, `out ${name}`);
    const result = run(specs(name, files as Record<string, string>), '--out', out);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(existsSync(out)).toBe(false);
  });

  it('zeigt die Benutzung', () => {
    expect(run('--help')).toMatchObject({ status: 0 });
    expect(run().stderr).toContain('Usage');
    expect(run('x').status).toBe(1);
  });
});
