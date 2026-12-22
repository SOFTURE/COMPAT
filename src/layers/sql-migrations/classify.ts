import type { RefTree } from "../../git/ref-tree.js";
import type { Evidence, Finding } from "../../model/finding.js";
import { hasUnknownPart, isUnknownName } from "../../sql/dynamic-sql.js";
import { isSessionName, type SqlName } from "../../sql/identifiers.js";
import { type SqlDialect, type SqlStatement, splitStatements, splitTsqlLines } from "../../sql/statements.js";
import {
  type AddedColumns,
  type BaseColumns,
  isAddedColumnChange,
  reportRequiredColumns,
  type TableColumnNames,
  trackColumnNames,
  trackColumnRule,
  trackDefaultChange,
  trackTableRule,
  trackUnknownDrop,
  type UnknownDrop,
} from "./added-columns.js";
import { type DefaultChange, matchDefaultChanges, readTableColumns } from "./column-defaults.js";
import { type BaseDefaults, createDroppedDefaultRule, DefaultTracker } from "./dropped-defaults.js";
import {
  findCalledRoutines,
  findDroppedRoutines,
  type Routine,
  type Routines,
  type RoutineUse,
  trackRoutine,
} from "./helper-routines.js";
import { type ExistenceChecks, trackExistenceCheck } from "./insert-guards.js";
import { ObjectList } from "./object-list.js";
import { PossibleBase } from "./possible-base.js";
import {
  describeExplicitIds,
  type ExplicitIds,
  getDefinedObject,
  isSequenceMovedPast,
  matchStatement,
  mergeExplicitIds,
  type ObjectRef,
  RULE_CLASSES,
  type RuleId,
  type RuleMatch,
  type SequenceReset,
  UNREADABLE_SQL,
} from "./rules.js";
import { getLookup, trackVariables, type VariableLookups } from "./variable-lookups.js";

export const SQL_MIGRATIONS_LAYER = "sql-migrations";

/** Nested SQL (a `DO` body, an `IF`, an `EXEC` literal) is unwrapped at most this deep. */
const MAX_NESTING = 20;

export type Migration = {
  /** Migration id: the EF migration id, or the path relative to the folder source. */
  id: string;
  /** Repository-relative path of the file that holds the statements. */
  path: string;
  /** Statements with lines relative to `path`. */
  statements: SqlStatement[];
  /** Set for an edited repeatable migration, which the deploy runs again: what production already ran. */
  previous?: Migration;
};

export type ClassifiedFinding = {
  finding: Finding;
  migration: string;
  object: string;
  /** `insert-explicit-id` on a table that already exists: what the preconditions command can settle. */
  explicitIds?: { table: SqlName; ids: ExplicitIds; isSequenceMoved: boolean };
  /** `insert-explicit-id` only: whether the base alone shows that only migrations wrote the table. */
  basis?: Basis;
};

/** Whether the `migrations-only` basis holds for an explicit-id insert, and why not when it does not. */
export type Basis = { holds: true } | { holds: false; reason: string };

/** What an accept entry may require besides the rule, migration and object. */
export const ACCEPT_BASES = ["migrations-only"] as const;

type AcceptEntry = {
  id: string;
  migration: string;
  object?: string | undefined;
  /** `migrations-only`: the entry matches only while the finding's `basis` holds. */
  basis?: (typeof ACCEPT_BASES)[number] | undefined;
  reason: string;
};

/** A position in a base migration script. */
export type ScriptLine = { path: string; line: number };

/** What the base's migrations wrote into one table with explicit ids. */
export type BaseExplicitIds = {
  /** The highest integer id inserted explicitly, and where; `null` when no insert has integer literal ids. */
  max: (ScriptLine & { id: number }) | null;
  /** Whether some explicit-id insert has ids that cannot be read (`INSERT ... SELECT`, expressions). */
  hasUnreadIds: boolean;
  /** The first statement that moves the table's identity sequence, or `null` when none does. */
  sequenceReset: ScriptLine | null;
};

