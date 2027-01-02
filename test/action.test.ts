import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const action = read("../action.yml");
const release = read("../.github/workflows/release.yml");

/** The shell script of one step of the composite action. */
function getStepScript(name: string): string {
  const step = action.slice(action.indexOf(`    - name: ${name}\n`));
  const lines = step.slice(step.indexOf("      run: |\n")).split("\n").slice(1);
  const end = lines.findIndex((line) => line !== "" && !line.startsWith("        "));
  return lines
    .slice(0, end === -1 ? lines.length : end)
    .map((line) => line.slice(8))
    .join("\n");
}

/**
 * Stands in for the GitHub CLI: lists the comments of FAKE_GH_COMMENTS through the `--jq` filter it was given,
 * as `gh api --jq` does, and records every write (method, path, body) as one JSON line in FAKE_GH_LOG.
 */
const FAKE_GH = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const args = process.argv.slice(2);
const valueOf = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const method = valueOf("--method") ?? "GET";
const path = args.find((arg) => arg.startsWith("repos/"));
if (method === "GET") {
  // Nothing to filter: no jq needed.
  if (JSON.parse(readFileSync(process.env.FAKE_GH_COMMENTS, "utf8")).length === 0) process.exit(0);
  process.stdout.write(execFileSync("jq", ["-r", valueOf("--jq"), process.env.FAKE_GH_COMMENTS], { encoding: "utf8" }));
} else {
  const body = readFileSync(valueOf("-F").replace(/^body=@/, ""), "utf8");
  appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify({ method, path, body }) + "\\n");
}
`;

const hasJq = spawnSync("jq", ["--version"]).status === 0;
const MARKER = "<!-- softure-compat:default -->";
type Comment = { id: number; body: string; user: { type: string }; author_association: string };
type Write = { method: string; path: string; body: string };

describe("the action's report comment", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "compat-action-"));
    writeFileSync(join(dir, "gh"), FAKE_GH);
    chmodSync(join(dir, "gh"), 0o755);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** Runs the comment step as the runner does and returns what it wrote to the pull request. */
  function comment(report: string | null, comments: Comment[] = []): Write[] {
    const log = join(dir, "gh.log");
    writeFileSync(join(dir, "report.md"), report ?? "");
    writeFileSync(join(dir, "comments.json"), JSON.stringify(comments));
    writeFileSync(join(dir, "step.sh"), getStepScript("Comment the report on the pull request"));
    execFileSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", join(dir, "step.sh")], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        RUNNER_TEMP: dir,
        REPORT: report === null ? "" : join(dir, "report.md"),
        PR_NUMBER: "7",
        COMMENT_KEY: "default",
        RUN_URL: "https://example.com/run/1",
        GITHUB_REPOSITORY: "acme/shop",
        FAKE_GH_COMMENTS: join(dir, "comments.json"),
        FAKE_GH_LOG: log,
      },
    });
    if (!existsSync(log)) return [];
    return readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Write);
  }

  const bySomeone = (id: number, user: string, association: string): Comment => ({
    id,
    body: `${MARKER}\nan older report`,
    user: { type: user },
    author_association: association,
  });

  it("posts a new comment that starts with the marker and holds the report", () => {
    expect(comment("# Backward compatibility\n")).toEqual([
      {
        method: "POST",
        path: "repos/acme/shop/issues/7/comments",
        body: `${MARKER}\n# Backward compatibility\n\n<sub>[softure-compat run](https://example.com/run/1)</sub>\n`,
      },
    ]);
  });

  it.skipIf(!hasJq)("replaces an older report when the check could not run, and posts nothing new", () => {
    expect(comment(null)).toEqual([]);
    expect(comment(null, [bySomeone(5, "Bot", "NONE")])).toEqual([
      {
        method: "PATCH",
        path: "repos/acme/shop/issues/comments/5",
        body: `${MARKER}\n## Backward compatibility\n\nThe check could not run on the latest push; see the [job log](https://example.com/run/1).\n`,
      },
    ]);
  });

  it("closes a code block that the cut of a long report left open", () => {
    const report = `# Backward compatibility\n\n  \`\`\`text\n  short\n  \`\`\`\n\n  \`\`\`\`text\n${"  a line of output\n  ```\n".repeat(4000)}  \`\`\`\`\n`;
    const [{ body }] = comment(report) as [Write];
    expect(body).toContain("\n  ````\n\n\n_The report is longer than a comment allows");
  });

  it("closes a folded section that the cut of a long report left open, before the note about the cut", () => {
    const finding = "- **openapi / api** `endpoint-added` GET /api/things: a new endpoint";
    const report = [
      "# Backward compatibility",
      "",
      "<details><summary>All safe findings</summary>",
      "",
      ...Array.from({ length: 1200 }, () => finding),
      "",
      "</details>",
      "",
    ].join("\n");
    const [{ body }] = comment(report) as [Write];
    expect(Buffer.byteLength(body)).toBeLessThan(65_536);
    expect(
      body.endsWith(
        `${finding}\n\n</details>\n\n\n_The report is longer than a comment allows; read it in full in the [job summary](https://example.com/run/1)._\n`,
      ),
    ).toBe(true);
  });

  it("adds no closing tag when the cut leaves no folded section open", () => {
    const line = "- **seed / db** `update-data` Pets: a row changed";
    const report = ["# Backward compatibility", "", ...Array.from({ length: 1500 }, () => line), ""].join(
      "\n",
    );
    const [{ body }] = comment(report) as [Write];
    expect(body).not.toContain("</details>");
    expect(body).toContain("_The report is longer than a comment allows");
  });

  describe.skipIf(!hasJq)("with jq to apply the filter the step gives the GitHub CLI", () => {
    it.each([
      ["a bot", "Bot", "NONE"],
      ["the owner of the repository", "User", "OWNER"],
      ["a member of the organization", "User", "MEMBER"],
      ["a collaborator", "User", "COLLABORATOR"],
    ])("updates the comment that %s started with the marker", (_who, user, association) => {
      const writes = comment("report\n", [bySomeone(41, user, association)]);
      expect(writes.map(({ method, path }) => [method, path])).toEqual([
        ["PATCH", "repos/acme/shop/issues/comments/41"],
      ]);
    });

    it.each([["NONE"], ["CONTRIBUTOR"], ["FIRST_TIME_CONTRIBUTOR"]])(
      "never takes a comment of an outside user (%s) for the report, even when it starts with the marker",
      (association) => {
        const writes = comment("report\n", [
          bySomeone(40, "User", association),
          bySomeone(41, "Bot", "NONE"),
        ]);
        expect(writes.map(({ method, path }) => [method, path])).toEqual([
          ["PATCH", "repos/acme/shop/issues/comments/41"],
        ]);
        expect(comment("report\n", [bySomeone(40, "User", association)]).at(-1)).toMatchObject({
          method: "POST",
          path: "repos/acme/shop/issues/7/comments",
        });
      },
    );
  });
});

