/**
 * A dialect-aware SQL scanner. It knows where strings, quoted identifiers, comments and Postgres
 * dollar quotes start and end, which is all that is needed to split a script into statements
 * without parsing it. Shared by the `sql-migrations` and `seed` layers.
 */

export type SqlDialect = "postgres" | "sqlserver";

export const SQL_DIALECTS = ["postgres", "sqlserver"] as const satisfies readonly SqlDialect[];

export type SqlStatement = {
  /** Statement text with comments replaced by spaces, trimmed, without the terminating `;`. */
  sql: string;
  /** 1-based line of the statement's first character in the scanned text. */
  line: number;
  /** Offset of the statement's first character in the scanned text. */
  offset: number;
  /** Postgres only: psql runs the rows of the query as SQL (`\gexec`). */
  runsResult?: true;
};

type RangeKind = "code" | "string" | "identifier" | "comment" | "dollar";

type Range = { kind: RangeKind; start: number; end: number };

const IDENTIFIER_CHAR = /[A-Za-z0-9_$]/;
/** DbUp's `$schema$.users`: a placeholder in a qualified name, not a dollar quote. */
const PLACEHOLDER_QUALIFIER = /\$[A-Za-z_][A-Za-z0-9_]*\$\.[A-Za-z_"]/y;
const DOLLAR_TAG = /\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/y;
const GO_LINE = /^[ \t]*go(?:[ \t]+\d+)?[ \t]*\r?$/gim;
/** The comment drizzle splits a migration at, so a statement before it needs no `;`. */
const STATEMENT_BREAKPOINT = /^-->\s*statement-breakpoint\b/;
/** The psql commands that send the query before them, so it needs no `;`: `\g`, `\gx`, `\gset`, `\gexec`, `\gdesc`. */
const PSQL_SEND = /\\g(?:x|set|exec|desc)?(?!\w)/y;
const PSQL_RUN_RESULT = "\\gexec";
/** A line that runs another file: psql's `\i` and `\ir`, also in full, and sqlcmd's `:r`. */
export const INCLUDE_LINE = /^(?:\\(?:i|ir|include|include_relative)|:r)[ \t]+\S/i;
/** T-SQL only: these must be alone in their batch, and their body needs no terminator of its own. */
export const WHOLE_BATCH_STATEMENT =
  /^(?:CREATE(?:\s+OR\s+ALTER)?|ALTER)\s+(?:PROC|PROCEDURE|FUNCTION|TRIGGER|VIEW)\b/i;

function scanLineComment(text: string, start: number): number {
  const end = text.indexOf("\n", start);
  return end === -1 ? text.length : end;
}

function scanBlockComment(text: string, start: number): number {
  let depth = 0;
  let index = start;
  while (index < text.length) {
    if (text.startsWith("/*", index)) {
      depth += 1;
      index += 2;
    } else if (text.startsWith("*/", index)) {
      depth -= 1;
      index += 2;
      if (depth === 0) return index;
    } else {
      index += 1;
    }
  }
  return text.length;
}

type ScanQuotedOptions = { text: string; start: number; close: string; hasBackslashEscapes?: boolean };

function scanQuoted({ text, start, close, hasBackslashEscapes = false }: ScanQuotedOptions): number {
  let index = start + 1;
  while (index < text.length) {
    const char = text[index];
    if (hasBackslashEscapes && char === "\\") {
      index += 2;
      continue;
    }
    if (char === close) {
      if (text[index + 1] === close) {
        index += 2;
        continue;
      }
      return index + 1;
    }
    index += 1;
  }
  return text.length;
}

function isEscapeStringPrefix(text: string, quoteIndex: number): boolean {
  const prefix = text[quoteIndex - 1];
  if (prefix !== "E" && prefix !== "e") return false;
  const beforePrefix = text[quoteIndex - 2];
  return beforePrefix === undefined || !IDENTIFIER_CHAR.test(beforePrefix);
}

/** The index after the Postgres dollar quote that opens at `start`, or `null` when none does. */
export function scanDollarQuote(text: string, start: number): number | null {
  const before = text[start - 1];
  if (before !== undefined && IDENTIFIER_CHAR.test(before)) return null;
  PLACEHOLDER_QUALIFIER.lastIndex = start;
  if (PLACEHOLDER_QUALIFIER.test(text)) return null;
  DOLLAR_TAG.lastIndex = start;
  const tag = DOLLAR_TAG.exec(text)?.[0];
  if (tag === undefined) return null;
  const close = text.indexOf(tag, start + tag.length);
  return close === -1 ? text.length : close + tag.length;
}

const COPY_FROM_STDIN = /^COPY\b.*\bFROM\s+STDIN\b/is;
const COPY_DATA_END = /^\\\.[ \t]*\r?$/gm;

/** Whether a psql command that sends the query before it stands at `index`. */
function isPsqlSend(text: string, index: number): boolean {
  PSQL_SEND.lastIndex = index;
  return PSQL_SEND.test(text);
}

/** Whether only blanks stand between the start of the line and `index`. */
function isLineStart(text: string, index: number): boolean {
  let start = index;
  while (start > 0 && /[ \t]/.test(text[start - 1] as string)) start -= 1;
  return start === 0 || text[start - 1] === "\n";
}

function isIncludeLine(text: string, index: number): boolean {
  return INCLUDE_LINE.test(text.slice(index, index + 24)) && isLineStart(text, index);
}

/**
 * For the `;` at `index` that ends a `COPY ... FROM stdin`, the end of the inline data after it (its `\.`
 * line included); `null` for any other statement. psql reads those lines as data, not as SQL.
 */
function findCopyDataEnd(text: string, statementStart: number, index: number): number | null {
  if (!COPY_FROM_STDIN.test(text.slice(statementStart, index))) return null;
  COPY_DATA_END.lastIndex = index;
  const end = COPY_DATA_END.exec(text);
  return end === null ? null : end.index + end[0].length;
}

/** Splits `text` into contiguous ranges of code, strings, quoted identifiers, comments and dollar quotes. */
function tokenize(text: string, dialect: SqlDialect): Range[] {
  const ranges: Range[] = [];
  let codeStart = 0;
  let index = 0;
  /** Where the current statement's first character of code or text is; -1 before it. */
  let statementStart = -1;
  const push = (kind: RangeKind, start: number, end: number): void => {
    if (codeStart < start) ranges.push({ kind: "code", start: codeStart, end: start });
    ranges.push({ kind, start, end });
    codeStart = end;
    index = end;
  };
  while (index < text.length) {
    const char = text[index];
    if (char === "-" && text[index + 1] === "-") {
      push("comment", index, scanLineComment(text, index));
    } else if (char === "/" && text[index + 1] === "*") {
      push("comment", index, scanBlockComment(text, index));
    } else if (char === "'") {
      const hasBackslashEscapes = dialect === "postgres" && isEscapeStringPrefix(text, index);
      push("string", index, scanQuoted({ text, start: index, close: "'", hasBackslashEscapes }));
    } else if (char === '"') {
      push("identifier", index, scanQuoted({ text, start: index, close: '"' }));
    } else if (char === "[" && dialect === "sqlserver") {
      push("identifier", index, scanQuoted({ text, start: index, close: "]" }));
    } else if (char === "$" && dialect === "postgres") {
      const end = scanDollarQuote(text, index);
      if (end === null) index += 1;
      else push("dollar", index, end);
    } else if (char === "\\" && dialect === "postgres" && isPsqlSend(text, index)) {
      push("comment", index, scanLineComment(text, index));
      statementStart = -1;
    } else if (char === "\\" && dialect === "postgres" && isLineStart(text, index)) {
      // A psql command (`\set`, `\echo`, `\connect`): it runs in the client and ends with the line.
      push("comment", index, scanLineComment(text, index));
    } else if (char === ":" && dialect === "sqlserver" && isIncludeLine(text, index)) {
      push("comment", index, scanLineComment(text, index));
    } else if (char === ";" && dialect === "postgres") {
      const end = statementStart === -1 ? null : findCopyDataEnd(text, statementStart, index);
      if (end === null) index += 1;
      else push("comment", index + 1, end);
      statementStart = -1;
    } else {
      if (statementStart === -1 && /\S/.test(char as string)) statementStart = index;
      index += 1;
    }
  }
  if (codeStart < text.length) ranges.push({ kind: "code", start: codeStart, end: text.length });
  return ranges;
}

/** The text with every comment replaced by what `mask` gives for it, a text of the same length. */
function replaceComments(
  text: string,
  dialect: SqlDialect,
  mask: (comment: string, offset: number) => string,
): string {
  let masked = "";
  for (const range of tokenize(text, dialect)) {
    const part = text.slice(range.start, range.end);
    masked += range.kind === "comment" ? mask(part, range.start) : part;
  }
  return masked;
}

function blank(text: string): string {
  return text.replace(/[^\n]/g, " ");
}

/** The text with every comment replaced by spaces; newlines are kept, so offsets and lines stay true. */
export function maskComments(text: string, dialect: SqlDialect): string {
  return replaceComments(text, dialect, blank);
}

/**
 * The text with comments, strings, quoted identifiers and dollar-quoted bodies replaced by spaces
 * (newlines kept), so keyword tests cannot match inside them; offsets stay true.
 */
export function maskLiterals(text: string, dialect: SqlDialect): string {
  let masked = "";
  for (const range of tokenize(text, dialect)) {
    const part = text.slice(range.start, range.end);
    masked += range.kind === "code" ? part : part.replace(/[^\n]/g, " ");
  }
  return masked;
}

/** The text with everything inside parentheses blanked, the outer parentheses kept. */
export function blankParentheses(text: string): string {
  let depth = 0;
  let blanked = "";
  for (const char of text) {
    if (char === ")") depth -= 1;
    blanked += depth > 0 ? " ".repeat(char.length) : char;
    if (char === "(") depth += 1;
  }
  return blanked;
}

/** A function that gives the 1-based line of an offset in `text`, built once for many lookups. */
export function createLineIndex(text: string): (offset: number) => number {
  const lineStarts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "\n") lineStarts.push(index + 1);
  }
  return (offset) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if ((lineStarts[middle] as number) <= offset) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };
}

