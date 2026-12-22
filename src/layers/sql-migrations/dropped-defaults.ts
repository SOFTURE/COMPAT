import { hasUnknownPart } from "../../sql/dynamic-sql.js";
import type { SqlName } from "../../sql/identifiers.js";
import type { SqlDialect } from "../../sql/statements.js";
import { type DefaultChange, matchTableDefaults } from "./column-defaults.js";
import { RULE_CLASSES, type RuleMatch } from "./rules.js";

/**
 * Follows the T-SQL defaults that a constraint drop names, so that dropping the default of an older column is
 * reported: old builds that leave the column out insert NULL or fail. (Postgres drops a default by its column.)
 */

type KnownDefault = { column: string; isNew: boolean };

type DroppedDefault<T> = { item: T; constraint: string; column: string | null };

type TableDefaults<T> = {
  /** By lowercase constraint name, or `\0<column>` for a default without a name. */
  known: Map<string, KnownDefault>;
  /** Lowercase names of columns that the new migrations alter, drop or rename: these have findings of their own. */
  changed: Set<string>;
  /** Lowercase names of columns that the new migrations add. */
  added: Set<string>;
  /** Lowercase names of constraints that were dropped and not defined again. */
  gone: Set<string>;
  dropped: DroppedDefault<T>[];
};

/**
 * Per table key, the column of every named default that the base's migrations leave behind, by lowercase constraint
 * name; `null` for a constraint that they dropped.
 */
export type BaseDefaults = ReadonlyMap<string, ReadonlyMap<string, string | null>>;

const DEFAULT_NAME = /^DF_/i;

/**
 * Whether the name of a default says that it belongs to the column of the table (`tableKey`): `DF_Orders_Status`, or the
 * name that SQL Server gives, with the first letters of the column (`DF__Orders__Statu__3B75D760`).
 */
function isNamedAfter(constraint: string, column: string, tableKey: string): boolean {
  const name = constraint.toLowerCase();
  const prefix = `df_${tableKey.slice(tableKey.indexOf(".") + 1)}_`;
  // `DF_Orders_Payment_Status` belongs to `Payment_Status`, not to `Status`.
  if (name.startsWith(prefix)) return name.slice(prefix.length) === column;
  if (name.endsWith(`_${column}`)) return true;
  const start = name.startsWith("df__") ? (name.split("__").at(-2) ?? "") : "";
  return start !== "" && column.startsWith(start);
}

/** The named defaults of the tables that migrations change in run order; `T` is what the caller reports for a drop. */
export class DefaultTracker<T> {
  readonly #tables = new Map<string, TableDefaults<T>>();
  readonly #dialect: SqlDialect;
  /** `base`: what the base left behind; without it the tracker follows the base's own migrations. */
  constructor(dialect: SqlDialect, base: BaseDefaults = new Map()) {
    this.#dialect = dialect;
    for (const [key, defaults] of base) {
      const { known, gone } = this.#getTable(key);
      for (const [constraint, column] of defaults) {
        if (column === null) gone.add(constraint);
        else known.set(constraint, { column, isNew: false });
      }
    }
  }

