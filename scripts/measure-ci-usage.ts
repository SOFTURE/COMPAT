// Measures the GitHub Actions minutes of this repository and prints a Markdown report. Run by
// .github/workflows/ci-usage.yml; locally: `node --experimental-strip-types scripts/measure-ci-usage.ts --days 7`.
// It calls the GitHub CLI, so it needs `gh` with a token that can read Actions.
import { execFile } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";

const DAY_MS = 86_400_000;
const PARALLEL_REQUESTS = 8;
const PAGE_SIZE = 100;
/** GitHub returns at most this many runs for one filtered query. */
const MAX_RUNS_PER_QUERY = 1000;

// USD per minute, checked 2027-01-02:
// https://docs.github.com/en/billing/reference/actions-runner-pricing, https://www.ubicloud.com/docs/about/pricing
const HOSTED_RATES: ReadonlyArray<readonly [RegExp, number]> = [
  [/^ubuntu-slim$/, 0.002],
  [/^ubuntu-[\w.]+-arm$/, 0.005],
  [/^ubuntu-[\d.]+$|^ubuntu-latest$/, 0.006],
  [/^windows-/, 0.01],
  [/^macos-/, 0.062],
];
/** Ubicloud premium runners, the default of a new account; standard ones cost less. */
const UBICLOUD_RATE_PER_VCPU = 0.001;

export interface Job {
  workflow: string;
  name: string;
  event: string;
  attempt: number;
  conclusion: string;
  label: string;
  startedAt: string;
  completedAt: string;
}

export interface UsageRow {
  key: string;
  jobs: number;
  minutes: number;
}

export interface Usage {
  rows: (UsageRow & { workflow: string; job: string; label: string; cost: number | null })[];
  byEvent: UsageRow[];
  jobs: number;
  minutes: number;
  rerunMinutes: number;
  cancelledMinutes: number;
  /** What is billed: standard GitHub-hosted runners are free in a public repository. */
  cost: number;
  /** What the same minutes would cost in a private repository. */
  listCost: number;
  unpricedLabels: string[];
}

/** Billed minutes of one job: every started minute counts. A job that never ran counts as zero. */
export function getBilledMinutes(job: Pick<Job, "startedAt" | "completedAt" | "conclusion">): number {
  if (job.conclusion === "skipped") return 0;
  const milliseconds = Date.parse(job.completedAt) - Date.parse(job.startedAt);
  return milliseconds > 0 ? Math.ceil(milliseconds / 60_000) : 0;
}

/** The list price of a runner label in USD per minute; `null` when the label has no known price. */
export function getListRate(label: string): number | null {
  if (label.startsWith("ubicloud")) {
    const vcpus = /-(\d+)(?:-|$)/.exec(label)?.[1] ?? "2";
    return Number(vcpus) * UBICLOUD_RATE_PER_VCPU;
  }
  return HOSTED_RATES.find(([pattern]) => pattern.test(label))?.[1] ?? null;
}

