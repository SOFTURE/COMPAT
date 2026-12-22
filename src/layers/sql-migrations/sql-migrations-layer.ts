import type { Finding, LayerResult } from "../../model/finding.js";
import type { Result } from "../../result.js";
import { defineLayer, type LayerContext } from "../layer.js";
import { applyBaseEvidence, findWriters, isOpenInsert } from "./base-evidence.js";
import {
  applyAccept,
  type ClassifiedFinding,
  classifyMigrations,
  findUnprovenSafe,
  getBaseExplicitIds,
  getCreatedColumns,
  getCreatedObjects,
  getCreatedTables,
  getNamedDefaults,
  type Migration,
  SQL_MIGRATIONS_LAYER,
} from "./classify.js";
import { type MigrationSource, type SqlMigrationsConfig, sqlMigrationsConfigSchema } from "./config.js";
import { addPossibleDefaults, PossibleBase } from "./possible-base.js";
import { applyPreconditions, getPreconditionTables, readMaxIds } from "./preconditions.js";
import { type ChangedMigration, type OutsideMigration, readSourceChanges } from "./sources.js";

/** Id of the finding for a source whose migrations the base does not have. */
export const BASE_MIGRATIONS_MISSING = "base-migrations-missing";

type SourceOutcome = { findings: Finding[]; notes: string[] };

export const sqlMigrationsLayer = defineLayer({
  name: SQL_MIGRATIONS_LAYER,
  description:
    "Database migrations: statements of the migrations new in the revision, classified per dialect",
  configSchema: sqlMigrationsConfigSchema,
  async run(context) {
    const findings: Finding[] = [];
    const notes: string[] = [];
    const errors: string[] = [];
    // Every source is checked even when one fails, so the findings of the others still reach the gate.
    for (const source of context.config.sources) {
      const outcome = await checkSource(context, source);
      if (!outcome.ok) {
        errors.push(`source "${source.name}": ${outcome.error}`);
        continue;
      }
      findings.push(...outcome.value.findings);
      notes.push(...outcome.value.notes);
    }
    if (errors.length > 0) {
      return {
        layer: SQL_MIGRATIONS_LAYER,
        status: "failed",
        error: errors.join("; "),
        findings,
        notes,
      } satisfies LayerResult;
    }
    return { layer: SQL_MIGRATIONS_LAYER, status: "ran", findings, notes } satisfies LayerResult;
  },
});

