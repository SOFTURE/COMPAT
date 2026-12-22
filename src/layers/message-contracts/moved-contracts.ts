import { posix } from "node:path";
import type { RefTree } from "../../git/ref-tree.js";
import type { Side } from "../../model/finding.js";
import { ok, type Result } from "../../result.js";
import { countSharedEnd, describeUnmatchedBase, listGoneFiles, listSome } from "../moved-files.js";
import {
  getDefaultIdentity,
  getWireKey,
  type LocatedEnum,
  type LocatedType,
} from "./build-contract-index.js";
import type { ContractSource } from "./config.js";
import { createProjectFinder } from "./projects.js";
import { isCsharp, type SourceScan, scanFiles } from "./scan-contracts.js";

type Sides = Record<Side, RefTree>;

export type ScannedSource = { source: ContractSource; base: SourceScan; revision: SourceScan };

/** The contracts of the base that a source without a file there is compared with, and what the report says about it. */
type MovedContracts = { scan: SourceScan; notes: string[] };

/** One type, with all its parts, or one enum. */
type Contract = {
  fullName: string;
  simpleName: string;
  identity: string;
  path: string;
  project: string;
  /** What it puts on the wire: properties with their types, or the members of an enum. */
  members: ReadonlySet<string>;
  types: LocatedType[];
  enums: LocatedEnum[];
};

/** Of files that no source lists. */
const UNNAMED = { name: "", enumStorage: "string" } as const;

const REMEDY = "list the old globs beside the new ones, so that both refs are read";

