import type { RefTree } from "../../git/ref-tree.js";
import type { Side } from "../../model/finding.js";
import { err, ok, type Result } from "../../result.js";
import { splitStatements } from "../../sql/statements.js";
import { getCreatedTables, type Migration } from "./classify.js";
import type { MigrationSource } from "./config.js";
import { blankDownSections } from "./down-sections.js";
import { parseEfScript } from "./ef-script.js";

export type ChangedMigration = {
  /** `rerun`: an edited repeatable migration, which the deploy runs again. */
  kind: "modified" | "rerun" | "removed";
  migration: string;
  path: string;
  /** The side where the migration still exists, for evidence. */
  side: Side;
};

type SourceChanges = {
  /** Migrations of the revision that the base does not have, and edited repeatable ones, in the order they run. */
  newMigrations: Migration[];
  /** Migrations the base already had that the revision edited or removed. */
  changed: ChangedMigration[];
  /** Keys of the tables the base's migrations create. */
  baseTables: Set<string>;
  /** Every migration the base has, statements outside EF guards included: what production already ran. */
  baseMigrations: Migration[];
  /** Folder sources only: the folder that held the source's migrations at the base, when the revision moved them. */
  movedFrom?: string;
};

type ReadSourceOptions = { source: MigrationSource; base: RefTree; revision: RefTree };

/** A versioned migration of Flyway or Evolve: `V2__a.sql`, `V2.1__b.sql`, `V2_1__b.sql`. */
const VERSIONED_FILE = /^V(\d+(?:[._]\d+)*)__/;
/** Flyway and Evolve run a repeatable migration (`R__views.sql`) after every versioned one. */
const REPEATABLE_FILE = /^R__/;

type RunPosition = { rank: number; version: bigint[] };

function getFileName(id: string): string {
  return id.slice(id.lastIndexOf("/") + 1);
}

function isRepeatable(id: string): boolean {
  return REPEATABLE_FILE.test(getFileName(id));
}

function getRunPosition(id: string): RunPosition {
  const version = VERSIONED_FILE.exec(getFileName(id))?.[1];
  if (version !== undefined) return { rank: 1, version: version.split(/[._]/).map(BigInt) };
  return { rank: isRepeatable(id) ? 2 : 0, version: [] };
}

/** Compares versions part by part; a missing part counts as 0, so `2` comes before `2.1`. */
function compareVersions(a: bigint[], b: bigint[]): number {
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const [left, right] = [a[index] ?? 0n, b[index] ?? 0n];
    if (left !== right) return left < right ? -1 : 1;
  }
  return 0;
}

/**
 * Orders migration files the way tools run them: by the version of a Flyway or Evolve name, whatever folder it is in,
 * otherwise by path with numbers compared as numbers (`9_a` before `10_b`).
 */
export function compareRunOrder(a: string, b: string): number {
  const [left, right] = [getRunPosition(a), getRunPosition(b)];
  return left.rank - right.rank || compareVersions(left.version, right.version) || comparePaths(a, b);
}

function comparePaths(a: string, b: string): number {
  const aParts = a.split(/(\d+)/);
  const bParts = b.split(/(\d+)/);
  for (let index = 0; index < Math.min(aParts.length, bParts.length); index += 1) {
    const [left, right] = [aParts[index] as string, bParts[index] as string];
    // Odd positions hold the digits; a timestamp may be longer than a safe integer.
    const difference = index % 2 === 1 ? BigInt(left) - BigInt(right) : 0n;
    if (difference !== 0n) return difference < 0n ? -1 : 1;
    if (left !== right && index % 2 === 0) return left < right ? -1 : 1;
  }
  return a.length - b.length;
}

/** Migration id given to statements of an EF script that sit outside every migration guard. */
const UNGUARDED_MIGRATION = "(outside migration guards)";

function normalizeSql(sql: string): string {
  return sql.replace(/\s+/g, " ");
}

type FolderSource = Extract<MigrationSource, { kind: "folder" }>;
type EfScriptSource = Extract<MigrationSource, { kind: "ef-script" }>;