async function checkSource(
  context: LayerContext<SqlMigrationsConfig>,
  source: MigrationSource,
): Promise<Result<SourceOutcome>> {
  const changes = await readSourceChanges({ source, base: context.base, revision: context.revision });
  if (!changes.ok) return changes;
  const { newMigrations, changed, baseTables, baseMigrations, movedFrom, fromOutside = [] } = changes.value;
  const classifyOptions = {
    sourceName: source.name,
    dialect: source.dialect,
    migrations: newMigrations,
    baseTables,
    baseColumns: getCreatedColumns(baseMigrations, source.dialect),
    baseObjects: getCreatedObjects(baseMigrations, source.dialect),
    ...readPossibleBase(source, baseMigrations, fromOutside),
    revision: context.revision,
  };
  const classified = classifyMigrations(classifyOptions);
  const isBaseMissing = baseMigrations.length === 0;
  const unproven = isBaseMissing ? findUnprovenSafe(classified, classifyOptions) : [];
  if (unproven[0]) classified.push(describeMissingBase(source, unproven[0], unproven.length));
  classified.push(...changed.map((item) => describeChange(context, source, item)));
  const preconditionNotes = await resolvePreconditions(context, source, classified);
  // Only inserts the preconditions command left open need the evidence of the base.
  const baseEvidence = await addBaseEvidence(context, source, {
    classified,
    baseMigrations,
    fromOutside,
  });
  if (!baseEvidence.ok) return baseEvidence;
  const { findings, usage } = applyAccept(classified, source.accept ?? []);
  const rerunCount = newMigrations.filter((migration) => migration.previous !== undefined).length;
  const rerunNote = rerunCount === 0 ? "" : `, ${rerunCount} edited repeatable migration(s)`;
  const statementCount = newMigrations.reduce((sum, migration) => sum + migration.statements.length, 0);
  const notes = [
    `source "${source.name}": ${newMigrations.length - rerunCount} new migration(s)${rerunNote}, ${statementCount} statement(s) read`,
    ...(movedFrom === undefined
      ? []
      : [
          `source "${source.name}": the revision moved the folder; the base's migrations are in ${movedFrom}`,
        ]),
    ...describeOutside(source, fromOutside),
    ...(isBaseMissing
      ? [`source "${source.name}": the base holds no migration of this source, so all of them count as new`]
      : []),
    ...preconditionNotes,
    ...usage.map(({ entry, count, refusals }) => {
      const target = `${entry.id} in ${entry.migration}${entry.object ? ` on ${entry.object}` : ""}`;
      if (count === 0 && refusals.length > 0) {
        return `source "${source.name}": accept entry ${target} accepted nothing; its basis ${entry.basis} does not hold: ${[...new Set(refusals)].join("; ")}`;
      }
      return count === 0
        ? `source "${source.name}": accept entry ${target} matched nothing; remove it if the change is gone`
        : `source "${source.name}": accept entry ${target} accepted ${count} finding(s)`;
    }),
  ];
  return { ok: true, value: { findings, notes } };
}

/** The base for the statements of the new migrations, with what migrations from outside the source may have made. */
function readPossibleBase(source: MigrationSource, base: Migration[], outside: OutsideMigration[]) {
  const { dialect } = source;
  // One by one: production may have run any of them without the others.
  const possible = outside.map(({ migration, movedTo }) => ({
    migration: movedTo,
    tables: getCreatedTables([migration], dialect),
    columns: getCreatedColumns([migration], dialect),
    objects: getCreatedObjects([migration], dialect),
  }));
  const defaults = outside.map(({ migration }) => getNamedDefaults([migration], dialect));
  return {
    baseDefaults: addPossibleDefaults(getNamedDefaults(base, dialect), defaults),
    possibleBase: new PossibleBase(possible),
  };
}

/** Files that a note names at most. */
const MAX_LISTED_FILES = 5;

/** One note for every folder outside the source that new migrations come from. */
function describeOutside(source: MigrationSource, outside: OutsideMigration[]): string[] {
  return [...new Set(outside.map(({ folder }) => folder))].flatMap((folder) => {
    const names = outside.flatMap((item) =>
      item.folder === folder && item.movedTo !== null ? [item.movedTo] : [],
    );
    if (names.length === 0) return [];
    const more = names.length > MAX_LISTED_FILES ? ` and ${names.length - MAX_LISTED_FILES} more` : "";
    return [
      `source "${source.name}": ${names.length} migration(s) came from ${folder}, outside the source at the base (${names.slice(0, MAX_LISTED_FILES).join(", ")}${more}); production may or may not have run them, so they count as new, and what they create as old for the others`,
    ];
  });
}

type AddBaseEvidenceOptions = {
  classified: ClassifiedFinding[];
  baseMigrations: Migration[];
  fromOutside: OutsideMigration[];
};

/**
 * Adds to explicit-id inserts what the base's migrations wrote into the table and, for tables with
 * configured writers, whether base code outside the migrations writes it.
 */
