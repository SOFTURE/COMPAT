import type { OasdiffChange } from "./oasdiff.js";
import { type AddedType, type Both, createTypePairs, restoreNames } from "./pair-types.js";
import { createSchemaReader } from "./read-schemas.js";
import { findTarget, getRefName, isRecord, type Schema, type SchemaDocument } from "./schema-document.js";

/** Both specs as documents in which oasdiff compares every type a value can have, and how to read its answer. */
export type AlignedSpecs = {
  documents: Both<SchemaDocument>;
  /** Puts the names of the specs back into a text about the documents. */
  restoreNames(text: string): string;
  /**
   * What a text about a type that is new in a union says: `new-key` when a type the base already had is announced by
   * another key, `new-type` for an ordinary extension, `undefined` when oasdiff's own rating counts.
   */
  classifyAdded(text: string): AddedType | undefined;
  /** Whether every schema of the request or the response of an operation was read, so that nothing is left to doubt. */
  isRead(operation: string, path: string, direction: string): boolean;
  /** Base types that only one spec names as such, so their derived types are not compared. */
  unmatched: string[];
  /** New values of an enum that is the whole body of a response; oasdiff has a check only for properties. */
  addedBodyValues: OasdiffChange[];
};

const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace", "query"];
/** The parts of `components` that the operations refer to; the documents hold them in place. */
const INLINED = new Set([
  "schemas",
  "parameters",
  "requestBodies",
  "responses",
  "headers",
  "callbacks",
  "links",
  "pathItems",
]);
/** The types that a change names first: added `a, b` to the ... */
const ADDED_TYPES = /^added `([^`]*)`/;

/** The same path whatever its parameters are called. */
const toTemplate = (path: string) => path.replace(/\{[^{}/]*\}/g, "{}");
const withoutParameters = (mediaType: string) => mediaType.split(";")[0]?.trim().toLowerCase() ?? "";

/** The entries of two maps by key; what no key pairs is paired by `getLabel`. */
function pairEntries(
  base: Schema,
  revision: Schema,
  getLabel: (key: string) => string = (key) => key,
): [baseKey: string | undefined, revisionKey: string | undefined][] {
  const left = new Set(Object.keys(revision));
  const pairs = Object.keys(base).map((key): [string, string | undefined] => {
    const other = left.has(key)
      ? key
      : [...left].find((item) => !Object.hasOwn(base, item) && getLabel(item) === getLabel(key));
    if (other !== undefined) left.delete(other);
    return [key, other];
  });
  return [...pairs, ...[...left].map((key): [undefined, string] => [undefined, key])];
}

const toRecord = (value: unknown): Schema => (isRecord(value) ? value : {});

/** Rewrites both specs so that oasdiff compares, place by place, what a client sends and gets. */
export function alignSpecs(base: SchemaDocument, revision: SchemaDocument): AlignedSpecs {
  const documents: Both<SchemaDocument> = [base, revision];
  const types = createTypePairs([createSchemaReader(base), createSchemaReader(revision)]);
  /** The schemas of the request or the response of an operation, by its label. */
  const roots = new Map<string, unknown[]>();
  const notRead = new Set<string>();
  const addedBodyValues: OasdiffChange[] = [];

  /** An object that stands in place or behind a reference to `components`; `undefined` when it cannot be read. */
  const resolve = (side: 0 | 1, value: unknown): Schema | undefined => {
    let target = value;
    for (let depth = 0; isRecord(target) && typeof target.$ref === "string"; depth += 1) {
      target = depth < 10 ? findTarget(documents[side], target.$ref) : undefined;
    }
    return isRecord(target) ? target : undefined;
  };

  type Pair = Both<Schema | undefined>;
  type Rewrite = (pair: Pair, label: string) => Both<unknown>;

  /** Rewrites what both specs have at one place; what cannot be resolved stays as the spec writes it. */
  const rewriteResolved = (pair: Both<unknown>, label: string, rewrite: Rewrite): Both<unknown> => {
    const resolved = pair.map((value, side) => resolve(side as 0 | 1, value)) as Pair;
    if (pair.some((value, side) => value !== undefined && resolved[side] === undefined)) {
      notRead.add(label);
      return pair;
    }
    return rewrite(resolved, label);
  };

  const rewriteMap = (
    pair: Pair,
    label: string,
    rewrite: Rewrite,
    getLabel?: (key: string) => string,
  ): Both<Schema | undefined> => {
    const results: Both<[string, unknown][]> = [[], []];
    for (const [baseKey, revisionKey] of pairEntries(toRecord(pair[0]), toRecord(pair[1]), getLabel)) {
      const values: Both<unknown> = [
        baseKey === undefined ? undefined : pair[0]?.[baseKey],
        revisionKey === undefined ? undefined : pair[1]?.[revisionKey],
      ];
      const rewritten = rewriteResolved(values, label, rewrite);
      if (baseKey !== undefined) results[0].push([baseKey, rewritten[0]]);
      if (revisionKey !== undefined) results[1].push([revisionKey, rewritten[1]]);
    }
    return pair.map((value, side) => value && Object.fromEntries(results[side as 0 | 1])) as Pair;
  };

  /** An object of the spec with the given members replaced; a member that a side does not have is not added. */
  const replaceMembers = (pair: Pair, members: Record<string, Both<unknown>>): Both<unknown> =>
    pair.map((value, side) => {
      if (value === undefined) return undefined;
      const replaced = Object.entries(members).filter(([name]) => value[name] !== undefined);
      return { ...value, ...Object.fromEntries(replaced.map(([name, both]) => [name, both[side as 0 | 1]])) };
    }) as Both<unknown>;

  const rewriteSchemaOwner: Rewrite = (pair, label) => {
    const members: Record<string, Both<unknown>> = {};
    for (const name of ["schema", "itemSchema"]) {
      if (pair.every((value) => value?.[name] === undefined)) continue;
      const schemas = types.pair(pair[0]?.[name], pair[1]?.[name]);
      roots.set(label, [...(roots.get(label) ?? []), ...schemas]);
      members[name] = schemas;
    }
    members.content = rewriteContent([pair[0]?.content, pair[1]?.content], label);
    return replaceMembers(pair, members);
  };
  const rewriteContent = (pair: Both<unknown>, label: string) =>
    rewriteMap(
      pair.map((value) => (isRecord(value) ? value : undefined)) as Pair,
      label,
      rewriteSchemaOwner,
      withoutParameters,
    );
  const rewriteResponse: Rewrite = (pair, label) => {
    const headers = pair.map((value) => (isRecord(value?.headers) ? value.headers : undefined)) as Pair;
    return replaceMembers(pair, {
      content: rewriteContent([pair[0]?.content, pair[1]?.content], label),
      headers: rewriteMap(headers, label, rewriteSchemaOwner),
      links: [undefined, undefined],
    });
  };

  /** The parameters of an operation with those of its path, by place and name. */
  const listParameters = (side: 0 | 1, item: Schema | undefined, operation: Schema | undefined): Schema => {
    const lists = [item?.parameters, operation?.parameters].flatMap((list) =>
      Array.isArray(list) ? list : [],
    );
    return Object.fromEntries(
      lists.map((parameter, index) => {
        const resolved = resolve(side, parameter);
        return [resolved === undefined ? `? ${index}` : `${resolved.in} ${resolved.name}`, parameter];
      }),
    );
  };

  /** The values a body lists when it is an enum; `null` among them says that it is nullable, which oasdiff compares. */
  const listBodyValues = (side: 0 | 1, body: unknown): unknown[] => {
    const type = types.components[side][getRefName(isRecord(body) ? body.schema : undefined) ?? ""];
    return isRecord(type) && Array.isArray(type.enum) ? type.enum.filter((value) => value !== null) : [];
  };

  const findAddedBodyValues = ([base, revision]: Pair, operation: string, path: string): OasdiffChange[] =>
    Object.keys(base ?? {}).flatMap((status) => {
      const [from, to] = [base, revision].map((responses) => {
        const response = responses?.[status];
        return isRecord(response) ? toRecord(response.content) : {};
      }) as Both<Schema>;
      return pairEntries(from, to, withoutParameters).flatMap(([baseKey, revisionKey]) => {
        const known = listBodyValues(0, from[baseKey ?? ""]);
        const added = listBodyValues(1, to[revisionKey ?? ""]).filter((value) => !known.includes(value));
        if (known.length === 0) return [];
        return added.map((value) => ({
          id: "response-body-enum-value-added",
          text: `added the new \`${value}\` enum value to the response body for the response status \`${status}\``,
          level: 3,
          operation,
          path,
        }));
      });
    });

  const rewriteOperation = (items: Pair, pair: Pair, label: string): Both<unknown> => {
    const parameters = pair.map((operation, side) =>
      operation === undefined ? undefined : listParameters(side as 0 | 1, items[side as 0 | 1], operation),
    ) as Pair;
    const rewritten = rewriteMap(parameters, `${label} request`, rewriteSchemaOwner);
    const responses = pair.map((value) => (isRecord(value?.responses) ? value.responses : undefined)) as Pair;
    const members = {
      requestBody: rewriteResolved(
        [pair[0]?.requestBody, pair[1]?.requestBody],
        `${label} request`,
        rewriteSchemaOwner,
      ),
      responses: rewriteMap(responses, `${label} response`, rewriteResponse),
      // oasdiff does not compare them.
      callbacks: [undefined, undefined] as Both<unknown>,
    };
    return (replaceMembers(pair, members) as Pair).map((operation, side) => {
      const list = Object.values(rewritten[side as 0 | 1] ?? {});
      return operation && (list.length > 0 ? { ...operation, parameters: list } : operation);
    }) as Both<unknown>;
  };

  const rewritePaths = (pair: Both<unknown>, prefix: string): Both<unknown> => {
    const maps = pair.map((value) => (isRecord(value) ? value : undefined)) as Pair;
    const results: Both<Schema> = [{ ...maps[0] }, { ...maps[1] }];
    for (const keys of pairEntries(toRecord(maps[0]), toRecord(maps[1]), toTemplate)) {
      const items = keys.map((key, side) =>
        key === undefined ? undefined : resolve(side as 0 | 1, maps[side as 0 | 1]?.[key]),
      ) as Pair;
      const isSkipped = keys.some((key, side) => key !== undefined && items[side as 0 | 1] === undefined);
      const label = `${prefix}${toTemplate(keys[0] ?? keys[1] ?? "")}`;
      if (isSkipped) {
        for (const method of METHODS)
          for (const direction of ["request", "response"]) notRead.add(`${method} ${label} ${direction}`);
        continue;
      }
      const members: Record<string, Both<unknown>> = {};
      for (const method of METHODS) {
        const operations = items.map((item) => (isRecord(item?.[method]) ? item[method] : undefined)) as Pair;
        if (operations[0] === undefined && operations[1] === undefined) continue;
        members[method] = rewriteOperation(items, operations, `${method} ${label}`);
        const responses = (members[method] as Pair).map((item) => toRecord(item?.responses)) as Both<Schema>;
        const path = `${prefix}${keys[0] ?? ""}`;
        addedBodyValues.push(...findAddedBodyValues(responses, method.toUpperCase(), path));
      }
      const rewritten = replaceMembers(items, { ...members, parameters: [undefined, undefined] });
      for (const side of [0, 1] as const) {
        const key = keys[side];
        if (key !== undefined) results[side][key] = rewritten[side];
      }
    }
    return maps.map((value, side) => value && results[side as 0 | 1]) as Both<unknown>;
  };

  const paths = rewritePaths([base.paths, revision.paths], "");
  const webhooks = rewritePaths([base.webhooks, revision.webhooks], "webhook:");
  const rewritten = documents.map((document, index) => {
    const side = index as 0 | 1;
    const others = Object.entries(document.components).filter(([name]) => !INLINED.has(name));
    const aligned = {
      ...document,
      ...(paths[side] === undefined ? {} : { paths: paths[side] }),
      ...(webhooks[side] === undefined ? {} : { webhooks: webhooks[side] }),
    };
    const isWrittenUsed = /"#\/components\/(?!schemas\/compat__)/.test(
      JSON.stringify([paths[side], webhooks[side], types.components[side]]),
    );
    // What stands as the spec writes it still refers to the components of the spec.
    const kept = isWrittenUsed ? document.components : Object.fromEntries(others);
    const schemas = { ...(isWrittenUsed ? document.components.schemas : {}), ...types.components[side] };
    return { ...aligned, components: { ...kept, schemas } };
  }) as Both<SchemaDocument>;

  const unread = types.findUnread();
  return {
    documents: rewritten,
    unmatched: [...types.unmatched],
    addedBodyValues,
    restoreNames: (text) => restoreNames(text, types.names),
    classifyAdded(text) {
      const names = ADDED_TYPES.exec(text)?.[1]?.split(", ") ?? [];
      const kinds = names.map((name) => types.added.get(getRefName({ $ref: name }) ?? ""));
      if (kinds.includes("new-key")) return "new-key";
      return kinds.length > 0 && kinds.every((kind) => kind === "new-type") ? "new-type" : undefined;
    },
    isRead(operation, path, direction) {
      const label = `${operation.toLowerCase()} ${toTemplate(path)} ${direction}`;
      return (
        !notRead.has(label) &&
        !(roots.get(label) ?? []).some((schema) => unread.has(getRefName(schema) ?? ""))
      );
    },
  };
}
