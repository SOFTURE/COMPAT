import type { BaseColumns } from "./added-columns.js";
import type { BaseDefaults } from "./dropped-defaults.js";
import type { ObjectList } from "./object-list.js";
import type { ObjectRef, RuleMatch } from "./rules.js";

/**
 * What one migration of the base leaves behind that may or may not have run in production: its file stood outside the
 * source. The migrations that follow it must not take what it made for something new.
 */
export type PossibleMigration = {
  /** The new migration with the same text, for which these things are its own; `null` when there is none. */
  migration: string | null;
  tables: ReadonlySet<string>;
  columns: BaseColumns;
  objects: ObjectList;
};

/** Everything that migrations other than the one that is read may have made in production already. */
export class PossibleBase {
  readonly #migrations: PossibleMigration[];

  constructor(migrations: PossibleMigration[] = []) {
    this.#migrations = migrations;
  }

  #isMadeByOther(reader: string, isMade: (made: PossibleMigration) => boolean): boolean {
    return this.#migrations.some((made) => made.migration !== reader && isMade(made));
  }

  /** `reader` is the id of the migration that is read. */
  hasTable(reader: string, key: string): boolean {
    return this.#isMadeByOther(reader, ({ tables }) => tables.has(key));
  }

  hasColumn(reader: string, { table, column }: RuleMatch): boolean {
    if (table === null || column === undefined) return false;
    return this.#isMadeByOther(
      reader,
      ({ columns }) => columns.get(table.key)?.has(column.toLowerCase()) === true,
    );
  }

  hasObject(reader: string, object: ObjectRef): boolean {
    return this.#isMadeByOther(reader, ({ objects }) => objects.has(object));
  }
}

/** The defaults of the base and those that migrations may have added; only the base shows that one is gone. */
export function addPossibleDefaults(base: BaseDefaults, possible: BaseDefaults[]): BaseDefaults {
  const merged = new Map([...base].map(([key, defaults]) => [key, new Map(defaults)]));
  for (const [key, defaults] of possible.flatMap((tables) => [...tables])) {
    const table = merged.get(key) ?? new Map<string, string | null>();
    merged.set(key, table);
    for (const [constraint, column] of defaults) {
      if (column !== null) table.set(constraint, table.get(constraint) ?? column);
    }
  }
  return merged;
}
