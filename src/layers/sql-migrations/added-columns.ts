import type { Evidence, Finding } from "../../model/finding.js";
import type { DefaultChange } from "./column-defaults.js";
import { RULE_CLASSES, type RuleId, type RuleMatch } from "./rules.js";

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
  /** The name of the constraint that holds the default (T-SQL), when the script gives one. */
  defaultConstraint: string | null;
  /** The statement that dropped the default the column was added with; `null` while it has one. */
  defaultDrop: Evidence | null;
};

type TableColumns = {
  /** By lowercase name. */
  added: Map<string, AddedColumn>;
  /** Lowercase names of older columns that the new migrations dropped or renamed: old builds use these names. */
  replaced: Set<string>;
};

/** Per table key, what the new migrations do to the columns of a table that existed before. */
export type AddedColumns = Map<string, TableColumns>;

/** Rules that harm only builds that know the column. */
const KNOWN_COLUMN_RULES: ReadonlySet<RuleId> = new Set([
  "drop-column",
  "rename-column",
  "change-column-type",
  "alter-column",
]);

function moveEntry<T>(entries: Map<string, T>, from: string, to: string): void {
  const entry = entries.get(from);
  if (entry === undefined) return;
  entries.delete(from);
  entries.set(to, entry);
}

type TrackRuleOptions = { match: RuleMatch; finding: Finding; evidence: Evidence };

/** Whether the rule changes a column that the new migrations added, in a way only a build that knows the column notices. */
export function isAddedColumnChange(columns: AddedColumns, match: RuleMatch): boolean {
  if (match.table === null || match.column === undefined || !KNOWN_COLUMN_RULES.has(match.rule)) return false;
  const column = columns.get(match.table.key)?.added.get(match.column.toLowerCase());
  if (column === undefined || column.mayExist) return false;
  // Making an optional column NOT NULL breaks the inserts of old builds, whoever added the column.
  return match.rule !== "alter-column" || match.isRequired !== true || column.isRequired;
}

/** Records what a matched rule does to the added columns; the rules of one release come in run order. */
export function trackColumnRule(columns: AddedColumns, { match, finding, evidence }: TrackRuleOptions): void {
  if (match.table === null) return;
  if (match.rule === "rename-table" && match.renamedTo) {
    moveEntry(columns, match.table.key, match.renamedTo.key);
    return;
  }
  if (match.column === undefined) return;
  const table = columns.get(match.table.key) ?? { added: new Map(), replaced: new Set() };
  columns.set(match.table.key, table);
  const name = match.column.toLowerCase();
  if (match.rule === "add-column" || match.rule === "add-required-column") {
    table.added.set(name, {
      finding,
      object: match.object,
      isRequired: match.isRequired === true,
      mayExist: match.mayExist === true || table.replaced.has(name),
      defaultConstraint: match.defaultConstraint ?? null,
      defaultDrop: null,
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
    column.mayExist ||= table.replaced.has(renamed);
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
    return;
  }
  const constraint = change.constraint.toLowerCase();
  for (const column of table.added.values()) {
    if (column.defaultConstraint?.toLowerCase() === constraint) column.defaultDrop = evidence;
  }
}

/**
 * Turns the finding of every column that ends NOT NULL without a default into `add-required-column`:
 * adding it with a default and dropping the default later is the same change in two steps.
 */
export function reportRequiredColumns(columns: AddedColumns): void {
  for (const table of columns.values()) {
    for (const { finding, object, isRequired, defaultDrop } of table.added.values()) {
      if (!isRequired || defaultDrop === null) continue;
      finding.id = "add-required-column";
      finding.class = RULE_CLASSES["add-required-column"];
      finding.message = `adds ${object} as NOT NULL and drops its default later: inserts by old builds do not set it and fail`;
      finding.evidence.push(defaultDrop);
    }
  }
}
