import type { Evidence, Finding } from "../../model/finding.js";
import { hasUnknownPart, isUnknownName } from "../../sql/dynamic-sql.js";
import type { SqlName } from "../../sql/identifiers.js";
import type { DefaultChange } from "./column-defaults.js";
import { RULE_CLASSES, type RuleId, type RuleMatch } from "./rules.js";
import type { VariableLookup } from "./variable-lookups.js";

/** A column the new migrations add to a table that existed before, as their later statements leave it. */
type AddedColumn = {
  /** The finding of the statement that adds it. */
  finding: Finding;
  /** `table.column` as the finding shows it. */
  object: string;
  /** Whether the column refuses NULL while it has, or had, a default. */
  isRequired: boolean;
  /** Whether old builds may know a column of this name, so later changes to it keep their class. */
  mayExist: boolean;
  /** Whether the base's migrations left the column behind: a moved or squashed migration adds it, not the release. */
  isOld: boolean;
  /** The name of the constraint that holds the default (T-SQL), when the script gives one. */
  defaultConstraint: string | null;
  /** The statement that dropped the default the column was added with; `null` while it has one. */
  defaultDrop: Evidence | null;
  /** Whether a statement that does not say what it drops may have dropped the default. */
  hasUnknownDefault: boolean;
};

type TableColumns = {
  /** By lowercase name. */
  added: Map<string, AddedColumn>;
  /** Lowercase names of older columns that the new migrations dropped or renamed: old builds use these names. */
  replaced: Set<string>;
};

/** Per table key, what the new migrations do to the columns of a table that existed before. */
export type AddedColumns = Map<string, TableColumns>;

/** Per table key, the lowercase names of columns that migrations leave behind. */
export type TableColumnNames = Map<string, Set<string>>;

export type BaseColumns = ReadonlyMap<string, ReadonlySet<string>>;

/** Follows a rule of one migration after another; `created` holds the columns when it creates a table. */
export function trackColumnNames(columns: TableColumnNames, match: RuleMatch, created: string[]): void {
  if (match.table === null) return;
  const { key } = match.table;
  if (match.rule === "drop-table") columns.delete(key);
  if (match.renamedTo) {
    const moved = columns.get(key) ?? new Set();
    columns.delete(key);
    columns.set(match.renamedTo.key, moved);
  }
  const added =
    match.rule === "add-column" || match.rule === "add-required-column" ? match.column : undefined;
  const names = [...created, added, match.renamedColumn].filter((name) => name !== undefined);
  if (match.rule === "drop-column" || match.rule === "rename-column") {
    columns.get(key)?.delete(match.column?.toLowerCase() ?? "");
  }
  if (names.length === 0) return;
  columns.set(key, new Set([...(columns.get(key) ?? []), ...names.map((name) => name.toLowerCase())]));
}

function isBaseColumn(baseColumns: BaseColumns, table: SqlName, name: string): boolean {
  return baseColumns.get(table.key)?.has(name.toLowerCase()) === true;
}

/** Rules that harm only builds that know the column. */
const KNOWN_COLUMN_RULES: ReadonlySet<RuleId> = new Set([
  "drop-column",
  "rename-column",
  "change-column-type",
  "alter-column",
]);

/**
 * A statement that may drop the default of a column it does not name: the drop of a constraint whose name only the
 * database knows, or dynamic SQL that nobody can read.
 */
export type UnknownDrop = {
  kind: "unknown-drop";
  /** `null` when the statement does not show the table either. */
  table: SqlName | null;
  /** What the script looked up to build the statement. */
  lookup: VariableLookup;
  /** Whether the statement drops a constraint and nothing else. */
  isConstraint: boolean;
  /** Whether the constraint has a name that SQL Server gave, so it is no default that the script named. */
  isSystemNamed: boolean;
};

function moveEntry<T>(entries: Map<string, T>, from: string, to: string): void {
  const entry = entries.get(from);
  if (entry === undefined) return;
  entries.delete(from);
  entries.set(to, entry);
}

type TrackRuleOptions = {
  match: RuleMatch;
  finding: Finding;
  evidence: Evidence;
  baseColumns: BaseColumns;
  /** Whether a migration that production may have run already made the column. */
  mayBeOlder: boolean;
};

/** Whether the rule changes a column that the new migrations added, in a way only a build that knows the column notices. */
export function isAddedColumnChange(
  columns: AddedColumns,
  match: RuleMatch,
  baseColumns: BaseColumns,
): boolean {
  if (match.table === null || match.column === undefined || !KNOWN_COLUMN_RULES.has(match.rule)) return false;
  if (isBaseColumn(baseColumns, match.table, match.column)) return false;
  const column = columns.get(match.table.key)?.added.get(match.column.toLowerCase());
  if (column === undefined || column.mayExist) return false;
  if (match.rule === "drop-column") return true;
  const leavesOptional = match.rule === "alter-column" && match.isRequired !== true;
  // Nobody knows whether old builds can still insert, so the change is not proven harmless.
  if (column.isRequired && column.hasUnknownDefault && !leavesOptional) return false;
  // Making an optional column NOT NULL breaks the inserts of old builds, whoever added the column.
  return match.rule !== "alter-column" || leavesOptional || column.isRequired;
}

