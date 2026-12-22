import { IDENTIFIER_PATTERN, type SqlName } from "./identifiers.js";
import {
  blankParentheses,
  findClosingParen,
  maskLiterals,
  type SqlDialect,
  splitTopLevel,
} from "./statements.js";

/** Finds SQL that a statement builds and runs as text. Shared by the `sql-migrations` and `seed` layers. */

/** T-SQL `EXEC (...)`: dynamic SQL given as an expression in parentheses. */
const TSQL_EXEC_EXPRESSION = /^EXEC(?:UTE)?\s*\(/i;
/** T-SQL `EXEC sp_executesql`, optionally schema-qualified, with an optional `@result =` and `@stmt =` name. */
const TSQL_SP_EXECUTESQL =
  /^EXEC(?:UTE)?\s+(?:@\w+\s*=\s*)?(?:(?:\[?\w+\]?)?\.){0,2}\[?sp_executesql\]?(?![\w$#@])\s*(?:@stmt\s*=\s*)?/i;
/** PL/pgSQL `EXECUTE <expression>` inside a `DO` body. */
const PLPGSQL_EXECUTE = /^EXECUTE\b\s*/i;
/** What may follow the literal of a PL/pgSQL `EXECUTE` without changing the executed text. */
const PLPGSQL_EXECUTE_TAIL = /^(?:$|(?:USING|INTO)\b)/i;
const DOLLAR_QUOTE = /\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/y;

/** A string literal: its unescaped text, the offset of its first character of text, and the index after it. */
type Literal = { text: string; offset: number; end: number };

/**
 * Dynamic SQL found at the start of a statement: a body given as one literal, or an expression the
 * reader cannot evaluate (a variable, a concatenation, a `format(...)` call).
 */
export type DynamicSql =
  | { kind: "literal"; literal: Literal }
  | { kind: "expression"; text: string; firstLiteral: string | null };

/** Whether the string that opens at `index` is a Postgres `E'...'`. */
function isEscapeString(text: string, index: number, dialect: SqlDialect): boolean {
  if (dialect !== "postgres" || !/[Ee]/.test(text[index - 1] ?? "")) return false;
  return !/[\w$]/.test(text[index - 2] ?? "");
}

const ESCAPED: Record<string, string> = { n: "\n", r: "\n", t: "\t" };

/**
 * When a string or quoted identifier starts at `index`, the index just after it; otherwise -1.
 * Postgres `E'...'` strings use backslash escapes.
 */
export function skipQuoted(text: string, index: number, dialect: SqlDialect): number {
  const char = text[index];
  if (char !== "'" && char !== '"' && !(char === "[" && dialect === "sqlserver")) return -1;
  const close = char === "[" ? "]" : char;
  const hasBackslashEscapes = char === "'" && isEscapeString(text, index, dialect);
  let end = index + 1;
  while (end < text.length) {
    if (hasBackslashEscapes && text[end] === "\\") {
      end += 2;
      continue;
    }
    if (text[end] === close) {
      if (text[end + 1] !== close) return end + 1;
      end += 2;
      continue;
    }
    end += 1;
  }
  return text.length;
}

/** The tag of a Postgres dollar quote that opens at `index` (`$$`, `$body$`), or `null`. */
function findDollarTag(text: string, index: number): string | null {
  if (/[\w$]/.test(text[index - 1] ?? " ")) return null;
  DOLLAR_QUOTE.lastIndex = index;
  return DOLLAR_QUOTE.exec(text)?.[0] ?? null;
}

/**
 * Reads the string literal starting at `start` (after whitespace): `'...'`, T-SQL `N'...'` or a
 * Postgres dollar quote. `null` for anything else, including Postgres `E'...'`, whose backslash
 * escapes could change the text and its lines.
 */
function readLiteral(sql: string, start: number, dialect: SqlDialect): Literal | null {
  let index = start;
  while (/\s/.test(sql[index] ?? "")) index += 1;
  if (dialect === "sqlserver" && /[Nn]/.test(sql[index] ?? "") && sql[index + 1] === "'") index += 1;
  if (sql[index] === "'") {
    const end = skipQuoted(sql, index, dialect);
    if (end > sql.length || sql[end - 1] !== "'" || end - index < 2) return null;
    return { text: sql.slice(index + 1, end - 1).replaceAll("''", "'"), offset: index + 1, end };
  }
  const tag = dialect === "postgres" ? findDollarTag(sql, index) : null;
  if (tag === null) return null;
  const close = sql.indexOf(tag, index + tag.length);
  if (close === -1) return null;
  return { text: sql.slice(index + tag.length, close), offset: index + tag.length, end: close + tag.length };
}

/** What stands between two literals that make one text: `'a' || 'b'`, `N'a' + N'b'`. */
const CONCATENATION = /^(?:\+|\|\|)?[NE]?$/i;

/**
 * The text of every string literal of an expression, `'...'` or a Postgres dollar quote, in order; literals with only
 * a concatenation between them count as one. `end`: the index after the last one. `hasTail`: whether something else
 * follows it.
 */
function readLiterals(
  expression: string,
  dialect: SqlDialect,
): { literals: string[]; end: number; hasTail: boolean } {
  const literals: string[] = [];
  let index = 0;
  let lastEnd = 0;
  let hasTail = false;
  const add = (text: string, start: number, end: number): void => {
    const last = literals.at(-1);
    if (last !== undefined && CONCATENATION.test(expression.slice(lastEnd, start).replace(/\s+/g, ""))) {
      literals[literals.length - 1] = last + text;
    } else literals.push(text);
    lastEnd = end;
    index = end;
    hasTail = false;
  };
  while (index < expression.length) {
    const tag = dialect === "postgres" && expression[index] === "$" ? findDollarTag(expression, index) : null;
    const close = tag === null ? -1 : expression.indexOf(tag, index + tag.length);
    if (tag !== null && close !== -1) {
      add(expression.slice(index + tag.length, close), index, close + tag.length);
      continue;
    }
    const end = skipQuoted(expression, index, dialect);
    if (end === -1) {
      if (/[\w@]/.test(expression[index] as string)) hasTail = true;
      index += 1;
      continue;
    }
    if (expression[index] === "'") {
      const text = expression.slice(index + 1, end - 1).replaceAll("''", "'");
      const isEscaped = isEscapeString(expression, index, dialect);
      add(isEscaped ? text.replace(/\\(.)/gs, (_, char) => ESCAPED[char] ?? char) : text, index, end);
    }
    index = end;
  }
  return { literals, end: lastEnd, hasTail };
}

/** Reads `expression` (the text after the dynamic-SQL keyword) as one literal followed by `isTail`, or as an expression. */
function readDynamicBody(
  sql: string,
  start: number,
  dialect: SqlDialect,
  isTail: (rest: string) => boolean,
): DynamicSql {
  const literal = readLiteral(sql, start, dialect);
  if (literal && isTail(sql.slice(literal.end).trim())) return { kind: "literal", literal };
  return {
    kind: "expression",
    text: sql.slice(start),
    firstLiteral: readLiterals(sql.slice(start), dialect).literals[0] ?? null,
  };
}

/**
 * Dynamic SQL at the start of `piece`: T-SQL `EXEC (...)` and `EXEC sp_executesql`, and PL/pgSQL
 * `EXECUTE` inside a `DO` body (a top-level Postgres `EXECUTE` runs a prepared statement). `null`
 * for anything else, including a T-SQL procedure call. `isNested`: `sql` comes from inside another statement.
 */
export function findDynamicSql(sql: string, dialect: SqlDialect, isNested: boolean): DynamicSql | null {
  if (dialect === "sqlserver") {
    const expression = TSQL_EXEC_EXPRESSION.exec(sql);
    if (expression) {
      const open = expression[0].length - 1;
      const close = findClosingParen(sql, open, dialect);
      const inner = close === -1 ? sql.length : close;
      return readDynamicBody(sql.slice(0, inner), open + 1, dialect, (rest) => rest === "");
    }
    const procedure = TSQL_SP_EXECUTESQL.exec(sql);
    if (!procedure) return null;
    return readDynamicBody(sql, procedure[0].length, dialect, (rest) => rest === "" || rest.startsWith(","));
  }
  const execute = isNested ? PLPGSQL_EXECUTE.exec(sql) : null;
  if (!execute) return null;
  return readDynamicBody(sql, execute[0].length, dialect, (rest) => PLPGSQL_EXECUTE_TAIL.test(rest));
}

/** Words that end the select list of a query. */
const SELECT_LIST_END =
  /\b(?:FROM|WHERE|GROUP|HAVING|WINDOW|ORDER|LIMIT|OFFSET|FETCH|UNION|INTERSECT|EXCEPT)\b/i;
/** The name of a column of the result, after the last literal of its expression. */
const COLUMN_ALIAS = new RegExp(`^(?:AS\\s+)?${IDENTIFIER_PATTERN}$`, "i");

/**
 * SQL that the select lists of a query build and psql then runs, one statement text per column
 * (`SELECT 'CREATE ROLE app' WHERE ... \gexec`).
 */
export function readQueriedSql(query: string, dialect: SqlDialect): DynamicSql[] {
  const code = blankParentheses(maskLiterals(query, dialect));
  const found: DynamicSql[] = [];
  for (const select of code.matchAll(/\bSELECT\b/gi)) {
    const start = select.index + select[0].length;
    const length = code.slice(start).search(SELECT_LIST_END);
    const list = query.slice(start, length === -1 ? undefined : start + length);
    let offset = 0;
    for (const column of splitTopLevel(list, dialect)) {
      offset = list.indexOf(column, offset);
      const { end } = readLiterals(column, dialect);
      const isNamed = end > 0 && COLUMN_ALIAS.test(column.slice(end).trim());
      const columnEnd = start + offset + (isNamed ? end : column.length);
      found.push(readDynamicBody(query.slice(0, columnEnd), start + offset, dialect, (rest) => rest === ""));
      offset += column.length;
    }
  }
  return found.length > 0 ? found : [readDynamicBody(query, 0, dialect, () => false)];
}

/** Stands for the parts of a dynamic statement that only the database knows. */
const UNKNOWN_PART = "dynamic_part";

/** Whether only the database knows the text: a name that dynamic SQL builds, wholly or in part. */
export function hasUnknownPart(text: string): boolean {
  return text.includes(UNKNOWN_PART);
}

/** Whether two statements with this name may mean different objects. A schema in a variable stays the same one. */
export function isUnknownName(name: SqlName): boolean {
  return hasUnknownPart(name.parts.at(-1) ?? "");
}

const FORMAT_CALL = /^\s*(?:pg_catalog\s*\.\s*)?format\s*\(/i;
/** A placeholder of Postgres `format(...)`: `%I`, `%s`, `%1$L`. */
const FORMAT_PLACEHOLDER = /%(?:\d+\$)?-?\d*[ILs]/g;

/**
 * The statement text an expression builds, as far as its literals show it: the literals in order
 * with `dynamic_part` for what stands between them (`'DROP TABLE ' || t` gives `DROP TABLE dynamic_part`),
 * or the template of a `format(...)` call. `null` when the expression has no literal.
 */
export function sketchDynamicSql(expression: string, dialect: SqlDialect): string | null {
  const { literals, hasTail } = readLiterals(expression, dialect);
  const [first] = literals;
  if (first === undefined) return null;
  if (dialect === "postgres" && FORMAT_CALL.test(expression)) {
    return first.replace(FORMAT_PLACEHOLDER, UNKNOWN_PART).replaceAll("%%", "%");
  }
  return literals.join(UNKNOWN_PART) + (hasTail ? UNKNOWN_PART : "");
}