type ClassifyOptions = {
  sourceName: string;
  dialect: SqlDialect;
  /** New migrations of the revision, in the order they run. */
  migrations: Migration[];
  /** Keys of the tables that the base's migrations of the same source leave behind. */
  baseTables: ReadonlySet<string>;
  /** Columns that the base's migrations leave behind. */
  baseColumns?: BaseColumns;
  /** Views, functions, types and other objects that the base's migrations leave behind. */
  baseObjects: ObjectList;
  /** T-SQL only: the named defaults that the base's migrations leave behind. */
  baseDefaults?: BaseDefaults;
  /** What migrations that production may have run leave behind; it only takes away that something is new. */
  possibleBase?: PossibleBase;
  revision: Pick<RefTree, "side" | "ref" | "commit">;
  /** Give every statement the class of its rule, as if nothing it changes were made by these migrations. */
  treatsAllAsOld?: boolean;
  /** Do not look into the routines that the migrations define and use: they are being read already. */
  skipsRoutines?: boolean;
};

type LocatedMatch = {
  match: RuleMatch | SequenceReset | DefaultChange | UnknownDrop | RoutineUse;
  line: number;
  order: number;
  /** The innermost statement that matched. */
  sql: string;
};

/**
 * Statement positions across all new migrations of a source, where each object is defined (by name key), which ones
 * are new, which names a rename made, and which names older objects lost (by name key); `treatsAllAsOld` leaves the
 * lists of new things empty. `existing` holds the objects that these migrations defined and did not drop.
 */
type Walk = {
  order: number;
  definedAt: Map<string, number>;
  newObjects: ObjectList;
  renamedTo: ObjectList;
  oldNames: Set<string>;
  baseObjects: ObjectList;
  possibleBase: PossibleBase;
  existing: ObjectList;
  routines: Routines;
  treatsAllAsOld: boolean;
};

type CreateWalkOptions = {
  baseObjects?: ObjectList;
  possibleBase?: PossibleBase;
  treatsAllAsOld?: boolean | undefined;
};

const createWalk = ({
  baseObjects = new ObjectList(),
  possibleBase = new PossibleBase(),
  treatsAllAsOld = false,
}: CreateWalkOptions = {}): Walk => ({
  order: 0,
  definedAt: new Map(),
  newObjects: new ObjectList(),
  renamedTo: new ObjectList(),
  oldNames: new Set(),
  baseObjects,
  possibleBase,
  existing: new ObjectList(),
  routines: new Map(),
  treatsAllAsOld,
});

/** The key of an object's name: a query reads a view and a materialized view of one name alike. */
function getNameKey({ key }: ObjectRef): string {
  return key.replace(/^materialized view:/, "view:");
}

/**
 * Whether an older object has the name, or had it. Only the base shows that when a statement dropped the object
 * without naming it (`DROP ... CASCADE`, dynamic SQL).
 */
function isOldObject(walk: Walk, object: ObjectRef): boolean {
  return walk.oldNames.has(getNameKey(object)) || walk.baseObjects.has(object);
}

/**
 * How deep a statement stands in other statements, whether nothing around it decides if it runs, and the `EXEC` whose
 * text it is.
 */
type Nesting = { depth: number; alwaysRuns: boolean; source?: string };