describe("the action's check step", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "compat-action-check-"));
    writeFileSync(
      join(dir, "npx"),
      '#!/usr/bin/env bash\nprintf "%s\\n" "$@" > "$FAKE_NPX_LOG"\nif [ -n "$FAKE_NPX_REPORT" ]; then while [ "$1" != --output ]; do shift; done; echo report > "$2"; fi\nexit "$FAKE_NPX_EXIT"\n',
    );
    chmodSync(join(dir, "npx"), 0o755);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** Runs the check step as the runner does; returns the arguments `npx` got and the outputs of the step. */
  function check(inputs: Record<string, string> = {}, exitCode = 0) {
    writeFileSync(join(dir, "step.sh"), getStepScript("Run softure-compat check"));
    execFileSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", join(dir, "step.sh")], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        RUNNER_TEMP: dir,
        GITHUB_OUTPUT: join(dir, "output"),
        GITHUB_STEP_SUMMARY: join(dir, "summary"),
        COMPAT_ACTION_PATH: fileURLToPath(new URL("..", import.meta.url)),
        COMPAT_BASE: "",
        COMPAT_REVISION: "",
        COMPAT_FAIL_ON: "",
        COMPAT_CONFIG: "",
        COMPAT_ARGS: "",
        COMPAT_PACKAGE: "",
        FAKE_NPX_REPORT: "",
        ...inputs,
        FAKE_NPX_LOG: join(dir, "npx.log"),
        FAKE_NPX_EXIT: String(exitCode),
      },
    });
    const args = readFileSync(join(dir, "npx.log"), "utf8").trimEnd().split("\n");
    // What comes after the report paths, which every run gets.
    return {
      args: args.slice(args.indexOf("--log-dir") + 2),
      all: args,
      output: readFileSync(join(dir, "output"), "utf8"),
    };
  }

  it("passes every flag of a multi-line args input", () => {
    const { args } = check({
      COMPAT_ARGS: "--allow-incomplete\n--require  openapi,sql-migrations\n--no-download\n",
    });
    expect(args).toEqual(["--allow-incomplete", "--require", "openapi,sql-migrations", "--no-download"]);
  });

  it("passes inputs that are set and leaves out empty ones", () => {
    expect(check().args).toEqual([]);
    expect(
      check({ COMPAT_BASE: "latest-tag:v*", COMPAT_FAIL_ON: "never", COMPAT_ARGS: "--no-download" }).args,
    ).toEqual(["--base", "latest-tag:v*", "--fail-on", "never", "--no-download"]);
  });

  it("keeps the exit code of the CLI for the gate step", () => {
    expect(check({ FAKE_NPX_REPORT: "1" }, 1).output).toContain("exit-code=1\n");
  });

  it("does not call a CLI that never ran a failed gate", () => {
    expect(check({}, 1).output).toContain("exit-code=2\n");
  });

  it("keeps the reports of two checks in one job apart", () => {
    const getReport = () => /^report=(.+)$/m.exec(check({ FAKE_NPX_REPORT: "1" }).output)?.[1] ?? "";
    const first = getReport();
    rmSync(join(dir, "output"));
    const second = getReport();
    expect(second).not.toBe(first);
    expect(existsSync(first) && existsSync(second)).toBe(true);
  });

  it("uploads the report in both forms with the logs", () => {
    const step = action.slice(action.indexOf("uses: actions/upload-artifact@"));
    const paths = step.slice(step.indexOf("path: |\n"), step.indexOf("if-no-files-found:"));
    expect([...paths.matchAll(/outputs\.([a-z-]+)/g)].map((match) => match[1])).toEqual([
      "report",
      "json-report",
      "log-dir",
    ]);
  });

  const { version } = JSON.parse(read("../package.json")) as { version: string };
  it.each([
    ["", `@softure-ai/compat@${version}`],
    ["0.14.1", "@softure-ai/compat@0.14.1"],
    ["^0.14.0", "@softure-ai/compat@^0.14.0"],
    ["next", "@softure-ai/compat@next"],
    ["@softure-ai/compat@0.14.1", "@softure-ai/compat@0.14.1"],
    ["./compat.tgz", "./compat.tgz"],
    ["compat.tgz", "compat.tgz"],
    ["https://example.com/compat.tgz", "https://example.com/compat.tgz"],
  ])("runs the package input %j as %s", (input, expected) => {
    expect(check({ COMPAT_PACKAGE: input }).all).toContain(`--package=${expected}`);
  });
});