/** Sorted offsets of `char` where it is code. */
function getCodeOffsets(text: string, ranges: Range[], char: string): number[] {
  const offsets: number[] = [];
  for (const range of ranges) {
    if (range.kind !== "code") continue;
    for (let index = range.start; index < range.end; index += 1) {
      if (text[index] === char) offsets.push(index);
    }
  }
  return offsets;
}

/** Whether `offset` lies in code; `ranges` are contiguous and sorted, so a binary search finds its range. */
function isInCode(ranges: Range[], offset: number): boolean {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const range = ranges[middle] as Range;
    if (offset < range.start) high = middle - 1;
    else if (offset >= range.end) low = middle + 1;
    else return range.kind === "code";
  }
  return false;
}

/** `[start, end)` of every `GO` line of a T-SQL script that is code; `masked` has no comments. */
export function findGoLines(masked: string): [number, number][] {
  return findCodeGoLines(masked, tokenize(masked, "sqlserver"));
}

function findCodeGoLines(masked: string, ranges: Range[]): [number, number][] {
  const lines: [number, number][] = [];
  for (const match of masked.matchAll(GO_LINE)) {
    const keyword = match.index + match[0].search(/\S/);
    if (isInCode(ranges, keyword)) lines.push([match.index, match.index + match[0].length]);
  }
  return lines;
}