export function summarizeUsage(jobs: readonly Job[], isPublic: boolean): Usage {
  const rows = new Map<string, Usage["rows"][number]>();
  const events = new Map<string, UsageRow>();
  const unpriced = new Set<string>();
  const usage: Usage = {
    rows: [],
    byEvent: [],
    jobs: 0,
    minutes: 0,
    rerunMinutes: 0,
    cancelledMinutes: 0,
    cost: 0,
    listCost: 0,
    unpricedLabels: [],
  };
  for (const job of jobs) {
    const minutes = getBilledMinutes(job);
    if (minutes === 0) continue;
    const rate = getListRate(job.label);
    if (rate === null) unpriced.add(job.label);
    const listCost = minutes * (rate ?? 0);
    const isFree = isPublic && rate !== null && !job.label.startsWith("ubicloud");
    const cost = isFree ? 0 : listCost;

    const key = JSON.stringify([job.workflow, job.name, job.label]);
    const row = rows.get(key) ?? {
      key,
      workflow: job.workflow,
      job: job.name,
      label: job.label,
      jobs: 0,
      minutes: 0,
      cost: rate === null ? null : 0,
    };
    row.jobs += 1;
    row.minutes += minutes;
    if (row.cost !== null) row.cost += cost;
    rows.set(key, row);

    const event = events.get(job.event) ?? { key: job.event, jobs: 0, minutes: 0 };
    event.jobs += 1;
    event.minutes += minutes;
    events.set(job.event, event);

    usage.jobs += 1;
    usage.minutes += minutes;
    usage.cost += cost;
    usage.listCost += listCost;
    if (job.attempt > 1) usage.rerunMinutes += minutes;
    if (job.conclusion === "cancelled") usage.cancelledMinutes += minutes;
  }
  const byMinutes = (a: UsageRow, b: UsageRow) => b.minutes - a.minutes || a.key.localeCompare(b.key);
  usage.rows = [...rows.values()].sort(byMinutes);
  usage.byEvent = [...events.values()].sort(byMinutes);
  usage.unpricedLabels = [...unpriced].sort();
  return usage;
}

export interface ReportContext {
  repository: string;
  since: string;
  until: string;
  isPublic: boolean;
  threshold: number;
}

const formatUsd = (value: number) => `$${value.toFixed(2)}`;
const escapeCell = (text: string) => text.replaceAll("|", "\\|");

export function renderReport(usage: Usage, context: ReportContext): string {
  const isOver = usage.minutes > context.threshold;
  const lines = [
    `# CI usage of ${context.repository}`,
    "",
    `${context.since} to ${context.until} (UTC). Every started minute of a job counts, as GitHub bills it.`,
    "",
    `- **Minutes:** ${usage.minutes} in ${usage.jobs} jobs; threshold ${context.threshold}: ${isOver ? "**exceeded**" : "not exceeded"}`,
    `- **Estimated cost:** ${formatUsd(usage.cost)}${context.isPublic ? ` (public repository: standard GitHub-hosted runners are free; list price ${formatUsd(usage.listCost)})` : ""}`,
    `- **Re-runs:** ${usage.rerunMinutes} min; **cancelled jobs:** ${usage.cancelledMinutes} min`,
  ];
  if (usage.unpricedLabels.length > 0) {
    lines.push(`- **No known price, left out of the cost:** ${usage.unpricedLabels.join(", ")}`);
  }
  lines.push(
    "",
    "| Workflow | Job | Runner | Jobs | Minutes | Cost |",
    "| --- | --- | --- | ---: | ---: | ---: |",
  );
  for (const row of usage.rows) {
    const cells = [row.workflow, row.job, row.label].map(escapeCell);
    lines.push(
      `| ${cells.join(" | ")} | ${row.jobs} | ${row.minutes} | ${row.cost === null ? "unknown" : formatUsd(row.cost)} |`,
    );
  }
  lines.push("", "| Trigger | Jobs | Minutes |", "| --- | ---: | ---: |");
  for (const row of usage.byEvent) lines.push(`| ${escapeCell(row.key)} | ${row.jobs} | ${row.minutes} |`);
  return `${lines.join("\n")}\n`;
}

interface ApiRun {
  id: number;
  name: string;
  event: string;
  path: string;
}

interface ApiJob {
  name: string;
  run_attempt: number;
  conclusion: string | null;
  labels: string[];
  started_at: string | null;
  completed_at: string | null;
}

const run = promisify(execFile);

