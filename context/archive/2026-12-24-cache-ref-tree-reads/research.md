# Research: cache-ref-tree-reads

- Reproduced on a 4-core container: "move to a source that had a file" 42 s, "move into a folder of a source that had a
  file" 26 s, the other ways 3 s each; the file 98 s.
- The two slow ways keep 16 sources whose base files stood in `other/<source>/`, all named `V1__init.sql` and
  `V2__more.sql`. For each source, `findMovedPrefix` (`src/layers/sql-migrations/sources.ts`) finds the same names in
  every other `other/*/` folder and compares each candidate with `hasSameText`, and `pairMovedFiles` and the read loop
  compare again: the same base and revision files are read hundreds of times.
- `RefTree.readFile` (`src/git/ref-tree.ts`) spawns `git cat-file blob` on every call; nothing is cached, while
  `listFiles` and `materialize` already are. Same-named migrations in many folders (Flyway `V1__init.sql`) are common
  in real repositories too, so this is a run-time cost for consumers, not only a slow test.
- A commit is immutable, so a read can be cached per tree for the life of the run.
