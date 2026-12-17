import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export type Commit = {
  /** File path to content; `null` deletes the file. */
  files: Record<string, string | Buffer | null>;
  tag?: string;
};

export type TestRepo = { dir: string; git(...args: string[]): string; cleanup(): void };

export function createRepo(commits: Commit[]): TestRepo {
  const dir = mkdtempSync(join(tmpdir(), "compat-test-repo-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
    });
  git("init", "-q", "-b", "main");
  for (const commit of commits) {
    // One `git add` and one `git rm` per commit, not one per file: every git child costs a process
    // start, and a fixture of a dozen files made a setup hook overrun its budget on a loaded runner (#166).
    const added: string[] = [];
    const removed: string[] = [];
    for (const [path, content] of Object.entries(commit.files)) {
      if (content === null) {
        removed.push(path);
        continue;
      }
      const fullPath = join(dir, path);
      mkdirSync(dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, content);
      added.push(path);
    }
    if (removed.length > 0) git("rm", "-q", "--", ...removed);
    if (added.length > 0) git("add", "--", ...added);
    git("commit", "-q", "--allow-empty", "-m", commit.tag ?? "commit");
    if (commit.tag) git("tag", commit.tag);
  }
  return { dir, git, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export function writeRepoFile(repo: TestRepo, path: string, content: string): void {
  const fullPath = join(repo.dir, path);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content);
}
