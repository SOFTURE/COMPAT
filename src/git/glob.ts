import { z } from "zod";

/**
 * Converts a repository-relative glob into a regular expression.
 * Supports `**` (any number of path segments), `*` (within one segment), `?` and `{a,b}`.
 */
export function globToRegExp(glob: string): RegExp {
  let source = "";
  let index = 0;
  /** For every open brace, whether it opened where a path segment starts: its alternatives then start one too. */
  const braces: boolean[] = [];
  while (index < glob.length) {
    const char = glob[index] as string;
    const previous = glob[index - 1];
    const isSegmentStart =
      index === 0 || previous === "/" || (/[{,]/.test(previous ?? "") && braces.at(-1) === true);
    if (char === "*") {
      if (glob[index + 1] === "*") {
        if (isSegmentStart && glob[index + 2] === "/") {
          source += "(?:.*/)?";
          index += 3;
          continue;
        }
        source += ".*";
        index += 2;
        continue;
      }
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else if (char === "{") {
      braces.push(isSegmentStart);
      source += "(?:";
    } else if (char === "}" && braces.length > 0) {
      braces.pop();
      source += ")";
    } else if (char === "," && braces.length > 0) {
      source += "|";
    } else {
      source += char.replace(/[.+^$()|[\]\\]/g, "\\$&");
    }
    index += 1;
  }
  return new RegExp(`^${source}$`);
}

export function matchesGlob(path: string, glob: string): boolean {
  return globToRegExp(glob).test(path);
}

/** Whether the glob compiles; a `{` that is never closed does not. */
function isGlob(glob: string): boolean {
  try {
    globToRegExp(glob);
    return true;
  } catch {
    return false;
  }
}

/** A glob in a config: rejected when the config is parsed, so a typo is a config error and not a failed layer. */
export const globSchema = z.string().min(1).refine(isGlob, "is not a valid glob: a '{' is never closed");
