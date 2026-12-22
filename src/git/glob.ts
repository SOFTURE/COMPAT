import { z } from "zod";

/**
 * Converts a repository-relative glob into a regular expression.
 * Supports `**` (any number of path segments), `*` (within one segment), `?` and `{a,b}`.
 */
export function globToRegExp(glob: string): RegExp {
  let source = "";
  let index = 0;
  let braceDepth = 0;
  while (index < glob.length) {
    const char = glob[index] as string;
    if (char === "*") {
      if (glob[index + 1] === "*") {
        const isWholeSegment = (index === 0 || glob[index - 1] === "/") && glob[index + 2] === "/";
        if (isWholeSegment) {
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
      braceDepth += 1;
      source += "(?:";
    } else if (char === "}" && braceDepth > 0) {
      braceDepth -= 1;
      source += ")";
    } else if (char === "," && braceDepth > 0) {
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
