import type { FindingClass } from "../../model/finding.js";
import {
  type DynamicSql,
  findDynamicSql,
  hasUnknownPart,
  readQueriedSql,
  sketchDynamicSql,
} from "../../sql/dynamic-sql.js";
import {
  IDENTIFIER_PATTERN,
  isSessionName,
  NAME_PATTERN,
  parseName,
  resolveAlias,
  type SqlName,
  unescapeSqlString,
  unquoteIdentifier,
} from "../../sql/identifiers.js";
import {
  blankParentheses,
  findClosingParen,
  INCLUDE_LINE,
  maskComments,
  maskLiterals,
  type SqlDialect,
  splitStatements,
  splitTopLevel,
  TSQL_UPDATE_STATISTICS,
} from "../../sql/statements.js";
import { getSignature } from "./function-signatures.js";
import { type ExistenceChecks, isGuardedInsert, isUpsert } from "./insert-guards.js";

export const RULE_CLASSES = {
  "create-schema": "safe",
  "create-table": "safe",
  "add-column": "safe",
  "add-required-column": "breaking",
  "create-index": "safe",
  "add-unique-index": "needs-action",
  "add-constraint": "needs-action",
  "drop-table": "breaking",
  "drop-column": "breaking",
  "drop-object": "breaking",
  "rename-table": "breaking",
  "rename-column": "breaking",
  "move-table": "breaking",
  "change-column-type": "breaking",
  "alter-column": "breaking",
  "set-not-null": "breaking",
  "drop-not-null": "rollback-risk",
  "drop-default": "needs-action",
  "enum-value-added": "rollback-risk",
  "enum-value-renamed": "breaking",
  truncate: "breaking",
  "update-data": "needs-action",
  "delete-data": "needs-action",
  "merge-data": "needs-action",
  "insert-explicit-id": "needs-action",
  "object-redefined": "needs-action",
  "unreadable-sql": "needs-action",
} as const satisfies Record<string, FindingClass>;

export type RuleId = keyof typeof RULE_CLASSES;

export type RuleMatch = {
  kind: "rule";
  rule: RuleId;
  class: FindingClass;
  /** The table the statement changes, when it changes one; used to recognise tables created by the same migrations. */
  table: SqlName | null;
  /** `table` or `table.column` as written. */
  object: string;
  message: string;
  /** The column the statement changes, unquoted, when it changes one. */
  column?: string;
  /** `add-column` and `alter-column` only: whether the statement leaves the column NOT NULL. */
  isRequired?: boolean;
  /** `add-column` only: the name of the constraint that holds the column's default (T-SQL). */
  defaultConstraint?: string;
  /** `add-column` and `add-required-column` only: the column may exist already (`IF NOT EXISTS`, or behind a condition). */
  mayExist?: boolean;
  /** `rename-column` only: the new name, unquoted. */
  renamedColumn?: string;
  /** `rename-table` and `move-table` only: the new name. */
  renamedTo?: SqlName;
  /** `drop-object` only: the dropped or renamed object, to recognise a redefinition or an object that is new. */
  droppedObject?: ObjectRef;
  /** Rules that change a type or view in place: that object, to recognise one that is new. */
  changedObject?: ObjectRef;
  /** `drop-object` only: creating the object again does not bring back what the statement dropped with it. */
  isCascade?: boolean;
  /** `drop-object` only: the statement renames the object. */
  isRename?: boolean;
  /** `insert-explicit-id` only: what was inserted, so inserts into one table can be merged. */
  explicitIds?: ExplicitIds;
};

/** A view, function, type or other object that is not a table. */
export type ObjectRef = {
  /** Its kind and name; equal keys name the same object, or overloads of one Postgres function. */
  key: string;
  /** What tells overloads apart (see `getSignature`); `null` when the statement does not say which one it means. */
  signature: string | null;
};

/** What explicit-id inserts into one table wrote; summaries of several inserts merge with `mergeExplicitIds`. */
export type ExplicitIds = {
  /** The id column as written, or `null` when only `IDENTITY_INSERT` says that ids are explicit. */
  column: string | null;
  /** Number of rows, or `null` when it cannot be read (`INSERT ... SELECT`). */
  rows: number | null;
  /** Lowest and highest id when every id is an integer literal, otherwise `null`. */
  range: { first: number; last: number } | null;
  /** Set when every insert skips or updates a row that already has one of its ids. */
  isGuarded?: boolean;
};

export type StatementMatch =
  | RuleMatch
  /** `SET IDENTITY_INSERT <table> ON|OFF`: while on, inserts into the table in the same migration carry explicit ids. */
  | { kind: "identity-insert"; table: SqlName; isEnabled: boolean }
  /**
   * SQL to split and match again: the literal of `EXEC(N'...')` (offset `null`, evidence at the
   * statement's line) or the body of a `DO` block, an `IF ... THEN` or a T-SQL `IF <condition>`
   * (offset of the body in the statement).
   */
  | { kind: "nested"; sql: string; offset: number | null }
  | SequenceReset;

/**
 * `setval(...)`, `ALTER SEQUENCE ... RESTART` or `ALTER TABLE ... ALTER COLUMN ... RESTART`: moves the
 * identity sequence of a table, so explicit ids inserted earlier in the migration no longer collide with it.
 */
export type SequenceReset = {
  kind: "sequence-reset";
  table: SqlName;
  /** The identity column, or `null` when the statement does not name it. */
  column: string | null;
  next: SequenceNext;
};

/** The next value the sequence gives after the reset. */
export type SequenceNext = { kind: "after-max" } | { kind: "value"; value: number } | { kind: "unknown" };

type MatchContext = {
  /** Keys (`SqlName.key`) of tables under `SET IDENTITY_INSERT ... ON` earlier in the same migration. */
  identityInsertTables: ReadonlySet<string>;
  /** What `IF NOT EXISTS (...)` statements earlier in the same migration look for. */
  existenceChecks?: ExistenceChecks;
  /** Whether the statement comes from inside another one (a `DO` body); only there Postgres `EXECUTE` runs text. */
  isNested?: boolean;
  /** Whether psql runs the rows of the statement as SQL (`\gexec`). */
  runsResult?: boolean;
};

const NAME = NAME_PATTERN;
const IDENT = IDENTIFIER_PATTERN;
const STRING = "N?'(?:[^']|'')*'";
const TOP = "(?:TOP\\s*\\([^)]*\\)\\s+)?";

const pattern = (source: string) => new RegExp(source, "is");

const CREATE_SCHEMA = pattern(`^CREATE\\s+SCHEMA\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${IDENT})`);
export const CREATE_TABLE = pattern(
  `^CREATE\\s+(?:(?:GLOBAL|LOCAL)\\s+)?(?:(?:TEMP|TEMPORARY|UNLOGGED)\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${NAME})`,
);
const CREATE_INDEX = pattern(
  `^CREATE\\s+(UNIQUE\\s+)?(?:(?:NON)?CLUSTERED\\s+)?INDEX\\s+(?:CONCURRENTLY\\s+)?(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:(?!ON\\b)${NAME}\\s+)?ON\\s+(?:ONLY\\s+)?(${NAME})`,
);
/** `IF EXISTS` and `ONLY` are never read as the name when the real name cannot be read. */
const NOT_A_NAME = "(?!IF\\s+EXISTS\\b|ONLY\\s)";
const DROP_TABLE = pattern(
  `^DROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?${NOT_A_NAME}(${NAME}(?:\\s*,\\s*${NAME})*)`,
);
const OBJECT_KIND =
  "MATERIALIZED\\s+VIEW|VIEW|FUNCTION|PROCEDURE|PROC|ROUTINE|AGGREGATE|TYPE|SEQUENCE|SCHEMA|DOMAIN|SYNONYM|FOREIGN\\s+TABLE";
