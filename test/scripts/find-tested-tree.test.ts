import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PINNED_OASDIFF } from "../../src/layers/openapi/oasdiff-download.js";

const SCRIPT = fileURLToPath(new URL("../../scripts/find-tested-tree.sh", import.meta.url));
const ci = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");

/** Stands in for the GitHub CLI: answers the two reads with the lines the `--jq` filters of the script would print. */
const FAKE_GH = `#!/usr/bin/env bash
case "$2" in
  */pulls) [ "$FAKE_PULLS" = error ] && exit 1; printf '%s\\n' "$FAKE_PULLS" ;;
  */runs\\?head_sha="$FAKE_HEAD"\\&event=pull_request*) [ "$FAKE_RUN" = error ] && exit 1; printf '%s\\n' "$FAKE_RUN" ;;
  *) exit 1 ;;
esac
`;

describe("find-tested-tree.sh", () => {
  let dir: string;
  let repo: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "compat-tested-tree-"));
    repo = join(dir, "repo");
    mkdirSync(repo);
    writeFileSync(join(dir, "gh"), FAKE_GH);
    chmodSync(join(dir, "gh"), 0o755);
    git("init", "-q", "-b", "master");
    commit("base.txt", "base");
    git("switch", "-q", "-c", "topic");
    commit("topic.txt", "topic");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function git(...args: string[]): string {
    const identity = ["-c", "user.name=ci", "-c", "user.email=ci@example.com", "-c", "commit.gpgsign=false"];
    return execFileSync("git", [...identity, ...args], { cwd: repo, encoding: "utf8" }).trim();
  }

  function commit(file: string, content: string): void {
    writeFileSync(join(repo, file), content);
    git("add", "-A");
    git("commit", "-qm", `${file}: ${content}`);
  }

  function mergeTopic(): void {
    git("switch", "-q", "master");
    git("merge", "-q", "--no-ff", "--no-edit", "topic");
  }

  /** What the script answers for the tip of master; `head` and `merge` stand for their commits in `pulls`. */
  function findTested(answers: { pulls?: string; run?: string } = {}): string {
    const head = git("rev-parse", "topic");
    const merge = git("rev-parse", "master");
    const output = join(dir, "output");
    rmSync(output, { force: true });
    execFileSync(SCRIPT, [merge], {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        GITHUB_REPOSITORY: "acme/shop",
        GITHUB_OUTPUT: output,
        MAIN_BRANCH: "master",
        FAKE_HEAD: head,
        FAKE_PULLS: (answers.pulls ?? "master head merge").replace("head", head).replace("merge", merge),
        FAKE_RUN: answers.run ?? "completed success 1",
      },
    });
    return readFileSync(output, "utf8");
  }

  it("finds the tree tested when the merge adds nothing to a green pull request head", () => {
    mergeTopic();
    expect(findTested()).toBe("tested=true\n");
  });

  it("finds it tested when the head goes on from a branch that was merged before", () => {
    mergeTopic();
    git("switch", "-q", "topic");
    commit("topic.txt", "more");
    mergeTopic();
    expect(findTested()).toBe("tested=true\n");
  });

  it("asks for a full run when the main branch brought a change of its own", () => {
    git("switch", "-q", "master");
    commit("other.txt", "other");
    mergeTopic();
    expect(findTested()).toBe("tested=false\n");
  });

  it("asks for a full run when the head may have been tested with a change reverted since", () => {
    git("switch", "-q", "master");
    commit("base.txt", "changed");
    commit("base.txt", "base");
    mergeTopic();
    expect(git("rev-parse", "master^{tree}")).toBe(git("rev-parse", "topic^{tree}"));
    expect(findTested()).toBe("tested=false\n");
  });

  it("asks for a full run for a commit pushed without a pull request", () => {
    mergeTopic();
    commit("direct.txt", "direct");
    expect(findTested()).toBe("tested=false\n");
  });

  it.each([
    ["CI failed", { run: "completed failure 1" }],
    ["CI has not finished", { run: "in_progress null 1" }],
    ["CI passed only on a re-run", { run: "completed success 2" }],
    ["there is no CI run", { run: "null null null" }],
    ["the runs cannot be read", { run: "error" }],
    ["the pull request cannot be read", { pulls: "error" }],
    ["no pull request has this head", { pulls: "" }],
    ["the pull request targets another branch", { pulls: "next head merge" }],
    ["another commit merged the pull request", { pulls: "master head 0000000" }],
    ["two pull requests share the head", { pulls: "master head merge\nnext head null" }],
  ])("asks for a full run when %s", (_reason, answers) => {
    mergeTopic();
    expect(findTested(answers)).toBe("tested=false\n");
  });
});

describe("the CI workflow", () => {
  const getJob = (name: string) => new RegExp(`\\n {2}${name}:\\n(?: {4}.*\\n|\\n)+`).exec(ci)?.[0] ?? "";

  it.each(["gates", "action"])("skips %s only on a positive answer of the lookup", (job) => {
    expect(getJob(job)).toContain("    needs: lookup\n");
    expect(getJob(job)).toMatch(
      /^ {4}if: \$\{\{ !cancelled\(\) && needs\.lookup\.outputs\.tested != 'true' \}\}/m,
    );
  });

  it("asks the lookup only on a push, so a pull request and a manual run test in full", () => {
    expect(getJob("lookup")).toContain("    if: github.event_name == 'push'\n");
  });

  it("keys the oasdiff cache by the file that pins the version it installs", () => {
    const keyFile = /cache-dependency-path: (.+)$/m.exec(getJob("gates"))?.[1];
    expect(keyFile).toBe("src/layers/openapi/oasdiff-download.ts");
    expect(getJob("gates")).toContain(
      `run: go install github.com/oasdiff/oasdiff@v${PINNED_OASDIFF.version}\n`,
    );
  });

  it("compiles oasdiff from source for a release", () => {
    const release = readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8");
    const setup = release.slice(
      release.indexOf("uses: actions/setup-go@"),
      release.indexOf("name: Install oasdiff"),
    );
    expect(setup).toContain("          cache: false\n");
    expect(release).not.toContain("actions/cache");
  });

  it("checks the context contract on every run", () => {
    expect(getJob("context-doctor")).not.toMatch(/^ {4}(needs|if):/m);
  });
});