/** `[start, end)` spans between `GO` lines (SQL Server) or the whole text (Postgres). */
function getBatches(masked: string, ranges: Range[], dialect: SqlDialect): [number, number][] {
  if (dialect !== "sqlserver") return [[0, masked.length]];
  const batches: [number, number][] = [];
  let start = 0;
  for (const [lineStart, lineEnd] of findCodeGoLines(masked, ranges)) {
    batches.push([start, lineStart]);
    start = lineEnd;
  }
  batches.push([start, masked.length]);
  return batches;
}

/**
 * Splits a script into statements. `;` ends a statement outside strings, quoted identifiers,
 * comments and dollar quotes, and so do drizzle's `--> statement-breakpoint` and psql's `\g` commands. In
 * `sqlserver`, a line holding only `GO` also ends one, and a batch
 * that defines a procedure, function, trigger or view stays a single statement. A line that runs another file
 * (`INCLUDE_LINE`) is a statement of its own.
 */
export function splitStatements(text: string, dialect: SqlDialect): SqlStatement[] {
  const includes: { sql: string; offset: number }[] = [];
  const masked = replaceComments(text, dialect, (comment, offset) => {
    if (INCLUDE_LINE.test(comment)) includes.push({ sql: comment.trimEnd(), offset });
    return STATEMENT_BREAKPOINT.test(comment) || isPsqlSend(comment, 0)
      ? `;${blank(comment.slice(1))}`
      : blank(comment);
  });
  const ranges = tokenize(masked, dialect);
  const lineAt = createLineIndex(text);
  const statements: SqlStatement[] = [];
  const emit = (start: number, end: number): void => {
    const raw = masked.slice(start, end);
    const leading = raw.length - raw.trimStart().length;
    const sql = raw.trim().replace(/;$/, "").trimEnd();
    if (sql === "") return;
    statements.push({
      sql,
      line: lineAt(start + leading),
      offset: start + leading,
      ...(dialect === "postgres" && text.startsWith(PSQL_RUN_RESULT, end) ? { runsResult: true } : {}),
    });
  };
  const terminators = getCodeOffsets(masked, ranges, ";");
  let next = 0;
  for (const [batchStart, batchEnd] of getBatches(masked, ranges, dialect)) {
    while (next < terminators.length && (terminators[next] as number) < batchStart) next += 1;
    if (
      dialect === "sqlserver" &&
      WHOLE_BATCH_STATEMENT.test(masked.slice(batchStart, batchEnd).trimStart())
    ) {
      emit(batchStart, batchEnd);
      continue;
    }
    let start = batchStart;
    while (next < terminators.length && (terminators[next] as number) < batchEnd) {
      const index = terminators[next] as number;
      emit(start, index);
      start = index + 1;
      next += 1;
    }
    emit(start, batchEnd);
  }
  if (includes.length === 0) return statements;
  statements.push(...includes.map(({ sql, offset }) => ({ sql, line: lineAt(offset), offset })));
  return statements.sort((a, b) => a.offset - b.offset);
}