const withoutArity = (name: string) => name.replace(/`\d+$/, "");

const getSimpleName = (fullName: string) => fullName.split(/[.+]/).at(-1) as string;

function groupBy<T>(items: Iterable<T>, getKeys: (item: T) => string[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    for (const key of new Set(getKeys(item))) {
      const group = groups.get(key);
      if (group === undefined) groups.set(key, [item]);
      else group.push(item);
    }
  }
  return groups;
}

async function listContracts({ types, enums }: SourceScan, tree: RefTree): Promise<Result<Contract[]>> {
  const projects = await tree.listFiles("**/*.csproj");
  if (!projects.ok) return projects;
  const findProject = createProjectFinder(projects.value);
  const getProject = (path: string) => findProject(path) ?? "";
  const declarations = groupBy(types, ({ type, path }) => [`${type.fullName}\0${getProject(path)}`]);
  const units = [...declarations.values()].flatMap((parts) =>
    parts.every(({ type }) => type.isPartial) ? [parts] : parts.map((part) => [part]),
  );
  return ok([
    ...units.map((parts): Contract => {
      const { type, path } = parts[0] as LocatedType;
      const properties = parts.flatMap((part) => part.type.properties);
      return {
        fullName: type.fullName,
        simpleName: getSimpleName(type.fullName),
        identity: parts.find((part) => part.type.urn !== null)?.type.urn ?? getDefaultIdentity(type),
        path,
        project: getProject(path),
        members: new Set(properties.map((item) => `${getWireKey(item)}:${item.type.replace(/\?$/, "")}`)),
        types: parts,
        enums: [],
      };
    }),
    ...enums.map(
      (located): Contract => ({
        fullName: located.contract.fullName,
        simpleName: getSimpleName(located.contract.fullName),
        identity: located.contract.fullName,
        path: located.path,
        project: getProject(located.path),
        members: new Set(located.contract.declaration.members.map(({ name }) => name)),
        types: [],
        enums: [located],
      }),
    ),
  ]);
}

/** What a contract declares, without its place in the file. */
const getContent = ({ types, enums }: Contract) =>
  JSON.stringify(
    [types.map(({ type }) => type), enums.map(({ contract }) => contract)],
    (key, value: unknown) =>
      key === "line" || key === "usings" ? undefined : typeof value === "bigint" ? `${value}n` : value,
  );

/** The copy whose folders match those of the contract best; of several, the one with the most on the wire. */
const findBestPlaced = ({ path }: Contract, copies: Contract[]) =>
  copies.toSorted(
    (a, b) => countSharedEnd(path, b.path) - countSharedEnd(path, a.path) || b.members.size - a.members.size,
  )[0] as Contract;

/** Whether two contracts of one simple name are the same one in another namespace: half of the wire is the same. */
function isLikelyMoved(old: Contract, current: Contract): boolean {
  const shared = [...old.members].filter((member) => current.members.has(member)).length;
  if (shared > 0 && countSharedEnd(old.path, current.path) > 1) return true;
  return shared * 2 >= Math.max(old.members.size, current.members.size);
}

/** The names of types that the contract is written with, those behind the aliases of its files included. */
function listUsedNames({ types }: Contract): Set<string> {
  const used = types.flatMap(({ type }) => {
    const text = [...type.baseTypes, ...type.properties.map((property) => property.type)].join(" ");
    const names = text.split(/[^\p{L}\p{N}_]+/u);
    const aliases = type.usings.filter(({ alias }) => alias !== undefined && names.includes(alias));
    return [...names, ...aliases.map(({ target }) => getSimpleName(target))];
  });
  return new Set(used);
}

const listFullNames = (scans: SourceScan[]) =>
  scans.flatMap(({ types, enums }) => [
    ...types.map(({ type }) => type.fullName),
    ...enums.map(({ contract }) => contract.fullName),
  ]);

const withPath = ({ fullName, path }: Contract) => `${fullName} (${path})`;

/** A contract of the revision without one of its full name at the base. */
type NewContract = { source: string; contract: Contract };

/** The gone contracts that are compared, and what the report says about each source. */
class Pairing {
  /** By gone contract, the source that it is compared for. */
  readonly taken = new Map<Contract, string>();
  readonly names = new Set<string>();
  readonly pairs = new Map<string, string[]>();
  readonly notes = new Map<string, string[]>();
  readonly failures = new Map<string, SourceScan["failures"]>();

  take(contract: Contract, source: string): void {
    if (this.names.has(contract.fullName)) return;
    this.taken.set(contract, source);
    this.names.add(contract.fullName);
  }

  pair({ source, contract }: NewContract, old: Contract): void {
    this.take(old, source);
    const oldName = contract.fullName === old.fullName ? "" : `${old.fullName} of `;
    append(this.pairs, source, `${contract.fullName} with ${oldName}${old.path}`);
  }

  note(source: string, text: string): void {
    append(this.notes, source, `source "${source}": ${text}`);
  }
}

function append<T>(lists: Map<string, T[]>, key: string, item: T): void {
  lists.set(key, [...(lists.get(key) ?? []), item]);
}

/** Pairs the contracts of one full name or URN; returns those without a counterpart. Copies count once. */
function pairByIdentity(news: NewContract[], gone: Contract[], pairing: Pairing): NewContract[] {
  const byName = groupBy(gone, ({ fullName, identity }) => [fullName, identity]);
  return news.filter((item) => {
    const { source, contract } = item;
    const copies = byName.get(contract.fullName) ?? byName.get(contract.identity);
    if (copies === undefined) return true;
    const best = findBestPlaced(contract, copies);
    pairing.pair(item, best);
    const others = copies.filter((copy) => getContent(copy) !== getContent(best)).map(({ path }) => path);
    if (others.length > 0)
      pairing.note(
        source,
        `the base holds different copies of ${best.fullName}; that of ${best.path} is compared, not ${listSome(others)}`,
      );
    return false;
  });
}

/** Whether a declaration of the base that cannot be read is this contract; that fails the layer without a move too. */
const isDeclarationOf = ({ name, path }: { name: string; path: string }, contract: Contract) =>
  name === withoutArity(contract.fullName) ||
  (name === withoutArity(contract.simpleName) && countSharedEnd(path, contract.path) > 0);

/** Pairs a contract with the only gone one of its simple name when it is likely the same; notes name the others. */
function pairBySimpleName(
  news: NewContract[],
  gone: Contract[],
  failures: SourceScan["failures"],
  pairing: Pairing,
): void {
  const newByName = groupBy(news, ({ contract }) => [contract.simpleName]);
  const goneByName = groupBy(gone, ({ simpleName }) => [simpleName]);
  const added = new Map<string, string[]>();
  for (const item of news) {
    const { source, contract } = item;
    const olds = goneByName.get(contract.simpleName) ?? [];
    const isOnly = new Set(olds.map(({ fullName }) => fullName)).size === 1;
    const old = isOnly && newByName.get(contract.simpleName)?.length === 1 && findBestPlaced(contract, olds);
    const failure = failures.find((item) => isDeclarationOf(item, contract));
    if (failure !== undefined) append(pairing.failures, source, failure);
    else if (old && isLikelyMoved(old, contract)) pairing.pair(item, old);
    else if (olds.length === 0) append(added, source, withPath(contract));
    else
      pairing.note(
        source,
        `${contract.fullName} is compared with no type of the base, because it may be another one than ${listSome(olds.map(withPath))}; if it is that one, ${REMEDY}`,
      );
  }
  for (const [source, contracts] of added) {
    if (pairing.pairs.has(source))
      pairing.note(
        source,
        `${listSome(contracts)} is compared with no type of the base; if one was renamed with the move, ${REMEDY}`,
      );
  }
}

/** For a source that has files at the base too: its new contracts that seem to have moved in from outside its globs. */
function noteMovedIn(news: NewContract[], gone: Contract[], pairing: Pairing): void {
  const goneByName = groupBy(gone, ({ simpleName }) => [simpleName]);
  const movedIn = new Map<string, string[]>();
  for (const { source, contract } of news) {
    const old = goneByName
      .get(contract.simpleName)
      ?.find((item) => item.fullName === contract.fullName || isLikelyMoved(item, contract));
    if (old !== undefined) append(movedIn, source, `${contract.fullName} from ${old.path}`);
  }
  for (const [source, contracts] of movedIn)
    pairing.note(
      source,
      `counted as new, but likely moved into its globs: ${listSome(contracts)}; to compare what moved, ${REMEDY}`,
    );
}

/** The gone contracts that no file of the revision outside the sources declares; read from files of the same name. */
async function dropKept(
  contracts: Contract[],
  scanned: readonly ScannedSource[],
  tree: RefTree,
): Promise<Result<Contract[]>> {
  const listed = await tree.listFiles("**");
  if (!listed.ok) return listed;
  const own = new Set(scanned.flatMap(({ revision }) => revision.files));
  const names = new Set(contracts.map(({ path }) => posix.basename(path)));
  const paths = listed.value.filter((path) => !own.has(path) && names.has(posix.basename(path)));
  const scan = await scanFiles(paths, UNNAMED, tree);
  if (!scan.ok) return scan;
  const kept = new Set(listFullNames([scan.value]));
  return ok(contracts.filter(({ fullName }) => !kept.has(fullName)));
}

/** What the base of a moved source holds: the contracts that were taken for it. */
function collectTaken(
  { source: { name, enumStorage }, base }: ScannedSource,
  { dropped, failures }: { dropped: Contract[]; failures: SourceScan["failures"] },
  pairing: Pairing,
): MovedContracts {
  const own = [...pairing.taken].filter(([, owner]) => owner === name).map(([contract]) => contract);
  const beside = dropped.filter(
    ({ fullName, project }) =>
      !pairing.names.has(fullName) && own.some((contract) => contract.project === project),
  );
  if (beside.length > 0)
    pairing.note(
      name,
      `the revision no longer declares ${listSome(beside.map(withPath))}; if one was a message, drain its queues before the deploy, and ${REMEDY}`,
    );
  const pairs = pairing.pairs.get(name);
  const heading = `source "${name}": the base holds no file of it, so its types are compared with those that are gone from the revision: `;
  const types = own.flatMap((contract) => contract.types.map((located) => ({ ...located, source: name })));
  const enums = own.flatMap((contract) =>
    contract.enums.map((located) => ({ ...located, source: name, storage: enumStorage })),
  );
  const paths = new Set([...types, ...enums].map(({ path }) => path));
  const unread = [...failures.filter(({ path }) => paths.has(path)), ...(pairing.failures.get(name) ?? [])];
  return {
    scan: { ...base, files: [...paths].sort(), types, enums, failures: unread },
    notes: [...(pairs === undefined ? [] : [heading + listSome(pairs)]), ...(pairing.notes.get(name) ?? [])],
  };
}

/**
 * By name, the sources whose folder the revision moved: their globs match nothing at the base. Each of their contracts
 * is compared with the type that is gone from the revision and has its full name or its URN; else with the only one of
 * its simple name, when enough of the wire is the same. A contract brings the gone types that it is written with. Any
 * other gone type may never have been a message, so a note names it. A source with files at the base gets notes only.
 */
export async function findMovedContracts(
  scanned: readonly ScannedSource[],
  sides: Sides,
): Promise<Result<Map<string, MovedContracts>>> {
  const found = new Map<string, MovedContracts>();
  const moved = scanned.filter(({ base, revision }) => base.files.length === 0 && revision.files.length > 0);
  const atBase = new Set(listFullNames(scanned.map(({ base }) => base)));
  const news: NewContract[] = [];
  for (const { source, revision } of scanned) {
    const contracts = await listContracts(revision, sides.revision);
    if (!contracts.ok) return contracts;
    const added = contracts.value.filter(({ fullName }) => !atBase.has(fullName));
    news.push(...added.map((contract) => ({ source: source.name, contract })));
  }
  if (news.length === 0) return ok(found);
  const goneFiles = await listGoneFiles(sides);
  if (!goneFiles.ok) return goneFiles;
  const claimed = new Set(scanned.flatMap(({ base }) => base.files));
  const paths = goneFiles.value.filter((path) => isCsharp(path) && !claimed.has(path));
  const scan = await scanFiles(paths, UNNAMED, sides.base, { withProjectUsings: true });
  if (!scan.ok) return scan;
  const listed = await listContracts(scan.value, sides.base);
  if (!listed.ok) return listed;
  const gone = listed.value.filter(({ fullName }) => !atBase.has(fullName));

  const pairing = new Pairing();
  const isMoved = ({ source }: NewContract) => moved.some((item) => item.source.name === source);
  const unpaired = pairByIdentity(news.filter(isMoved), gone, pairing);
  const atRevision = new Set(listFullNames(scanned.map(({ revision }) => revision)));
  const newNames = new Set(unpaired.map(({ contract }) => contract.simpleName));
  const projects = new Set([...pairing.taken.keys()].map(({ project }) => project));
  const rest = await dropKept(
    gone.filter(
      ({ fullName, simpleName, project }) =>
        !pairing.names.has(fullName) &&
        !atRevision.has(fullName) &&
        (newNames.has(simpleName) || projects.has(project)),
    ),
    scanned,
    sides.revision,
  );
  if (!rest.ok) return rest;
  pairBySimpleName(unpaired, rest.value, scan.value.failures, pairing);
  // The map goes on with what is added to it.
  for (const [contract, source] of pairing.taken) {
    const used = listUsedNames(contract);
    for (const other of rest.value) {
      if (other.project === contract.project && used.has(withoutArity(other.simpleName)))
        pairing.take(other, source);
    }
  }

  noteMovedIn(
    news.filter((item) => !isMoved(item)),
    gone.filter((contract) => !pairing.taken.has(contract)),
    pairing,
  );
  const failures = scan.value.failures;
  for (const item of scanned) {
    const { name, files } = item.source;
    if (!moved.includes(item)) {
      found.set(name, { scan: item.base, notes: pairing.notes.get(name) ?? [] });
      continue;
    }
    const dropped = rest.value.filter(({ simpleName }) => !newNames.has(simpleName));
    const contracts = collectTaken(item, { dropped, failures }, pairing);
    if (contracts.notes.length === 0 && unpaired.some(({ source }) => source === name)) {
      const unmatched = await describeUnmatchedBase(sides, { label: `source "${name}"`, globs: files });
      if (!unmatched.ok) return unmatched;
      contracts.notes = unmatched.value;
    }
    found.set(name, contracts);
  }
  return ok(found);
}