const DROP_OBJECT = pattern(
  `^DROP\\s+(${OBJECT_KIND})\\s+(?:IF\\s+EXISTS\\s+)?${NOT_A_NAME}(?=${NAME})(.*)$`,
);
/** Renames and moves whose old name an old build may use; a sequence is left out, because its table finds it by id. */
const OBJECT_RENAME = pattern(
  `^ALTER\\s+(MATERIALIZED\\s+VIEW|VIEW|FUNCTION|PROCEDURE|ROUTINE|AGGREGATE|TYPE|SCHEMA|DOMAIN|FOREIGN\\s+TABLE)\\s+(?:IF\\s+EXISTS\\s+)?${NOT_A_NAME}(${NAME})(\\s*\\(.*\\))?\\s+(?:RENAME\\s+TO\\s+(${IDENT})|SET\\s+SCHEMA\\s+(${IDENT}))`,
);
/** Changes to a column of a view or an attribute of a composite type. */
const PART_CHANGE = pattern(
  `^ALTER\\s+(?:(MATERIALIZED\\s+VIEW|VIEW)\\s+(?:IF\\s+EXISTS\\s+)?${NOT_A_NAME}(${NAME})\\s+RENAME\\s+(?!TO\\b)|(TYPE)\\s+(${NAME})\\s+(?:RENAME|DROP|ALTER)\\s+ATTRIBUTE\\b)`,
);
/** Changes to a domain that every column of its type must satisfy from then on. */
const DOMAIN_TIGHTENED = pattern(
  `^ALTER\\s+DOMAIN\\s+${NOT_A_NAME}(${NAME})\\s+(?:SET\\s+NOT\\s+NULL|ADD)\\b`,
);
/** Statements that may harm an old build in a way no rule judges. */
const UNJUDGED = pattern(
  `^(?:(DROP)\\s+(EXTENSION)\\s+(?:IF\\s+EXISTS\\s+)?|(ALTER)\\s+(SEQUENCE)\\s+(?:IF\\s+EXISTS\\s+)?(?=${NAME}\\s+(?:RENAME\\s+TO|SET\\s+SCHEMA)\\b))${NOT_A_NAME}(${NAME})`,
);
const TRUNCATE = pattern(`^TRUNCATE\\s+(?:TABLE\\s+)?(?=(?:ONLY\\s+)?${NOT_A_NAME}${NAME})(.*)$`);
/** One item of a comma-separated list of names; an argument list, `*` or `CASCADE` may follow the name. */
const LISTED_NAME = pattern(`^(?:ONLY\\s+)?${NOT_A_NAME}(${NAME})`);
const UPDATE = pattern(`^UPDATE\\s+${TOP}(?:ONLY\\s+)?(${NAME})`);
const DELETE = pattern(`^DELETE\\s+${TOP}(?:FROM\\s+)?(?:ONLY\\s+)?(${NAME})`);
const MERGE = pattern(`^MERGE\\s+${TOP}(?:INTO\\s+)?(${NAME})`);
/** `SELECT <list> INTO <table>`, matched on masked text: `INTO` stands before `FROM`, and not in another statement. */
const SELECT_INTO = /^SELECT\b(?:(?!\b(?:FROM|INSERT|MERGE|OUTPUT|FETCH)\b).)*?\bINTO\b/is;
const INTO_TABLE = pattern(`^\\s*(?:(?:TEMP|TEMPORARY|UNLOGGED|TABLE)\\s+)*(?!FROM\\b)(${NAME})`);
const INSERT = pattern(`^INSERT\\s+(?:INTO\\s+)?(${NAME})\\s*`);
const IDENTITY_INSERT = pattern(`^SET\\s+IDENTITY_INSERT\\s+(${NAME})\\s+(ON|OFF)\\b`);
export const ALTER_TABLE = pattern(
  `^ALTER\\s+(?:FOREIGN\\s+)?TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?${NOT_A_NAME}(${NAME})\\s*\\*?\\s+(.*)$`,
);
const ALTER_TYPE = pattern(`^ALTER\\s+TYPE\\s+(${NAME})\\s+(ADD|RENAME)\\s+VALUE\\b`);
const SCHEMA_TRANSFER = pattern(
  `^ALTER\\s+SCHEMA\\s+(${IDENT})\\s+TRANSFER\\s+(?:OBJECT\\s*::\\s*)?(${NAME})`,
);
/** `EXEC` is optional for the first statement of a batch. */
const SP_RENAME = pattern(
  `^(?:EXEC(?:UTE)?\\s+(?:@\\w+\\s*=\\s*)?)?(?:\\[?sys\\]?\\s*\\.\\s*)?\\[?sp_rename\\]?\\s+(?:@objname\\s*=\\s*)?(${STRING})\\s*,\\s*(?:@newname\\s*=\\s*)?(${STRING})(?:\\s*,\\s*(?:@objtype\\s*=\\s*)?(${STRING}))?`,
);
const SETVAL = pattern("^(?:SELECT|PERFORM)\\s+(?:pg_catalog\\s*\\.\\s*)?setval\\s*\\(");
const SERIAL_SEQUENCE = pattern(
  `^(?:pg_catalog\\s*\\.\\s*)?pg_get_serial_sequence\\s*\\(\\s*(${STRING})\\s*,\\s*(${STRING})\\s*\\)$`,
);
const SEQUENCE_LITERAL = pattern(`^(${STRING})(?:\\s*::\\s*regclass)?$`);
const ALTER_SEQUENCE_RESTART = pattern(
  `^ALTER\\s+SEQUENCE\\s+(?:IF\\s+EXISTS\\s+)?(${NAME})\\s.*?\\bRESTART\\b(?:\\s+WITH)?(?:\\s+(\\d+))?`,
);
const ALTER_COLUMN_RESTART = pattern(
  `^ALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?(${NAME})\\s+ALTER\\s+(?:COLUMN\\s+)?(${IDENT})\\s.*?\\bRESTART\\b(?:\\s+WITH)?(?:\\s+(\\d+))?\\s*$`,
);
/** `CONSTRAINT <name> DEFAULT` in a T-SQL column definition. */
export const NAMED_DEFAULT = pattern(`\\bCONSTRAINT\\s+(${IDENT})\\s+DEFAULT\\b`);
const DO_BLOCK = pattern("^DO\\s+(?:LANGUAGE\\s+\\w+\\s+)?(\\$\\w*\\$)(.*)\\1(?:\\s+LANGUAGE\\s+\\w+)?$");
const DEFINED_OBJECT = pattern(
  `^CREATE\\s+(?:OR\\s+(?:REPLACE|ALTER)\\s+)?(${OBJECT_KIND})\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${NAME})`,
);
/** Words that start the statement a T-SQL `IF <condition>` runs. */
const TSQL_STATEMENT_START =
  /^(?:BEGIN|SET|EXEC|EXECUTE|INSERT|UPDATE|DELETE|MERGE|ALTER|CREATE|DROP|TRUNCATE|SELECT|PRINT|THROW|RAISERROR|RETURN|DECLARE)\b/i;
/** What may stand before a statement on the same line: the end of an `IF` block with `ELSE`, or the start of a transaction. */
const TSQL_INLINE_OPENER = /^(?:END\s+ELSE|BEGIN\s+TRAN(?:SACTION)?)\s+/i;
/** The label of a PL/pgSQL loop or block: `<<batch>>`. */
const BLOCK_LABEL = /^<<[^<>]+>>/;
/** The condition of a PL/pgSQL exception handler: names of errors or `SQLSTATE '...'`. */
const HANDLER_CONDITION =
  /^\s*(?:[a-z_]\w*|SQLSTATE\s+'\w+')(?:\s+OR\s+(?:[a-z_]\w*|SQLSTATE\s+'\w+'))*\s*$/i;
