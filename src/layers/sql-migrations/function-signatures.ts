import { unquoteIdentifier } from "../../sql/identifiers.js";
import { findClosingParen, maskLiterals, type SqlDialect, splitTopLevel } from "../../sql/statements.js";

/** Object kinds that Postgres finds by name and argument types, so one name may stand for several objects. */
const OVERLOADED_KINDS: ReadonlySet<string> = new Set(["function", "procedure", "aggregate"]);
const ARGUMENT_MODE = /^(?:IN\s+OUT|INOUT|IN|OUT|VARIADIC)\s+/i;
/** Types of several words; the first word of any other text of several words is the argument's name. */
const LONG_TYPE =
  /^(?:double precision|(?:character|bit) varying|time(?:stamp)?(?: ?\(\d+\))? with(?:out)? time zone)/;
const TYPE_ALIASES: Record<string, string> = {
  int: "integer",
  int2: "smallint",
  int4: "integer",
  int8: "bigint",
  bool: "boolean",
  float8: "double precision",
  float4: "real",
  decimal: "numeric",
  varchar: "character varying",
  timestamptz: "timestamp with time zone",
  "timestamp without time zone": "timestamp",
};

/** The type of one argument as `CREATE` or `DROP` writes it: `t text DEFAULT 'x'` and `text` give `text`. */
function getArgumentType(argument: string, dialect: SqlDialect): string {
  const code = argument.replace(ARGUMENT_MODE, "");
  const defaultStart = maskLiterals(code, dialect).search(/\s*(?:\bDEFAULT\b|:?=)/i);
  const text = (defaultStart === -1 ? code : code.slice(0, defaultStart))
    .trim()
    .replace(/\s+/g, " ")
    .replace(/ ?\. ?/g, ".")
    .toLowerCase();
  const isNamed = /\s/.test(text) && !LONG_TYPE.test(text);
  const type = (isNamed ? text.replace(/^(?:"[^"]*"|\S+) /, "") : text)
    .replace(/\(\s*\d+(?:\s*,\s*\d+)?\s*\)/g, "")
    .replace(/^(?:pg_catalog|public)\./, "")
    .replace(/\s+(?=\[|$)/g, "");
  const base = type.replace(/(?:\[\d*\])+$/, "");
  const name = unquoteIdentifier(base);
  return (TYPE_ALIASES[name] ?? name) + type.slice(base.length);
}

/**
 * What tells an object from others of its name: the argument types of a Postgres function, procedure or
 * aggregate, and an empty text for any other object. `rest` is the statement's text after the name; `null`
 * when it gives no argument list.
 */
export function getSignature(kind: string, rest: string, dialect: SqlDialect): string | null {
  if (dialect !== "postgres" || !OVERLOADED_KINDS.has(kind)) return "";
  const list = rest.trimStart();
  if (!list.startsWith("(")) return null;
  const close = findClosingParen(list, 0, dialect);
  if (close === -1) return null;
  return splitTopLevel(list.slice(1, close), dialect)
    .filter((argument) => !/^OUT\s/i.test(argument))
    .map((argument) => getArgumentType(argument, dialect))
    .join(", ");
}
