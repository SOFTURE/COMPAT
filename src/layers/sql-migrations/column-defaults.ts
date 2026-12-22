import { IDENTIFIER_PATTERN, parseName, type SqlName, unquoteIdentifier } from "../../sql/identifiers.js";
import { findClosingParen, type SqlDialect, splitTopLevel } from "../../sql/statements.js";
import { ALTER_TABLE, CREATE_TABLE, NAMED_DEFAULT } from "./rules.js";

/**
 * A default that an `ALTER TABLE` sets or drops without a finding of its own. T-SQL names a default by
 * its constraint, so there a drop has no column. (`ALTER COLUMN ... DROP DEFAULT` is the rule `drop-default`.)
 */
export type DefaultChange =
  | { kind: "default-set"; table: SqlName; column: string; constraint: string | null }
  | { kind: "default-dropped"; table: SqlName; column: string }
  | { kind: "constraint-dropped"; table: SqlName; constraint: string };

const pattern = (source: string) => new RegExp(source, "is");

const SET_DEFAULT = pattern(`^ALTER\\s+(?:COLUMN\\s+)?(${IDENTIFIER_PATTERN})\\s+SET\\s+DEFAULT\\b`);
/** Two ways to leave a Postgres column without a value of its own; `DROP DEFAULT` is a rule. */
const LOSE_VALUE = pattern(
  `^ALTER\\s+(?:COLUMN\\s+)?(${IDENTIFIER_PATTERN})\\s+(?:SET\\s+DEFAULT\\s+NULL|DROP\\s+EXPRESSION)\\b`,
);
const ADD_DEFAULT = pattern(
  `^ADD\\s+(?:CONSTRAINT\\s+(${IDENTIFIER_PATTERN})\\s+)?DEFAULT\\b.*\\bFOR\\s+(${IDENTIFIER_PATTERN})(?:\\s+WITH\\s+VALUES)?$`,
);
const LISTED_CONSTRAINT = pattern(`^(?:IF\\s+EXISTS\\s+)?(${IDENTIFIER_PATTERN})(?:\\s|$)`);
const LISTED_KIND = /^(?:DROP\s+)?(CONSTRAINT|COLUMN)\b\s*/i;

const COLUMN_NAME = pattern(`^(${IDENTIFIER_PATTERN})\\s`);

/** The items of the list of a `CREATE TABLE`: columns and constraints; empty when it has no list. */
function readTableItems(sql: string, dialect: SqlDialect): string[] {
  const open = CREATE_TABLE.exec(sql)?.[0].length ?? sql.length;
  const list = sql.slice(open).trimStart();
  const close = list.startsWith("(") ? findClosingParen(list, 0, dialect) : -1;
  return close === -1 ? [] : splitTopLevel(list.slice(1, close), dialect);
}

/** The columns of a `CREATE TABLE`; the first word of a constraint counts too, because it may name a column. */
export function readTableColumns(sql: string, dialect: SqlDialect): string[] {
  return readTableItems(sql, dialect).flatMap((item) => {
    const column = COLUMN_NAME.exec(item)?.[1];
    return column === undefined ? [] : [unquoteIdentifier(column)];
  });
}

/** The columns of a T-SQL `CREATE TABLE` whose default is a named constraint. */
export function matchTableDefaults(
  sql: string,
  dialect: SqlDialect,
): { constraint: string; column: string }[] {
  return readTableItems(sql, dialect).flatMap((item) => {
    const column = COLUMN_NAME.exec(item)?.[1];
    const constraint = NAMED_DEFAULT.exec(item)?.[1];
    if (column === undefined || constraint === undefined) return [];
    return [{ constraint: unquoteIdentifier(constraint), column: unquoteIdentifier(column) }];
  });
}

/** The defaults an `ALTER TABLE` statement sets and the constraints it drops; empty for any other statement. */
export function matchDefaultChanges(sql: string, dialect: SqlDialect): DefaultChange[] {
  const alterTable = ALTER_TABLE.exec(sql);
  if (!alterTable) return [];
  const table = parseName(alterTable[1] as string, dialect);
  const changes: DefaultChange[] = [];
  // T-SQL lists several items after one verb: `DROP CONSTRAINT a, b` or `DROP COLUMN a, CONSTRAINT b`.
  let isDropList = false;
  let isConstraintList = false;
  for (const action of splitTopLevel(alterTable[2] as string, dialect)) {
    const lost = LOSE_VALUE.exec(action);
    const set = SET_DEFAULT.exec(action);
    const added = ADD_DEFAULT.exec(action);
    if (/^(?:ADD|ALTER|DROP)\b/i.test(action)) isDropList = /^DROP\b/i.test(action);
    const kind = isDropList ? LISTED_KIND.exec(action) : null;
    const bareDrop = kind === null ? /^DROP\s+/i.exec(action) : null;
    if (!isDropList) isConstraintList = false;
    else if (kind) isConstraintList = (kind[1] as string).toUpperCase() === "CONSTRAINT";
    // T-SQL drops a constraint unless the action says `COLUMN`.
    else if (dialect === "sqlserver" && bareDrop) isConstraintList = true;
    if (lost) {
      changes.push({ kind: "default-dropped", table, column: unquoteIdentifier(lost[1] as string) });
    } else if (set) {
      const column = unquoteIdentifier(set[1] as string);
      changes.push({ kind: "default-set", table, column, constraint: null });
    } else if (added) {
      const constraint = added[1] === undefined ? null : unquoteIdentifier(added[1]);
      const column = unquoteIdentifier(added[2] as string);
      changes.push({ kind: "default-set", table, column, constraint });
    } else if (isConstraintList) {
      const dropped = LISTED_CONSTRAINT.exec(action.slice((kind ?? bareDrop)?.[0].length ?? 0));
      if (!dropped) continue;
      changes.push({
        kind: "constraint-dropped",
        table,
        constraint: unquoteIdentifier(dropped[1] as string),
      });
    }
  }
  return changes;
}