export function readSourceChanges(options: ReadSourceOptions): Promise<Result<SourceChanges>> {
  const { source } = options;
  return source.kind === "folder" ? readFolder(source, options) : readEfScript(source, options);
}

async function readText(tree: RefTree, path: string): Promise<Result<string | null>> {
  const content = await tree.readFile(path);
  if (!content.ok) return err(`cannot read ${path} at ${tree.side} ${tree.ref}: ${content.error}`);
  return content;
}

/** The files under `prefix` that the source includes. */
function listIncluded(source: FolderSource, prefix: string, tree: RefTree): Promise<Result<string[]>> {
  return tree.listFiles(source.include.map((glob) => `${prefix}${glob}`));
}

/**
 * The prefix of the folder that the revision moved to `prefix`, or `null`: a base folder whose files the revision
 * no longer has there (else it is a copy), with a migration of the same id and content.
 */
async function findMovedPrefix(
  prefix: string,
  ids: string[],
  { base, revision }: ReadSourceOptions,
): Promise<Result<string | null>> {
  const [atBase, atRevision] = await Promise.all([base.listFiles("**"), revision.listFiles("**")]);
  if (!atBase.ok) return atBase;
  if (!atRevision.ok) return atRevision;
  const kept = new Set(atRevision.value);
  const gone = atBase.value.filter((path) => !kept.has(path));
  const idsByPrefix = new Map<string, string[]>();
  for (const id of ids) {
    for (const path of gone) {
      if (path !== id && !path.endsWith(`/${id}`)) continue;
      const candidate = path.slice(0, path.length - id.length);
      idsByPrefix.set(candidate, [...(idsByPrefix.get(candidate) ?? []), id]);
    }
  }
  const candidates = [...idsByPrefix].sort(([, a], [, b]) => b.length - a.length);
  for (const [candidate, shared] of candidates) {
    for (const id of shared) {
      const [before, after] = await Promise.all([
        readText(base, `${candidate}${id}`),
        readText(revision, `${prefix}${id}`),
      ]);
      if (!before.ok) return before;
      if (!after.ok) return after;
      if (before.value === after.value) return ok(candidate);
    }
  }
  return ok(null);
}

async function readFolder(source: FolderSource, options: ReadSourceOptions): Promise<Result<SourceChanges>> {
  const { base, revision } = options;
  const prefix = source.path === "" ? "" : `${source.path}/`;
  const [atPath, revisionFiles] = await Promise.all([
    listIncluded(source, prefix, base),
    listIncluded(source, prefix, revision),
  ]);
  if (!atPath.ok) return atPath;
  if (!revisionFiles.ok) return revisionFiles;
  if (revisionFiles.value.length === 0) {
    const globs = source.include.map((glob) => `${prefix}${glob}`);
    return err(`no migration file matches ${globs.join(", ")} at revision ${revision.ref}`);
  }
  const revisionIds = revisionFiles.value.map((path) => path.slice(prefix.length)).sort(compareRunOrder);
  const moved = atPath.value.length > 0 ? ok(null) : await findMovedPrefix(prefix, revisionIds, options);
  if (!moved.ok) return moved;
  const basePrefix = moved.value ?? prefix;
  const baseFiles = moved.value === null ? atPath : await listIncluded(source, basePrefix, base);
  if (!baseFiles.ok) return baseFiles;
  const baseIds = baseFiles.value.map((path) => path.slice(basePrefix.length)).sort(compareRunOrder);

  const toMigration = (id: string, path: string, text: string): Migration => ({
    id,
    path,
    statements: splitStatements(blankDownSections(text), source.dialect),
  });
  const revisionIdSet = new Set(revisionIds);
  const baseMigrations: Migration[] = [];
  const changed: ChangedMigration[] = [];
  /** By id, the edited repeatable migrations as they are at the revision. */
  const reruns = new Map<string, Migration>();
  for (const id of baseIds) {
    const basePath = `${basePrefix}${id}`;
    const path = `${prefix}${id}`;
    const baseText = await readText(base, basePath);
    if (!baseText.ok) return baseText;
    const text = baseText.value ?? "";
    const previous = toMigration(id, basePath, text);
    baseMigrations.push(previous);
    if (!revisionIdSet.has(id)) {
      changed.push({ kind: "removed", migration: id, path: basePath, side: "base" });
      continue;
    }
    const revisionText = await readText(revision, path);
    if (!revisionText.ok) return revisionText;
    if (revisionText.value === text) continue;
    const isRerun = isRepeatable(id);
    changed.push({ kind: isRerun ? "rerun" : "modified", migration: id, path, side: "revision" });
    if (isRerun) reruns.set(id, { ...toMigration(id, path, revisionText.value ?? ""), previous });
  }
  const baseIdSet = new Set(baseIds);
  const newMigrations: Migration[] = [];
  for (const id of revisionIds) {
    const rerun = reruns.get(id);
    if (rerun !== undefined) newMigrations.push(rerun);
    if (baseIdSet.has(id)) continue;
    const path = `${prefix}${id}`;
    const text = await readText(revision, path);
    if (!text.ok) return text;
    newMigrations.push(toMigration(id, path, text.value ?? ""));
  }
  return ok({
    newMigrations,
    changed,
    baseTables: getCreatedTables(baseMigrations, source.dialect),
    baseMigrations,
    ...(moved.value === null ? {} : { movedFrom: basePrefix.replace(/\/$/, "") || "." }),
  });
}

