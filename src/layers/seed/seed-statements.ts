import { type DynamicSql, findDynamicSql, readQueriedSql, skipQuoted } from "../../sql/dynamic-sql.js";
import {
  IDENTIFIER_PATTERN,
  NAME_PATTERN,
  parseName,
  resolveAlias,
  type SqlName,
  unquoteIdentifier,
} from "../../sql/identifiers.js";
import {
  createLineIndex,
  findClosingParen,
  findNextTsqlStatement,
  INCLUDE_LINE,
  maskComments,
  maskLiterals,
  type SqlDialect,
  scanDollarQuote,
  splitStatements,
  splitTopLevel,
  TSQL_UPDATE_STATISTICS,
  WHOLE_BATCH_STATEMENT,
} from "../../sql/statements.js";

/**
 * Reads a seed script (a script that runs on every deploy) into the statements that write rows.
 * Row-bearing statements keep one entry per row with its key, so two versions of a seed can be
 * compared row by row; other writes keep their normalised text.
 */

/** What a statement does when the row already exists: overwrite it, leave it, or nothing guards it. */
export type ConflictMode = "update" | "ignore" | "none";

export type SeedRow = {
  /** Normalised values of the key columns, joined with `, `. */
  key: string;
  /** Normalised values of the whole row, joined with `, `. */
  values: string;
  /** 1-based line of the row's tuple. */
  line: number;
};

export type SeedStatement =
  | {
      kind: "rows";
      table: SqlName;
      /** Column names as written (unquoted); empty when the statement has no column list. */
      columns: string[];
      /** Columns the row key is made of, as written; `[]` with no column list (the first value is the key). */
      keyColumns: string[];
      rows: SeedRow[];
      mode: ConflictMode;
      /** `MERGE ... WHEN NOT MATCHED BY SOURCE THEN DELETE`: rows missing from the source are deleted. */
      deletesMissing: boolean;
      /**
       * The normalised `IF NOT EXISTS (...)` condition when the mode comes from such a guard: it checks
       * once for the whole block, so a row added under a guard the base already had never reaches
       * databases where the guard is false.
       */
      guard: string | null;
      /** Normalised text of what the statement does with its rows (`ON CONFLICT ...`, the `MERGE` clauses). */
      action: string;
      line: number;
    }
  | {
      kind: "insert-query";
      table: SqlName;
      mode: ConflictMode;
      /** Normalised text, prefixed with the `IF NOT EXISTS` guard when one applies. */
      text: string;
      line: number;
    }
  | {
      kind: "merge-query";
      table: SqlName;
      updates: boolean;
      deletes: boolean;
      inserts: boolean;
      text: string;
      line: number;
    }
  | { kind: "update" | "delete" | "truncate"; table: SqlName; text: string; line: number }
  /**
   * A statement that writes rows in a shape the reader does not know: a CTE, dynamic SQL without a
   * literal body, `COPY ... FROM`, `BULK INSERT`, nested SQL beyond the nesting limit.
   */
  | { kind: "unknown-write"; text: string; line: number };

/** Nested SQL (a `DO` body, a dynamic-SQL literal) is unwrapped at most this deep. */
const MAX_NESTING = 3;

const NAME = NAME_PATTERN;
const IDENT = IDENTIFIER_PATTERN;
const TOP = "(?:TOP\\s*\\([^)]*\\)\\s+)?";

const pattern = (source: string) => new RegExp(source, "is");

