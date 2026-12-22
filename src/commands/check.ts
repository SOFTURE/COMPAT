import { rmSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { type CompatConfig, DEFAULT_CONFIG_FILE, loadConfig } from "../config/config.js";
import { openRefTree, type RefTree, resolveRepoRoot } from "../git/ref-tree.js";
import { CONFIG_LAYER } from "../layers/config/classify.js";
import { configLayerConfigSchema } from "../layers/config/config.js";
import { listComposeSourceFiles } from "../layers/config/config-layer.js";
import type { ClientRefCalls, Layer } from "../layers/layer.js";
import { OPENAPI_LAYER } from "../layers/openapi/classify.js";
import { openapiConfigSchema } from "../layers/openapi/config.js";
import { getCacheDir } from "../layers/openapi/oasdiff-download.js";
import { listHeaderVariables } from "../layers/openapi/serve-spec.js";
import { LAYERS } from "../layers/registry.js";
import { applyRevisions, splitOutput } from "../layers/revisions.js";
import type { LayerResult, Side } from "../model/finding.js";
import { evaluateGate, type FailOn } from "../model/gate.js";
import { runInterruptCleanups } from "../process/interrupt.js";
import { createRedactor, redactDeep } from "../process/redact.js";
import { killAllProcessGroups, killWorkingProcessGroups } from "../process/run-process.js";
import { renderJson } from "../report/json.js";
import { describeSameCommit, renderMarkdown } from "../report/markdown.js";
import type { RefInfo, RefSource } from "../report/report.js";
import type { FetchFn } from "../resolve/github.js";
import { parseRefSpec } from "../resolve/ref-spec.js";
import { resolveRefSpec } from "../resolve/resolve-ref.js";
import { err, ok, type Result } from "../result.js";

export const REPORT_FORMATS = ["md", "json"] as const;

export type ReportFormat = (typeof REPORT_FORMATS)[number];

export type CheckOptions = {
  /** `--base`; falls back to `check.base` in the config. */
  base?: string;
  /** `--revision`; falls back to `check.revision` in the config. */
  revision?: string;
  repoDir?: string;
  configPath?: string;
  format: ReportFormat;
  outputPath?: string;
  /** `--json-output`: also writes the JSON report there, from the same run. */
  jsonOutputPath?: string;
  /** `--fail-on`; falls back to `check.failOn` in the config, then `breaking`. */
  failOn?: FailOn;
  allowIncomplete: boolean;
  /** Layers that must run; a disabled, unconfigured, skipped or failed one fails the gate. */
  required?: string[];
  /** `--log-dir`: where layers keep command logs; defaults to a directory per run in the cache. */
  logDir?: string;
};

export type CheckIo = {
  stdout(text: string): void;
  stderr(text: string): void;
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Installs SIGINT and SIGTERM handlers for the run; only the real CLI sets it. */
  handleSignals?: boolean;
  /** Layers to use instead of the registry; tests inject stubs here. */
  layers?: Layer[];
  /** `fetch` for the GitHub resolvers; tests inject a mock here. */
  fetch?: FetchFn;
};

export const EXIT_CANNOT_RUN = 2;

const DEFAULT_FAIL_ON: FailOn = "breaking";

/** A ref to compare and where it was set. */
type RefChoice = { value: string; source: RefSource };

/** The flag wins over the config; neither is an error naming both. */
function chooseRef(
  side: Side,
  flag: string | undefined,
  configured: string | undefined,
  configPath: string,
): Result<RefChoice> {
  if (flag !== undefined) return ok({ value: flag, source: "flag" });
  if (configured !== undefined) return ok({ value: configured, source: "config" });
  return err(`no ${side} ref: pass --${side} or set check.${side} in ${configPath}`);
}

export async function runCheck(options: CheckOptions, io: CheckIo): Promise<number> {
  const repoDir = resolve(io.cwd, options.repoDir ?? ".");
  const configPath = resolvePath(repoDir, io.cwd, options.configPath);
  const layers = io.layers ?? LAYERS;
  const required = options.required ?? [];
  const unknown = required.filter((name) => !layers.some((layer) => layer.name === name));
  if (unknown.length > 0) {
    io.stderr(
      `softure-compat: --require names unknown layer(s) ${unknown.join(", ")}; known layers: ${layers.map((l) => l.name).join(", ") || "none"}\n`,
    );
    return EXIT_CANNOT_RUN;
  }

  const config = await loadConfig(configPath, layers);
  if (!config.ok) {
    io.stderr(`softure-compat: ${config.error}\n`);
    return EXIT_CANNOT_RUN;
  }
  if (config.value.layers.length === 0) {
    io.stderr(
      `softure-compat: no layer is enabled in ${configPath}; known layers: ${layers.map((l) => l.name).join(", ") || "none"}\n`,
    );
    return EXIT_CANNOT_RUN;
  }

  const { check: defaults } = config.value;
  const baseRef = chooseRef("base", options.base, defaults.base, configPath);
  if (!baseRef.ok) {
    io.stderr(`softure-compat: ${baseRef.error}\n`);
    return EXIT_CANNOT_RUN;
  }
  const revisionRef = chooseRef("revision", options.revision, defaults.revision, configPath);
  if (!revisionRef.ok) {
    io.stderr(`softure-compat: ${revisionRef.error}\n`);
    return EXIT_CANNOT_RUN;
  }
  const failOn = options.failOn ?? defaults.failOn ?? DEFAULT_FAIL_ON;

  const repoRoot = await resolveRepoRoot(repoDir);
  if (!repoRoot.ok) {
    io.stderr(`softure-compat: ${repoRoot.error}\n`);
    return EXIT_CANNOT_RUN;
  }

  const tempRoot = await mkdtemp(join(tmpdir(), "softure-compat-"));
  const logRoot =
    options.logDir === undefined
      ? join(getCacheDir(io.env, process.platform), "logs", createRunId(new Date()))
      : resolve(io.cwd, options.logDir);
  const stopOnSignal = installTerminationHandlers(tempRoot, io);
  try {
    const base = await openSide({
      choice: baseRef.value,
      side: "base",
      repoDir: repoRoot.value,
      tempRoot,
      io,
    });
    if (!base.ok) {
      io.stderr(`softure-compat: ${base.error}\n`);
      return EXIT_CANNOT_RUN;
    }
    const revision = await openSide({
      choice: revisionRef.value,
      side: "revision",
      repoDir: repoRoot.value,
      tempRoot,
      io,
    });
    if (!revision.ok) {
      io.stderr(`softure-compat: ${revision.error}\n`);
      return EXIT_CANNOT_RUN;
    }
    const sameCommit = describeSameCommit({ base: base.value.info, revision: revision.value.info });
    if (sameCommit !== undefined) io.stderr(`softure-compat: warning: ${sameCommit}\n`);

    // Command output ends up in the report and in log files, which nothing masks the way a CI job log is masked.
    const redact = createRedactor(getSecretNames(config.value.layers).map((name) => io.env[name]));
    let results: LayerResult[] = [];
    let calls: ClientRefCalls[] | undefined;
    const deployComposeFiles = getConfiguredDeployComposeFiles(config.value.layers);
    for (const { layer, config: layerConfig } of config.value.layers) {
      const tempDir = join(tempRoot, `layer-${layer.name}`);
      await mkdir(tempDir, { recursive: true });
      try {
        const output = splitOutput(
          await layer.run({
            config: layerConfig,
            base: base.value.tree,
            revision: revision.value.tree,
            repoDir: repoRoot.value,
            tempDir,
            logDir: join(logRoot, layer.name),
            env: io.env,
            fetch: io.fetch,
            log: (message) => io.stderr(`[${layer.name}] ${redact(message)}\n`),
            redact,
            results: [...results],
            calls,
            ...(deployComposeFiles === undefined ? {} : { deployComposeFiles }),
          }),
        );
        const { result } = output;
        const revised = applyRevisions(results, output.revisions);
        if (revised.ok) {
          results = revised.value;
          results.push(result);
          if (output.calls !== undefined) calls = output.calls;
        } else {
          results.push({
            layer: layer.name,
            status: "failed",
            error: `invalid refinement: ${revised.error}`,
            findings: [],
            notes: result.status === "skipped" ? [] : result.notes,
          });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        results.push({
          layer: layer.name,
          status: "failed",
          error: `unexpected error: ${message}`,
          findings: [],
          notes: [],
        });
      }
    }

    results = redactDeep(results, redact);
    const { inactive } = config.value;
    const gate = evaluateGate(
      results,
      { failOn, allowIncomplete: options.allowIncomplete, required },
      inactive,
    );
    const report = {
      base: base.value.info,
      revision: revision.value.info,
      failOn,
      allowIncomplete: options.allowIncomplete,
      required,
      gate,
      layers: results,
      inactive,
    };
    const rendered = options.format === "json" ? renderJson(report) : renderMarkdown(report);
    if (options.outputPath === undefined) {
      io.stdout(rendered);
    } else if (!(await writeReport({ path: options.outputPath, content: rendered, io }))) {
      return EXIT_CANNOT_RUN;
    }
    if (options.jsonOutputPath !== undefined) {
      const isWritten = await writeReport({ path: options.jsonOutputPath, content: renderJson(report), io });
      if (!isWritten) return EXIT_CANNOT_RUN;
    }
    io.stderr(`softure-compat: gate ${gate.passed ? "passed" : "failed"}\n`);
    return gate.exitCode;
  } finally {
    stopOnSignal();
    // The gate is already decided: files a container left behind as another user must not change the exit code.
    await rm(tempRoot, { recursive: true, force: true }).catch((error: unknown) =>
      warnTempDirKept(tempRoot, error, io),
    );
  }
}

function warnTempDirKept(tempRoot: string, error: unknown, io: CheckIo): void {
  const reason = (error as NodeJS.ErrnoException).code ?? String(error);
  io.stderr(`softure-compat: warning: cannot remove the temp directory ${tempRoot} (${reason})\n`);
}

/** `20261008-141503-3f9a`: sorts by start time, and two runs in one second still get their own directory. */
function createRunId(now: Date): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  return `${stamp}-${Math.random().toString(16).slice(2, 6)}`;
}

/** Writes one report file; returns false (after saying why) when it cannot. */
async function writeReport({
  path,
  content,
  io,
}: {
  path: string;
  content: string;
  io: CheckIo;
}): Promise<boolean> {
  const outputPath = resolve(io.cwd, path);
  try {
    await writeFile(outputPath, content, "utf8");
  } catch (error) {
    io.stderr(
      `softure-compat: cannot write the report to ${outputPath} (${(error as NodeJS.ErrnoException).code})\n`,
    );
    return false;
  }
  io.stderr(`softure-compat: report written to ${outputPath}\n`);
  return true;
}

type OpenSideOptions = { choice: RefChoice; side: Side; repoDir: string; tempRoot: string; io: CheckIo };

/** Resolves a base or revision value and opens its tree; a resolved commit missing locally asks for a fetch. */
async function openSide(options: OpenSideOptions): Promise<Result<{ tree: RefTree; info: RefInfo }>> {
  const { choice, side, repoDir, tempRoot, io } = options;
  const resolved = await resolveRefSpec(parseRefSpec(choice.value), {
    repoDir,
    env: io.env,
    fetch: io.fetch,
  });
  if (!resolved.ok) return resolved;
  const { ref, commit, resolver } = resolved.value;
  const tree = await openRefTree({ repoDir, ref: commit ?? ref, label: ref, side, tempRoot });
  if (!tree.ok) {
    if (resolver === undefined) return tree;
    return err(
      `${resolver} resolved to ${ref} (${commit ?? ref}), which is not in the local clone; fetch it (actions/checkout with fetch-depth: 0)`,
    );
  }
  const info: RefInfo = { ref, commit: tree.value.commit, source: choice.source };
  if (resolver !== undefined) info.resolver = resolver;
  return ok({ tree: tree.value, info });
}

const SIGNAL_EXIT_CODES = { SIGINT: 130, SIGTERM: 143 } as const;

/** How long an interrupted run may spend on what layers registered (a `stop` command); a CI runner kills soon after. */
const INTERRUPT_CLEANUP_TIMEOUT_MS = 7_000;

const GITHUB_TOKEN_VARIABLES = ["GH_TOKEN", "GITHUB_TOKEN"];

/** Environment variables whose values are secrets: the GitHub tokens and what `serve` sources send as headers. */
function getSecretNames(layers: CompatConfig["layers"]): string[] {
  const entry = layers.find(({ layer }) => layer.name === OPENAPI_LAYER);
  const parsed = entry === undefined ? undefined : openapiConfigSchema.safeParse(entry.config);
  const headerVariables = (parsed?.success ? parsed.data.apis : []).flatMap(({ source }) =>
    source.kind === "serve" ? listHeaderVariables(source.headers ?? {}) : [],
  );
  return [...GITHUB_TOKEN_VARIABLES, ...headerVariables];
}

/**
 * Child processes run in their own process groups, so an interrupt does not reach them. On
 * SIGINT or SIGTERM, stop them, give the registered cleanups (a `stop` command) a short time, remove the
 * temp dir and exit; a second signal exits at once. Returns the uninstaller.
 */
function installTerminationHandlers(tempRoot: string, io: CheckIo): () => void {
  if (io.handleSignals !== true) return () => {};
  let isCleaningUp = false;
  const handlers = Object.entries(SIGNAL_EXIT_CODES).map(([signal, exitCode]) => {
    const exit = () => {
      killAllProcessGroups();
      try {
        rmSync(tempRoot, { recursive: true, force: true });
      } catch (error) {
        warnTempDirKept(tempRoot, error, io);
      }
      io.stderr(`softure-compat: interrupted by ${signal}\n`);
      process.exit(exitCode);
    };
    const handler = () => {
      if (isCleaningUp) {
        exit();
        return;
      }
      isCleaningUp = true;
      killWorkingProcessGroups();
      // `exit` runs whatever the cleanups did; they are best effort and never reject.
      void runInterruptCleanups(INTERRUPT_CLEANUP_TIMEOUT_MS).then(exit);
    };
    process.on(signal, handler);
    return () => process.off(signal, handler);
  });
  return () => {
    for (const remove of handlers) remove();
  };
}

function resolvePath(repoDir: string, cwd: string, configPath: string | undefined): string {
  if (configPath === undefined) return join(repoDir, DEFAULT_CONFIG_FILE);
  return isAbsolute(configPath) ? configPath : resolve(cwd, configPath);
}

/** The globs of the enabled `config` layer's `compose` sources, which other layers read as the deploy. */
function getConfiguredDeployComposeFiles(layers: CompatConfig["layers"]): string[] | undefined {
  const entry = layers.find(({ layer }) => layer.name === CONFIG_LAYER);
  if (entry === undefined) return undefined;
  const parsed = configLayerConfigSchema.safeParse(entry.config);
  if (!parsed.success) return undefined;
  const files = listComposeSourceFiles(parsed.data.sources);
  return files.length > 0 ? files : undefined;
}
