import { unescapeSqlString } from "../../sql/identifiers.js";

/**
 * Follows T-SQL variables far enough to say which column's constraint a script looks up before it drops it by a name
 * that only the database knows: `SELECT @name = d.name FROM sys.default_constraints d ... WHERE c.name = N'Code'`.
 */

/** What the query behind a variable names. */
export type VariableLookup = {
  /** Lowercase names the query compares a `name` column with: a column, but also a table or a schema. */
  names: Set<string>;
  /** Whether the query reads default constraints. */
  isDefault: boolean;
};

/** Per lowercase variable name. */
export type VariableLookups = Map<string, VariableLookup>;

const ASSIGNING_STATEMENT = /^(?:SELECT|SET|DECLARE)\b/i;
const VARIABLE = /(?<![\w$#@])@\w+/g;
const ASSIGNED_VARIABLE = /(?<![\w$#@])(@\w+)\s*(\+?)=/g;
/** `DECLARE @name sysname = (SELECT ...)` has the type between the variable and the `=`. */
const DECLARED_VARIABLE = /(?:^DECLARE|,)\s*(@\w+)\s/gi;
const COMPARED_NAME = /\bname["\]]?\s*=\s*(N?'(?:[^']|'')*')/gi;

function getVariables(sql: string): string[] {
  return [...sql.matchAll(VARIABLE)].map(([variable]) => variable.toLowerCase());
}

/** What the queries behind the variables of `sql` name, taken together. */
export function getLookup(lookups: VariableLookups, sql: string): VariableLookup {
  const found = getVariables(sql).flatMap((variable) => lookups.get(variable) ?? []);
  return {
    names: new Set(found.flatMap(({ names }) => [...names])),
    isDefault: found.some(({ isDefault }) => isDefault),
  };
}

/** Records the variables that a statement declares or assigns; ignores any other statement. */
export function trackVariables(lookups: VariableLookups, sql: string): void {
  if (!ASSIGNING_STATEMENT.test(sql)) return;
  const variables = getVariables(sql);
  const assigned = new Map(
    [...sql.matchAll(ASSIGNED_VARIABLE)].map((match) => [
      (match[1] as string).toLowerCase(),
      match[2] === "+",
    ]),
  );
  if (/^DECLARE\b/i.test(sql)) {
    for (const match of sql.matchAll(DECLARED_VARIABLE))
      assigned.set((match[1] as string).toLowerCase(), false);
  }
  const names = [...sql.matchAll(COMPARED_NAME)].map((match) =>
    unescapeSqlString(match[1] as string).toLowerCase(),
  );
  const others = variables.filter((variable) => !assigned.has(variable)).join(" ");
  for (const [variable, isAppended] of assigned) {
    const inherited = getLookup(lookups, isAppended ? `${others} ${variable}` : others);
    lookups.set(variable, {
      names: new Set([...names, ...inherited.names]),
      isDefault: /default/i.test(sql) || inherited.isDefault,
    });
  }
}
