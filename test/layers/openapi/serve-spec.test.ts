import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { openRefTree, type RefTree } from "../../../src/git/ref-tree.js";
import type { ServeSource, SpecSource } from "../../../src/layers/openapi/config.js";
import { openapiLayer } from "../../../src/layers/openapi/openapi-layer.js";
import {
  getServeDisplayPath,
  interpolateHeaders,
  isOpenapiDocument,
} from "../../../src/layers/openapi/serve-spec.js";
import { resolveSpec } from "../../../src/layers/openapi/spec-source.js";
import { findFreePort } from "../../../src/process/background-process.js";
import { createRepo, type TestRepo } from "../../helpers/git-repo.js";
import { FAKE_OASDIFF } from "../../helpers/oasdiff.js";
import { isProcessAlive } from "../../helpers/process-state.js";
import { passTime, restoreClock, useSteerableClock, waitForLine } from "../../helpers/steerable-clock.js";

/** A literal `${NAME}` header placeholder. */
const variable = (name: string) => `\${${name}}`;
const SERVE_APP = fileURLToPath(new URL("../../helpers/serve-app.mjs", import.meta.url));
const SPEC_URL = "http://127.0.0.1:{port}/swagger/v1/swagger.json";
const BASE_SPEC = '{"openapi":"3.0.3","info":{"title":"b2c","version":"1"},"paths":{}}';
const REVISION_SPEC = '{"openapi":"3.0.3","info":{"title":"b2c","version":"2"},"paths":{}}';

let repo: TestRepo;
let tempRoot: string;
let base: RefTree;
let revision: RefTree;

beforeAll(async () => {
  repo = createRepo([
    { files: { "api/spec.json": BASE_SPEC }, tag: "v1" },
    { files: { "api/spec.json": REVISION_SPEC }, tag: "v2" },
  ]);
  tempRoot = await mkdtemp(join(tmpdir(), "compat-serve-"));
  const opened = await Promise.all([
    openRefTree({ repoDir: repo.dir, ref: "v1", side: "base", tempRoot }),
    openRefTree({ repoDir: repo.dir, ref: "v2", side: "revision", tempRoot }),
  ]);
  if (!opened[0].ok || !opened[1].ok) throw new Error("cannot open refs");
  base = opened[0].value;
  revision = opened[1].value;
});

afterAll(async () => {
  repo.cleanup();
  await rm(tempRoot, { recursive: true, force: true });
});

const serve = (overrides: Partial<ServeSource> = {}): ServeSource => ({
  kind: "serve",
  run: `node "${SERVE_APP}"`,
  url: SPEC_URL,
  env: { APP_PORT: "{port}" },
  timeoutSeconds: 20,
  ...overrides,
});

const resolveAt = (tree: RefTree, source: SpecSource, env: NodeJS.ProcessEnv = {}) =>
  resolveSpec({ source, tree, tempDir: tempRoot, apiName: "b2c", env: { ...process.env, ...env } });

/** The timeout of a source that must time out: far longer than any app start, so only `resolveUntilTimeout` ends it. */
const LONG_TIMEOUT_SECONDS = 120;
let requestLogs = 0;

/**
 * Resolves a source whose URL never becomes ready: waits until the app has given `answer` (`404 /health`), then
 * moves the clock past the source's timeout. How long the app takes to start does not change the outcome.
 */
async function resolveUntilTimeout(
  tree: RefTree,
  source: ServeSource,
  answer: string,
  env: NodeJS.ProcessEnv = {},
) {
  requestLogs += 1;
  const log = join(tempRoot, `requests-${requestLogs}`);
  useSteerableClock();
  try {
    const resolving = resolveAt(
      tree,
      { ...source, timeoutSeconds: LONG_TIMEOUT_SECONDS },
      { ...env, APP_REQUEST_LOG: log },
    );
    await waitForLine(log, answer);
    passTime(LONG_TIMEOUT_SECONDS * 1000);
    return await resolving;
  } finally {
    restoreClock();
  }
}

afterEach(() => restoreClock());