/** Matches every statement of one migration in order, unwrapping nested SQL. */
function matchMigration(migration: Migration, dialect: SqlDialect, walk: Walk): LocatedMatch[] {
  const identityInsertTables = new Set<string>();
  const located: LocatedMatch[] = [];
  /** Lowercase words of the T-SQL statements that may decide whether a later one runs. */
  const checkedWords = new Set<string>();
  const existenceChecks: ExistenceChecks = new Map();
  const variables: VariableLookups = new Map();
  const isOld = (object: ObjectRef): boolean =>
    isOldObject(walk, object) || walk.possibleBase.hasObject(migration.id, object);
  const createUnknownDrop = (source: string, drop: Partial<UnknownDrop> = {}): UnknownDrop => ({
    kind: "unknown-drop",
    table: null,
    lookup: getLookup(variables, source),
    isConstraint: false,
    isSystemNamed: false,
    ...drop,
  });
  /** Whether a column is added only where it is missing: Postgres needs a `DO` block, T-SQL an `IF` that names it. */
  const isGuarded = (column: string, depth: number): boolean =>
    dialect === "postgres" ? depth > 0 : getWords(column).every((word) => checkedWords.has(word));
  const visitParts = (statement: SqlStatement, line: number, nesting: Nesting): void => {
    const parts = dialect === "sqlserver" ? splitTsqlLines(statement) : [statement];
    for (const part of parts) visit(part, line + part.line - statement.line, nesting);
  };
  const visit = (statement: SqlStatement, line: number, nesting: Nesting): void => {
    const { depth, source } = nesting;
    walk.order += 1;
    const locate = (match: LocatedMatch["match"]): void => {
      located.push({ match, line, order: walk.order, sql: statement.sql });
    };
    const defaultChanges = matchDefaultChanges(statement.sql, dialect);
    const defined = getDefinedObject(statement.sql, dialect);
    if (defined !== null) {
      const { object } = defined;
      walk.definedAt.set(getNameKey(object), walk.order);
      walk.existing.add(object);
      trackRoutine(walk.routines, { object, display: defined.display, sql: statement.sql, dialect });
      // Behind a condition or an exception handler the statement may meet an existing object.
      const alwaysRuns = nesting.alwaysRuns && !(dialect === "sqlserver" && isGuarded(defined.name, depth));
      const isKnown = !isOld(object) && !hasUnknownPart(defined.name);
      if (alwaysRuns && !walk.treatsAllAsOld && isKnown) {
        if (defined.isNew) walk.newObjects.add(object);
        if (defined.isRenamed) walk.renamedTo.add(object);
      }
    }
    if (dialect === "sqlserver" && TSQL_CHECK.test(statement.sql)) {
      for (const word of getWords(statement.sql)) checkedWords.add(word);
    }
    if (dialect === "sqlserver") trackVariables(variables, statement.sql);
    trackExistenceCheck(existenceChecks, statement.sql, dialect);
    for (const routine of findCalledRoutines(walk.routines, statement.sql, dialect)) {
      locate({ kind: "routine-use", routine, isCall: true });
    }
    for (const match of matchStatement(statement.sql, dialect, {
      identityInsertTables,
      existenceChecks,
      isNested: depth > 0,
      runsResult: statement.runsResult === true,
    })) {
      if (match.kind === "identity-insert") {
        if (match.isEnabled) identityInsertTables.add(match.table.key);
        else identityInsertTables.delete(match.table.key);
      } else if (match.kind === "rule" || match.kind === "sequence-reset") {
        if (match.kind === "rule" && match.mayExist === false) {
          // A migration that runs again may have added the column the last time.
          match.mayExist = migration.previous !== undefined || isGuarded(match.column ?? "", depth);
        }
        // No old build uses an object that these migrations create, or a name that they gave.
        const { changedObject } = match.kind === "rule" ? match : {};
        const isNewObject = changedObject !== undefined && walk.newObjects.has(changedObject);
        if (isNewObject && !walk.possibleBase.hasObject(migration.id, changedObject)) continue;
        if (match.kind === "rule" && match.droppedObject !== undefined) {
          for (const routine of match.isRename
            ? []
            : findDroppedRoutines(walk.routines, match.droppedObject)) {
            locate({ kind: "routine-use", routine, isCall: false });
          }
          const mayBeOlder = walk.possibleBase.hasObject(migration.id, match.droppedObject);
          const isNew = walk.newObjects.delete(match.droppedObject) && !mayBeOlder;
          walk.existing.delete(match.droppedObject);
          // A new object stays new under its next name, unless an older object had that name.
          if (isNew && match.isRename && defined && !isOld(defined.object)) {
            walk.newObjects.add(defined.object);
          }
          if ((walk.renamedTo.delete(match.droppedObject) && !mayBeOlder) || isNew) continue;
          walk.oldNames.add(getNameKey(match.droppedObject));
        }
        if (!isSessionName(match.table, dialect)) locate(match);
        if (match === UNREADABLE_SQL || (match.kind === "rule" && dropsUnknownDefault(match))) {
          locate(createUnknownDrop(statement.sql));
        }
      } else if (depth < MAX_NESTING) {
        // The text of a T-SQL `EXEC` runs whenever the `EXEC` does; other wrappers hold a condition or a loop.
        const alwaysRuns = nesting.alwaysRuns && match.offset === null;
        const nestedLine =
          match.offset === null ? null : line + countNewlines(statement.sql.slice(0, match.offset));
        for (const inner of splitStatements(match.sql, dialect)) {
          visitParts(inner, nestedLine === null ? line : nestedLine + inner.line - 1, {
            depth: depth + 1,
            alwaysRuns,
            ...(match.offset === null ? { source: statement.sql } : source === undefined ? {} : { source }),
          });
        }
      } else {
        locate(UNREADABLE_SQL);
        locate(createUnknownDrop(statement.sql));
      }
    }
    for (const match of defaultChanges) {
      locate(match);
      if (match.kind !== "constraint-dropped" || dialect !== "sqlserver") continue;
      const isSystemNamed = SYSTEM_DEFAULT_NAME.test(match.constraint);
      if (!isSystemNamed && !hasUnknownPart(match.constraint)) continue;
      const table = isUnknownName(match.table) ? null : match.table;
      locate(createUnknownDrop(source ?? "", { table, isConstraint: true, isSystemNamed }));
    }
  };
  for (const statement of migration.statements) {
    visitParts(statement, statement.line, { depth: 0, alwaysRuns: true });
  }
  return located;
}