/** Follows a table to its next name or schema, and forgets one that is dropped. */
export function trackTableRule(columns: AddedColumns, { rule, table, renamedTo }: RuleMatch): void {
  if (table === null || (rule !== "drop-table" && renamedTo === undefined)) return;
  const entry = columns.get(table.key);
  columns.delete(table.key);
  if (renamedTo === undefined) return;
  // What was known under the new name was another table.
  columns.delete(renamedTo.key);
  if (entry !== undefined) columns.set(renamedTo.key, entry);
}

/** Records what a matched rule does to the added columns; the rules of one release come in run order. */
export function trackColumnRule(
  columns: AddedColumns,
  { match, finding, evidence, baseColumns, mayBeOlder }: TrackRuleOptions,
): void {
  if (match.table === null || match.column === undefined) return;
  const table = columns.get(match.table.key) ?? { added: new Map(), replaced: new Set() };
  columns.set(match.table.key, table);
  const name = match.column.toLowerCase();
  if (match.rule === "add-column" || match.rule === "add-required-column") {
    // After a drop in the same release the column is a new one of the same name.
    const isOld = isBaseColumn(baseColumns, match.table, name) && !table.replaced.has(name);
    table.added.set(name, {
      isOld,
      finding,
      object: match.object,
      isRequired: match.isRequired === true,
      mayExist:
        isOld ||
        match.mayExist === true ||
        table.replaced.has(name) ||
        // Another statement of this name may mean another column.
        isUnknownName(match.table) ||
        hasUnknownPart(name),
      defaultConstraint: match.defaultConstraint ?? null,
      defaultDrop: null,
      hasUnknownDefault: false,
    });
    return;
  }
  const column = table.added.get(name);
  if (column === undefined) {
    if (match.rule === "drop-column" || match.rule === "rename-column") table.replaced.add(name);
    return;
  }
  if (match.rule === "drop-column") table.added.delete(name);
  else if (match.rule === "rename-column" && match.renamedColumn !== undefined) {
    const renamed = match.renamedColumn.toLowerCase();
    moveEntry(table.added, name, renamed);
    column.mayExist ||= mayBeOlder || table.replaced.has(renamed);
  } else if (match.rule === "drop-default") column.defaultDrop = evidence;
  else if (match.rule === "drop-not-null") column.isRequired = false;
  // A change to NOT NULL has its own finding; one that leaves NULL allowed ends the requirement.
  else if (match.rule === "alter-column" && match.isRequired !== true) column.isRequired = false;
}

/** Records a default set on an added column, or dropped with its constraint. */
export function trackDefaultChange(columns: AddedColumns, change: DefaultChange, evidence: Evidence): void {
  const table = columns.get(change.table.key);
  if (table === undefined) return;
  if (change.kind === "default-set") {
    const column = table.added.get(change.column.toLowerCase());
    if (column === undefined) return;
    column.defaultConstraint = change.constraint;
    column.defaultDrop = null;
    column.hasUnknownDefault = false;
    return;
  }
  if (change.kind === "default-dropped") {
    const column = table.added.get(change.column.toLowerCase());
    if (column !== undefined) column.defaultDrop = evidence;
    return;
  }
  const constraint = change.constraint.toLowerCase();
  for (const column of table.added.values()) {
    if (column.defaultConstraint?.toLowerCase() === constraint) column.defaultDrop = evidence;
  }
}

/**
 * Records a drop that does not name its column. A lookup by column name ties it to that column; without one it may be
 * the default of any added column of the table.
 */
export function trackUnknownDrop(columns: AddedColumns, drop: UnknownDrop, evidence: Evidence): void {
  const isDefaultDrop = drop.table !== null && drop.isConstraint && drop.lookup.isDefault;
  for (const [key, table] of columns) {
    if (drop.table !== null && drop.table.key !== key) continue;
    // `t.name = 'Orders'` names the table, not a column.
    const tableNames = key.split(".");
    const names = [...drop.lookup.names].filter((name) => !tableNames.includes(name));
    for (const [name, column] of table.added) {
      if (drop.isSystemNamed && column.defaultConstraint !== null) continue;
      if (names.length > 0 && !names.includes(name)) continue;
      if (names.length > 0 && isDefaultDrop) column.defaultDrop = evidence;
      else column.hasUnknownDefault = true;
    }
  }
}

/**
 * Turns the finding of every column that ends NOT NULL without a default into `add-required-column`:
 * adding it with a default and dropping the default later is the same change in two steps.
 */
export function reportRequiredColumns(columns: AddedColumns): void {
  for (const table of columns.values()) {
    for (const { finding, object, isRequired, isOld, defaultDrop } of table.added.values()) {
      if (!isRequired || isOld || defaultDrop === null) continue;
      finding.id = "add-required-column";
      finding.class = RULE_CLASSES["add-required-column"];
      finding.message = `adds ${object} as NOT NULL and drops its default later: inserts by old builds do not set it and fail`;
      finding.evidence.push(defaultDrop);
    }
  }
}
