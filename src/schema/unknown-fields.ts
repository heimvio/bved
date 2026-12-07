// Felder finden, die das Schema nicht kennt.
//
// Die bved-APIs setzen additionalProperties nirgends, unbekannte Felder sind
// also gültig. Ein nachträgliches `additionalProperties: false` bräche allOf,
// und unevaluatedProperties meldet bei einem gescheiterten Zweig auch bekannte
// Felder. Deshalb läuft die Suche getrennt von der Prüfung am Schema entlang.

import type { JsonSchema } from './types.js';
import { isObject, pointerStep } from './util.js';

export interface SchemaAccess {
  resolve(ref: string): JsonSchema;
  matches(schema: JsonSchema, data: unknown): boolean;
}

/** Was alle an einer Stelle geltenden Schemas zusammen über den Wert sagen. */
interface Shape {
  properties: Map<string, JsonSchema[]>;
  /** Schemas für sonstige Felder (additionalProperties). */
  others: JsonSchema[];
  items: JsonSchema[];
  /** Nennt Felder: alles andere ist unbekannt. */
  declares: boolean;
  /** Objekt ohne Angaben zu Feldern. */
  free: boolean;
  /** Weitere Felder sind ausdrücklich erlaubt. */
  open: boolean;
}

const emptyShape = (): Shape => ({ properties: new Map(), others: [], items: [], declares: false, free: false, open: false });

function collect(schema: unknown, data: unknown, shape: Shape, access: SchemaAccess, refs: readonly string[]): void {
  if (!isObject(schema)) return;
  if (typeof schema.$ref === 'string' && !refs.includes(schema.$ref))
    collect(access.resolve(schema.$ref), data, shape, access, [...refs, schema.$ref]);

  if (isObject(schema.properties)) {
    shape.declares = true;
    for (const [name, sub] of Object.entries(schema.properties))
      shape.properties.set(name, [...(shape.properties.get(name) ?? []), sub as JsonSchema]);
  }
  const extra = schema.additionalProperties;
  if (extra === false) shape.declares = true;
  else if (extra === true) shape.open = true;
  else if (isObject(extra)) {
    shape.open = true;
    shape.others.push(extra);
  } else if (!schema.properties && [schema.type].flat().includes('object')) shape.free = true;
  if (isObject(schema.items)) shape.items.push(schema.items);

  for (const sub of (schema.allOf as unknown[] | undefined) ?? []) collect(sub, data, shape, access, refs);
  for (const list of [schema.oneOf, schema.anyOf] as (JsonSchema[] | undefined)[]) {
    if (!list) continue;
    // Passt kein Zweig, ist das schon ein Fehler; dann gelten die Felder aller Zweige als bekannt.
    const matching = list.filter((branch) => access.matches(branch, data));
    for (const branch of matching.length ? matching : list) {
      const own = emptyShape();
      collect(branch, data, own, access, refs);
      for (const [name, subs] of own.properties) shape.properties.set(name, [...(shape.properties.get(name) ?? []), ...subs]);
      shape.others.push(...own.others);
      shape.items.push(...own.items);
      shape.declares ||= own.declares;
      shape.open ||= own.open || (own.free && !own.declares);
    }
  }
  if (isObject(schema.if)) collect(access.matches(schema.if, data) ? schema.then : schema.else, data, shape, access, refs);
}

function walk(schemas: readonly JsonSchema[], data: unknown, path: string, access: SchemaAccess, out: string[]): void {
  if (typeof data !== 'object' || data === null || !schemas.length) return;
  const shape = emptyShape();
  for (const schema of schemas) collect(schema, data, shape, access, []);
  if (Array.isArray(data)) {
    data.forEach((item, i) => walk(shape.items, item, path + pointerStep(i), access, out));
    return;
  }
  for (const [name, value] of Object.entries(data)) {
    // JSON.stringify lässt undefined weg, das Feld wird also nicht gesendet.
    if (value === undefined) continue;
    const at = path + pointerStep(name);
    const known = shape.properties.get(name);
    if (known) walk(known, value, at, access, out);
    else if (shape.open) walk(shape.others, value, at, access, out);
    else if (shape.declares) out.push(at);
  }
}

/** JSON Pointer aller unbekannten Felder; unter einem unbekannten Feld wird nicht weitergesucht. */
export function findUnknownFields(schema: JsonSchema, data: unknown, access: SchemaAccess): string[] {
  const out: string[] = [];
  walk([schema], data, '', access, out);
  return out;
}