/** The name SQL Server gives a default that the script does not name: `DF__Orders__Code__3B75D760`. */
const SYSTEM_DEFAULT_NAME = /^DF__/i;

/** Whether dynamic SQL drops the default of a column it does not show. */
function dropsUnknownDefault({ rule, table, column }: RuleMatch): boolean {
  if (rule !== "drop-default" || table === null) return false;
  return isUnknownName(table) || hasUnknownPart(column ?? "");
}

/** T-SQL statements that hold a condition or prepare the value of one. */
const TSQL_CHECK = /^(?:IF|WHILE|DECLARE|SET|SELECT)\b/i;

function getWords(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}_$#@]+/gu) ?? [];
}

function countNewlines(text: string): number {
  let count = 0;
  for (const char of text) if (char === "\n") count += 1;
  return count;
}

/** Keys of the tables that these migrations, given in run order, create and do not drop or rename again. */
export function getCreatedTables(migrations: Migration[], dialect: SqlDialect): Set<string> {
  const tables = new Set<string>();
  const walk = createWalk();
  for (const migration of migrations) {
    for (const { match } of matchMigration(migration, dialect, walk)) {
      if (match.kind !== "rule" || match.table === null) continue;
      if (match.rule === "create-table") tables.add(match.table.key);
      if (match.rule === "drop-table") tables.delete(match.table.key);
      if (match.renamedTo && tables.delete(match.table.key)) tables.add(match.renamedTo.key);
    }
  }
  return tables;
}

/** The views, functions, types and other objects that these migrations, given in run order, leave behind. */
export function getCreatedObjects(migrations: Migration[], dialect: SqlDialect): ObjectList {
  const walk = createWalk();
  for (const migration of migrations) matchMigration(migration, dialect, walk);
  return walk.existing;
}

/** The columns of every table that these migrations, given in run order, add and do not drop or rename again. */
export function getCreatedColumns(migrations: Migration[], dialect: SqlDialect): BaseColumns {
  const columns: TableColumnNames = new Map();
  const walk = createWalk();
  for (const migration of migrations) {
    for (const { match, sql } of matchMigration(migration, dialect, walk)) {
      if (match.kind !== "rule") continue;
      const created = match.rule === "create-table" ? readTableColumns(sql, dialect) : [];
      trackColumnNames(columns, match, created);
    }
  }
  return columns;
}

/** The named T-SQL defaults that these migrations, given in run order, leave behind. */
export function getNamedDefaults(migrations: Migration[], dialect: SqlDialect): BaseDefaults {
  const tracker = new DefaultTracker<null>(dialect);
  if (dialect !== "sqlserver") return tracker.getNamed();
  const walk = createWalk();
  for (const migration of migrations) {
    for (const { match, sql } of matchMigration(migration, dialect, walk)) {
      if (match.kind === "rule") tracker.trackRule(match, sql);
      else if (isDefaultChange(match)) tracker.trackChange(match, () => null);
    }
  }
  return tracker.getNamed();
}

function isDefaultChange(match: LocatedMatch["match"]): match is DefaultChange {
  return (
    match.kind === "default-set" || match.kind === "default-dropped" || match.kind === "constraint-dropped"
  );
}

/**
 * Per table key, the explicit ids the base's migrations insert and whether they move the identity
 * sequence; a table with neither is absent.
 */
