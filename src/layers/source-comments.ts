import { isCommentStart } from "./client-usage/read-typescript-client.js";
import { type SourceLanguage, tokenize } from "./persisted-enums/tokenize.js";

const LANGUAGES: [RegExp, SourceLanguage][] = [
  [/\.cs$/i, "csharp"],
  [/\.[cm]?[jt]sx?$/i, "typescript"],
];

/**
 * The text of a C#, TypeScript or JavaScript file with spaces for its comments, so offsets and lines stay; any other
 * file as it is. A `///` comment stays: documentation of an endpoint may be what a pattern reads. So does a text the
 * scanner may have lost its way in, since a string taken for a comment would hide a match.
 */
export function blankSourceComments(text: string, path: string): string {
  const language = LANGUAGES.find(([pattern]) => pattern.test(path))?.[1];
  if (language === undefined) return text;
  let isInDoubt = false;
  let result = "";
  let offset = 0;
  const onComment = (start: number, end: number) => {
    const isKept = language === "csharp" ? text.startsWith("///", start) : !isCommentStart(text, start);
    if (isKept) return;
    result += text.slice(offset, start) + text.slice(start, end).replace(/[^\r\n]/g, " ");
    offset = end;
  };
  tokenize(text, language, onComment, () => {
    isInDoubt = true;
  });
  return isInDoubt ? text : result + text.slice(offset);
}