const INSERT = pattern(`^INSERT\\s+(?:INTO\\s+)?(${NAME})(?:\\s+AS\\s+(?!VALUES\\b|SELECT\\b)${IDENT})?\\s*`);
const MERGE = pattern(
  `^MERGE\\s+${TOP}(?:INTO\\s+)?(${NAME})(?:\\s+WITH\\s*\\([^)]*\\))?(?:\\s+(?:AS\\s+)?(?!USING\\b)${IDENT})?\\s+USING\\s+`,
);
const UPDATE = pattern(`^UPDATE\\s+${TOP}(?:ONLY\\s+)?(${NAME})`);
const DELETE = pattern(`^DELETE\\s+${TOP}(?:FROM\\s+)?(?:ONLY\\s+)?(${NAME})`);
const TRUNCATE = pattern(`^TRUNCATE\\s+(?:TABLE\\s+)?(?=(?:ONLY\\s+)?${NAME})`);
/** One table of the list of a `TRUNCATE`; `RESTART IDENTITY CASCADE` may follow the last one. */
const TRUNCATED_TABLE = pattern(`^(?:ONLY\\s+)?(${NAME})(?:\\s*\\*)?`);
const DO_BLOCK = pattern("^DO\\s+(?:LANGUAGE\\s+\\w+\\s+)?(\\$\\w*\\$)(.*)\\1(?:\\s+LANGUAGE\\s+\\w+)?$");
const ON_CONFLICT = pattern("\\bON\\s+CONFLICT\\b(.*?)\\bDO\\s+(UPDATE|NOTHING)\\b");
const WHERE_NOT_EXISTS = pattern("\\bWHERE\\s+NOT\\s+EXISTS\\s*\\(");
const MERGE_CLAUSE =
  /\bWHEN\s+(NOT\s+MATCHED(?:\s+BY\s+(SOURCE|TARGET))?|MATCHED)\b.*?\bTHEN\s+(UPDATE|DELETE|INSERT|DO\s+NOTHING)\b/gis;