export function getBaseExplicitIds(
  migrations: Migration[],
  dialect: SqlDialect,
): Map<string, BaseExplicitIds> {
  const tables = new Map<string, BaseExplicitIds>();
  const getTable = (key: string): BaseExplicitIds => {
    const existing = tables.get(key);
    if (existing) return existing;
    const created: BaseExplicitIds = { max: null, hasUnreadIds: false, sequenceReset: null };
    tables.set(key, created);
    return created;
  };
  const walk = createWalk();
  for (const migration of migrations) {
    for (const { match, line } of matchMigration(migration, dialect, walk)) {
      if (match.kind === "sequence-reset") {
        const table = getTable(match.table.key);
        table.sequenceReset ??= { path: migration.path, line };
        continue;
      }
      if (match.kind !== "rule" || match.explicitIds === undefined || match.table === null) continue;
      const table = getTable(match.table.key);
      const range = match.explicitIds.range;
      if (range === null) table.hasUnreadIds = true;
      else if (table.max === null || range.last > table.max.id) {
        table.max = { id: range.last, path: migration.path, line };
      }
    }
  }
  return tables;
}

/** Rules that describe the creation itself; they are never downgraded. */
const ADDITIVE_RULE_IDS = ["create-schema", "create-table", "create-index", "add-column"] as const;
type AdditiveRuleId = (typeof ADDITIVE_RULE_IDS)[number];
const ADDITIVE_RULES: ReadonlySet<RuleId> = new Set(ADDITIVE_RULE_IDS);

/**
 * What a statement does, without its risk, for findings on a table or column made by the same migrations:
 * no old build uses it, so the risk text of the rule does not apply.
 */
const NEW_OBJECT_ACTIONS: Record<Exclude<RuleId, AdditiveRuleId>, string> = {
  "add-required-column": "adds required column",
  "add-unique-index": "adds a unique index on",
  "add-constraint": "adds a constraint on",
  "drop-table": "drops table",
  "drop-column": "drops column",
  "drop-object": "drops",
  "rename-table": "renames table",
  "rename-column": "renames column",
  "move-table": "moves table",
  "change-column-type": "changes the type of",
  "alter-column": "alters column",
  "set-not-null": "sets NOT NULL on",
  "drop-not-null": "drops NOT NULL on",
  "drop-default": "drops the default of",
  "enum-value-added": "adds an enum value to",
  "enum-value-renamed": "renames an enum value of",
  truncate: "truncates",
  "update-data": "updates rows in",
  "delete-data": "deletes rows from",
  "merge-data": "merges rows into",
  "insert-explicit-id": "inserts rows with explicit ids into",
  "object-redefined": "drops and creates again",
  "unreadable-sql": "runs a statement to check by hand on",
};

type MergedInsert = {
  item: ClassifiedFinding;
  table: SqlName;
  ids: ExplicitIds;
  isNewTable: boolean;
  /** Position of the last insert, so only a sequence reset after it counts. */
  lastOrder: number;
  resets: LocatedSequenceReset[];
  /** Whether the migration ran before, so production may hold its own rows. */
  isRerun: boolean;
};

type LocatedSequenceReset = { reset: SequenceReset; line: number; order: number };

/** A finding with the text of the statement it is about. */
type StatementFinding = { item: ClassifiedFinding; sql: string; migration: Migration };

/** Equal for findings that say the same of the same statement, wherever it stands. */
function getFindingKey({ item, sql }: StatementFinding): string {
  return [item.finding.id, item.finding.message, sql.replace(/\s+/g, " ")].join("\0");
}

/**
 * The findings of the new migrations (see `classifyStatements`). Of an edited repeatable migration only those that the
 * version of the base does not give: production already ran the others.
 */
export function classifyMigrations(options: ClassifyOptions): ClassifiedFinding[] {
  const known = new Map<Migration, Set<string>>();
  for (const migration of options.migrations) {
    if (migration.previous === undefined) continue;
    const previous = classifyStatements({ ...options, migrations: [migration.previous] });
    known.set(migration, new Set(previous.map(getFindingKey)));
  }
  return classifyStatements(options)
    .filter((found) => !known.get(found.migration)?.has(getFindingKey(found)))
    .map(({ item }) => item);
}

/**
 * Turns the statements of the new migrations into findings: tables created by these migrations
 * make later findings on them `safe`, a dropped object that a later statement creates again is a
 * redefinition, and explicit-id inserts are merged per migration and table. A sequence reset on the
 * table later in the same migration drops the sequence half of their precondition.
 * A column added NOT NULL with a default that a later statement drops is a required column; an older column that
 * loses its T-SQL default for good is a `drop-default`.
 */
