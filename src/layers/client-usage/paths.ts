import { escapeRegExp } from "../text.js";

export const HTTP_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;

export type HttpMethod = (typeof HTTP_METHODS)[number];

/** A path parameter in the colon form of Zodios, ts-rest and Express (`:petId`), at the start of a segment. */
const COLON_PARAMETER = /^:[A-Za-z_][\w-]*/;

/**
 * A hole of a client path that no parameter of a function fills (`` `/api/${VERSION}/pets` ``), so it may stand for a
 * literal segment of the spec. A `{}` never does: `/pets/{}` is not `/pets/mine`.
 */
export const CONSTANT_HOLE = "{=}";

/** In front of a client path of which only the end is known: `/{**}/{}` ends any path with a parameter at its end. */
export const ANY_PREFIX = "/{**}";

/**
 * `/api/pets/${petId}/x?a=1`, `/api/pets/:petId/x` and `/api/Pets/{PetId}/x/` all become `/api/pets/{}/x`: no query,
 * no trailing slash, parameters as `{}`, literal text lower-cased (ASP.NET routes ignore case). A constant hole (see `CONSTANT_HOLE`) stays one.
 */
export function normalizePath(path: string): string {
  const withoutQuery = path.split("?")[0] as string;
  const segments = withoutQuery
    .split("/")
    .filter((segment) => segment !== "")
    .map((segment) => segment.replace(COLON_PARAMETER, "{}"))
    .map((segment) => segment.replace(/\$?\{(?!=\})[^}]*\}/g, "{}").toLowerCase());
  return `/${segments.join("/")}`;
}

/**
 * A path from its first `/`, in whatever characters the spec writes it (`/odata/Products({key})`): a string that is no
 * path adds an operation nobody asks about, one that is left out would read as "not called".
 */
const PATH_LITERAL = /^\/(?![/*\s])[^\n]+$/;
/** What stands in front of a path: a host (`https://api.test`, `//${host}`) or template holes (`${host}:${port}`). */
export const LEADING_BASE =
  /^(?:(?:(?:[a-z][a-z\d+.-]*|\$\{\}|\{=\}):)?\/\/[^\s/?#]+|(?:\$\{\}|\{=\})(?:[:.]?(?:\$\{\}|\{=\}|\d))*)(?=\/)/i;
/** The path a text holds, without the host or the template holes in front, or `undefined` when it is not a path. */
export function readPath(text: string): string | undefined {
  const path = text.replace(LEADING_BASE, "");
  return path.length > 1 && PATH_LITERAL.test(path) ? path : undefined;
}

/** `POST /api/pets/{petId}` → `{ method: "post", path: "/api/pets/{}" }`, or `undefined` for other subjects. */
export function parseOperation(subject: string): { method: HttpMethod; path: string } | undefined {
  const match = /^([A-Z]+) (\/\S*)$/.exec(subject);
  if (!match) return undefined;
  const method = (match[1] as string).toLowerCase();
  if (!(HTTP_METHODS as readonly string[]).includes(method)) return undefined;
  return { method: method as HttpMethod, path: normalizePath(match[2] as string) };
}

/** A hole at the end of a path that is no segment of its own: `/pets{}`, `/pets/{}{}`. */
const GLUED_HOLE = /([^/])\{=?\}$/;

/**
 * The paths a client path may stand for. A hole glued to the end (`` `/api/pets${query}` ``) is a part of the last
 * segment or a query string the client builds elsewhere, so the path without it counts too.
 */
export function getPossiblePaths(clientPath: string): string[] {
  return GLUED_HOLE.test(clientPath) ? [clientPath, clientPath.replace(GLUED_HOLE, "$1")] : [clientPath];
}

/**
 * Whether a client path can be the spec path: equal, or one ends with the other, so a client that
 * prefixes its paths differently from the spec (`/pets` against `/api/pets`) still counts as calling.
 */
export function isSamePath(clientPath: string, specPath: string): boolean {
  return getPossiblePaths(clientPath).some((path) => isEqualOrSuffix(path, specPath));
}

function isEqualOrSuffix(clientPath: string, specPath: string): boolean {
  if (clientPath.startsWith(ANY_PREFIX))
    return isEndOf(toSegments(clientPath).slice(1), toSegments(specPath));
  if (clientPath.includes(CONSTANT_HOLE)) return isConstantPath(clientPath, specPath);
  if (clientPath === specPath) return true;
  const [shorter, longer] =
    clientPath.length < specPath.length ? [clientPath, specPath] : [specPath, clientPath];
  const hasLiteral = shorter.split("/").some((segment) => segment !== "" && segment !== "{}");
  return hasLiteral && longer.endsWith(shorter);
}

const toSegments = (path: string) => path.split("/").filter((segment) => segment !== "");

/** Whether a segment of a client path can be the one of the spec; a constant hole stands for any text. */
function isSameSegment(client: string, spec: string): boolean {
  if (client === spec) return true;
  if (!client.includes(CONSTANT_HOLE)) return false;
  return new RegExp(`^${client.split(CONSTANT_HOLE).map(escapeRegExp).join(".*")}$`).test(spec);
}

/** `isEqualOrSuffix` for a client path with a constant hole, segment by segment from the end. */
function isConstantPath(clientPath: string, specPath: string): boolean {
  const client = toSegments(clientPath);
  const spec = toSegments(specPath);
  const length = Math.min(client.length, spec.length);
  if (client.length !== spec.length) {
    const shorter = client.length < spec.length ? client : spec;
    if (!shorter.some((segment) => segment !== "{}" && segment !== CONSTANT_HOLE)) return false;
  }
  return isEndOf(client.slice(client.length - length), spec);
}

/** Whether the segments of a client can be the last ones of the spec. */
function isEndOf(client: string[], spec: string[]): boolean {
  const tail = spec.slice(-client.length);
  return (
    client.length <= spec.length && client.every((segment, at) => isSameSegment(segment, tail[at] as string))
  );
}

/**
 * Whether a client writes a value into a path parameter of the spec: `/settings/theme` for `/settings/{}`, `/v1/pets`
 * for `/v{}/pets`. Aligned at the end like any other client path, with at least one segment in common.
 */
export function fillsParameter(clientPath: string, specPath: string): boolean {
  if (!specPath.includes("{}")) return false;
  const client = toSegments(clientPath).reverse();
  const spec = toSegments(specPath).reverse();
  const pairs = client.slice(0, spec.length).map((segment, at) => [segment, spec[at] as string] as const);
  const fits = ([segment, other]: readonly [string, string]) =>
    segment === other ||
    (other.includes("{}") && new RegExp(`^${other.split("{}").map(escapeRegExp).join(".+")}$`).test(segment));
  return pairs.every(fits) && pairs.some(([segment, other]) => segment === other && segment !== "{}");
}

/**
 * The client path with its constant holes filled from the segments of a path glob they may stand for, aligned at the
 * start and at the end; the path itself when it has none.
 */
export function fillConstantHoles(clientPath: string, glob: string): string[] {
  if (!clientPath.includes(CONSTANT_HOLE)) return [clientPath];
  const client = toSegments(clientPath);
  // Of `{v1,v2}` either matches the glob.
  const literal = toSegments(glob.toLowerCase().replace(/\{([^{},]*),[^{}]*\}/g, "$1"));
  return [0, literal.length - client.length].map((offset) => {
    const filled = client.map((segment, at) => {
      const other = literal[at + offset];
      return other !== undefined && !/[*?{]/.test(other) && isSameSegment(segment, other) ? other : segment;
    });
    return `/${filled.join("/")}`;
  });
}