const ON_PAIR = new RegExp(`(${IDENT})\\s*\\.\\s*(${IDENT})\\s*=\\s*(${IDENT})\\s*\\.\\s*(${IDENT})`, "g");
const BEGIN_BLOCK = /^BEGIN\b(?!\s+(?:TRAN|TRANSACTION|DISTRIBUTED)\b)(?:\s+(?:TRY|CATCH)\b)?\s*/i;
const END_BLOCK: Record<SqlDialect, RegExp> = {
  postgres: /^END\b(?:\s+(?:IF|LOOP)\b)?\s*/i,
  sqlserver: /^END\b(?:\s+(?:TRY|CATCH)\b)?\s*/i,
};
const ELSE = /^ELSE\b\s*/i;
const ELSIF = /^ELS(?:E\s+)?IF\b/i;
const IF_NOT_EXISTS = /^IF\s+NOT\s+EXISTS\s*\(/i;
const LOOP_OPENER = /^(?:WHILE|FOR|FOREACH|LOOP)\b/i;
const WRITE_WORD = /\b(?:INSERT|UPDATE|DELETE|MERGE|TRUNCATE)\b/i;
const WRITE_START = /^(?:INSERT|UPDATE|DELETE|MERGE)\b/i;
const NOT_A_WRITE = /^(?:GRANT|REVOKE|CREATE|ALTER|DROP|COMMENT|EXPLAIN)\b/i;
/** Dynamic SQL that writes no rows, provided that no word of a write stands in its literals. */
const HARMLESS_DYNAMIC_SQL =
  /^(?:(?:SET|ANALYZE|VACUUM|REFRESH|REINDEX)\b|SELECT\s+(?:pg_catalog\s*\.\s*)?setval\s*\()/i;
/** An open `IF`/`BEGIN` block; `guard` is the normalised `IF NOT EXISTS (...)` condition of a guarding block. */
type Block = { guard: string | null };

type Piece = { sql: string; line: number };

/**
 * Collapses whitespace outside quotes, drops it around `(`, `)` and `,`, and uppercases text outside
 * quotes, so formatting and keyword case do not count.
 */
export function normalizeSql(text: string, dialect: SqlDialect): string {
  let result = "";
  /** The last character of `result`, kept apart because reading it from a growing string takes ever longer. */
  let last = "";
  let pendingSpace = false;
  let index = 0;
  const append = (next: string) => {
    if (pendingSpace && !["", "(", ","].includes(last) && !/^[),]/.test(next)) result += " ";
    pendingSpace = false;
    result += next;
    last = next.at(-1) ?? last;
  };
  while (index < text.length) {
    const char = text[index] as string;
    const quotedEnd = skipLiteral(text, index, dialect);
    if (quotedEnd !== -1) {
      append(text.slice(index, quotedEnd));
      index = quotedEnd;
      continue;
    }
    if (/\s/.test(char)) {
      pendingSpace = true;
      index += 1;
      continue;
    }
    // Keywords and unquoted names are case-insensitive in both dialects.
    append(char.toUpperCase());
    index += 1;
  }
  return result;
}

function countNewlines(text: string): number {
  let count = 0;
  for (const char of text) if (char === "\n") count += 1;
  return count;
}

/** Text after `prefixLength` characters of `piece`, trimmed, with its true line. */
function getRest(piece: Piece, prefixLength: number): Piece {
  const rest = piece.sql.slice(prefixLength);
  const leading = rest.length - rest.trimStart().length;
  return {
    sql: rest.trim(),
    line: piece.line + countNewlines(piece.sql.slice(0, prefixLength + leading)),
  };
}

/** When a string, a quoted identifier or a Postgres dollar quote starts at `index`, the index just after it; otherwise -1. */
function skipLiteral(text: string, index: number, dialect: SqlDialect): number {
  const dollarEnd = dialect === "postgres" && text[index] === "$" ? scanDollarQuote(text, index) : null;
  return dollarEnd ?? skipQuoted(text, index, dialect);
}

/** Index of the `)` closing the `(` at `open`, scanning only from `open` (linear for long `VALUES` lists); -1 when unclosed. */
function findTupleClose(text: string, open: number, dialect: SqlDialect): number {
  let depth = 0;
  let index = open;
  while (index < text.length) {
    const quotedEnd = skipLiteral(text, index, dialect);
    if (quotedEnd !== -1) {
      index = quotedEnd;
      continue;
    }
    if (text[index] === "(") depth += 1;
    else if (text[index] === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
    index += 1;
  }
  return -1;
}

/**
 * Index of the first occurrence of `word` (a regular-expression source matched as a whole word) at
 * parenthesis depth 0 and outside quotes, or -1.
 */
function findTopLevelWord(text: string, word: RegExp, dialect: SqlDialect): number {
  let depth = 0;
  let index = 0;
  while (index < text.length) {
    const char = text[index] as string;
    const quotedEnd = skipLiteral(text, index, dialect);
    if (quotedEnd !== -1) {
      index = quotedEnd;
      continue;
    }
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (depth === 0 && !/[\w$#@]/.test(text[index - 1] ?? " ")) {
      const match = word.exec(text.slice(index));
      if (match && match.index === 0) return index;
    }
    index += 1;
  }
  return -1;
}

/**
 * The statements of a `DO` body: from the first `BEGIN` to the `EXCEPTION` or `END` of that same
 * block. Nested `BEGIN ... END` blocks and `CASE ... END` expressions are counted, so an inner
 * `EXCEPTION` does not cut the body short.
 */
function getDoBody(source: string, dialect: SqlDialect): { text: string; offset: number } | null {
  const body = maskComments(source, dialect);
  const begin = /\bBEGIN\b/i.exec(body);
  if (!begin) return null;
  const start = begin.index + begin[0].length;
  const words = /\b(?:BEGIN|CASE|END(?:\s+(?:IF|LOOP|CASE)\b)?|EXCEPTION)\b/giy;
  let depth = 1;
  let index = start;
  while (index < body.length) {
    const quotedEnd = skipLiteral(body, index, dialect);
    if (quotedEnd !== -1) {
      index = quotedEnd;
      continue;
    }
    words.lastIndex = index;
    const word = /[\w$]/.test(body[index - 1] ?? " ") ? null : words.exec(body);
    if (!word) {
      index += 1;
      continue;
    }
    const upper = word[0].toUpperCase().replace(/\s+/g, " ");
    if (upper === "BEGIN" || upper === "CASE") depth += 1;
    else if (upper === "END") depth -= 1;
    else if (upper === "END CASE") depth -= 1;
    if ((upper === "EXCEPTION" && depth === 1) || depth === 0) {
      return { text: body.slice(start, index), offset: start };
    }
    index += word[0].length;
  }
  return { text: body.slice(start), offset: start };
}

/** Reads the `VALUES` tuples starting at `start`; `null` when any tuple cannot be read. */
function readTuples(
  sql: string,
  start: number,
  dialect: SqlDialect,
): { tuples: { values: string[]; offset: number }[]; end: number } | null {
  const tuples: { values: string[]; offset: number }[] = [];
  let index = start;
  while (true) {
    while (/\s/.test(sql[index] ?? "")) index += 1;
    if (sql[index] !== "(") return null;
    const close = findTupleClose(sql, index, dialect);
    if (close === -1) return null;
    tuples.push({
      values: splitTopLevel(sql.slice(index + 1, close), dialect).map((value) =>
        normalizeSql(value, dialect),
      ),
      offset: index,
    });
    index = close + 1;
    while (/\s/.test(sql[index] ?? "")) index += 1;
    if (sql[index] !== ",") return { tuples, end: index };
    index += 1;
  }
}

function sameColumn(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** Positions of `keyColumns` in `columns`; position 0 when the key cannot be found. */
function getKeyIndexes(columns: string[], keyColumns: string[]): number[] {
  const indexes = keyColumns.map((key) => columns.findIndex((column) => sameColumn(column, key)));
  return indexes.length > 0 && indexes.every((index) => index !== -1) ? indexes : [0];
}

function buildRows(
  piece: Piece,
  tuples: { values: string[]; offset: number }[],
  keyIndexes: number[],
): SeedRow[] {
  const lineAt = createLineIndex(piece.sql);
  return tuples.map(({ values, offset }) => ({
    key: keyIndexes.map((index) => values[index] ?? "").join(", "),
    values: values.join(", "),
    line: piece.line + lineAt(offset) - 1,
  }));
}

function readColumns(sql: string, start: number, dialect: SqlDialect): { columns: string[]; end: number } {
  let index = start;
  while (/\s/.test(sql[index] ?? "")) index += 1;
  if (sql[index] !== "(") return { columns: [], end: start };
  const close = findClosingParen(sql, index, dialect);
  if (close === -1) return { columns: [], end: start };
  return {
    columns: splitTopLevel(sql.slice(index + 1, close), dialect).map(unquoteIdentifier),
    end: close + 1,
  };
}

/** `INSERT ... SELECT ... WHERE NOT EXISTS (...)` whose subquery reads the target table. */
function isGuardedQuery(query: string, table: SqlName): boolean {
  const notExists = WHERE_NOT_EXISTS.exec(query);
  if (!notExists) return false;
  const name = table.parts[table.parts.length - 1] ?? "";
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^\\w$#@])${escaped}(?:$|[^\\w$#@])`, "i").test(query.slice(notExists.index));
}

function readInsert(
  piece: Piece,
  match: RegExpExecArray,
  guard: string | null,
  dialect: SqlDialect,
): SeedStatement {
  const { sql, line } = piece;
  const table = parseName(match[1] as string, dialect);
  const { columns, end: columnsEnd } = readColumns(sql, match[0].length, dialect);
  const afterColumns = sql
    .slice(columnsEnd)
    .replace(/^\s*OVERRIDING\s+(?:SYSTEM|USER)\s+VALUE\b/i, "")
    .trimStart();
  const sourceStart = sql.length - afterColumns.length;
  const values = /^VALUES\b/i.exec(afterColumns);
  const tuples = values ? readTuples(sql, sourceStart + values[0].length, dialect) : null;
  const tail = tuples ? sql.slice(tuples.end) : afterColumns;
  const conflict = ON_CONFLICT.exec(tail);
  let mode: ConflictMode = "none";
  if (conflict) mode = (conflict[2] as string).toUpperCase() === "UPDATE" ? "update" : "ignore";
  else if (guard !== null || (!tuples && isGuardedQuery(afterColumns, table))) mode = "ignore";
  if (!tuples) {
    const text = normalizeSql(sql, dialect);
    return {
      kind: "insert-query",
      table,
      mode,
      text: guard === null ? text : `IF NOT EXISTS ${guard} ${text}`,
      line,
    };
  }
  const target = conflict ? /^\s*\(([^)]*)\)/.exec(conflict[1] as string) : null;
  const conflictColumns = target ? splitTopLevel(target[1] as string, dialect).map(unquoteIdentifier) : [];
  const keyIndexes = getKeyIndexes(columns, conflictColumns);
  return {
    kind: "rows",
    table,
    columns,
    keyColumns: columns.length === 0 ? [] : keyIndexes.map((index) => columns[index] as string),
    rows: buildRows(piece, tuples.tuples, keyIndexes),
    mode,
    deletesMissing: false,
    guard: conflict ? null : guard,
    action: normalizeSql(tail, dialect),
    line,
  };
}

function readMerge(piece: Piece, match: RegExpExecArray, dialect: SqlDialect): SeedStatement {
  const { sql, line } = piece;
  const table = parseName(match[1] as string, dialect);
  const clauses = [...sql.matchAll(MERGE_CLAUSE)].map((clause) => ({
    matched: !/^NOT\b/i.test(clause[1] as string),
    bySource: (clause[2] ?? "").toUpperCase() === "SOURCE",
    action: (clause[3] as string).toUpperCase().replace(/\s+/g, " "),
  }));
  const updates = clauses.some((clause) => clause.action === "UPDATE");
  const deletesMatched = clauses.some((clause) => clause.matched && clause.action === "DELETE");
  const deletesMissing = clauses.some((clause) => clause.bySource && clause.action === "DELETE");
  const inserts = clauses.some((clause) => !clause.matched && !clause.bySource && clause.action === "INSERT");
  const createQuery = (): SeedStatement => ({
    kind: "merge-query",
    table,
    updates,
    deletes: deletesMatched || deletesMissing,
    inserts,
    text: normalizeSql(sql, dialect),
    line,
  });
  const sourceOpen = match[0].length;
  if (sql[sourceOpen] !== "(" || deletesMatched || (!updates && !inserts)) return createQuery();
  const sourceClose = findClosingParen(sql, sourceOpen, dialect);
  if (sourceClose === -1) return createQuery();
  const inner = sql.slice(sourceOpen + 1, sourceClose);
  const values = /^\s*VALUES\b/i.exec(inner);
  if (!values) return createQuery();
  const tuples = readTuples(sql, sourceOpen + 1 + values[0].length, dialect);
  if (!tuples || sql.slice(tuples.end, sourceClose).trim() !== "") return createQuery();
  const alias = pattern(`^\\s*(?:AS\\s+)?(${IDENT})`).exec(sql.slice(sourceClose + 1));
  if (!alias) return createQuery();
  const sourceAlias = unquoteIdentifier(alias[1] as string);
  const { columns, end: columnsEnd } = readColumns(sql, sourceClose + 1 + alias[0].length, dialect);
  const whenIndex = sql.search(/\bWHEN\b/i);
  const condition = sql.slice(sourceClose + 1, whenIndex === -1 ? sql.length : whenIndex);
  const keyColumns: string[] = [];
  for (const pair of condition.matchAll(ON_PAIR)) {
    const [left, leftColumn, right, rightColumn] = [pair[1], pair[2], pair[3], pair[4]].map((part) =>
      unquoteIdentifier(part as string),
    ) as [string, string, string, string];
    if (sameColumn(left, sourceAlias)) keyColumns.push(leftColumn);
    else if (sameColumn(right, sourceAlias)) keyColumns.push(rightColumn);
  }
  const keyIndexes = getKeyIndexes(columns, keyColumns);
  return {
    kind: "rows",
    table,
    columns,
    keyColumns: columns.length === 0 ? [] : keyIndexes.map((index) => columns[index] as string),
    rows: buildRows(piece, tuples.tuples, keyIndexes),
    mode: updates ? "update" : "ignore",
    deletesMissing,
    guard: null,
    action: normalizeSql(sql.slice(Math.max(columnsEnd, sourceClose + 1 + alias[0].length)), dialect),
    line,
  };
}

/** Reads one statement without block keywords; `null` when it writes no rows the layer tracks. */
function readWrite(piece: Piece, guard: string | null, dialect: SqlDialect): SeedStatement | null {
  const { sql, line } = piece;
  const insert = INSERT.exec(sql);
  if (insert) return readInsert(piece, insert, guard, dialect);
  const merge = MERGE.exec(sql);
  if (merge) return readMerge(piece, merge, dialect);
  const simple: [RegExp, "update" | "delete"][] = [
    [UPDATE, "update"],
    [DELETE, "delete"],
  ];
  for (const [regex, kind] of simple) {
    const found = regex.exec(sql);
    if (found) {
      const table = resolveAlias(parseName(found[1] as string, dialect), sql, dialect);
      return { kind, table, text: normalizeSql(sql, dialect), line };
    }
  }
  return null;
}

/** One statement for every table that a `TRUNCATE` empties; `null` for any other statement. */
function readTruncate({ sql, line }: Piece, dialect: SqlDialect): SeedStatement[] | null {
  const head = TRUNCATE.exec(sql)?.[0];
  if (head === undefined) return null;
  const items = splitTopLevel(sql.slice(head.length), dialect);
  const tables = items.map((item) => ({ item, match: TRUNCATED_TABLE.exec(item) }));
  const last = tables.at(-1);
  const options = last?.item.slice(last.match?.[0].length ?? last.item.length) ?? "";
  return tables.map(({ item, match }): SeedStatement => {
    if (match === null) return { kind: "unknown-write", text: normalizeSql(head + item, dialect), line };
    const table = parseName(match[1] as string, dialect);
    // Each table with the options of the statement, so another table in the list changes nothing for this one.
    return { kind: "truncate", table, text: normalizeSql(head + match[0] + options, dialect), line };
  });
}

/** State shared by the statements of one sequence (a script, or one `DO` body). */
type Reader = { dialect: SqlDialect; depth: number; blocks: Block[]; out: SeedStatement[] };

/** The condition of the innermost open guarding block, or `null`. */
function getGuard(reader: Reader): string | null {
  for (let index = reader.blocks.length - 1; index >= 0; index -= 1) {
    const guard = reader.blocks[index]?.guard;
    if (guard) return guard;
  }
  return null;
}

/**
 * Reads one piece of a statement: strips block keywords (`BEGIN`, `END`, `ELSE`, `IF ... THEN`,
 * T-SQL `IF <condition>`) and reads what follows them.
 */
function readPiece(reader: Reader, piece: Piece, inlineGuard: string | null = null): void {
  // A loop: a T-SQL script without semicolons is one piece with thousands of statements.
  let next: GuardedPiece | null = { piece, inlineGuard };
  while (next !== null && next.piece.sql !== "") next = readPieceHead(reader, next);
}

/** A piece and the condition of the `IF NOT EXISTS (...)` right before it, if any. */
type GuardedPiece = { piece: Piece; inlineGuard: string | null };

/** Reads the first block keyword or statement of a piece and returns the rest, or `null` when nothing is left. */
function readPieceHead(reader: Reader, { piece, inlineGuard }: GuardedPiece): GuardedPiece | null {
  const { dialect } = reader;
  const { sql } = piece;
  const continueAfter = (length: number): GuardedPiece => ({
    piece: getRest(piece, length),
    inlineGuard: null,
  });

  const end = END_BLOCK[dialect].exec(sql);
  if (end) {
    reader.blocks.pop();
    return continueAfter(end[0].length);
  }
  const begin = BEGIN_BLOCK.exec(sql);
  if (begin) {
    reader.blocks.push({ guard: inlineGuard });
    return continueAfter(begin[0].length);
  }
  // In PL/pgSQL the IF block is still open at ELSE/ELSIF; in T-SQL the IF block already ended.
  if (dialect === "postgres" && ELSIF.test(sql)) {
    const top = reader.blocks[reader.blocks.length - 1];
    if (top) top.guard = null;
    const then = findTopLevelWord(sql, /^THEN\b/i, dialect);
    return then === -1 ? null : continueAfter(then + 4);
  }
  const elseMatch = ELSE.exec(sql);
  if (elseMatch) {
    const top = reader.blocks[reader.blocks.length - 1];
    if (top && dialect === "postgres") top.guard = null;
    return continueAfter(elseMatch[0].length);
  }
  if (/^IF\b/i.test(sql) || (dialect === "sqlserver" && /^WHILE\b/i.test(sql))) {
    return readIf(reader, piece);
  }
  if (dialect === "postgres" && LOOP_OPENER.test(sql)) {
    const loop = findTopLevelWord(sql, /^LOOP\b/i, dialect);
    if (loop === -1) return null;
    reader.blocks.push({ guard: null });
    return continueAfter(loop + 4);
  }
  if (dialect === "postgres") {
    const doBlock = DO_BLOCK.exec(sql);
    if (doBlock) {
      readDoBlock(reader, piece, doBlock);
      return null;
    }
    if (/^DO\b/i.test(sql)) {
      // The body may also be a plain string (`DO 'BEGIN ... END'`).
      pushUnknownWrite(reader, piece);
      return null;
    }
  }
  if (dialect === "sqlserver") {
    // The statements of a procedure, function or trigger run when it does, not when the seed defines it.
    if (WHOLE_BATCH_STATEMENT.test(sql)) return null;
    const next = findNextTsqlStatement(sql);
    if (next !== -1) {
      const end = findCteWriteEnd(sql, next);
      if (end !== -1) {
        const whole = { sql: sql.slice(0, end).trimEnd(), line: piece.line };
        readCteWrite(reader, { whole, writeStart: next, guard: inlineGuard ?? getGuard(reader) });
        return continueAfter(end);
      }
      readPiece(reader, { sql: sql.slice(0, next).trimEnd(), line: piece.line }, inlineGuard);
      return continueAfter(next);
    }
    if (TSQL_UPDATE_STATISTICS.test(sql)) return null;
  }
  const guard = inlineGuard ?? getGuard(reader);
  const dynamic = findDynamicSql(sql, dialect, reader.depth > 0);
  if (dynamic) {
    readDynamicSql(reader, piece, dynamic, guard);
    return null;
  }
  if (dialect === "postgres" && /^COPY\b/i.test(sql) && findTopLevelWord(sql, /^FROM\b/i, dialect) !== -1) {
    // `COPY ... FROM` loads rows from a file or the client that the seed layer cannot see.
    pushUnknownWrite(reader, piece);
    return null;
  }
  const truncated = readTruncate(piece, dialect);
  if (truncated) {
    reader.out.push(...truncated);
    return null;
  }
  const write = readWrite(piece, guard, dialect);
  if (write) reader.out.push(write);
  else if (
    !NOT_A_WRITE.test(sql) &&
    WRITE_WORD.test(maskLiterals(sql, dialect).replace(/\bFOR\s+UPDATE\b/gi, ""))
  ) {
    pushUnknownWrite(reader, piece);
  }
  return null;
}

/**
 * Where the statement ends that starts with T-SQL common table expressions and whose own write starts a line, at
 * `writeStart`; -1 when `sql` is not such a statement (`WITH a AS (...) SELECT ...` before another one).
 */
function findCteWriteEnd(sql: string, writeStart: number): number {
  if (!/^WITH\b/i.test(sql) || !WRITE_START.test(sql.slice(writeStart, writeStart + 10))) return -1;
  // The queries of the expressions stand in parentheses, so a `SELECT` outside them is the statement itself.
  if (findTopLevelWord(sql.slice(0, writeStart), /^SELECT\b/i, "sqlserver") !== -1) return -1;
  const next = findNextTsqlStatement(sql, writeStart + 1);
  return next === -1 ? sql.length : next;
}

type CteWrite = { whole: Piece; writeStart: number; guard: string | null };

/** Reads the write after common table expressions; its text holds them, because they may hold the rows it writes. */
function readCteWrite(reader: Reader, { whole, writeStart, guard }: CteWrite): void {
  const write = readWrite({ ...whole, sql: whole.sql.slice(writeStart) }, guard, reader.dialect);
  if (write === null || write.kind === "rows" || write.kind === "unknown-write")
    pushUnknownWrite(reader, whole);
  else {
    const text = normalizeSql(whole.sql, reader.dialect);
    const isGuarded = write.kind === "insert-query" && guard !== null;
    reader.out.push({ ...write, text: isGuarded ? `IF NOT EXISTS ${guard} ${text}` : text });
  }
}

function pushUnknownWrite(reader: Reader, piece: Piece): void {
  reader.out.push({ kind: "unknown-write", text: normalizeSql(piece.sql, reader.dialect), line: piece.line });
}

/**
 * Reads the literal body of dynamic SQL as a nested sequence that keeps the outer file's lines and
 * the current guard. A body the reader cannot evaluate is an unknown write, unless its text starts
 * with a statement that writes no rows (`EXECUTE format('CREATE INDEX ...')`).
 */
function readDynamicSql(reader: Reader, piece: Piece, dynamic: DynamicSql, guard: string | null): void {
  if (dynamic.kind === "expression") {
    const text = dynamic.firstLiteral?.trimStart() ?? "";
    const isHarmless = HARMLESS_DYNAMIC_SQL.test(text) && !WRITE_WORD.test(dynamic.text);
    if (!NOT_A_WRITE.test(text) && !isHarmless) pushUnknownWrite(reader, piece);
    return;
  }
  if (reader.depth >= MAX_NESTING) {
    pushUnknownWrite(reader, piece);
    return;
  }
  const { literal } = dynamic;
  const line = piece.line + countNewlines(piece.sql.slice(0, literal.offset));
  const blocks = guard === null ? [] : [{ guard }];
  readSequence({ ...reader, depth: reader.depth + 1, blocks }, literal.text, line);
}

/** Reads an `IF` or `WHILE` condition and returns what it guards, or `null` when nothing follows. */
function readIf(reader: Reader, piece: Piece): GuardedPiece | null {
  const { dialect } = reader;
  const { sql } = piece;
  let conditionEnd: number;
  const isWhile = /^WHILE\b/i.test(sql);
  let guard: string | null = null;
  const notExists = IF_NOT_EXISTS.exec(sql);
  if (notExists) {
    const open = notExists[0].length - 1;
    const close = findTupleClose(sql, open, dialect);
    if (close === -1) return null;
    conditionEnd = close + 1;
    const after = sql.slice(conditionEnd);
    // Only a bare `IF NOT EXISTS (...)` guards; `IF NOT EXISTS (...) AND ...` is some other condition.
    if (/^\s*(?:THEN\b|BEGIN\b|INSERT\b|MERGE\b|EXEC(?:UTE)?\b|$)/i.test(after)) {
      guard = normalizeSql(sql.slice(open, conditionEnd), dialect);
    }
  } else {
    conditionEnd = isWhile ? 5 : 2;
  }
  if (dialect === "postgres") {
    const then = findTopLevelWord(sql.slice(conditionEnd), /^THEN\b/i, dialect);
    if (then === -1) return null;
    reader.blocks.push({ guard });
    return { piece: getRest(piece, conditionEnd + then + 4), inlineGuard: null };
  }
  const start = findTopLevelWord(
    sql.slice(conditionEnd),
    /^(?:BEGIN|INSERT|UPDATE|DELETE|MERGE|TRUNCATE|SET|EXEC|EXECUTE|SELECT|PRINT|THROW|RAISERROR|RETURN|DECLARE)\b/i,
    dialect,
  );
  if (start === -1) return null;
  return { piece: getRest(piece, conditionEnd + start), inlineGuard: guard };
}

function readDoBlock(reader: Reader, piece: Piece, doBlock: RegExpExecArray): void {
  if (reader.depth >= MAX_NESTING) {
    pushUnknownWrite(reader, piece);
    return;
  }
  const tag = doBlock[1] as string;
  const bodyStart = piece.sql.indexOf(tag) + tag.length;
  const body = getDoBody(doBlock[2] as string, reader.dialect);
  if (!body) return;
  const offset = bodyStart + body.offset;
  const bodyLine = piece.line + countNewlines(piece.sql.slice(0, offset));
  readSequence({ ...reader, depth: reader.depth + 1, blocks: [] }, body.text, bodyLine);
}

function readSequence(reader: Reader, text: string, firstLine: number): void {
  for (const statement of splitStatements(text, reader.dialect)) {
    // The files that a seed includes belong to the `files` of the source.
    if (INCLUDE_LINE.test(statement.sql)) continue;
    const piece = { sql: statement.sql, line: firstLine + statement.line - 1 };
    readPiece(reader, piece);
    if (!statement.runsResult) continue;
    for (const queried of readQueriedSql(piece.sql, reader.dialect)) {
      readDynamicSql(reader, piece, queried, null);
    }
  }
}

/** The row-writing statements of a seed script, in order. */
export function readSeedStatements(text: string, dialect: SqlDialect): SeedStatement[] {
  const out: SeedStatement[] = [];
  readSequence({ dialect, depth: 0, blocks: [], out }, text, 1);
  return out;
}