function classifyStatements(options: ClassifyOptions): StatementFinding[] {
  const walk = createWalk(options);
  const matched = options.migrations.map((migration) => ({
    migration,
    matches: matchMigration(migration, options.dialect, walk),
  }));
  /** Names of tables that these migrations did not create. */
  const touched = new Set<string>();
  const created = new Set<string>();
  /** Whether no older table is known to have, or to have had, the name. */
  const isUnusedName = (key: string): boolean => !touched.has(key) && !options.baseTables.has(key);
  const classified: StatementFinding[] = [];
  const merged = new Map<string, MergedInsert>();
  const addedColumns: AddedColumns = new Map();
  const { baseColumns = new Map(), possibleBase = new PossibleBase() } = options;
  const defaults = new DefaultTracker<StatementFinding>(options.dialect, options.baseDefaults);
  const droppedDefaults = new Set<StatementFinding>();
  const routineUses = new Map<Routine, LocatedRoutineUse>();

  for (const { migration, matches } of matched) {
    /** Whether these migrations created the table, and no earlier run of one of them may have. */
    const isCreatedTable = (key: string): boolean =>
      created.has(key) && !possibleBase.hasTable(migration.id, key);
    const resets: LocatedSequenceReset[] = [];
    for (const { match, line, order, sql } of matches) {
      if (match.kind === "sequence-reset") {
        resets.push({ reset: match, line, order });
        continue;
      }
      const evidence = buildEvidence(options, migration, line);
      if (match.kind === "routine-use") {
        const { routine, isCall } = match;
        // A routine that a later statement defines again is a redefinition, not a helper.
        const isGone = isCall || (walk.definedAt.get(getNameKey(routine.object)) ?? 0) < order;
        if (isGone && !routineUses.has(routine))
          routineUses.set(routine, { migration, evidence, sql, isCall });
        continue;
      }
      if (match.kind === "unknown-drop") {
        trackUnknownDrop(addedColumns, match, evidence);
        continue;
      }
      if (match.kind !== "rule") {
        trackDefaultChange(addedColumns, match, evidence);
        const isOwnTable = isCreatedTable(match.table.key) || isSessionName(match.table, options.dialect);
        if (match.kind === "constraint-dropped" && isOwnTable) continue;
        defaults.trackChange(match, (column, constraint) => {
          const rule = createDroppedDefaultRule(match.table, column, constraint);
          const finding = buildFinding({
            options,
            migration,
            match: rule,
            evidence,
            newObject: null,
            isRedefined: false,
          });
          const dropped = { item: { finding, migration: migration.id, object: rule.object }, sql, migration };
          droppedDefaults.add(dropped);
          classified.push(dropped);
          return dropped;
        });
        continue;
      }
      const tableKey = match.table?.key ?? null;
      const isNewTable = tableKey !== null && isCreatedTable(tableKey) && !ADDITIVE_RULES.has(match.rule);
      if (match.rule === "create-table" && match.table !== null) {
        // Creating a table of the base only succeeds behind a guard (`IF NOT EXISTS`, `IF OBJECT_ID(...) IS NULL`).
        const isNew = isUnusedName(match.table.key) && !isUnknownName(match.table);
        if (isNew && !options.treatsAllAsOld) created.add(match.table.key);
      }
      const isCreated = tableKey !== null && isCreatedTable(tableKey);
      if (tableKey !== null && !isCreated) touched.add(tableKey);
      if (match.renamedTo && tableKey !== null) {
        const { key } = match.renamedTo;
        // A new table that takes the name of an older one is a table that old builds use, and so is an older table
        // that takes the name a new one had.
        created.delete(tableKey);
        if (isCreated && isUnusedName(key) && !isUnknownName(match.renamedTo)) created.add(key);
        else {
          created.delete(key);
          touched.add(key);
        }
      }

      const isRedefined =
        match.droppedObject !== undefined &&
        match.isCascade !== true &&
        (walk.definedAt.get(getNameKey(match.droppedObject)) ?? 0) > order;
      const mayBeOlder = possibleBase.hasColumn(migration.id, match);
      const isNewColumn =
        !options.treatsAllAsOld && isAddedColumnChange(addedColumns, match, baseColumns) && !mayBeOlder;
      const newObject = isNewTable ? "table" : isNewColumn ? "column" : null;
      const finding = buildFinding({ options, migration, match, evidence, newObject, isRedefined });
      // Columns of a table created by these migrations need no tracking: no old build uses the table.
      if (!isCreated) trackColumnRule(addedColumns, { match, finding, evidence, baseColumns, mayBeOlder });
      trackTableRule(addedColumns, match);
      defaults.trackRule(match, sql);
      const item = { finding, migration: migration.id, object: match.object };
      if (match.explicitIds && match.table) {
        const key = `${migration.id}\0${match.table.key}`;
        const earlier = merged.get(key);
        if (earlier) {
          earlier.ids = mergeExplicitIds(earlier.ids, match.explicitIds);
          earlier.lastOrder = order;
          continue;
        }
        merged.set(key, {
          item,
          table: match.table,
          ids: match.explicitIds,
          isNewTable,
          lastOrder: order,
          resets,
          isRerun: migration.previous !== undefined,
        });
      }
      classified.push({ item, sql, migration });
    }
  }
  reportRequiredColumns(addedColumns);
  if (!options.skipsRoutines) classified.push(...reportRoutines(options, routineUses));
  for (const insert of merged.values()) {
    if (insert.isNewTable) continue;
    const moved = findSequenceMove(insert);
    insert.item.finding.message = describeExplicitIds(insert.table, insert.ids, moved !== undefined);
    if (!insert.isRerun) {
      insert.item.explicitIds = {
        table: insert.table,
        ids: insert.ids,
        isSequenceMoved: moved !== undefined,
      };
    }
    const evidence = insert.item.finding.evidence[0];
    if (moved !== undefined && evidence) insert.item.finding.evidence.push({ ...evidence, line: moved.line });
  }
  const lost = defaults.getLost();
  return classified.filter((found) => !droppedDefaults.has(found) || lost.has(found));
}