describe("the release workflow", () => {
  /** The text of one job, from its key to the next job. */
  function getJob(name: string): string {
    const jobs = release.slice(release.indexOf("\njobs:\n"));
    const start = jobs.indexOf(`\n  ${name}:\n`);
    const next = jobs.slice(start + 1).search(/\n {2}[a-z-]+:\n/);
    return jobs.slice(start, next === -1 ? undefined : start + 1 + next);
  }

  it.each(["publish-npm", "publish-github"])(
    "runs no install script and keeps no git credentials in %s",
    (job) => {
      const text = getJob(job);
      expect(text).toContain("write");
      expect(text).toMatch(
        /uses: actions\/checkout@[0-9a-f]{40} # v[\d.]+\n {8}with:\n {10}persist-credentials: false\n/,
      );
      const installs = [...text.matchAll(/^ {6}- run: (npm ci.*)$/gm)].map((match) => match[1]);
      expect(installs).toEqual(["npm ci --ignore-scripts"]);
    },
  );

  /** The steps of `validate` that come after the lookup of what is not released yet. */
  const gatedSteps = getJob("validate")
    .split(/\n(?= {6}- )/)
    .slice(1)
    .filter((_step, index, steps) => index > steps.findIndex((step) => step.includes("id: pending")));

  it("runs every gate, and only then packs, when a release is pending", () => {
    const commands = gatedSteps.flatMap((step) => /run: (npm .+)$/m.exec(step)?.[1] ?? []);
    expect(commands).toEqual([
      "npm ci",
      "npm run typecheck",
      "npm run lint",
      "npm test",
      "npm run build",
      "npm run test:pack",
      "npm pack",
    ]);
  });

  it("gates and publishes on the same answer, so nothing goes out without the gates", () => {
    const conditions = gatedSteps.map((step) => /^ {8}if: (.+)$/m.exec(step)?.[1]);
    expect(new Set(conditions)).toEqual(new Set(["steps.pending.outputs.release == 'true'"]));
    expect(getJob("validate")).toContain("release: ${{ steps.pending.outputs.release }}");
    expect(getJob("publish-npm")).toContain("if: needs.validate.outputs.release == 'true'\n");
  });

  it.each([
    ["nothing when npm and GitHub both have the version", 0, 0, "false"],
    ["a release when npm does not have it, or does not answer", 1, 0, "true"],
    ["a release when GitHub does not have it, or does not answer", 0, 1, "true"],
  ])("finds %s", (_what, npmExit, ghExit, expected) => {
    const dir = mkdtempSync(join(tmpdir(), "compat-release-"));
    try {
      for (const [name, exitCode] of [
        ["npm", npmExit],
        ["gh", ghExit],
      ] as const) {
        writeFileSync(join(dir, name), `#!/usr/bin/env bash\nexit ${exitCode}\n`);
        chmodSync(join(dir, name), 0o755);
      }
      const step = release.slice(release.indexOf("        id: pending\n"));
      const lines = step.slice(step.indexOf("        run: |\n")).split("\n").slice(1);
      const end = lines.findIndex((line) => !line.startsWith("          "));
      writeFileSync(
        join(dir, "step.sh"),
        lines
          .slice(0, end)
          .map((line) => line.slice(10))
          .join("\n"),
      );
      execFileSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", join(dir, "step.sh")], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${dir}:${process.env.PATH}`,
          GITHUB_OUTPUT: join(dir, "output"),
          PACKAGE: "@softure-ai/compat",
          VERSION: "1.2.3",
        },
      });
      expect(readFileSync(join(dir, "output"), "utf8")).toBe(`release=${expected}\n`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
