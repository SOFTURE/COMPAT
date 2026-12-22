export const HTTP_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;

export type HttpMethod = (typeof HTTP_METHODS)[number];

/** A path parameter in the colon form of Zodios, ts-rest and Express (`:petId`), at the start of a segment. */
const COLON_PARAMETER = /^:[A-Za-z_][\w-]*/;

/**
 * `/api/pets/${petId}/x?a=1`, `/api/pets/:petId/x` and `/api/Pets/{PetId}/x/` all become `/api/pets/{}/x`: no query,
 * no trailing slash, parameters as `{}`, literal text lower-cased (ASP.NET routes ignore case).
 */
export function normalizePath(path: string): string {
  const withoutQuery = path.split("?")[0] as string;
  const segments = withoutQuery
    .split("/")
    .filter((segment) => segment !== "")
    .map((segment) => segment.replace(COLON_PARAMETER, "{}"))
    .map((segment) => segment.replace(/\$?\{[^}]*\}/g, "{}").toLowerCase());
  return `/${segments.join("/")}`;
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
const GLUED_HOLE = /([^/])\{\}$/;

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
  if (clientPath === specPath) return true;
  const [shorter, longer] =
    clientPath.length < specPath.length ? [clientPath, specPath] : [specPath, clientPath];
  const hasLiteral = shorter.split("/").some((segment) => segment !== "" && segment !== "{}");
  return hasLiteral && longer.endsWith(shorter);
}