type LocatedRoutineUse = { migration: Migration; evidence: Evidence; sql: string; isCall: boolean };

/**
 * One finding for every used routine whose body holds a statement that is not safe: the statement stands in a
 * definition, so no rule reads it.
 */
function reportRoutines(
  options: ClassifyOptions,
  uses: ReadonlyMap<Routine, LocatedRoutineUse>,
): StatementFinding[] {
  if (uses.size === 0) return [];
  const bodies = new Map<Migration, Routine>();
  for (const routine of uses.keys()) {
    const statements = splitStatements(routine.script, options.dialect);
    bodies.set({ id: routine.object.key, path: "", statements }, routine);
  }
  // Read after the migrations, so a body that changes only what they made is safe.
  const migrations = [...options.migrations, ...bodies.keys()];
  const reported = new Set<Routine>();
  const findings: StatementFinding[] = [];
  for (const { item, migration } of classifyStatements({ ...options, migrations, skipsRoutines: true })) {
    const routine = bodies.get(migration);
    const use = routine && uses.get(routine);
    if (!use || reported.has(routine) || item.finding.class === "safe") continue;
    reported.add(routine);
    const { display: object } = routine;
    const kind = routine.object.key.replace(/:.*$/s, "");
    const finding: Finding = {
      layer: SQL_MIGRATIONS_LAYER,
      scope: options.sourceName,
      id: "unreadable-sql",
      subject: `${use.migration.id}: ${object}`,
      class: RULE_CLASSES["unreadable-sql"],
      message: `${use.isCall ? "runs" : "drops"} ${kind} ${object}, which these migrations define; its body is not classified: check by hand what it does (the first statement to check is ${item.finding.id} on ${item.object})`,
      evidence: [use.evidence],
    };
    findings.push({
      item: { finding, migration: use.migration.id, object },
      sql: use.sql,
      migration: use.migration,
    });
  }
  return findings;
}

/** Keys of the breaking findings: what each statement is reported for, and where it stands. */
function getBreakingKeys(classified: ClassifiedFinding[]): string[] {
  return classified.map(({ finding }) => {
    const [place] = finding.evidence;
    return finding.class === "breaking" ? `${finding.subject}\0${place?.path}:${place?.line}` : "";
  });
}

/**
 * The findings of `classified` that are breaking unless these migrations made what they change. Only the base's
 * migrations can prove that, so without them each may be an old statement or a new one that breaks the base build.
 */
export function findUnprovenSafe(
  classified: ClassifiedFinding[],
  options: ClassifyOptions,
): ClassifiedFinding[] {
  const known = new Set(getBreakingKeys(classified));
  const strict = classifyMigrations({ ...options, treatsAllAsOld: true });
  const keys = getBreakingKeys(strict);
  return strict.filter((_, index) => keys[index] !== "" && !known.has(keys[index] as string));
}