describe("serve spec source", () => {
  it("checks base and revision in parallel, each app on its own port", async () => {
    const log = join(tempRoot, "oasdiff.log");
    const result = await openapiLayer.run({
      config: {
        oasdiff: { path: FAKE_OASDIFF },
        apis: [{ name: "b2c", source: serve({ env: { APP_PORT: "{port}", APP_START_DELAY_MS: "300" } }) }],
      },
      base,
      revision,
      repoDir: repo.dir,
      tempDir: tempRoot,
      env: { ...process.env, FAKE_OASDIFF_MODE: "changes", FAKE_OASDIFF_OUTPUT: "[]", FAKE_OASDIFF_LOG: log },
      log: () => {},
    });
    expect(result).toMatchObject({ layer: "openapi", status: "ran", findings: [] });
    const changelogArgs = (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[])
      .find((args) => args[0] === "changelog");
    if (!changelogArgs) throw new Error("oasdiff changelog did not run");
    const [baseFile, revisionFile] = changelogArgs.filter((arg) => arg.endsWith(".spec")) as [string, string];
    expect(await readFile(baseFile, "utf8")).toBe(BASE_SPEC);
    expect(await readFile(revisionFile, "utf8")).toBe(REVISION_SPEC);
  });

  it("names the spec by its URL template and passes COMPAT_PORT, the side and the ref", async () => {
    const result = await resolveAt(
      revision,
      serve({
        run: `[ "$COMPAT_SIDE $COMPAT_REF" = "revision v2" ] && APP_PORT=$COMPAT_PORT node "${SERVE_APP}"`,
      }),
    );
    if (!result.ok || result.value.status !== "found") throw new Error(JSON.stringify(result));
    expect(result.value.displayPath).toBe(SPEC_URL);
    expect(result.value.root).toBeNull();
  });

  it("waits for the ready URL before the spec", async () => {
    const result = await resolveAt(base, serve({ ready: "http://127.0.0.1:{port}/hc" }));
    expect(result.ok).toBe(true);
    const failed = await resolveUntilTimeout(
      base,
      serve({ ready: "http://127.0.0.1:{port}/health" }),
      "404 /health",
    );
    expect(failed).toEqual({
      ok: false,
      error: expect.stringContaining(
        "serve source at base (v1): http://127.0.0.1:{port}/health not ready after 120 s (last: HTTP 404)",
      ),
    });
  });

  it("sends interpolated headers and reports HTTP 401 without printing them", async () => {
    const env = { APP_API_KEY: "s3cret-value", INTERNAL_API_KEY: "s3cret-value" };
    const secured = serve({ env: { APP_PORT: "{port}", APP_API_KEY: "s3cret-value" } });
    const unauthorized = await resolveUntilTimeout(base, secured, "401 /swagger/v1/swagger.json", env);
    if (unauthorized.ok) throw new Error("expected a failure");
    expect(unauthorized.error).toMatch(
      /^serve source at base \(v1\): http:\/\/127\.0\.0\.1:\{port\}\/swagger\/v1\/swagger\.json not ready after 120 s \(last: HTTP 401\); app output: listening on \d+$/,
    );
    expect(unauthorized.error).not.toContain("s3cret-value");

    const authorized = await resolveAt(
      base,
      { ...secured, headers: { "X-Internal-Api-Key": variable("INTERNAL_API_KEY") } },
      env,
    );
    if (!authorized.ok || authorized.value.status !== "found") throw new Error(JSON.stringify(authorized));
    expect(await readFile(authorized.value.file, "utf8")).toBe(BASE_SPEC);
  });

  it("fails before starting the app when a header variable is not set", async () => {
    expect(
      await resolveAt(base, serve({ headers: { "X-Internal-Api-Key": variable("COMPAT_TEST_UNSET_KEY") } }), {
        COMPAT_TEST_UNSET_KEY: undefined,
      }),
    ).toEqual({
      ok: false,
      error: `serve source at base (v1): header "X-Internal-Api-Key" uses ${variable("COMPAT_TEST_UNSET_KEY")}, which is not set`,
    });
  });

  it("reports an app that exits before the spec answers, with its output", async () => {
    expect(await resolveAt(revision, serve({ env: { APP_PORT: "{port}", APP_EXIT_CODE: "3" } }))).toEqual({
      ok: false,
      error: `serve source at revision (v2): app exited 3 before ${SPEC_URL} answered (last: connection refused); app output: startup failed: missing connection string`,
    });
  });

  it("leaves no process behind when the app ignores SIGTERM and the spec never appears", async () => {
    const pidFile = join(tempRoot, "app.pid");
    // The 404 proves the app ran and wrote its pid before the timeout.
    const result = await resolveUntilTimeout(
      base,
      serve({
        url: "http://127.0.0.1:{port}/missing.json",
        env: { APP_PORT: "{port}", APP_IGNORE_TERM: "1", APP_PID_FILE: pidFile },
      }),
      "404 /missing.json",
    );
    expect(result).toEqual({
      ok: false,
      error: expect.stringContaining(
        "http://127.0.0.1:{port}/missing.json not ready after 120 s (last: HTTP 404)",
      ),
    });
    expect(isProcessAlive(Number(await readFile(pidFile, "utf8")))).toBe(false);
  }, 15_000);
});

