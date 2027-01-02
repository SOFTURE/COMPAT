import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getBilledMinutes,
  getListRate,
  getWorkflowName,
  type Job,
  renderReport,
  summarizeUsage,
} from "../../scripts/measure-ci-usage.js";

const START = "2027-01-01T00:00:00Z";

function buildJob(seconds: number, overrides: Partial<Job> = {}): Job {
  return {
    workflow: "CI",
    name: "gates",
    event: "push",
    attempt: 1,
    conclusion: "success",
    label: "ubuntu-latest",
    startedAt: START,
    completedAt: new Date(Date.parse(START) + seconds * 1000).toISOString(),
    ...overrides,
  };
}

describe("getBilledMinutes", () => {
  it("rounds every started minute up and counts a job that never ran as zero", () => {
    expect([1, 60, 61].map((seconds) => getBilledMinutes(buildJob(seconds)))).toEqual([1, 1, 2]);
    expect(getBilledMinutes(buildJob(0))).toBe(0);
    // GitHub stamps a skipped job with a completion before its start.
    expect(getBilledMinutes(buildJob(-1, { conclusion: "skipped" }))).toBe(0);
  });
});

describe("getListRate", () => {
  it("knows GitHub-hosted labels and scales Ubicloud by its size", () => {
    expect(["ubuntu-slim", "ubuntu-24.04", "ubuntu-24.04-arm", "macos-15"].map(getListRate)).toEqual([
      0.002, 0.006, 0.005, 0.062,
    ]);
    expect(["ubicloud", "ubicloud-standard-8", "ubicloud-standard-4-arm"].map(getListRate)).toEqual([
      0.002, 0.008, 0.004,
    ]);
    expect(getListRate("self-hosted, linux")).toBeNull();
  });
});

describe("getWorkflowName", () => {
  it("names a dynamic run after its feature, not its pull request", () => {
    const path = "dynamic/github-code-scanning/codeql";
    expect(getWorkflowName({ name: "PR #1", event: "dynamic", path })).toBe("codeql");
    expect(getWorkflowName({ name: "CI", event: "push", path: ".github/workflows/ci.yml" })).toBe("CI");
  });
});

describe("summarizeUsage", () => {
  it("groups by workflow, job and runner, largest first, and sums re-runs and cancelled jobs", () => {
    const usage = summarizeUsage(
      [
        buildJob(30, { name: "doctor" }),
        buildJob(90),
        buildJob(90, { event: "pull_request", attempt: 2 }),
        buildJob(10, { conclusion: "cancelled" }),
        buildJob(0, { name: "publish", conclusion: "skipped" }),
      ],
      false,
    );
    expect(usage.rows.map((row) => [row.job, row.jobs, row.minutes])).toEqual([
      ["gates", 3, 5],
      ["doctor", 1, 1],
    ]);
    expect(usage.byEvent.map((row) => [row.key, row.minutes])).toEqual([
      ["push", 4],
      ["pull_request", 2],
    ]);
    expect([usage.jobs, usage.minutes, usage.rerunMinutes, usage.cancelledMinutes]).toEqual([4, 6, 2, 1]);
    expect(usage.cost).toBeCloseTo(0.036);
  });

  it("charges only Ubicloud in a public repository and names the labels it cannot price", () => {
    const usage = summarizeUsage(
      [buildJob(60), buildJob(60, { label: "ubicloud-standard-2" }), buildJob(60, { label: "gpu" })],
      true,
    );
    expect(usage.cost).toBeCloseTo(0.002);
    expect(usage.listCost).toBeCloseTo(0.008);
    expect(usage.unpricedLabels).toEqual(["gpu"]);
  });
});

describe("renderReport", () => {
  const context = { repository: "o/r", since: "a", until: "b", isPublic: true };

  it("reports the threshold as exceeded only above it", () => {
    const usage = summarizeUsage([buildJob(120)], true);
    expect(renderReport(usage, { ...context, threshold: 2 })).toContain("threshold 2: not exceeded");
    expect(renderReport(usage, { ...context, threshold: 1 })).toContain("threshold 1: **exceeded**");
  });

  it("renders a window without runs", () => {
    expect(renderReport(summarizeUsage([], true), { ...context, threshold: 1 })).toContain(
      "**Minutes:** 0 in 0 jobs",
    );
  });
});

describe("the script", () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "compat-ci-usage-"));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it("reads every page of runs, every attempt, and writes the summary and the outputs", () => {
    // 101 runs: a full first page and one run on the second; each run has one job of 90 seconds.
    writeFileSync(
      join(folder, "gh"),
      `#!${process.execPath}
const url = new URL(process.argv[3], "https://api.example.com");
const respond = (value) => process.stdout.write(JSON.stringify(value));
if (url.pathname.endsWith("/jobs")) {
  if (url.searchParams.get("filter") !== "all") process.exit(1);
  respond({ jobs: [{ name: "gates", run_attempt: 1, conclusion: "success", labels: ["ubuntu-latest"],
    started_at: "2027-01-01T00:00:00Z", completed_at: "2027-01-01T00:01:30Z" }] });
} else if (url.pathname.endsWith("/runs")) {
  const count = url.searchParams.get("page") === "1" ? 100 : 1;
  respond({ total_count: 101, workflow_runs: Array.from({ length: count }, (_, id) => ({ id, name: "CI", event: "push", path: "ci.yml" })) });
} else respond({ private: false });
`,
    );
    chmodSync(join(folder, "gh"), 0o755);
    const script = fileURLToPath(new URL("../../scripts/measure-ci-usage.ts", import.meta.url));
    const summary = join(folder, "summary.md");
    const output = join(folder, "output");
    execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "--no-warnings",
        script,
        "--repo",
        "o/r",
        "--days",
        "14",
        "--threshold",
        "100",
      ],
      {
        env: {
          ...process.env,
          PATH: `${folder}${delimiter}${process.env.PATH}`,
          GITHUB_STEP_SUMMARY: summary,
          GITHUB_OUTPUT: output,
        },
      },
    );
    expect(readFileSync(summary, "utf8")).toContain(
      "**Minutes:** 202 in 101 jobs; threshold 200: **exceeded**",
    );
    expect(readFileSync(output, "utf8")).toBe("exceeded=true\nminutes=202\n");
  });
});