/**
 * Words that start a T-SQL statement at the start of a line. Semicolons are optional in T-SQL, so
 * a line starting with one of them ends the statement before it. `SET` counts only for session
 * options and variables (not `SET Language = ...`, a column), so the `SET` clause of an `UPDATE` on its own line does not split it;
 * `ALTER` and `DROP` count only with an object kind, so an `ALTER TABLE` action on its own line does not.
 */
const TSQL_LINE_STATEMENT =
  /(?:INSERT|UPDATE|DELETE|MERGE|TRUNCATE|IF|ELSE|WHILE|BEGIN|END|PRINT|DECLARE|EXEC|EXECUTE|RAISERROR|THROW|RETURN|COMMIT|ROLLBACK|GO|CREATE|(?:ALTER|DROP)\s+(?:TABLE|VIEW|PROC|PROCEDURE|FUNCTION|TRIGGER|TYPE|SCHEMA|SEQUENCE|SYNONYM)|SET\s+(?:@|IDENTITY_INSERT\b|NOCOUNT\b|XACT_ABORT\b|ANSI_\w+|QUOTED_IDENTIFIER\b|ARITHABORT\b|LANGUAGE\b|DATEFORMAT\b|DEADLOCK_PRIORITY\b|LOCK_TIMEOUT\b|TRANSACTION\b)(?!\s*=))\b/iy;
/** T-SQL statements that hold no query of their own on a later line, so a line starting with `SELECT` ends them. */
const TSQL_HEADER = /\s*(?:SET|DECLARE|PRINT)\b/iy;
const TSQL_SELECT = /SELECT\b/iy;
/** T-SQL `UPDATE STATISTICS <table>` refreshes the query planner's statistics; it changes no rows. */
export const TSQL_UPDATE_STATISTICS = /^UPDATE\s+STATISTICS\b/i;
const CASE_WORD = /(?:CASE|END)\b/iy;

/**
 * Whether the code just before `index`, ignoring whitespace, cannot end a statement: `THEN` (a `MERGE` clause), or a
 * comma or the first word of a permission list (`GRANT SELECT,\n INSERT`).
 */
