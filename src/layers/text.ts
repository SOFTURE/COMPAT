/** Text helpers the layers share: line numbers, ordering, patterns built from text, `{part}` templates. */

/** Maps offsets of `text` to 1-based line numbers; built once, so a large file is not rescanned per offset. */
export function createLineLocator(text: string): (offset: number) => number {
  const lineStarts = [0];
  for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1)) {
    lineStarts.push(index + 1);
  }
  return (offset) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((lineStarts[middle] as number) <= offset) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };
}

/** The 1-based line of one offset; for many offsets of one text use `createLineLocator`. */
export function getLineAt(text: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset; index++) if (text.charCodeAt(index) === 10) line++;
  return line;
}

/** Orders by code unit, the same on every machine (no locale). */
export function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** The text as a pattern that matches it literally. */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const TEMPLATE_PART = /\{([A-Za-z0-9_-]+)\}/g;

/** A composed template with the value of every `{part}` in place. */
export function fillTemplate(template: string, getPart: (part: string) => string): string {
  return template.replace(TEMPLATE_PART, (_, part: string) => getPart(part));
}

/** The `{part}` names of a composed template, in order of appearance. */
export function getTemplateParts(template: string): string[] {
  return [...template.matchAll(TEMPLATE_PART)].map((match) => match[1] as string);
}
