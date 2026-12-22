import { NAME_PATTERN, parseName, type SqlName, unquoteIdentifier } from "../../sql/identifiers.js";
import { findClosingParen, maskLiterals, type SqlDialect, splitTopLevel } from "../../sql/statements.js";

/** Finds what keeps an insert with explicit ids from failing on a row that production already has. */

const IF_NOT_EXISTS = /^IF\s+NOT\s+EXISTS\s*\(/i;
const CHECKED_TABLE = new RegExp(`\\bFROM\\s+(${NAME_PATTERN})`, "gi");
/** `Id = 3` or `Id IN (3, 4)`, the column quoted or not. */
const CHECKED_IDS = /(?<![\w$#@])["[`]?id["\]`]?\s*(?:=|IN\s*\()\s*(-?\d+(?:\s*,\s*-?\d+)*)/gi;
const UPSERT = /\bON\s+CONFLICT\b.*\bDO\s+UPDATE\b/is;
const ON_CONFLICT = /\bON\s+CONFLICT\b\s*(\()?/i;

/** What the `IF NOT EXISTS (<query>)` statements of a migration look for in one table. */
type TableChecks = { readsWholeTable: boolean; ids: Set<string> };

/** Per table key. */
export type ExistenceChecks = Map<string, TableChecks>;

/** Adds the tables and ids that a statement starting with `IF NOT EXISTS (<query>)` looks for; ignores any other. */
export function trackExistenceCheck(checks: ExistenceChecks, sql: string, dialect: SqlDialect): void {
  const head = IF_NOT_EXISTS.exec(sql);
  if (!head) return;
  const close = findClosingParen(sql, head[0].length - 1, dialect);
  if (close === -1) return;
  const query = sql.slice(head[0].length, close);
  const readsWholeTable = !/\bWHERE\b/i.test(maskLiterals(query, dialect));
  const ids = [...query.matchAll(CHECKED_IDS)].flatMap((match) => (match[1] as string).split(/\s*,\s*/));
  for (const match of query.matchAll(CHECKED_TABLE)) {
    const { key } = parseName(match[1] as string, dialect);
    const table = checks.get(key) ?? { readsWholeTable: false, ids: new Set() };
    checks.set(key, table);
    table.readsWholeTable ||= readsWholeTable;
    for (const id of ids) table.ids.add(id);
  }
}

/** Whether the insert has an `ON CONFLICT` that covers the id column; one on another column still fails on the id. */
function handlesIdConflict(source: string, idColumn: string, dialect: SqlDialect): boolean {
  if (dialect !== "postgres") return false;
  const conflict = ON_CONFLICT.exec(maskLiterals(source, dialect));
  if (!conflict) return false;
  // Without a column list it covers every conflict (`DO NOTHING`) or names a constraint nobody can judge here.
  if (conflict[1] === undefined) return true;
  const open = conflict.index + conflict[0].length - 1;
  const columns = splitTopLevel(source.slice(open + 1, findClosingParen(source, open, dialect)), dialect);
  return columns.some((column) => unquoteIdentifier(column).toLowerCase() === idColumn.toLowerCase());
}

/** Whether the insert overwrites rows that exist already: `ON CONFLICT ... DO UPDATE`. `source` is its text after the columns. */
export function isUpsert(source: string, dialect: SqlDialect): boolean {
  return dialect === "postgres" && UPSERT.test(maskLiterals(source, dialect));
}

type InsertGuardOptions = {
  table: SqlName;
  idColumn: string;
  ids: string[];
  /** The insert's text after its column list. */
  source: string;
  /** What `IF NOT EXISTS` statements before the insert in the same migration look for. */
  checks: ExistenceChecks;
  dialect: SqlDialect;
};

/** Whether the insert skips or updates a row that has one of its ids instead of failing. */
export function isGuardedInsert({
  table,
  idColumn,
  ids,
  source,
  checks,
  dialect,
}: InsertGuardOptions): boolean {
  if (handlesIdConflict(source, idColumn, dialect)) return true;
  const checked = checks.get(table.key);
  return checked !== undefined && (checked.readsWholeTable || ids.some((id) => checked.ids.has(id)));
}