async function addBaseEvidence(
  context: LayerContext<SqlMigrationsConfig>,
  source: MigrationSource,
  { classified, baseMigrations, fromOutside }: AddBaseEvidenceOptions,
): Promise<Result<void>> {
  const tables = new Set(
    classified.flatMap((item) =>
      isOpenInsert(item) && item.explicitIds ? [item.explicitIds.table.key] : [],
    ),
  );
  if (tables.size === 0) return { ok: true, value: undefined };
  // The folder that a file came from may hold other scripts, such as a seed, and those are writers.
  const moved = fromOutside.filter(({ movedTo }) => movedTo !== null).map(({ migration }) => migration);
  const writers = await findWriters({
    writers: source.writers ?? [],
    tables,
    dialect: source.dialect,
    base: context.base,
    migrationPaths: new Set([...baseMigrations, ...moved].map((migration) => migration.path)),
  });
  if (!writers.ok) return writers;
  applyBaseEvidence(classified, {
    baseIds: getBaseExplicitIds(baseMigrations, source.dialect),
    writers: writers.value,
    base: context.base,
  });
  return { ok: true, value: undefined };
}

/**
 * Runs the source's preconditions command once, only when an explicit-id insert needs production
 * `max(id)`. A failing command is a note: the findings keep their class.
 */
async function resolvePreconditions(
  context: LayerContext<SqlMigrationsConfig>,
  source: MigrationSource,
  classified: ClassifiedFinding[],
): Promise<string[]> {
  const tables = getPreconditionTables(classified);
  if (source.preconditions === undefined || tables.length === 0) return [];
  const maxIds = await readMaxIds({
    preconditions: source.preconditions,
    tables,
    dialect: source.dialect,
    cwd: context.repoDir,
    env: context.env,
  });
  if (!maxIds.ok) {
    return [`source "${source.name}": ${maxIds.error}; explicit-id inserts stay unresolved`];
  }
  applyPreconditions(classified, maxIds.value);
  return [`source "${source.name}": preconditions command listed ${maxIds.value.size} table(s)`];
}

/**
 * One finding for a source without a migration at the base: the statements that are safe only because these
 * migrations seem to make what they change. `first` is the first of them, `count` how many there are.
 */
function describeMissingBase(
  source: MigrationSource,
  { finding: { id, subject, evidence } }: ClassifiedFinding,
  count: number,
): ClassifiedFinding {
  const path = source.path || ".";
  return {
    migration: path,
    object: path,
    finding: {
      layer: SQL_MIGRATIONS_LAYER,
      scope: source.name,
      id: BASE_MIGRATIONS_MISSING,
      subject: path,
      class: "breaking",
      message: `the base holds no migration of this source, so old and new migrations cannot be told apart: ${count} statement(s) are safe only if production does not have what they change yet, and break the base build otherwise; the first is ${id} in ${subject}. Check the migrations that production has not run, then accept this finding once`,
      evidence,
    },
  };
}

const CHANGE_MESSAGES: Record<ChangedMigration["kind"], string> = {
  modified:
    "a migration that the base already had was edited; production already ran the old version and never runs the edit",
  rerun:
    "a repeatable migration that the base already had was edited, so the deploy runs it again; its new statements have findings of their own, but check by hand that every definition it replaces still gives old builds what they expect",
  moved:
    "a migration that the base had is in another folder of the revision, unchanged; it counts as one that production already ran, but a tool that knows migrations by their path may refuse the release or run it again; if production has not run it (a folder of changes for a later release), check by hand what its statements do",
  removed:
    "a migration that the base had is gone from the revision; production already ran it, and tools that check the applied migrations may refuse the release",
};

function describeChange(
  context: LayerContext<SqlMigrationsConfig>,
  source: MigrationSource,
  change: ChangedMigration,
): ClassifiedFinding {
  const tree = change.side === "base" ? context.base : context.revision;
  return {
    migration: change.migration,
    object: change.migration,
    finding: {
      layer: SQL_MIGRATIONS_LAYER,
      scope: source.name,
      id: change.side === "base" ? "migration-removed" : "migration-modified",
      subject: change.migration,
      class: "needs-action",
      message: CHANGE_MESSAGES[change.kind],
      evidence: [{ side: tree.side, ref: tree.ref, commit: tree.commit, path: change.path }],
    },
  };
}
