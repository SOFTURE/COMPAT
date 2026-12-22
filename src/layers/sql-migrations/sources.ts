import type { RefTree } from "../../git/ref-tree.js";
import type { Side } from "../../model/finding.js";
import { err, ok, type Result } from "../../result.js";
import { splitStatements } from "../../sql/statements.js";
import { getCreatedTables, type Migration } from "./classify.js";
import type { MigrationSource } from "./config.js";
import { blankDownSections } from "./down-sections.js";
import { parseEfScript } from "./ef-script.js";

export type ChangedMigration = {
  /**
   * `rerun`: an edited repeatable migration, which the deploy runs again. `moved`: the same file in another folder of
   * the source.
   */
  kind: "modified" | "rerun" | "removed" | "moved";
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
  /** Folder sources only: the folder that held the source's migrations at the base, when the revision moved it. */
  movedFrom?: string;
  /** Folder sources only: migrations of the base in folders that were not the source's, whose files moved into it. */
  fromOutside?: OutsideMigration[];
};

/**
 * A migration that stood outside the source at the base: merged from a folder whose migrations ran, or kept there until
 * its release. Git does not show which, so production may or may not have run it.
 */
export type OutsideMigration = {
  /** As the base has it. */
  migration: Migration;
  /** The folder that it was in. */
  folder: string;
  /** The id of the new migration with the same text, or `null` when the revision has none. */
  movedTo: string | null;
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

/** Paths of the base that the revision does not have. */
async function listGone({ base, revision }: ReadSourceOptions): Promise<Result<string[]>> {
  const [atBase, atRevision] = await Promise.all([base.listFiles("**"), revision.listFiles("**")]);
  if (!atBase.ok) return atBase;
  if (!atRevision.ok) return atRevision;
  const kept = new Set(atRevision.value);
  return ok(atBase.value.filter((path) => !kept.has(path)));
}

/**
 * What names a migration wherever its folder is: the file name of Flyway and Evolve, otherwise the end of the id from
 * the last part with a digit (`20240101_init/migration.sql`), because `migration.sql` alone names nothing.
 */
function getMigrationName(id: string): string {
  const fileName = getFileName(id);
  if (VERSIONED_FILE.test(fileName) || REPEATABLE_FILE.test(fileName)) return fileName;
  const parts = id.split("/");
  const start = parts.findLastIndex((part) => /\d/.test(part));
  return start === -1 ? id : parts.slice(start).join("/");
}

/** Whether a file of the base and one of the revision are both readable and hold the same text. */
async function hasSameText(
  { base, revision }: ReadSourceOptions,
  basePath: string,
  revisionPath: string,
): Promise<Result<boolean>> {
  const [before, after] = await Promise.all([readText(base, basePath), readText(revision, revisionPath)]);
  if (!before.ok) return before;
  if (!after.ok) return after;
  return ok(before.value !== null && before.value === after.value);
}

type FindMovedPrefixOptions = {
  prefix: string;
  /** Migrations of the revision whose place at the base is wanted. */
  ids: string[];
  /** Paths that the revision no longer has; a folder that it still has was copied, not moved. */
  gone: string[];
  /** Prefixes that were read already. */
  known: string[];
};

/**
 * The prefix of a base folder that the revision moved to `prefix` or into a folder in it, or `null`: it held a
 * migration of the same id, or at least the same name, with the same content. Of several, the one with most of them.
 */
async function findMovedPrefix(
  { prefix, ids, gone, known }: FindMovedPrefixOptions,
  options: ReadSourceOptions,
): Promise<Result<string | null>> {
  const pairsByPrefix = new Map<string, { id: string; path: string }[]>();
  // Whole ids first: of two folders with as many migrations, the one that keeps the folders inside it counts.
  for (const getName of [(id: string) => id, getMigrationName]) {
    for (const id of ids) {
      const name = getName(id);
      for (const path of gone) {
        if (path !== name && !path.endsWith(`/${name}`)) continue;
        const candidate = path.slice(0, path.length - name.length);
        if (known.includes(candidate)) continue;
        pairsByPrefix.set(candidate, [...(pairsByPrefix.get(candidate) ?? []), { id, path }]);
      }
    }
  }
  const candidates = [...pairsByPrefix].sort(([, a], [, b]) => b.length - a.length);
  let best: { candidate: string; count: number } | null = null;
  for (const [candidate, pairs] of candidates) {
    let count = 0;
    for (const { id, path } of pairs) {
      const isSame = await hasSameText(options, path, `${prefix}${id}`);
      if (!isSame.ok) return isSame;
      if (isSame.value) count += 1;
      // Any will do for the only folder.
      if (isSame.value && candidates.length === 1) break;
    }
    if (count > (best?.count ?? 0)) best = { candidate, count };
  }
  return ok(best?.candidate ?? null);
}

/** A migration file of the base; `id` is its path relative to the folder it was found in. */
type BaseFile = {
  id: string;
  path: string;
  /** Set for a file of a folder that was not the source's at the base: that folder. */
  outside?: string;
};

/** By id at the revision, the file of `removed` with the same name and content, each used once. */
async function pairMovedFiles(
  removed: BaseFile[],
  { prefix, ids }: { prefix: string; ids: string[] },
  options: ReadSourceOptions,
): Promise<Result<Map<string, BaseFile>>> {
  const byName = new Map<string, BaseFile[]>();
  for (const file of removed) {
    const name = getMigrationName(file.id);
    byName.set(name, [...(byName.get(name) ?? []), file]);
  }
  const pairs = new Map<string, BaseFile>();
  for (const id of ids) {
    const candidates = byName.get(getMigrationName(id)) ?? [];
    for (const [index, file] of candidates.entries()) {
      const isSame = await hasSameText(options, file.path, `${prefix}${id}`);
      if (!isSame.ok) return isSame;
      if (!isSame.value) continue;
      pairs.set(id, file);
      candidates.splice(index, 1);
      break;
    }
  }
  return ok(pairs);
}

type FindBaseFilesOptions = {
  source: FolderSource;
  prefix: string;
  revisionIds: string[];
  /** The base's files at the path of the source. */
  atPath: string[];
};

/**
 * The migration files of the base: those of the source, and those in folders outside it that files moved in from. The
 * source's own are at its path, or, when the base has none there, in the folder that the revision moved most of them
 * from (`movedFrom`). `pairs` holds, by id at the revision, the base file of every migration that got another id and
 * kept its name and content.
 */
async function findBaseFiles(
  { source, prefix, revisionIds, atPath }: FindBaseFilesOptions,
  options: ReadSourceOptions,
): Promise<Result<{ files: BaseFile[]; pairs: Map<string, BaseFile>; movedFrom: string | null }>> {
  const files: BaseFile[] = atPath.map((path) => ({ id: path.slice(prefix.length), path }));
  const known = [prefix];
  let movedFrom: string | null = null;
  const revisionIdSet = new Set(revisionIds);
  let pairs = new Map<string, BaseFile>();
  let gone: string[] | undefined;
  for (;;) {
    const baseIds = new Set(files.map(({ id }) => id));
    const added = revisionIds.filter((id) => !baseIds.has(id));
    // The source's own folder first: another one may hold a file of the same name and content.
    const removed = files.filter(({ id }) => !revisionIdSet.has(id));
    const paired = await pairMovedFiles(removed, { prefix, ids: added }, options);
    if (!paired.ok) return paired;
    pairs = paired.value;
    const ids = added.filter((id) => !paired.value.has(id));
    if (ids.length === 0) break;
    if (gone === undefined) {
      const listed = await listGone(options);
      if (!listed.ok) return listed;
      gone = listed.value;
    }
    const moved = await findMovedPrefix({ prefix, ids, gone, known }, options);
    if (!moved.ok) return moved;
    const folder = moved.value;
    if (folder === null) break;
    known.push(folder);
    const listed = await listIncluded(source, folder, options.base);
    if (!listed.ok) return listed;
    const paths = new Set(files.map(({ path }) => path));
    const isOutside = files.length > 0;
    // `include` may leave out the folder that a file was kept in (`migrations/**` and `contract/V3__drop.sql`).
    const names = new Set(isOutside ? ids.flatMap((id) => [folder + id, folder + getMigrationName(id)]) : []);
    const listedOrMoved = new Set([...listed.value, ...gone.filter((path) => names.has(path))]);
    const found = [...listedOrMoved].filter((path) => !paths.has(path));
    const name = folder.replace(/\/$/, "") || ".";
    if (!isOutside && found.length > 0) movedFrom = name;
    files.push(
      ...found.map((path) => ({
        id: path.slice(folder.length),
        path,
        ...(isOutside ? { outside: name } : {}),
      })),
    );
  }
  return ok({ files, pairs, movedFrom });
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
  const found = await findBaseFiles({ source, prefix, revisionIds, atPath: atPath.value }, options);
  if (!found.ok) return found;
  const { files, pairs, movedFrom } = found.value;
  files.sort((a, b) => compareRunOrder(a.id, b.id));
  const ownFiles = files.filter(({ outside }) => outside === undefined);
  const ownIds = new Set(ownFiles.map(({ id }) => id));

  const toMigration = (id: string, path: string, text: string): Migration => ({
    id,
    path,
    statements: splitStatements(blankDownSections(text), source.dialect),
  });
  const revisionIdSet = new Set(revisionIds);
  const movedFiles = new Set(pairs.values());
  const kept = await revision.listFiles("**");
  if (!kept.ok) return kept;
  const keptPaths = new Set(kept.value);
  const idByFile = new Map([...pairs].map(([id, file]) => [file, id]));
  const fromOutside: OutsideMigration[] = [];
  const compared = new Set<string>();
  const baseMigrations: Migration[] = [];
  const changed: ChangedMigration[] = [];
  /** By id, the edited repeatable migrations as they are at the revision. */
  const reruns = new Map<string, Migration>();
  for (const file of files) {
    const { id, path: basePath } = file;
    const path = `${prefix}${id}`;
    const baseText = await readText(base, basePath);
    if (!baseText.ok) return baseText;
    const text = baseText.value ?? "";
    const previous = toMigration(id, basePath, text);
    if (file.outside !== undefined) {
      const newId = idByFile.get(file) ?? id;
      const isNew = revisionIdSet.has(newId) && !ownIds.has(newId);
      const isSame = isNew ? await hasSameText(options, basePath, `${prefix}${newId}`) : ok(false);
      if (!isSame.ok) return isSame;
      fromOutside.push({
        migration: previous,
        folder: file.outside,
        movedTo: isSame.value ? newId : null,
      });
      continue;
    }
    baseMigrations.push(previous);
    // Of two folders with the same migration, the one of the source came first.
    if (!revisionIdSet.has(id) || compared.has(id)) {
      // A folder that the revision moved may keep other scripts.
      if (keptPaths.has(basePath)) continue;
      const kind = movedFiles.has(file) ? "moved" : "removed";
      changed.push({ kind, migration: id, path: basePath, side: "base" });
      continue;
    }
    compared.add(id);
    const revisionText = await readText(revision, path);
    if (!revisionText.ok) return revisionText;
    if (revisionText.value === text) continue;
    const isRerun = isRepeatable(id);
    changed.push({ kind: isRerun ? "rerun" : "modified", migration: id, path, side: "revision" });
    if (isRerun) reruns.set(id, { ...toMigration(id, path, revisionText.value ?? ""), previous });
  }
  const newMigrations: Migration[] = [];
  for (const id of revisionIds) {
    const rerun = reruns.get(id);
    if (rerun !== undefined) newMigrations.push(rerun);
    const pair = pairs.get(id);
    if (ownIds.has(id) || (pair !== undefined && pair.outside === undefined)) continue;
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
    ...(movedFrom === null ? {} : { movedFrom }),
    ...(fromOutside.length === 0 ? {} : { fromOutside }),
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
  const { unguarded } = baseScript.value;
  const baseMigrations = baseScript.value.migrations.map(toMigration);
  if (unguarded.length > 0)
    baseMigrations.push(toMigration({ id: UNGUARDED_MIGRATION, statements: unguarded }));
  return ok({
    newMigrations,
    changed: baseScript.value.migrations
      .filter((migration) => !revisionIds.has(migration.id))
      .map((migration) => ({ kind: "removed", migration: migration.id, path: source.path, side: "base" })),
    baseTables: getCreatedTables(baseMigrations, source.dialect),
    baseMigrations,
  });
}
