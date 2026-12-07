// Liest die JSON-Beispiele zur Laufzeit aus den Textfassungen der Leitfäden
// (erp-implementierungsleitfaden-*.txt in BVED_SPEC_DIR).

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface GuideExample {
  guide: string;
  /** Abschnitt und laufende Nummer darin, z. B. '8.3#1'. */
  id: string;
  json: string;
}

/** Fuß- und Kopfzeilen der Seiten stehen auch mitten in Beispielen. */
const PAGE_LINE = /^bved e\.V\..*Seite \d+ \/ \d+\s*$|^\f/;

export function loadGuideExamples(dir: string): GuideExample[] {
  const out: GuideExample[] = [];
  const files = readdirSync(dir).filter((f) => /^erp-implementierungsleitfaden-.*\.txt$/.test(f)).sort();
  for (const guide of files) {
    const lines = readFileSync(join(dir, guide), 'utf8').split('\n').filter((l) => !PAGE_LINE.test(l));
    const perSection = new Map<string, number>();
    let section = '';
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      section = /^ ?((?:\d+|[A-Z])\.\d+) \S/.exec(line)?.[1] ?? section;
      if (!/^ {4}\{(?:\s*$| ")/.test(line)) continue;
      const block = [line.trim()];
      if (!line.trimEnd().endsWith('}')) while (++i < lines.length && block.push(lines[i]!.trim()) && !/^ {4}\}\s*$/.test(lines[i]!));
      const no = (perSection.get(section) ?? 0) + 1;
      perSection.set(section, no);
      // Umbrochene Texte werden mit Leerzeichen verbunden; „[ ... ]" steht für weggelassene Einträge.
      out.push({ guide, id: `${section}#${no}`, json: block.join(' ').replace(/\[ \.\.\. \]/g, '[]') });
    }
  }
  return out;
}