  #getTable(key: string): TableDefaults<T> {
    const table = this.#tables.get(key) ?? {
      known: new Map(),
      changed: new Set(),
      added: new Set(),
      gone: new Set(),
      dropped: [],
    };
    this.#tables.set(key, table);
    return table;
  }

  /** Follows a rule; `sql` is the statement it matched. */
  trackRule(match: RuleMatch, sql: string): void {
    if (this.#dialect !== "sqlserver" || match.table === null) return;
    const { key } = match.table;
    if (match.rule === "drop-table") this.#tables.delete(key);
    if (match.renamedTo) {
      const moved = this.#tables.get(key);
      this.#tables.delete(key);
      this.#tables.delete(match.renamedTo.key);
      if (moved !== undefined) this.#tables.set(match.renamedTo.key, moved);
    }
    if (match.rule === "create-table") {
      for (const { constraint, column } of matchTableDefaults(sql, this.#dialect)) {
        this.#addDefault(key, constraint, column);
      }
    }
    if (match.column === undefined) return;
    const { known, changed, added } = this.#getTable(key);
    const isAdded = match.rule === "add-column" || match.rule === "add-required-column";
    (isAdded ? added : changed).add(match.column.toLowerCase());
    if (match.defaultConstraint !== undefined) this.#addDefault(key, match.defaultConstraint, match.column);
    if (match.renamedColumn === undefined) return;
    changed.add(match.renamedColumn.toLowerCase());
    for (const entry of known.values()) {
      if (entry.column.toLowerCase() === match.column.toLowerCase()) entry.column = match.renamedColumn;
    }
  }

  #addDefault(key: string, constraint: string | null, column: string): void {
    const name = constraint === null ? `\0${column}` : constraint;
    const { known, gone } = this.#getTable(key);
    gone.delete(name.toLowerCase());
    // Where an older default still has the name, the statement stands behind a condition and does nothing.
    if (known.get(name.toLowerCase())?.isNew !== false)
      known.set(name.toLowerCase(), { column, isNew: true });
  }

  /**
   * Follows a default that is set or dropped. For the drop of an older one, `report` gives the item to keep, called
   * with the column, or `null` when only the name of the constraint says that it is a default.
   */
  trackChange(change: DefaultChange, report: (column: string | null, constraint: string) => T): void {
    if (this.#dialect !== "sqlserver") return;
    const { key } = change.table;
    if (change.kind === "default-set") this.#addDefault(key, change.constraint, change.column);
    if (change.kind !== "constraint-dropped") return;
    const { constraint } = change;
    const { known, gone, dropped } = this.#getTable(key);
    const found = known.get(constraint.toLowerCase());
    known.delete(constraint.toLowerCase());
    if (gone.has(constraint.toLowerCase())) return;
    gone.add(constraint.toLowerCase());
    if (found?.isNew || hasUnknownPart(constraint)) return;
    if (found === undefined && !DEFAULT_NAME.test(constraint)) return;
    const column = found?.column ?? null;
    dropped.push({ item: report(column, constraint), constraint, column });
  }

  /** The items of the drops after which the column of an older table has no default and no other finding. */
  getLost(): Set<T> {
    const lost = new Set<T>();
    for (const [key, { known, changed, added, dropped }] of this.#tables) {
      const renewed = [...known].filter(([, { isNew }]) => isNew);
      const names = new Set(renewed.map(([constraint]) => constraint));
      const columns = [...changed, ...renewed.map(([, { column }]) => column.toLowerCase())];
      for (const { item, constraint, column } of dropped) {
        const isSettled =
          names.has(constraint.toLowerCase()) ||
          (column === null
            ? [...columns, ...added].some((name) => isNamedAfter(constraint, name, key))
            : columns.includes(column.toLowerCase()));
        if (!isSettled) lost.add(item);
      }
    }
    return lost;
  }

  /** The named defaults that are left, and the constraints that are gone. */
  getNamed(): BaseDefaults {
    return new Map(
      [...this.#tables].map(([key, { known, gone }]) => {
        const named = [...known].filter(([name]) => !name.startsWith("\0"));
        return [
          key,
          new Map<string, string | null>([
            ...[...gone].map((name) => [name, null] as const),
            ...named.map(([name, { column }]) => [name, column] as const),
          ]),
        ];
      }),
    );
  }
}

/** The rule of a dropped default; `column` is `null` when only the name of the constraint shows a default. */
export function createDroppedDefaultRule(
  table: SqlName,
  column: string | null,
  constraint: string,
): RuleMatch {
  const object = column === null ? table.display : `${table.display}.${column}`;
  const subject = column === null ? `a column of ${object}` : object;
  return {
    kind: "rule",
    rule: "drop-default",
    class: RULE_CLASSES["drop-default"],
    table,
    object,
    message: `drops the default of ${subject} (constraint ${constraint}): old builds that rely on it insert NULL, or fail when the column is NOT NULL`,
  };
}
