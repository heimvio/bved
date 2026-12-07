// OpenAPI-Text lesen und die API erkennen. Dateien öffnet der Aufrufer.

import { parseDocument } from 'yaml';
import { isObject } from './util.js';
import { BvedSchemaError } from './types.js';

/** Liest YAML oder JSON (JSON ist eine Teilmenge von YAML). */
export function parseOpenApi(text: string): object {
  const yaml = parseDocument(text);
  if (yaml.errors.length) throw new BvedSchemaError('OpenAPI-Datei nicht lesbar', yaml.errors.map((e) => e.message));
  const doc: unknown = yaml.toJS();
  if (!isObject(doc)) throw new BvedSchemaError('OpenAPI-Datei enthält kein Objekt');
  return doc;
}

/** Kennzeichnende Operation je API; Titel und Dateinamen wechseln zwischen den Versionen. */
const API_BY_OPERATION: [operationId: string, api: string][] = [
  ['sendSetup', 'bud'],
  ['sendOnSiteRoles', 'osr'],
  ['sendBillingInput', 'bi'],
  ['getAvailableBillingresultsForPeriod', 'br'],
  ['listDocuments', 'documents'],
  ['getConsumptionSummary', 'consumption-data'],
];

/**
 * Kennung der API: bud, osr, bi, br, documents, consumption-data. On-Site Roles
 * in Version 1 heißt osr-1, weil ältere Anbieter sie neben Version 2 nutzen.
 * Andere Dokumente bekommen eine Kennung aus ihrem Titel.
 */
export function apiIdOf(doc: object): string {
  const { paths, info } = doc as { paths?: unknown; info?: { title?: unknown; version?: unknown } };
  const ids = new Set<unknown>();
  for (const item of Object.values(isObject(paths) ? paths : {}))
    for (const op of Object.values(isObject(item) ? item : {})) if (isObject(op)) ids.add(op.operationId);
  const known = API_BY_OPERATION.find(([operationId]) => ids.has(operationId))?.[1];
  if (known === 'osr' && /^1(\.|$)/.test(String(info?.version))) return 'osr-1';
  if (known) return known;
  const slug = String(info?.title ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return slug || 'api';
}