async function readEfScript(
  source: EfScriptSource,
  { base, revision }: ReadSourceOptions,
): Promise<Result<SourceChanges>> {
  const revisionText = await readText(revision, source.path);
  if (!revisionText.ok) return revisionText;
  if (revisionText.value === null)
    return err(`EF script ${source.path} does not exist at revision ${revision.ref}`);
  const baseText = await readText(base, source.path);
  if (!baseText.ok) return baseText;
  const revisionScript = parseEfScript(revisionText.value, source.dialect, source.historyTable);
  if (!revisionScript.ok) return err(`${source.path} at revision ${revision.ref}: ${revisionScript.error}`);
  const baseScript =
    baseText.value === null
      ? ok({ migrations: [], unguarded: [] })
      : parseEfScript(baseText.value, source.dialect, source.historyTable);
  if (!baseScript.ok) return err(`${source.path} at base ${base.ref}: ${baseScript.error}`);

  const toMigration = ({
    id,
    statements,
  }: {
    id: string;
    statements: Migration["statements"];
  }): Migration => ({
    id,
    path: source.path,
    statements,
  });
  const baseIds = new Set(baseScript.value.migrations.map((migration) => migration.id));
  const revisionIds = new Set(revisionScript.value.migrations.map((migration) => migration.id));
  const newMigrations = revisionScript.value.migrations
    .filter((migration) => !baseIds.has(migration.id))
    .map(toMigration);
  // Hand-written SQL outside the guards runs on every deploy; only what the revision added is new.
  const baseUnguarded = new Set(baseScript.value.unguarded.map((statement) => normalizeSql(statement.sql)));
  const newUnguarded = revisionScript.value.unguarded.filter(
    (statement) => !baseUnguarded.has(normalizeSql(statement.sql)),
  );
  if (newUnguarded.length > 0)
    newMigrations.push(toMigration({ id: UNGUARDED_MIGRATION, statements: newUnguarded }));
  const baseMigrations = baseScript.value.migrations.map(toMigration);
  return ok({
    newMigrations,
    changed: baseScript.value.migrations
      .filter((migration) => !revisionIds.has(migration.id))
      .map((migration) => ({ kind: "removed", migration: migration.id, path: source.path, side: "base" })),
    baseTables: getCreatedTables(baseMigrations, source.dialect),
    baseMigrations:
      baseScript.value.unguarded.length === 0
        ? baseMigrations
        : [
            ...baseMigrations,
            toMigration({ id: UNGUARDED_MIGRATION, statements: baseScript.value.unguarded }),
          ],
  });
}
