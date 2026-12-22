import type { SqlDialect } from "./statements.js";

/**
 * A placeholder that a migration tool fills in: `${schema}` (Flyway, Evolve) or `$(Schema)` (sqlcmd).
 * DbUp's `$schema$` is one only at the start of a name, because `$` may stand inside a bare name.
 */
const PLACEHOLDER = "\\$\\{[^{}\\s]+\\}|\\$\\([^()\\s]+\\)";

/**
 * One identifier: `"x"`, `[x]`, `` `x` `` or a bare name, which may hold placeholders (`${schema}`,
 * `${prefix}users`). A regular-expression source without groups.
 */
export const IDENTIFIER_PATTERN = `(?:"(?:[^"]|"")+"|\\[(?:[^\\]]|\\]\\])+\\]|\`[^\`]+\`|(?:[A-Za-z_#@\\u0080-\\uffff]|\\$\\w+\\$|${PLACEHOLDER})(?:[\\w$#@\\u0080-\\uffff]|${PLACEHOLDER})*)`;

/** A possibly qualified name (`table`, `schema.table`, `db.schema.table`, T-SQL `db..table`). A regular-expression source without groups. */
export const NAME_PATTERN = `${IDENTIFIER_PATTERN}(?:\\s*\\.\\s*(?:\\.\\s*)?${IDENTIFIER_PATTERN}){0,2}`;

const DEFAULT_SCHEMA: Record<SqlDialect, string> = { postgres: "public", sqlserver: "dbo" };

export type SqlName = {
  /** Unquoted parts as written. */
  parts: string[];
  /** Unquoted parts joined with `.`, as written. */
  display: string;
  /** Lowercase `schema.object` with the dialect's default schema filled in; equal keys name the same object. */
  key: string;
};

export function unquoteIdentifier(raw: string): string {
  const trimmed = raw.trim();
  const open = trimmed[0];
  const close = trimmed[trimmed.length - 1];
  if (open === '"' && close === '"') return trimmed.slice(1, -1).replace(/""/g, '"');
  if (open === "[" && close === "]") return trimmed.slice(1, -1).replace(/\]\]/g, "]");
  if (open === "`" && close === "`") return trimmed.slice(1, -1);
  return trimmed;
}

export function parseName(raw: string, dialect: SqlDialect): SqlName {
  // `db..table` leaves the schema out, which means the default one.
  const partPattern = new RegExp(`${IDENTIFIER_PATTERN}|\\.\\s*(?=\\.)`, "g");
  const parts = [...raw.matchAll(partPattern)].map(([part]) =>
    part.startsWith(".") ? DEFAULT_SCHEMA[dialect] : unquoteIdentifier(part),
  );
  const objectParts = parts.slice(-2);
  const qualified = objectParts.length === 1 ? [DEFAULT_SCHEMA[dialect], ...objectParts] : objectParts;
  return { parts, display: parts.join("."), key: qualified.join(".").toLowerCase() };
}

/** The value of a SQL string literal: `N'it''s'` → `it's`. */
export function unescapeSqlString(literal: string): string {
  const body = literal
    .trim()
    .replace(/^[NnEe]?'/, "")
    .replace(/'$/, "");
  return body.replace(/''/g, "'");
}

/**
 * Whether only the script's own session sees the table or object: a `#temp` name or an `@variable` of
 * T-SQL, or a name in the Postgres schema `pg_temp`.
 */
export function isSessionName(name: SqlName | null, dialect: SqlDialect): boolean {
  if (dialect === "postgres") return name?.parts.at(-2)?.toLowerCase() === "pg_temp";
  return /^[#@]/.test(name?.parts.at(-1) ?? "");
}

/** A table of a T-SQL `FROM` clause (group 1) with its alias (group 2). */
const ALIASED_TABLE = new RegExp(
  `(?:\\b(?:FROM|JOIN)\\s+|,\\s*)(${NAME_PATTERN})(?=\\s+(?:AS\\s+)?(${IDENTIFIER_PATTERN}))`,
  "gi",
);

/** The table behind the target of a T-SQL `UPDATE o ... FROM dbo.Orders o` or `DELETE o FROM dbo.Orders o`. */
export function resolveAlias(target: SqlName, sql: string, dialect: SqlDialect): SqlName {
  if (dialect !== "sqlserver" || target.parts.length !== 1) return target;
  const alias = target.display.toLowerCase();
  const source = [...sql.matchAll(ALIASED_TABLE)].find(
    (match) => unquoteIdentifier(match[2] as string).toLowerCase() === alias,
  );
  return source ? parseName(source[1] as string, dialect) : target;
}