describe("serve spec source on a fixed port", () => {
  const takePort = async () => {
    const port = await findFreePort();
    if (!port.ok) throw new Error(port.error);
    return port.value;
  };
  const fixed = (port: number, overrides: Partial<ServeSource> = {}) =>
    serve({
      url: `http://127.0.0.1:${port}/swagger/v1/swagger.json`,
      env: { APP_PORT: String(port) },
      ...overrides,
    });

  it("fails when something already accepts connections on the address of a URL without {port}", async () => {
    const port = await takePort();
    const other = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"openapi":"3.0.3","info":{"title":"another app","version":"9"},"paths":{}}');
    });
    await new Promise<void>((done) => other.listen(port, "127.0.0.1", done));
    try {
      expect(await resolveAt(revision, fixed(port))).toEqual({
        ok: false,
        error:
          `serve source at revision (v2): 127.0.0.1:${port} already accepts connections before the app starts, so ` +
          `http://127.0.0.1:${port}/swagger/v1/swagger.json would be answered by another process; stop it, or use ` +
          "{port} in url so the app gets a free port",
      });
    } finally {
      other.closeAllConnections();
      await new Promise((done) => other.close(done));
    }
  });

  it("gives base and revision their own spec when both are resolved at once on one fixed port", async () => {
    const port = await takePort();
    const [atBase, atRevision] = await Promise.all([
      resolveSpec({ source: fixed(port), tree: base, tempDir: tempRoot, apiName: "fixed", env: process.env }),
      resolveSpec({
        source: fixed(port),
        tree: revision,
        tempDir: tempRoot,
        apiName: "fixed",
        env: process.env,
      }),
    ]);
    if (!atBase.ok || atBase.value.status !== "found") throw new Error(JSON.stringify(atBase));
    if (!atRevision.ok || atRevision.value.status !== "found") throw new Error(JSON.stringify(atRevision));
    expect(await readFile(atBase.value.file, "utf8")).toBe(BASE_SPEC);
    expect(await readFile(atRevision.value.file, "utf8")).toBe(REVISION_SPEC);
  });
});

describe("serve spec source whose app is gone", () => {
  it("fails when the started app has exited by the time the spec answered", async () => {
    // The shell of `run` is the app; the process it leaves behind answers only after that shell is gone.
    const result = await resolveAt(
      base,
      serve({ run: `node "${SERVE_APP}" & wait`, env: { APP_PORT: "{port}", APP_OUTLIVE_PARENT: "1" } }),
    );
    if (result.ok) throw new Error("expected a failure");
    expect(result.error).toMatch(
      /^serve source at base \(v1\): app (was stopped by SIGTERM|exited \d+) by the time http:\/\/127\.0\.0\.1:\{port\}\/swagger\/v1\/swagger\.json answered, so the spec came from another process; app output: listening on \d+$/,
    );
  });
});

describe("serve helpers", () => {
  it("keeps {port} and redacts secrets in the display path", () => {
    expect(getServeDisplayPath("http://127.0.0.1:{port}/swagger.json?key=1")).toBe(
      "http://127.0.0.1:{port}/swagger.json (redacted)",
    );
    expect(getServeDisplayPath("http://localhost:5000/swagger.json")).toBe(
      "http://localhost:5000/swagger.json",
    );
  });

  it("interpolates every variable of a header value", () => {
    expect(
      interpolateHeaders({ Authorization: `Bearer ${variable("A")}.${variable("B")}` }, { A: "x", B: "y" }),
    ).toEqual({
      ok: true,
      value: { Authorization: "Bearer x.y" },
    });
  });

  it("recognises OpenAPI documents in JSON and YAML only", () => {
    expect(isOpenapiDocument('{"openapi":"3.0.3"}')).toBe(true);
    expect(isOpenapiDocument('{"swagger":"2.0"}')).toBe(true);
    expect(isOpenapiDocument("openapi: 3.1.0\ninfo: {}")).toBe(true);
    expect(isOpenapiDocument('{"status":"starting"}')).toBe(false);
    expect(isOpenapiDocument("<html>starting</html>")).toBe(false);
  });
});
