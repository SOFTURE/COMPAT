import { createLineLocator } from "../text.js";

/** One code a pattern captured, with the 1-based line of the capture. */
type CodeOccurrence = { code: string; line: number };

/**
 * Every capture of the named group `code` in `text`, in text order; empty captures are skipped.
 * `regex` must carry the `g` and `d` flags.
 */
export function readCodes(text: string, regex: RegExp): CodeOccurrence[] {
  const getLine = createLineLocator(text);
  const occurrences: CodeOccurrence[] = [];
  // A fresh copy, so a `lastIndex` left by an earlier caller never skips text.
  for (const match of text.matchAll(new RegExp(regex.source, regex.flags))) {
    const code = match.groups?.code?.trim();
    if (code === undefined || code === "") continue;
    const offset = match.indices?.groups?.code?.[0] ?? match.index;
    occurrences.push({ code, line: getLine(offset) });
  }
  return occurrences;
}
