import { NAME_PATTERN, parseName, unescapeSqlString } from "../../sql/identifiers.js";
import { maskLiterals, type SqlDialect } from "../../sql/statements.js";
import type { ObjectRef } from "./rules.js";

/**
 * Follows a function or procedure that the new migrations define and then run or drop: a helper such as
 * `CREATE FUNCTION migrate() ...; SELECT migrate(); DROP FUNCTION migrate();`, whose body changes the database.
 */
export type Routine = {
  object: ObjectRef;
  /** Its name as the definition writes it, unquoted. */
  display: string;
  /** What its body runs, as a script of its own. */
  script: string;
};

/** A statement that runs a routine (`isCall`) or drops it. */
export type RoutineUse = { kind: "routine-use"; routine: Routine; isCall: boolean };

/** Routines by `SqlName.key`; overloads share a name. */
export type Routines = Map<string, Routine[]>;

const ROUTINE_KEY = /^(?:function|procedure):/;
const POSTGRES_BODY = /\bAS\s+(\$\w*\$)(.*)\1/is;
/** The older way to write a body, a plain string; a C function names its library and symbol instead (group 2). */
const POSTGRES_STRING_BODY = /\bAS\s+('(?:[^']|'')*')(\s*,)?/i;
const POSTGRES_CALL = /^(?:SELECT|PERFORM|CALL)\b/i;
const CALLED_FUNCTION = new RegExp(`(${NAME_PATTERN})\\s*\\(`, "g");
const TSQL_CALL = new RegExp(`^EXEC(?:UTE)?\\s+(?:@\\w+\\s*=\\s*)?(${NAME_PATTERN})`, "i");

/** A body given as a plain string, in the shape of a `POSTGRES_BODY` match. */
function readStringBody(sql: string): string[] | null {
  const [match, literal = "", symbol] = POSTGRES_STRING_BODY.exec(sql) ?? [];
  if (match === undefined || symbol !== undefined) return null;
  return [match, "$string_body$", unescapeSqlString(literal)];
}

function readBody(sql: string, dialect: SqlDialect): string | null {
  if (dialect === "sqlserver") {
    const as = /\bAS\b/i.exec(maskLiterals(sql, dialect));
    return as && sql.slice(as.index + as[0].length);
  }
  const body = POSTGRES_BODY.exec(sql) ?? readStringBody(sql);
  if (!body) return null;
  const [, tag = "", text = ""] = body;
  // A PL/pgSQL body reads like that of a `DO` block; one in SQL is a plain list of statements.
  return /\bBEGIN\b/i.test(maskLiterals(text, dialect)) ? `DO ${tag}${text}${tag}` : text;
}

type TrackRoutineOptions = Pick<Routine, "object" | "display"> & { sql: string; dialect: SqlDialect };

/** Records the routine that a statement defines, `object`; ignores any other object. */
export function trackRoutine(
  routines: Routines,
  { object, display, sql, dialect }: TrackRoutineOptions,
): void {
  if (!ROUTINE_KEY.test(object.key)) return;
  const script = readBody(sql, dialect);
  if (script === null) return;
  const key = object.key.replace(ROUTINE_KEY, "");
  routines.set(key, [...(routines.get(key) ?? []), { object, display, script }]);
}

/** The recorded routines that a statement runs. */
export function findCalledRoutines(routines: Routines, sql: string, dialect: SqlDialect): Routine[] {
  if (routines.size === 0) return [];
  let names: string[] = [];
  if (dialect === "sqlserver") names = TSQL_CALL.exec(sql)?.slice(1) ?? [];
  else if (POSTGRES_CALL.test(sql))
    names = [...maskLiterals(sql, dialect).matchAll(CALLED_FUNCTION)].map((match) => match[1] as string);
  const keys = new Set(names.map((name) => parseName(name, dialect).key));
  return [...keys].flatMap((key) => routines.get(key) ?? []);
}

/** The recorded routines that the drop of `object` may mean. */
export function findDroppedRoutines(routines: Routines, object: ObjectRef): Routine[] {
  const named = routines.get(object.key.replace(ROUTINE_KEY, "")) ?? [];
  return named.filter(
    (routine) =>
      routine.object.key === object.key &&
      (object.signature === null || routine.object.signature === object.signature),
  );
}
