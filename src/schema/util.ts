export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

/** Ein Schritt eines JSON Pointers (RFC 6901). */
export function pointerStep(key: string | number): string {
  return '/' + String(key).replace(/~/g, '~0').replace(/\//g, '~1');
}

export function pointerKeys(pointer: string): string[] {
  return pointer.split('/').slice(1).map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
}

export function schemaId(api: string, name: string): string {
  return `bved:/${encodeURIComponent(api)}/${encodeURIComponent(name)}`;
}