/** The last reset of the inserted table's identity sequence after its last insert, when it moves it past the ids. */
function findSequenceMove({ table, ids, lastOrder, resets }: MergedInsert): LocatedSequenceReset | undefined {
  const last = resets.findLast(
    ({ reset, order }) =>
      order > lastOrder &&
      reset.table.key === table.key &&
      (reset.column === null ||
        ids.column === null ||
        reset.column.toLowerCase() === ids.column.toLowerCase()),
  );
  return last !== undefined && isSequenceMovedPast(last.reset.next, ids) ? last : undefined;
}

/** What a statement changes that the same migrations made, so no old build uses it; `null` for anything older. */
type NewObject = "table" | "column" | null;

function describeNewObjectFinding(
  ruleId: Exclude<RuleId, AdditiveRuleId>,
  object: string,
  newObject: "table" | "column",
): string {
  const origin = newObject === "table" ? "the table is created" : "the column is added";
  return `${NEW_OBJECT_ACTIONS[ruleId]} ${object}; ${origin} by these migrations, so no old build uses it`;
}

function isAdditiveRule(ruleId: RuleId): ruleId is AdditiveRuleId {
  return ADDITIVE_RULES.has(ruleId);
}

type BuildFindingOptions = {
  options: ClassifyOptions;
  migration: Migration;
  match: RuleMatch;
  evidence: Evidence;
  newObject: NewObject;
  isRedefined: boolean;
};

function buildFinding({
  options,
  migration,
  match,
  evidence,
  newObject,
  isRedefined,
}: BuildFindingOptions): Finding {
  const id = isRedefined ? "object-redefined" : match.rule;
  const message = getFindingMessage(id, match, newObject);
  return {
    layer: SQL_MIGRATIONS_LAYER,
    scope: options.sourceName,
    id,
    subject: `${migration.id}: ${match.object}`,
    class: newObject !== null ? "safe" : RULE_CLASSES[id],
    message,
    evidence: [evidence],
  };
}

function buildEvidence({ revision }: ClassifyOptions, migration: Migration, line: number): Evidence {
  return { side: revision.side, ref: revision.ref, commit: revision.commit, path: migration.path, line };
}

function getFindingMessage(id: RuleId, match: RuleMatch, newObject: NewObject): string {
  if (newObject !== null && !isAdditiveRule(id)) {
    return describeNewObjectFinding(id, match.object, newObject);
  }
  if (id === "object-redefined") {
    const action = match.isRename ? "renames" : "drops";
    return `${action} and creates ${match.object} again: old builds get the new definition; check that it still gives them what they expect`;
  }
  return match.message;
}

/**
 * Marks findings matched by an accept entry (rule id, migration id and, when given, the object,
 * case-insensitively). An accepted finding keeps its class and does not count for the gate.
 */
export function applyAccept(
  classified: ClassifiedFinding[],
  accept: AcceptEntry[],
): { findings: Finding[]; usage: AcceptUsage[] } {
  const usage: AcceptUsage[] = accept.map((entry) => ({ entry, count: 0, refusals: [] }));
  const findings = classified.map((item) => {
    const { finding, migration, object } = item;
    const candidates = usage.filter(
      ({ entry }) =>
        entry.id === finding.id &&
        entry.migration === migration &&
        (entry.object === undefined || entry.object.toLowerCase() === object.toLowerCase()),
    );
    const used = candidates.find((candidate) => {
      const refusal = getBasisRefusal(candidate.entry, item);
      if (refusal !== null) candidate.refusals.push(refusal);
      return refusal === null;
    });
    if (!used) return finding;
    used.count += 1;
    return { ...finding, accepted: { reason: used.entry.reason } };
  });
  return { findings, usage };
}

/** How many findings an accept entry accepted, and why it refused findings it named when its basis failed. */
type AcceptUsage = { entry: AcceptEntry; count: number; refusals: string[] };

/** Why an entry's basis does not hold for the finding, or `null` when the entry has none or it holds. */
function getBasisRefusal(entry: AcceptEntry, item: ClassifiedFinding): string | null {
  if (entry.basis === undefined) return null;
  if (item.finding.class === "breaking") return "the finding is breaking";
  if (item.basis === undefined) return "the finding carries no migrations-only evidence";
  return item.basis.holds ? null : item.basis.reason;
}