function isAfterOpenClause(text: string, index: number): boolean {
  let end = index;
  while (end > 0 && /\s/.test(text[end - 1] as string)) end -= 1;
  return /(?:,|(?:^|\W)(?:THEN|GRANT|DENY|REVOKE))$/i.test(text.slice(Math.max(0, end - 7), end));
}

/**
 * Offset of the next T-SQL statement inside `sql` after `from` (a line starting with a statement word,
 * outside parentheses, quotes and `CASE ... END`, not right after a comma or a `MERGE` clause's `THEN`), or -1.
 * `sql` has no comments (`splitStatements` masks them).
 */
export function findNextTsqlStatement(sql: string, from = 0): number {
  const closers: Record<string, string> = { "'": "'", '"': '"', "[": "]" };
  let depth = 0;
  let caseDepth = 0;
  let isLineStart = false;
  let index = from;
  TSQL_HEADER.lastIndex = from;
  const starts = TSQL_HEADER.test(sql) ? [TSQL_LINE_STATEMENT, TSQL_SELECT] : [TSQL_LINE_STATEMENT];
  const isStatement = (start: RegExp): boolean => {
    start.lastIndex = index;
    return start.test(sql);
  };
  while (index < sql.length) {
    const char = sql[index] as string;
    const close = closers[char];
    if (close !== undefined) {
      index = scanQuoted({ text: sql, start: index, close });
      isLineStart = false;
      continue;
    }
    if (/\s/.test(char)) {
      if (char === "\n") isLineStart = true;
      index += 1;
      continue;
    }
    if (isLineStart && depth === 0 && caseDepth === 0) {
      if (starts.some(isStatement) && !isAfterOpenClause(sql, index)) return index;
    }
    isLineStart = false;
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (!/[\w$#@]/.test(sql[index - 1] ?? " ")) {
      CASE_WORD.lastIndex = index;
      const word = CASE_WORD.exec(sql)?.[0].toUpperCase();
      if (word === "CASE") caseDepth += 1;
      else if (word === "END" && caseDepth > 0) caseDepth -= 1;
    }
    index += 1;
  }
  return -1;
}

/**
 * Splits a T-SQL statement of `splitStatements` further at lines that start another statement, for
 * scripts without semicolons. A batch that defines a procedure, function, trigger or view stays whole.
 */
export function splitTsqlLines(statement: SqlStatement): SqlStatement[] {
  if (WHOLE_BATCH_STATEMENT.test(statement.sql)) return [statement];
  const parts: SqlStatement[] = [];
  let start = 0;
  let line = statement.line;
  while (start < statement.sql.length) {
    const next = findNextTsqlStatement(statement.sql, start);
    const end = next === -1 ? statement.sql.length : next;
    const raw = statement.sql.slice(start, end);
    parts.push({ sql: raw.trimEnd(), line, offset: statement.offset + start });
    line += raw.split("\n").length - 1;
    start = end;
  }
  return parts;
}

/**
 * Splits `text` at `separator` where it is outside parentheses, the brackets of a Postgres array, strings,
 * quoted identifiers, comments and dollar quotes. Used for column lists, `VALUES` tuples and `ALTER TABLE` actions.
 */
export function splitTopLevel(text: string, dialect: SqlDialect, separator = ","): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (const range of tokenize(text, dialect)) {
    if (range.kind !== "code") continue;
    for (let index = range.start; index < range.end; index += 1) {
      const char = text[index];
      if (char === "(" || char === "[") depth += 1;
      else if (char === ")" || char === "]") depth -= 1;
      else if (char === separator && depth === 0) {
        parts.push(text.slice(start, index).trim());
        start = index + 1;
      }
    }
  }
  parts.push(text.slice(start).trim());
  return parts.filter((part) => part !== "");
}

/** Index of the `)` that closes the `(` at `openIndex`, or -1 when it is not closed. */
export function findClosingParen(text: string, openIndex: number, dialect: SqlDialect): number {
  let depth = 0;
  for (const range of tokenize(text, dialect)) {
    if (range.kind !== "code" || range.end <= openIndex) continue;
    for (let index = Math.max(range.start, openIndex); index < range.end; index += 1) {
      if (text[index] === "(") depth += 1;
      else if (text[index] === ")") {
        depth -= 1;
        if (depth === 0) return index;
      }
    }
  }
  return -1;
}