async function fetchApi<T>(path: string): Promise<T> {
  const { stdout } = await run("gh", ["api", path], { maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(stdout) as T;
}

async function fetchRuns(repository: string, since: Date, until: Date): Promise<ApiRun[]> {
  const toSeconds = (date: Date) => `${date.toISOString().slice(0, 19)}Z`;
  const created = encodeURIComponent(`${toSeconds(since)}..${toSeconds(until)}`);
  const runs: ApiRun[] = [];
  for (let page = 1; ; page += 1) {
    const result = await fetchApi<{ total_count: number; workflow_runs: ApiRun[] }>(
      `repos/${repository}/actions/runs?created=${created}&per_page=${PAGE_SIZE}&page=${page}`,
    );
    if (result.total_count > MAX_RUNS_PER_QUERY) {
      throw new Error(
        `${result.total_count} runs in the window, GitHub lists ${MAX_RUNS_PER_QUERY}: use fewer days`,
      );
    }
    runs.push(...result.workflow_runs);
    if (result.workflow_runs.length < PAGE_SIZE) return runs;
  }
}

/** GitHub names a `dynamic` run after its pull request; the last part of its path names the feature (CodeQL). */
export function getWorkflowName(apiRun: Pick<ApiRun, "name" | "event" | "path">): string {
  return apiRun.event === "dynamic" ? (apiRun.path.split("/").at(-1) ?? apiRun.name) : apiRun.name;
}

async function fetchJobs(repository: string, apiRun: ApiRun): Promise<Job[]> {
  const jobs: Job[] = [];
  for (let page = 1; ; page += 1) {
    const result = await fetchApi<{ jobs: ApiJob[] }>(
      `repos/${repository}/actions/runs/${apiRun.id}/jobs?filter=all&per_page=${PAGE_SIZE}&page=${page}`,
    );
    for (const job of result.jobs) {
      // Still running: its minutes are not known yet.
      if (job.started_at === null || job.completed_at === null) continue;
      jobs.push({
        workflow: getWorkflowName(apiRun),
        name: job.name,
        event: apiRun.event,
        attempt: job.run_attempt,
        conclusion: job.conclusion ?? "",
        label: job.labels.join(", ") || "unknown",
        startedAt: job.started_at,
        completedAt: job.completed_at,
      });
    }
    if (result.jobs.length < PAGE_SIZE) return jobs;
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      repo: { type: "string", default: process.env.GITHUB_REPOSITORY },
      days: { type: "string", default: "7" },
      since: { type: "string" },
      until: { type: "string" },
      threshold: { type: "string", default: "200" },
      output: { type: "string" },
    },
  });
  if (!values.repo) throw new Error("name the repository with --repo owner/name or GITHUB_REPOSITORY");
  const days = Number(values.days);
  const weeklyThreshold = Number(values.threshold);
  const until = values.until ? new Date(values.until) : new Date();
  const since = values.since ? new Date(values.since) : new Date(until.getTime() - days * DAY_MS);
  const windowDays = (until.getTime() - since.getTime()) / DAY_MS;
  if (!(windowDays > 0))
    throw new Error(`the window is empty: --days ${values.days}, --since ${values.since}`);
  if (!(weeklyThreshold > 0)) throw new Error(`--threshold ${values.threshold} is not a positive number`);

  const { private: isPrivate } = await fetchApi<{ private: boolean }>(`repos/${values.repo}`);
  const runs = await fetchRuns(values.repo, since, until);
  const jobs: Job[] = [];
  for (let start = 0; start < runs.length; start += PARALLEL_REQUESTS) {
    const batch = runs.slice(start, start + PARALLEL_REQUESTS);
    jobs.push(...(await Promise.all(batch.map((apiRun) => fetchJobs(values.repo as string, apiRun)))).flat());
  }

  const usage = summarizeUsage(jobs, !isPrivate);
  // The threshold is per week; a longer or shorter window scales it.
  const threshold = Math.round((weeklyThreshold * windowDays) / 7);
  const report = renderReport(usage, {
    repository: values.repo,
    since: since.toISOString().slice(0, 16).replace("T", " "),
    until: until.toISOString().slice(0, 16).replace("T", " "),
    isPublic: !isPrivate,
    threshold,
  });
  process.stdout.write(report);
  if (values.output) writeFileSync(values.output, report);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `exceeded=${usage.minutes > threshold}\nminutes=${usage.minutes}\n`,
    );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