/** Statements of dynamic SQL that no rule reports, however the unknown parts read. */
const HARMLESS_DYNAMIC_SQL =
  /^(?:SELECT|INSERT|CREATE|SET|USE|GRANT|REVOKE|DENY|COMMENT|ANALYZE|VACUUM|REINDEX|REFRESH|(?:ALTER|DROP)\s+(?:INDEX|STATISTICS|TRIGGER|POLICY|ROLE|DATABASE|DEFAULT\s+PRIVILEGES)|ALTER\s+TABLE\s.*\s(?:DROP\s+CONSTRAINT|VALIDATE\s+CONSTRAINT|OWNER\s+TO|ENABLE(?!\s+ROW\b)|DISABLE|SET\s*\())\b/is;
/**
 * Statements that some rule reads. One that starts like this and still matches no rule has a name in a
 * form the reader does not know (`:schema.users`, `sp_rename @old`), so it must not pass silently.
 * `(?!:?=|,)`: not a PL/pgSQL assignment and not a permission list (`GRANT SELECT, INSERT, ...`).
 */
const KNOWN_STATEMENT = pattern(
  `^(ALTER\\s+(?:FOREIGN\\s+)?TABLE|DROP\\s+TABLE|DROP\\s+(?:${OBJECT_KIND})|TRUNCATE|UPDATE|DELETE|MERGE|INSERT|CREATE\\s+UNIQUE\\s+(?:(?:NON)?CLUSTERED\\s+)?INDEX)\\s+(?!:?=|,)\\S`,
);
const KNOWN_RENAME =
  /^(?:(ALTER\s+TYPE)\s+\S+\s+(?:ADD|RENAME)\s+VALUE\b|(ALTER\s+SCHEMA)\s.*\bTRANSFER\s|(?:EXEC(?:UTE)?\s+(?:@\w+\s*=\s*)?)?(?:(?:[\w[\]]+\s*)?\.\s*)*\[?(sp_rename)\]?\s)/is;
/** `ADD NOT NULL <column>` of Postgres 18, named or not. */
const ADD_NOT_NULL = pattern(`^NOT\\s+NULL\\s+(${IDENT})`);
const CONSTRAINT_HEAD = pattern(`^CONSTRAINT\\s+${IDENT}\\s+`);
/** T-SQL: an index in the list of `ADD`, where `INDEX` cannot be the name of a column. */
const ADD_INDEX = pattern(`^INDEX\\s+${IDENT}\\s+(UNIQUE\\b)?`);
/**
 * Actions of `ALTER TABLE` that take nothing away from old builds and reject none of their rows. Any other action
 * without a rule of its own is reported, so one that nobody thought of does not pass silently.
 */
const HARMLESS_ACTION: Record<SqlDialect, RegExp> = {
  postgres:
    /^(?:(?:VALIDATE\s+CONSTRAINT|DISABLE|ENABLE\s+(?:(?:REPLICA|ALWAYS)\s+)?(?:TRIGGER|RULE)|NO\s+FORCE|CLUSTER\s+ON|SET\s+(?:WITH|WITHOUT|ACCESS\s+METHOD|TABLESPACE|LOGGED|UNLOGGED)|INHERIT|(?:NOT\s+)?OF|OWNER\s+TO|REPLICA\s+IDENTITY|ATTACH\s+PARTITION)\b|(?:RE)?SET\s*\()/i,
  // Scripts of SQL Server tools write `CHECK CONSTRAINT` after every constraint they add.
  sqlserver: /^(?:(?:(?:NO)?CHECK\s+CONSTRAINT|ENABLE|DISABLE|REBUILD)\b|SET\s*\()/i,
};
/** The same for what follows `ALTER COLUMN <name>`. */
const HARMLESS_COLUMN_CHANGE: Record<SqlDialect, RegExp> = {
  postgres:
    /^(?:SET\s+(?:DEFAULT|STATISTICS|STORAGE|COMPRESSION|INCREMENT|MINVALUE|MAXVALUE|START|CACHE|CYCLE|NO)\b|(?:SET|ADD)\s+GENERATED\s+BY\s+DEFAULT\b|RESTART\b|(?:RE)?SET\s*\()/i,
  sqlserver:
    /^(?:(?:ADD|DROP)\s+(?:ROWGUIDCOL|PERSISTED|SPARSE|HIDDEN|NOT\s+FOR\s+REPLICATION)|DROP\s+MASKED)\b/i,
};
/** `tmp_ms_xx_constraint_` is what an SSDT publish script puts before the constraints of a table that it rebuilds. */
const CONSTRAINT_NAME_PREFIX = /^(?:(?:PK|FK|AK|IX|DF|CK|UQ)_|tmp_ms_xx_constraint_)/i;

const ID_COLUMN = "id";

function rule(ruleId: RuleId, table: SqlName | null, object: string, message: string): RuleMatch {
  return { kind: "rule", rule: ruleId, class: RULE_CLASSES[ruleId], table, object, message };
}

type ColumnRuleOptions = { table: SqlName; column: string; message: string };

/** A rule about one column; `column` is as written. */
function columnRule(ruleId: RuleId, { table, column, message }: ColumnRuleOptions): RuleMatch {
  const match = rule(ruleId, table, columnObject(table, column), message);
  return { ...match, column: unquoteIdentifier(column) };
}

function columnObject(table: SqlName, column: string): string {
  return `${table.display}.${unquoteIdentifier(column)}`;
}

/** A statement the rules know by its first words (`subject`), with a name that cannot be read. */
function unreadableName(subject: string, table: SqlName | null = null): RuleMatch {
  const statement = subject.replace(/\s+/g, " ").toUpperCase();
  return rule(
    "unreadable-sql",
    table,
    statement,
    `${statement} with a name that cannot be read: check by hand what it does to the schema and the data`,
  );
}

/** The first words and names of an action, for its message. */
const ACTION_WORDS = pattern(`^\\w+(?:\\s+${IDENT}){0,5}`);

/** An action of `ALTER TABLE` that no rule judges and that is not known to be harmless. */
function unjudgedAction(table: SqlName, action: string): RuleMatch {
  const words = ACTION_WORDS.exec(action)?.[0].replace(/\s+/g, " ") ?? action.slice(0, 40);
  const message = `changes ${table.display} in a way that no rule judges (${words}): check by hand that old builds can still read and write its rows`;
  return rule("unreadable-sql", table, table.display, message);
}

/** The lowercase type name that a column definition starts with, however it is quoted: `[sys].[timestamp]` gives `timestamp`. */
function getTypeName(definition: string, dialect: SqlDialect): string {
  const name = pattern(`^${NAME}`).exec(definition);
  return name
    ? parseName(name[0], dialect)
        .display.toLowerCase()
        .replace(/^sys\./, "")
    : "";
}

function describeSetNotNull(object: string): string {
  return `makes ${object} NOT NULL: old builds that leave it empty fail`;
}

function matchAddition(table: SqlName, body: string, dialect: SqlDialect): RuleMatch[] {
  const notNull = dialect === "postgres" ? ADD_NOT_NULL.exec(body.replace(CONSTRAINT_HEAD, "")) : null;
  if (notNull) {
    // `NOT VALID` only skips the rows that exist already.
    const column = notNull[1] as string;
    const message = describeSetNotNull(columnObject(table, column));
    return [columnRule("set-not-null", { table, column, message })];
  }
  // `EXCLUDE` may also be the name of a column.
  const constraint = pattern(
    `^(?:CONSTRAINT\\s+${IDENT}\\s+)?(PRIMARY\\s+KEY|UNIQUE|FOREIGN\\s+KEY|CHECK|EXCLUDE(?=\\s*\\(|\\s+USING\\b)|DEFAULT|PERIOD\\s+FOR)\\b`,
  ).exec(body);
  if (!constraint && /^(?:CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK|NOT)\b/i.test(body)) {
    return [unjudgedAction(table, `ADD ${body}`)];
  }
  if (constraint) {
    const kind = (constraint[1] as string).replace(/\s+/g, " ").toUpperCase();
    if (kind === "DEFAULT" || kind === "PERIOD FOR") return [];
    return [
      rule(
        "add-constraint",
        table,
        table.display,
        `adds a ${kind} constraint: existing rows must satisfy it, and old builds that write rows breaking it start failing`,
      ),
    ];
  }
  const index = dialect === "sqlserver" ? ADD_INDEX.exec(body) : null;
  if (index) return [matchNewIndex(table, index[1] !== undefined)];
  const column = pattern(`^(?:COLUMN\\s+)?(?:IF\\s+NOT\\s+EXISTS\\s+)?(${IDENT})\\s+(.*)$`).exec(body);
  if (!column) return [unreadableName("ALTER TABLE ... ADD", table)];
  const name = column[1] as string;
  const object = columnObject(table, name);
  // Keywords inside strings, quoted names or parentheses (`COLLATE "default"`, `CHECK (c IS NOT NULL)`) do not count.
  const definition = blankParentheses(maskLiterals(column[2] as string, dialect));
  const type = getTypeName(column[2] as string, dialect);
  const mayExist = /^(?:COLUMN\s+)?IF\s+NOT\s+EXISTS\b/i.test(body);
  const isRequired = /\bNOT\s+NULL\b|\bPRIMARY\s+KEY\b/i.test(definition);
  const hasValue =
    // `ON DELETE SET DEFAULT` of a foreign key gives no value to an insert.
    /(?<!\bSET\s+)\bDEFAULT\b|\bIDENTITY\b|\bGENERATED\b/i.test(definition) ||
    // SQL Server fills these itself.
    (dialect === "sqlserver" && /^(?:rowversion|timestamp)$/.test(type)) ||
    (dialect === "postgres" && /^(?:small|big)?serial\d?$/.test(type)) ||
    // A computed column; its expression needs no parentheses.
    (dialect === "sqlserver" && /^AS\b/i.test(definition));
  if (isRequired && !hasValue) {
    return [
      {
        ...columnRule("add-required-column", {
          table,
          column: name,
          message: `adds ${object} as NOT NULL without a default: inserts by old builds do not set it and fail`,
        }),
        mayExist,
      },
    ];
  }
  // A type or an ending that only the database knows may say NOT NULL; a name in the definition cannot.
  const known = definition.replace(/\b(?:REFERENCES|COLLATE|CONSTRAINT)\s+\S+/gi, "");
  if (!hasValue && !/\bNULL\b/i.test(definition) && hasUnknownPart(known)) {
    const message = `adds ${object} with a definition that the script does not show: check by hand that it is not NOT NULL without a default, which fails the inserts of old builds`;
    return [rule("unreadable-sql", table, object, message)];
  }
  const constraintName = NAMED_DEFAULT.exec(column[2] as string);
  return [
    {
      ...columnRule("add-column", { table, column: name, message: `adds ${object}; old builds ignore it` }),
      isRequired,
      mayExist,
      ...(constraintName ? { defaultConstraint: unquoteIdentifier(constraintName[1] as string) } : {}),
    },
  ];
}

function matchNewIndex(table: SqlName, isUnique: boolean): RuleMatch {
  const { display } = table;
  if (!isUnique) return rule("create-index", table, display, `adds an index on ${display}`);
  const message = `adds a unique index on ${display}: existing rows must be unique, and old builds that write duplicates start failing`;
  return rule("add-unique-index", table, display, message);
}

/** `null` for a change that no rule judges and that is not known to be harmless. */
function matchColumnChange(table: SqlName, action: string, dialect: SqlDialect): RuleMatch[] | null {
  const alter = pattern(`^ALTER\\s+(?:COLUMN\\s+)?(${IDENT})\\s+(.*)$`).exec(action);
  if (!alter) return [unreadableName("ALTER TABLE ... ALTER COLUMN", table)];
  const column = alter[1] as string;
  const object = columnObject(table, column);
  const change = alter[2] as string;
  if (dialect === "sqlserver") {
    // `ALTER INDEX ... REBUILD` of a memory-optimized table.
    if (/^ALTER\s+INDEX\b/i.test(action)) return [];
    if (!/^ALTER\s+COLUMN\b/i.test(action)) return null;
    if (/^(?:ADD|DROP)\b/i.test(change)) return HARMLESS_COLUMN_CHANGE.sqlserver.test(change) ? [] : null;
    return [
      {
        ...columnRule("alter-column", {
          table,
          column,
          message: `redefines ${object} as "${change}": the script does not say whether the type, length or nullability changed; an old build that reads a different type or meets NOT NULL fails (accept it once reviewed as a widening)`,
        }),
        isRequired: /\bNOT\s+NULL\b/i.test(maskLiterals(change, dialect)),
      },
    ];
  }
  if (/^ALTER\s+CONSTRAINT\b/i.test(action)) {
    // Postgres 18 can start to enforce a constraint; the other attributes say when it is checked.
    return /(?<!\bNOT\s+)\bENFORCED\b/i.test(maskLiterals(change, dialect)) ? null : [];
  }
  if (/^(?:SET\s+DATA\s+)?TYPE\b/i.test(change)) {
    return [
      columnRule("change-column-type", {
        table,
        column,
        message: `changes the type of ${object}: old builds read and write the old type`,
      }),
    ];
  }
  if (/^SET\s+NOT\s+NULL\b/i.test(change)) {
    return [
      columnRule("set-not-null", {
        table,
        column,
        message: describeSetNotNull(object),
      }),
    ];
  }
  if (/^DROP\s+NOT\s+NULL\b/i.test(change)) {
    return [
      columnRule("drop-not-null", {
        table,
        column,
        message: `makes ${object} nullable: once the new build writes NULL, an old build that expects a value fails after a rollback`,
      }),
    ];
  }
  if (/^(?:DROP\s+DEFAULT|SET\s+DEFAULT\s+NULL)\b/i.test(change)) {
    return [
      columnRule("drop-default", {
        table,
        column,
        message: `drops the default of ${object}: old builds that rely on it may insert NULL`,
      }),
    ];
  }
  if (/^DROP\s+IDENTITY\b/i.test(change)) {
    return [
      columnRule("drop-default", {
        table,
        column,
        message: `drops the identity of ${object}: inserts by old builds that do not set it fail`,
      }),
    ];
  }
  if (/^DROP\s+EXPRESSION\b/i.test(change)) {
    const message = `drops the expression of ${object}: rows that old builds write leave it empty`;
    return [columnRule("drop-default", { table, column, message })];
  }
  return HARMLESS_COLUMN_CHANGE.postgres.test(change) ? [] : null;
}

function matchAlterTable(tableRaw: string, actionsText: string, dialect: SqlDialect): RuleMatch[] {
  const table = parseName(tableRaw, dialect);
  const actions = splitTopLevel(actionsText.replace(/^WITH\s+(?:NO)?CHECK\s+/i, ""), dialect);
  const matches: RuleMatch[] = [];
  // With an action that only the database knows, the statement as a whole is unreadable dynamic SQL.
  const reportUnjudged = (action: string): RuleMatch[] =>
    actions.length === 1 && hasUnknownPart(action) ? [] : [unjudgedAction(table, action)];
  // SQL Server lists several items after one verb: `ADD a int, b int` or `DROP COLUMN a, CONSTRAINT b`.
  let verb: "add" | "drop-column" | "drop-constraint" | "other" = "other";
  for (const action of actions) {
    if (/^ADD\b/i.test(action)) {
      verb = "add";
      matches.push(...matchAddition(table, action.replace(/^ADD\s+/i, ""), dialect));
    } else if (/^DROP\s+CONSTRAINT\b/i.test(action)) {
      verb = "drop-constraint";
    } else if (/^DROP\s+(?:PRIMARY|FOREIGN|INDEX|PERIOD\s+FOR|SYSTEM)\b/i.test(action)) {
      verb = "other";
    } else if (dialect === "sqlserver" && /^DROP\s+(?!\s|COLUMN\b)/i.test(action)) {
      // T-SQL drops a constraint unless the action says `COLUMN`.
      verb = "drop-constraint";
    } else if (/^DROP\b/i.test(action)) {
      verb = "drop-column";
      matches.push(
        ...matchDropColumn(table, action.replace(/^DROP\s+(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?/i, "")),
      );
    } else if (/^ALTER\b/i.test(action)) {
      verb = "other";
      matches.push(...(matchColumnChange(table, action, dialect) ?? reportUnjudged(action)));
    } else if (/^RENAME\s+TO\b/i.test(action)) {
      verb = "other";
      const target = action.replace(/^RENAME\s+TO\s+/i, "");
      const renamedTo = parseName(
        [...table.parts.slice(0, -1).map((part) => `"${part}"`), target].join("."),
        dialect,
      );
      matches.push({
        ...rule(
          "rename-table",
          table,
          table.display,
          `renames ${table.display} to ${unquoteIdentifier(target)}: old builds still use the old name`,
        ),
        renamedTo,
      });
    } else if (/^RENAME\s+CONSTRAINT\b/i.test(action)) {
      verb = "other";
    } else if (/^RENAME\b/i.test(action)) {
      verb = "other";
      const rename = pattern(`^RENAME\\s+(?:COLUMN\\s+)?(${IDENT})\\s+TO\\s+(${IDENT})`).exec(action);
      if (!rename) {
        matches.push(unreadableName("ALTER TABLE ... RENAME", table));
      } else {
        const object = columnObject(table, rename[1] as string);
        const renamedColumn = unquoteIdentifier(rename[2] as string);
        matches.push({
          ...columnRule("rename-column", {
            table,
            column: rename[1] as string,
            message: `renames ${object} to ${renamedColumn}: old builds still use the old name`,
          }),
          renamedColumn,
        });
      }
    } else if (/^DETACH\s+PARTITION\b/i.test(action)) {
      verb = "other";
      const message = `detaches a partition of ${table.display}: check that no old build needs its rows there`;
      matches.push(rule("unreadable-sql", table, table.display, message));
    } else if (/^SET\s+SCHEMA\b/i.test(action)) {
      verb = "other";
      matches.push(matchMove(table, action.replace(/^SET\s+SCHEMA\s+/i, ""), dialect));
    } else if (dialect === "postgres") {
      // Every action has its own verb there.
      if (!HARMLESS_ACTION.postgres.test(action)) matches.push(...reportUnjudged(action));
    } else if (verb === "add") {
      matches.push(...matchAddition(table, action, dialect));
    } else if (verb === "drop-column" || verb === "drop-constraint") {
      // Each item may switch between `COLUMN` and `CONSTRAINT`; a bare item keeps the last kind.
      if (/^CONSTRAINT\b/i.test(action)) verb = "drop-constraint";
      else if (/^COLUMN\b/i.test(action)) verb = "drop-column";
      if (verb === "drop-column") {
        matches.push(...matchDropColumn(table, action.replace(/^COLUMN\s+(?:IF\s+EXISTS\s+)?/i, "")));
      }
    } else if (action === actions[0] && !HARMLESS_ACTION.sqlserver.test(action)) {
      // After an action that takes no list, a comma belongs to a later statement of a script without `;`.
      matches.push(...reportUnjudged(action));
    }
  }
  return matches;
}

/** `schema` is as written. */
function matchMove(table: SqlName, schema: string, dialect: SqlDialect): RuleMatch {
  const last = `"${(table.parts.at(-1) ?? "").replaceAll('"', '""')}"`;
  return {
    ...rule(
      "move-table",
      table,
      table.display,
      `moves ${table.display} to another schema: old builds still use the old name`,
    ),
    renamedTo: parseName(`${schema}.${last}`, dialect),
  };
}

function matchDropColumn(table: SqlName, rest: string): RuleMatch[] {
  const column = pattern(`^(${IDENT})`).exec(rest);
  if (!column) return [unreadableName("ALTER TABLE ... DROP COLUMN", table)];
  const object = columnObject(table, column[1] as string);
  return [
    columnRule("drop-column", {
      table,
      column: column[1] as string,
      message: `drops ${object}: old builds still read or write it and fail once it is gone; drop it in a release after the code stopped using it`,
    }),
  ];
}

/** A T-SQL name built from its unquoted parts. */
function joinQuoted(parts: string[]): string {
  return parts.map((part) => `[${part.replaceAll("]", "]]")}]`).join(".");
}

function matchSpRename(match: RegExpExecArray, dialect: SqlDialect): RuleMatch[] {
  const oldName = parseName(unescapeSqlString(match[1] as string), dialect);
  const newName = unescapeSqlString(match[2] as string);
  const objectType = match[3] === undefined ? "OBJECT" : unescapeSqlString(match[3]).toUpperCase();
  if (objectType === "COLUMN") {
    const table = parseName(joinQuoted(oldName.parts.slice(0, -1)), dialect);
    const object = oldName.display;
    return [
      {
        ...rule(
          "rename-column",
          table,
          object,
          `renames ${object} to ${newName}: old builds still use the old name`,
        ),
        column: oldName.parts.at(-1) ?? "",
        renamedColumn: newName,
      },
    ];
  }
  const last = oldName.parts[oldName.parts.length - 1] ?? "";
  if (objectType !== "OBJECT" || CONSTRAINT_NAME_PREFIX.test(last)) return [];
  return [
    {
      ...rule(
        "rename-table",
        oldName,
        oldName.display,
        `renames ${oldName.display} to ${newName}: old builds still use the old name`,
      ),
      renamedTo: parseName(joinQuoted([...oldName.parts.slice(0, -1), newName]), dialect),
    },
  ];
}

type MatchInsertOptions = { sql: string; match: RegExpExecArray; dialect: SqlDialect; context: MatchContext };

function matchInsert({ sql, match, dialect, context }: MatchInsertOptions): RuleMatch[] {
  const table = parseName(match[1] as string, dialect);
  const rest = sql.slice(match[0].length);
  const close = rest.startsWith("(") ? findClosingParen(rest, 0, dialect) : -1;
  const columns = close === -1 ? [] : splitTopLevel(rest.slice(1, close), dialect).map(unquoteIdentifier);
  const idIndex = columns.findIndex((column) => column.toLowerCase() === ID_COLUMN);
  const source = rest
    .slice(close + 1)
    .trim()
    .replace(/^OVERRIDING\s+(?:SYSTEM|USER)\s+VALUE\s+/i, "");
  const updates = isUpsert(source, dialect)
    ? [
        rule(
          "update-data",
          table,
          table.display,
          `updates rows of ${table.display} that exist already (ON CONFLICT ... DO UPDATE): old builds keep running on the changed data, and a rollback does not undo it`,
        ),
      ]
    : [];
  if (idIndex === -1 && !context.identityInsertTables.has(table.key)) return updates;
  const listed = idIndex === -1 ? null : readValues(source, idIndex, dialect);
  // `DEFAULT` takes the next id of the sequence, like an insert without the column.
  const values = listed?.filter((value) => !/^DEFAULT$/i.test(value)) ?? null;
  if (values?.length === 0 && listed?.length !== 0) return updates;
  const idColumn = idIndex === -1 ? null : (columns[idIndex] as string);
  const checks = context.existenceChecks ?? new Map();
  const isGuarded =
    idColumn !== null && isGuardedInsert({ table, idColumn, ids: values ?? [], source, checks, dialect });
  const explicitIds: ExplicitIds = {
    column: idColumn,
    rows: values === null ? null : values.length,
    range: values === null ? null : getIntegerRange(values),
    ...(isGuarded ? { isGuarded } : {}),
  };
  return [
    {
      ...rule("insert-explicit-id", table, table.display, describeExplicitIds(table, explicitIds)),
      explicitIds,
    },
    ...updates,
  ];
}

function getIntegerRange(values: string[]): ExplicitIds["range"] {
  if (values.length === 0) return null;
  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (!/^-?\d+$/.test(value)) return null;
    const id = Number(value);
    if (id < first) first = id;
    if (id > last) last = id;
  }
  return { first, last };
}

/** The summary of two explicit-id inserts into the same table. */
export function mergeExplicitIds(a: ExplicitIds, b: ExplicitIds): ExplicitIds {
  return {
    column: a.column ?? b.column,
    rows: a.rows === null || b.rows === null ? null : a.rows + b.rows,
    range:
      a.range === null || b.range === null
        ? null
        : { first: Math.min(a.range.first, b.range.first), last: Math.max(a.range.last, b.range.last) },
    ...(a.isGuarded && b.isGuarded ? { isGuarded: true } : {}),
  };
}

/** The message of an `insert-explicit-id` finding, also used when several inserts are merged into one. */
export function describeExplicitIds(table: SqlName, ids: ExplicitIds, isSequenceMoved = false): string {
  const column = ids.column ?? "the identity column";
  const moved = "; the migration moves the identity sequence past them";
  if (ids.range !== null && ids.rows !== null) {
    const { first, last } = ids.range;
    const range = first === last ? `${first}` : `${first}-${last}`;
    const head = `inserts ${ids.rows} row(s) into ${table.display} with explicit ${column} ${range}; precondition: production max(${column}) < ${first}`;
    return isSequenceMoved
      ? `${head}${moved}`
      : `${head}, and the identity sequence must continue after ${last}`;
  }
  const head = `inserts rows into ${table.display} with explicit ${column} values; precondition: no production row uses these values`;
  return isSequenceMoved ? `${head}${moved}` : `${head}, and the identity sequence must continue after them`;
}

/** Whether a reset leaves the sequence past every id of `ids`; an unknown range only trusts `MAX(...)`. */
export function isSequenceMovedPast(next: SequenceNext, ids: ExplicitIds): boolean {
  if (next.kind === "after-max") return true;
  return next.kind === "value" && ids.range !== null && next.value > ids.range.last;
}

/**
 * The table, column and next value of a statement that moves an identity sequence (see `SequenceReset`);
 * `null` for any other statement or when the sequence cannot be tied to a table.
 */
function matchSequenceReset(sql: string, dialect: SqlDialect): SequenceReset | null {
  const setval = SETVAL.exec(sql);
  if (setval) {
    const open = setval[0].length - 1;
    const close = findClosingParen(sql, open, dialect);
    if (close === -1) return null;
    const [target = "", value = "", isCalled = "true"] = splitTopLevel(sql.slice(open + 1, close), dialect);
    const sequence = readSequenceTarget(target, dialect);
    if (sequence === null) return null;
    const masked = maskLiterals(value, dialect);
    const next: SequenceNext = /\bMAX\s*\(/i.test(masked)
      ? { kind: "after-max" }
      : /^\d+$/.test(value)
        ? { kind: "value", value: Number(value) + (/^false$/i.test(isCalled) ? 0 : 1) }
        : { kind: "unknown" };
    return { kind: "sequence-reset", ...sequence, next };
  }
  const sequenceRestart = ALTER_SEQUENCE_RESTART.exec(sql);
  if (sequenceRestart) {
    const sequence = getSequenceTable(parseName(sequenceRestart[1] as string, dialect), dialect);
    if (sequence === null) return null;
    return { kind: "sequence-reset", ...sequence, next: getRestartValue(sequenceRestart[2]) };
  }
  const columnRestart = ALTER_COLUMN_RESTART.exec(sql);
  // With more actions in the statement the rules must see them, so it does not count as a reset.
  if (columnRestart && splitTopLevel(sql, dialect).length === 1) {
    return {
      kind: "sequence-reset",
      table: parseName(columnRestart[1] as string, dialect),
      column: unquoteIdentifier(columnRestart[2] as string),
      next: getRestartValue(columnRestart[3]),
    };
  }
  return null;
}

function getRestartValue(value: string | undefined): SequenceNext {
  return value === undefined ? { kind: "unknown" } : { kind: "value", value: Number(value) };
}

/** The table and column behind the first argument of `setval`. */
function readSequenceTarget(
  target: string,
  dialect: SqlDialect,
): Omit<SequenceReset, "kind" | "next"> | null {
  const serial = SERIAL_SEQUENCE.exec(target);
  if (serial) {
    return {
      table: parseName(unescapeSqlString(serial[1] as string), dialect),
      column: unquoteIdentifier(unescapeSqlString(serial[2] as string)),
    };
  }
  const literal = SEQUENCE_LITERAL.exec(target);
  return literal
    ? getSequenceTable(parseName(unescapeSqlString(literal[1] as string), dialect), dialect)
    : null;
}

/** The table and column of a sequence named the Postgres way, `<table>_<column>_seq`. */
function getSequenceTable(
  sequence: SqlName,
  dialect: SqlDialect,
): Omit<SequenceReset, "kind" | "next"> | null {
  const last = sequence.parts[sequence.parts.length - 1] ?? "";
  const named = /^(.+)_([^_]+)_seq$/i.exec(last);
  if (!named) return null;
  const parts = [...sequence.parts.slice(0, -1), named[1] as string];
  return {
    table: parseName(parts.map((part) => `"${part.replace(/"/g, '""')}"`).join("."), dialect),
    column: named[2] as string,
  };
}

/** The values at `index` of every `VALUES` tuple, or `null` when the source is not a plain `VALUES` list. */
function readValues(source: string, index: number, dialect: SqlDialect): string[] | null {
  if (!/^VALUES\b/i.test(source)) return null;
  const values: string[] = [];
  for (const tuple of splitTopLevel(source.replace(/^VALUES\s*/i, ""), dialect)) {
    if (!tuple.startsWith("(")) break;
    const close = findClosingParen(tuple, 0, dialect);
    if (close === -1) break;
    const value = splitTopLevel(tuple.slice(1, close), dialect)[index];
    if (value === undefined) return null;
    values.push(value.replace(/^\((.*)\)$/s, "$1").trim());
  }
  return values;
}

/** A name of a comma-separated list and the text after it: an argument list, or what follows the list. */
type ListedName = { name: SqlName | null; rest: string };

/** The names of a comma-separated list such as `a, b(int) CASCADE`; `null` for an item whose name cannot be read. */
function readListedNames(list: string, dialect: SqlDialect): ListedName[] {
  const names: ListedName[] = [];
  for (const item of splitTopLevel(list, dialect)) {
    const match = LISTED_NAME.exec(item);
    const rest = item.slice(match?.[0].length ?? 0).trim();
    names.push({ name: match ? parseName(match[1] as string, dialect) : null, rest });
    // Other text after a name ends the list: `CASCADE`, or the next statement of a T-SQL script without `;`.
    if (rest !== "" && !/^(?:\(.*\)|\*)$/s.test(rest)) break;
  }
  return names;
}

/** The object of an `OBJECT_RENAME` match and the name it has after the statement. */
function readObjectRename(match: RegExpExecArray, dialect: SqlDialect) {
  const kind = getObjectKind(match[1] as string);
  const name = parseName(match[2] as string, dialect);
  const rest = match[3] ?? "";
  const quote = (part: string) => `"${part.replaceAll('"', '""')}"`;
  const target =
    match[4] === undefined
      ? parseName(`${match[5]}.${quote(name.parts.at(-1) ?? "")}`, dialect)
      : parseName([...name.parts.slice(0, -1).map(quote), match[4]].join("."), dialect);
  return { kind, name, rest, target, isMove: match[4] === undefined };
}

function matchObjectRename(match: RegExpExecArray, dialect: SqlDialect): RuleMatch {
  const { kind, name, rest, target, isMove } = readObjectRename(match, dialect);
  const action = isMove
    ? `moves ${kind} ${name.display} to schema ${target.parts[0]}`
    : `renames ${kind} ${name.display} to ${target.parts.at(-1)}`;
  return {
    ...rule("drop-object", null, name.display, `${action}: old builds still use the old name`),
    droppedObject: getObjectRef({ kind, name, rest, dialect }),
    isRename: true,
  };
}

function getObjectKind(raw: string): string {
  return (
    raw
      .replace(/\s+/g, " ")
      .toLowerCase()
      .replace(/^proc$/, "procedure")
      // Postgres finds a function by either word.
      .replace(/^routine$/, "function")
  );
}

type ObjectRefOptions = { kind: string; name: SqlName; rest: string; dialect: SqlDialect };

/** `rest` is the statement's text after the name. */
function getObjectRef({ kind, name, rest, dialect }: ObjectRefOptions): ObjectRef {
  return { key: `${kind}:${name.key}`, signature: getSignature(kind, rest, dialect) };
}

/**
 * The view, function, type or other object that a `CREATE` statement defines, or that takes a new name;
 * `null` for any other statement. `isNew`: the statement only succeeds when no such object exists.
 * `isRenamed`: the object existed under another name. `name` is its unquoted name without the schema, `display` the whole
 * name as written, unquoted.
 */
export function getDefinedObject(
  sql: string,
  dialect: SqlDialect,
): { object: ObjectRef; name: string; display: string; isNew: boolean; isRenamed: boolean } | null {
  const created = DEFINED_OBJECT.exec(sql);
  if (created) {
    const name = parseName(created[2] as string, dialect);
    const kind = getObjectKind(created[1] as string);
    const object = getObjectRef({ kind, name, rest: sql.slice(created[0].length), dialect });
    const isNew = !/^CREATE\s+(?:OR\s|(?:MATERIALIZED\s+)?\w+\s+IF\s+NOT\s)/i.test(sql);
    return { object, name: name.parts.at(-1) ?? "", display: name.display, isNew, isRenamed: false };
  }
  const renamed = dialect === "postgres" ? OBJECT_RENAME.exec(sql) : null;
  if (!renamed) return null;
  const { kind, target, rest } = readObjectRename(renamed, dialect);
  const object = getObjectRef({ kind, name: target, rest, dialect });
  const { parts, display } = target;
  return { object, name: parts.at(-1) ?? "", display, isNew: false, isRenamed: true };
}

/**
 * For a T-SQL `IF <condition> <statement>` or `WHILE <condition> <statement>`, the statement (without a wrapping `BEGIN ... END`) and
 * its offset; `null` when `sql` is not such a statement.
 */
function getTsqlIfBody(sql: string): { sql: string; offset: number } | null {
  if (!/^(?:IF|WHILE)\b/i.test(sql)) return null;
  let depth = 0;
  let index = 2;
  while (index < sql.length) {
    const char = sql[index] as string;
    if (char === "'" || char === "[" || char === '"') {
      const close = char === "[" ? "]" : char;
      index += 1;
      while (index < sql.length && !(sql[index] === close && sql[index + 1] !== close)) {
        index += sql[index] === close ? 2 : 1;
      }
    } else if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth -= 1;
    } else if (
      depth === 0 &&
      /\s/.test(sql[index - 1] ?? "") &&
      TSQL_STATEMENT_START.test(sql.slice(index))
    ) {
      const begin = /^BEGIN\b(?!\s+(?:TRAN|TRANSACTION|TRY|CATCH|DISTRIBUTED)\b)\s*/i.exec(sql.slice(index));
      if (!begin) return { sql: sql.slice(index), offset: index };
      const offset = index + begin[0].length;
      return { sql: sql.slice(offset).replace(/\bEND$/i, ""), offset };
    }
    index += 1;
  }
  return null;
}

/** The body of a `DO` block: between its first `BEGIN` and its last `END`. */
function getDoBody(source: string): { text: string; offset: number } | null {
  const body = maskComments(source, "postgres");
  const begin = /\bBEGIN\b/i.exec(body);
  if (!begin) return null;
  const start = begin.index + begin[0].length;
  const ends = [...body.matchAll(/\bEND\b/gi)];
  const last = ends[ends.length - 1];
  const end = last === undefined || last.index < start ? body.length : last.index;
  return { text: body.slice(start, end), offset: start };
}

/** Statements that may stand in a common table expression and change rows. */
const CTE_WRITE = /^\s*(?:INSERT|UPDATE|DELETE|MERGE)\b/i;

/**
 * For `WITH name AS (...)[, ...] <statement>`, the common table expressions that change rows and the
 * statement after them, each with its offset; `null` when `sql` does not start that way.
 */
function getCteStatements(sql: string, dialect: SqlDialect): { sql: string; offset: number }[] | null {
  const head = /^WITH\s+(?:RECURSIVE\s+)?/i.exec(sql);
  if (!head) return null;
  let index = head[0].length;
  const statements: { sql: string; offset: number }[] = [];
  const cte = pattern(`^${IDENT}\\s*(?:\\([^)]*\\)\\s*)?AS\\s*(?:NOT\\s+)?(?:MATERIALIZED\\s+)?\\(`);
  for (;;) {
    const start = cte.exec(sql.slice(index));
    if (!start) return null;
    const offset = index + start[0].length;
    const close = findClosingParen(sql, offset - 1, dialect);
    if (close === -1) return null;
    const body = sql.slice(offset, close);
    if (CTE_WRITE.test(body)) statements.push({ sql: body, offset });
    const after = /^\s*(,)?\s*/.exec(sql.slice(close + 1)) as RegExpExecArray;
    index = close + 1 + after[0].length;
    if (after[1] === undefined) return [...statements, { sql: sql.slice(index), offset: index }];
  }
}

/**
 * Procedural wrappers whose inner statement is matched again: a T-SQL `IF <condition>`,
 * `WHILE <condition>`, `ELSE`, `BEGIN <statement>`, `BEGIN TRANSACTION <statement>`; in PL/pgSQL `IF ... THEN`, `ELSIF ... THEN`, `ELSE`, `BEGIN <statement>`,
 * `CASE ... WHEN ... THEN` and `FOR ... LOOP`.
 */
function getWrappedStatement(sql: string, dialect: SqlDialect): { sql: string; offset: number } | null {
  if (dialect === "sqlserver") {
    const body = getTsqlIfBody(sql);
    if (body !== null) return body;
    const opener = TSQL_INLINE_OPENER.exec(sql)?.[0].length ?? 0;
    if (opener > 0 && TSQL_STATEMENT_START.test(sql.slice(opener))) {
      return { sql: sql.slice(opener), offset: opener };
    }
  } else {
    const label = BLOCK_LABEL.exec(sql)?.[0].length ?? 0;
    // Splitting the rest again drops the blanks before it and keeps its line.
    if (label > 0) return { sql: sql.slice(label), offset: label };
    if (/^(?:IF|ELSIF|ELSEIF)\b/i.test(sql)) {
      // The `THEN` of a `CASE` in the condition's parentheses is not the one that ends it.
      const then = /\bTHEN\b/i.exec(blankParentheses(maskLiterals(sql, dialect)));
      if (then !== null) {
        const body = sql.slice(then.index + then[0].length).trimStart();
        return { sql: body, offset: sql.length - body.length };
      }
    }
    // `CASE ... WHEN ... THEN` and its later branches; `WHEN <name> THEN` may belong to an exception handler.
    const branch = /^(?:CASE\b.*?\b)?WHEN\b(.*?)\bTHEN\b\s*/is.exec(sql);
    if (branch && (/^CASE\b/i.test(sql) || !HANDLER_CONDITION.test(branch[1] as string))) {
      return { sql: sql.slice(branch[0].length), offset: branch[0].length };
    }
    const loop = /^(?:(?:FOR|FOREACH|WHILE)\b.*?\b)?LOOP\b\s*/is.exec(sql);
    if (loop) return { sql: sql.slice(loop[0].length), offset: loop[0].length };
  }
  const wrapper =
    /^(?:ELSE|BEGIN\s+(?:TRY|CATCH)|BEGIN(?!\s+(?:TRAN|TRANSACTION|TRY|CATCH|DISTRIBUTED|WORK|ISOLATION)\b))\s+(?=\S)/i.exec(
      sql,
    );
  return wrapper ? { sql: sql.slice(wrapper[0].length), offset: wrapper[0].length } : null;
}

/** The table that `SELECT ... INTO <table>` creates (group 1); in PL/pgSQL `INTO` fills a variable instead. */
function matchSelectInto(sql: string, dialect: SqlDialect, context: MatchContext): RegExpExecArray | null {
  if (!/^SELECT\b/i.test(sql) || (dialect === "postgres" && context.isNested)) return null;
  const into = SELECT_INTO.exec(blankParentheses(maskLiterals(sql, dialect)));
  return into && INTO_TABLE.exec(sql.slice(into[0].length));
}

/** A statement nobody read: dynamic SQL that does not show itself, or one nested too deep. */
export const UNREADABLE_SQL: RuleMatch = rule(
  "unreadable-sql",
  null,
  "dynamic SQL",
  "runs SQL built at run time that the script does not show: check by hand what it does to the schema and the data",
);

/**
 * The text of dynamic SQL, matched again. A text built at run time is matched as far as its literals
 * show it; when they show a statement that the rules do not know, the finding says that nobody read it.
 */
function matchDynamicSql(dynamic: DynamicSql, dialect: SqlDialect, context: MatchContext): StatementMatch[] {
  if (dynamic.kind === "literal") return [{ kind: "nested", sql: dynamic.literal.text, offset: null }];
  const sketch = sketchDynamicSql(dynamic.text, dialect);
  const statements = sketch === null ? [] : splitStatements(sketch, dialect);
  const isKnown = (sql: string) =>
    HARMLESS_DYNAMIC_SQL.test(sql) ||
    matchStatement(sql, dialect, { ...context, isNested: true, runsResult: false }).length > 0;
  const known = statements.filter(({ sql }) => isKnown(sql));
  if (sketch === null || known.length === 0) return [UNREADABLE_SQL];
  const nested: StatementMatch = { kind: "nested", sql: sketch, offset: null };
  return known.length === statements.length ? [nested] : [nested, UNREADABLE_SQL];
}

/**
 * Matches one statement (comment-masked, without its `;`) against the rule set. Returns zero or
 * more matches; a statement no rule knows returns none.
 */
export function matchStatement(sql: string, dialect: SqlDialect, context: MatchContext): StatementMatch[] {
  if (context.runsResult) {
    const itself = matchStatement(sql, dialect, { ...context, runsResult: false });
    return [
      ...itself,
      ...readQueriedSql(sql, dialect).flatMap((dynamic) => matchDynamicSql(dynamic, dialect, context)),
    ];
  }
  if (INCLUDE_LINE.test(sql)) {
    const path = sql.replace(/^\S+\s+/, "");
    const message = `runs the file ${path}, which is not read here: check by hand what it does to the schema and the data`;
    return [rule("unreadable-sql", null, path, message)];
  }
  const identityInsert = IDENTITY_INSERT.exec(sql);
  if (identityInsert) {
    const table = parseName(identityInsert[1] as string, dialect);
    return [
      { kind: "identity-insert", table, isEnabled: (identityInsert[2] as string).toUpperCase() === "ON" },
    ];
  }
  // A PL/pgSQL exception handler (`EXCEPTION WHEN ... THEN`) only runs when the block failed.
  if (dialect === "postgres" && /^EXCEPTION\b/i.test(sql)) return [];
  const wrapped = getWrappedStatement(sql, dialect);
  if (wrapped !== null) return [{ kind: "nested", ...wrapped }];
  const cteStatements = getCteStatements(sql, dialect);
  if (cteStatements !== null) return cteStatements.map((statement) => ({ kind: "nested", ...statement }));
  const dynamic = findDynamicSql(sql, dialect, context.isNested === true);
  if (dynamic) return matchDynamicSql(dynamic, dialect, context);
  if (dialect === "postgres") {
    const doBlock = DO_BLOCK.exec(sql);
    if (doBlock) {
      const tagLength = (doBlock[1] as string).length;
      const bodyStart = sql.indexOf(doBlock[1] as string) + tagLength;
      const body = getDoBody(doBlock[2] as string);
      return body ? [{ kind: "nested", sql: body.text, offset: bodyStart + body.offset }] : [];
    }
    // The body may also be a plain string (`DO 'BEGIN ... END'`).
    if (/^DO\b/i.test(sql)) return [UNREADABLE_SQL];
  }

  const schema = CREATE_SCHEMA.exec(sql);
  if (schema) {
    const name = unquoteIdentifier(schema[1] as string);
    return [rule("create-schema", null, name, `creates schema ${name}; old builds do not use it`)];
  }
  const table = CREATE_TABLE.exec(sql) ?? matchSelectInto(sql, dialect, context);
  if (table) {
    const name = parseName(table[1] as string, dialect);
    return [
      rule("create-table", name, name.display, `creates table ${name.display}; old builds do not use it`),
    ];
  }
  const index = CREATE_INDEX.exec(sql);
  if (index) {
    const name = parseName(index[2] as string, dialect);
    return [matchNewIndex(name, index[1] !== undefined)];
  }
  const dropTable = DROP_TABLE.exec(sql);
  if (dropTable) {
    return [...(dropTable[1] as string).matchAll(new RegExp(NAME, "g"))].map((nameMatch) => {
      const name = parseName(nameMatch[0], dialect);
      return rule("drop-table", name, name.display, `drops table ${name.display}: old builds still use it`);
    });
  }
  const dropObject = DROP_OBJECT.exec(sql);
  if (dropObject) {
    const kind = getObjectKind(dropObject[1] as string);
    // A schema dropped with everything in it is not redefined by creating an empty one.
    const isCascade = kind === "schema" && /\bCASCADE$/i.test(sql);
    return readListedNames(dropObject[2] as string, dialect).flatMap(({ name, rest }) => {
      if (name === null) return [unreadableName(`DROP ${kind}`)];
      if (isSessionName(name, dialect)) return [];
      const message = `drops ${kind} ${name.display}: old builds may still use it`;
      return [
        {
          ...rule("drop-object", null, name.display, message),
          droppedObject: getObjectRef({ kind, name, rest, dialect }),
          ...(isCascade ? { isCascade } : {}),
        },
      ];
    });
  }
  if (dialect === "postgres") {
    const objectRename = OBJECT_RENAME.exec(sql);
    if (objectRename) return [matchObjectRename(objectRename, dialect)];
    const unjudged = UNJUDGED.exec(sql);
    if (unjudged) {
      const action = unjudged[1] === undefined ? "renames or moves sequence" : "drops extension";
      const { display } = parseName(unjudged[5] as string, dialect);
      const message = `${action} ${display}: check by hand that no old build uses it`;
      return [rule("unreadable-sql", null, display, message)];
    }
    const domain = DOMAIN_TIGHTENED.exec(sql);
    if (domain) {
      const name = parseName(domain[1] as string, dialect);
      const message = `adds a rule to domain ${name.display}: existing rows of its columns must satisfy it, and old builds that write values breaking it start failing`;
      const changedObject = getObjectRef({ kind: "domain", name, rest: "", dialect });
      return [{ ...rule("add-constraint", null, name.display, message), changedObject }];
    }
    const partChange = PART_CHANGE.exec(sql);
    if (partChange) {
      const kind = getObjectKind((partChange[1] ?? partChange[3]) as string);
      const name = parseName((partChange[2] ?? partChange[4]) as string, dialect);
      const message = `changes a column or attribute of ${kind} ${name.display}: check by hand that no old build uses it`;
      const changedObject = getObjectRef({ kind, name, rest: "", dialect });
      return [{ ...rule("unreadable-sql", null, name.display, message), changedObject }];
    }
    const reset = matchSequenceReset(sql, dialect);
    if (reset !== null) return [reset];
  }
  const alterTable = ALTER_TABLE.exec(sql);
  if (alterTable) {
    const matches = matchAlterTable(alterTable[1] as string, alterTable[2] as string, dialect);
    if (!/^ALTER\s+FOREIGN\b/i.test(sql)) return matches;
    const name = parseName(alterTable[1] as string, dialect);
    const changedObject = getObjectRef({ kind: "foreign table", name, rest: "", dialect });
    return matches.map((match) => ({ ...match, changedObject }));
  }
  const alterType = ALTER_TYPE.exec(sql);
  if (alterType && dialect === "postgres") {
    const name = parseName(alterType[1] as string, dialect);
    const match =
      (alterType[2] as string).toUpperCase() === "ADD"
        ? rule(
            "enum-value-added",
            null,
            name.display,
            `adds a value to enum ${name.display}: once a row holds it, an old build that maps the enum fails to read it after a rollback`,
          )
        : rule(
            "enum-value-renamed",
            null,
            name.display,
            `renames a value of enum ${name.display}: old builds still use the old value`,
          );
    return [{ ...match, changedObject: getObjectRef({ kind: "type", name, rest: "", dialect }) }];
  }
  const transfer = SCHEMA_TRANSFER.exec(sql);
  if (transfer) {
    return [matchMove(parseName(transfer[2] as string, dialect), transfer[1] as string, dialect)];
  }
  const spRename = SP_RENAME.exec(sql);
  if (spRename) return matchSpRename(spRename, dialect);
  const truncate = TRUNCATE.exec(sql);
  if (truncate) {
    return readListedNames(truncate[1] as string, dialect).map(({ name }) => {
      if (name === null) return unreadableName("TRUNCATE");
      const message = `deletes every row of ${name.display}; old builds lose the data they rely on`;
      return rule("truncate", name, name.display, message);
    });
  }
  if (dialect === "sqlserver" && TSQL_UPDATE_STATISTICS.test(sql)) return [];
  const update = UPDATE.exec(sql);
  if (update) {
    const name = resolveAlias(parseName(update[1] as string, dialect), sql, dialect);
    return [
      rule(
        "update-data",
        name,
        name.display,
        `updates existing rows of ${name.display}: old builds keep running on the changed data, and a rollback does not undo it`,
      ),
    ];
  }
  const remove = DELETE.exec(sql);
  if (remove) {
    const name = resolveAlias(parseName(remove[1] as string, dialect), sql, dialect);
    return [
      rule(
        "delete-data",
        name,
        name.display,
        `deletes rows of ${name.display}: old builds may still need them, and a rollback does not restore them`,
      ),
    ];
  }
  const merge = MERGE.exec(sql);
  if (merge) {
    const name = parseName(merge[1] as string, dialect);
    return [
      rule(
        "merge-data",
        name,
        name.display,
        `merges data into ${name.display}: existing rows may change, and a rollback does not undo it`,
      ),
    ];
  }
  const insert = INSERT.exec(sql);
  if (insert) return matchInsert({ sql, match: insert, dialect, context });
  const known = KNOWN_STATEMENT.exec(sql) ?? KNOWN_RENAME.exec(sql);
  const subject = known?.slice(1).find((part) => part !== undefined);
  return subject === undefined ? [] : [unreadableName(subject)];
}
