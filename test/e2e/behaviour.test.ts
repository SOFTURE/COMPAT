import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { main } from "../../src/main.js";
import { runInterruptCleanups } from "../../src/process/interrupt.js";
import { killWorkingProcessGroups } from "../../src/process/run-process.js";
import { createRepo, type TestRepo, writeRepoFile } from "../helpers/git-repo.js";
import { isProcessAlive } from "../helpers/process-state.js";
import { passTime, restoreClock, useSteerableClock, waitForLine } from "../helpers/steerable-clock.js";
import { createIo } from "../helpers/stub-layer.js";

const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/behaviour/${name}`, import.meta.url), "utf8");

let repo: TestRepo;
let scratch: string;

const START = {
  run: "node app/server.mjs",
  background: true,
  ready: "http://127.0.0.1:{port}/hc",
  timeoutSeconds: 30,
};
const TEST = {
  run: "node tests/run-tests.mjs",
  results: { kind: "junit", path: "results/*.xml" },
  timeoutSeconds: 30,
};

/** A shell command that writes these JUnit test cases as the results of a run. */
const junit = (cases: string) =>
  `mkdir -p results && printf '%s' '<testsuite name="A">${cases}</testsuite>' > results/junit.xml`;
const PASSED = '<testcase classname="A" name="works"/>';
const FAILED = '<testcase classname="A" name="works"><failure message="broke"/></testcase>';
const SKIPPED = '<testcase classname="A" name="later"><skipped/></testcase>';
const SKIPPED_TOO = '<testcase classname="A" name="never"><skipped/></testcase>';

beforeAll(() => {
  // Base and revision differ only in the response body: the revision renames `count` to `total`.
  repo = createRepo([
    {
      files: {
        "app/server.mjs": fixture("server.mjs"),
        "app/pets-count.json": '{"count":3}',
        "tests/run-tests.mjs": fixture("run-tests.mjs"),
      },
      tag: "2.2.4",
    },
    { files: { "app/pets-count.json": '{"total":3}' }, tag: "2.3.4" },
    { files: { "app/pets-count.json": '{"count":3,"total":3}' }, tag: "2.3.5" },
  ]);
});
afterAll(() => repo.cleanup());
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "compat-behaviour-"));
});
afterEach(() => {
  restoreClock();
  rmSync(scratch, { recursive: true, force: true });
});

async function check(layer: unknown, options: { revision?: string; env?: NodeJS.ProcessEnv } = {}) {
  writeRepoFile(repo, "compat.json", JSON.stringify({ layers: { behaviour: layer } }));
  const run = createIo(repo.dir);
  const args = ["check", "--base", "2.2.4", "--revision", options.revision ?? "2.3.4"];
  const logDir = join(scratch, "logs");
  const exitCode = await main([...args, "--config", "compat.json", "--format", "json", "--log-dir", logDir], {
    ...run.io,
    env: { ...process.env, ...options.env },
  });
  const report = run.stdout() ? JSON.parse(run.stdout()) : undefined;
  return { exitCode, layer: report?.layers[0], stderr: run.stderr() };
}

describe("behaviour layer", () => {
  it("reports a base test that fails against the revision stack as breaking", async () => {
    const { exitCode, layer } = await check({ start: START, test: TEST });
    expect(exitCode).toBe(1);
    expect(layer.status).toBe("ran");
    expect(layer.findings).toEqual([
      {
        layer: "behaviour",
        scope: "Pets.Api.Tests",
        id: "base-test-failed",
        subject: "Pets.Api.Tests.returns the pet count",
        class: "breaking",
        message: 'fails against the revision (2.3.4) stack: expected count 3, got {"total":3}',
        evidence: [expect.objectContaining({ side: "base", ref: "2.2.4", path: "results/junit.xml" })],
      },
    ]);
    expect(layer.notes).toContain(
      "2 test(s) from base (2.2.4) ran against the revision (2.3.4) stack, 1 failed",
    );
  });

  it("passes when the revision keeps the behaviour", async () => {
    const { exitCode, layer } = await check({ start: START, test: TEST }, { revision: "2.3.5" });
    expect(exitCode).toBe(0);
    expect(layer).toMatchObject({ status: "ran", findings: [] });
  });

  it("runs stop and stops the app after a test timeout", async () => {
    const pidFile = join(scratch, "app.pid");
    const stopMarker = join(scratch, "stopped");
    const { exitCode, layer } = await check(
      {
        start: START,
        test: { ...TEST, run: 'node -e "setTimeout(() => {}, 60000)"', timeoutSeconds: 1 },
        stop: {
          run: `node -e "require('fs').writeFileSync(process.env.STOP_MARKER, process.env.COMPAT_SIDE)"`,
        },
      },
      { env: { APP_PID_FILE: pidFile, STOP_MARKER: stopMarker } },
    );
    expect(exitCode).toBe(1);
    expect(layer.status).toBe("failed");
    expect(layer.error).toContain("test command at base (2.2.4) timed out after 1 s");
    expect(readFileSync(stopMarker, "utf8")).toBe("revision");
    expect(isProcessAlive(Number(readFileSync(pidFile, "utf8")))).toBe(false);
  });

  it("runs stop when the stack does not get ready", async () => {
    const stopMarker = join(scratch, "stopped");
    const requests = join(scratch, "requests");
    // The timeout is far longer than any app start; the clock passes it once the app has answered 404.
    useSteerableClock();
    const checking = check(
      {
        start: { ...START, ready: "http://127.0.0.1:{port}/missing", timeoutSeconds: 120 },
        test: TEST,
        stop: { run: `node -e "require('fs').writeFileSync(process.env.STOP_MARKER, '1')"` },
      },
      { env: { STOP_MARKER: stopMarker, APP_REQUEST_LOG: requests } },
    );
    await waitForLine(requests, "404 /missing");
    passTime(120_000);
    const { layer } = await checking;
    expect(layer.status).toBe("failed");
    expect(layer.error).toContain("start command at revision (2.3.4)");
    expect(layer.error).toContain("not ready after 120 s (last: HTTP 404)");
    expect(existsSync(stopMarker)).toBe(true);
  });

  it("reruns the tests and does not report a test that passes on a retry", async () => {
    const { layer } = await check(
      { start: START, test: TEST, retries: 1 },
      { revision: "2.3.5", env: { FLAKY_MARKER: join(scratch, "warm") } },
    );
    expect(layer.status).toBe("ran");
    expect(layer.findings).toEqual([]);
    expect(layer.notes).toContain(
      "1 test(s) failed and then passed on a retry: Pets.Api.Tests.is flaky on the first run",
    );
  });

  it("drops tests that already fail against the base stack when baseline is on", async () => {
    const env = { BROKEN_TEST: "1" };
    const without = await check({ start: START, test: TEST }, { env });
    expect(without.layer.findings.map((finding: { subject: string }) => finding.subject)).toEqual([
      "Pets.Api.Tests.returns the pet count",
      "Pets.Api.Tests.was already broken",
    ]);

    const withBaseline = await check({ start: START, test: TEST, baseline: true }, { env });
    expect(withBaseline.layer.status).toBe("ran");
    expect(withBaseline.layer.findings.map((finding: { subject: string }) => finding.subject)).toEqual([
      "Pets.Api.Tests.returns the pet count",
    ]);
    expect(withBaseline.layer.notes).toContain(
      "baseline: 1 of 3 test(s) already fail against the 2.2.4 stack and are not reported: Pets.Api.Tests.was already broken",
    );
  });

  it("accepts a failed test by name pattern", async () => {
    const { exitCode, layer } = await check({
      start: START,
      test: TEST,
      accept: [{ test: "*pet count", reason: "clients moved to total" }],
    });
    expect(exitCode).toBe(0);
    expect(layer.findings[0].accepted).toEqual({ reason: "clients moved to total" });
    expect(layer.notes).toContain("accept entry for *pet count accepted 1 failed test(s)");
  });

  it("fails when the test command writes no result file", async () => {
    const { exitCode, layer } = await check({
      start: START,
      test: { ...TEST, run: "echo cannot build >&2; exit 3" },
    });
    expect(exitCode).toBe(1);
    expect(layer.status).toBe("failed");
    const log = join(scratch, "logs", "behaviour", "check-test-base.log");
    expect(layer.error).toBe(
      `test command at base (2.2.4) exited 3 and wrote no file matching results/*.xml; full output in ${log}`,
    );
    expect(layer.outputs).toEqual([
      {
        command: "test command at base (2.2.4) exited 3 and wrote no file matching results/*.xml",
        tail: "cannot build",
        log,
      },
    ]);
    expect(readFileSync(log, "utf8")).toBe(
      "$ echo cannot build >&2; exit 3\n\n# stdout\n\n\n# stderr\ncannot build\n",
    );
  });

  describe("a test command that exits non-zero", () => {
    it("fails the layer when no test case failed, since the run did not finish", async () => {
      const run = `${junit(PASSED)}; echo test host crashed >&2; exit 3`;
      const { exitCode, layer } = await check({ test: { ...TEST, run } });
      expect(exitCode).toBe(1);
      const log = join(scratch, "logs", "behaviour", "check-test-base.log");
      const failure =
        "test command at base (2.2.4) exited 3 although no test case in results/*.xml failed, so the run is incomplete";
      expect(layer).toMatchObject({
        status: "failed",
        error: `${failure}; full output in ${log}`,
        findings: [],
        outputs: [{ command: failure, tail: "test host crashed", log }],
      });
    });

    it("reports the failed test cases, which explain the exit code", async () => {
      const { layer } = await check({ test: { ...TEST, run: `${junit(FAILED)}; exit 1` } });
      expect(layer.status).toBe("ran");
      expect(layer.findings).toMatchObject([{ subject: "A.works", class: "breaking" }]);
    });

    it("fails the layer when a retry exits non-zero although none of its test cases failed", async () => {
      const marker = join(scratch, "second-attempt");
      const run = `if [ -f "${marker}" ]; then ${junit(PASSED)}; exit 3; else touch "${marker}"; ${junit(FAILED)}; exit 1; fi`;
      const { layer } = await check({ test: { ...TEST, run }, retries: 1 });
      expect(layer.status).toBe("failed");
      expect(layer.error).toContain(
        "test command at base (2.2.4) exited 3 although no test case in results/*.xml failed, so the run is incomplete",
      );
      expect(layer.error).toContain(join(scratch, "logs", "behaviour", "check-test-base-retry1.log"));
    });

    it("fails the layer in the baseline cycle by the same rule", async () => {
      const { layer } = await check({
        start: START,
        test: { ...TEST, run: `${junit(PASSED)}; exit 3` },
        baseline: true,
      });
      expect(layer.status).toBe("failed");
      expect(layer.error).toContain(
        "baseline: test command at base (2.2.4) exited 3 although no test case in results/*.xml failed, so the run is incomplete",
      );
    });
  });

  it("fails when the background app exited while another process answers on its address", async () => {
    const other = createServer((_, response) => response.end("ok"));
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    const { port } = other.address() as AddressInfo;
    const pidFile = join(scratch, "app.pid");
    try {
      const { exitCode, layer } = await check({
        start: {
          ...START,
          run: `echo address in use; echo $$ > '${pidFile}'; exit 1`,
          ready: `http://127.0.0.1:${port}/`,
        },
        // The tests pass against the other process, after the app is gone.
        test: {
          ...TEST,
          run: `until [ -s '${pidFile}' ] && ! kill -0 $(cat '${pidFile}') 2>/dev/null; do sleep 0.05; done; ${junit(PASSED)}`,
        },
      });
      expect(exitCode).toBe(1);
      expect(layer.status).toBe("failed");
      expect(layer.error).toContain("the app exited 1");
    } finally {
      await new Promise((resolve) => other.close(resolve));
    }
  });

  describe("skipped test cases", () => {
    it("does not count them as tests that ran, in the check and in the baseline", async () => {
      const { layer } = await check({
        start: START,
        test: { ...TEST, run: junit(PASSED + SKIPPED) },
        baseline: true,
      });
      expect(layer.status).toBe("ran");
      expect(layer.notes).toContain(
        "1 test(s) from base (2.2.4) ran against the revision (2.3.4) stack, 0 failed, 1 skipped",
      );
      expect(layer.notes).toContain("baseline: all 1 test(s) pass against the 2.2.4 stack, 1 skipped");
    });

    it("does not take a failed test that a retry skipped for one that passed", async () => {
      const failedThenSkipped = `if [ -e again ]; then ${junit(FAILED + SKIPPED)}; else touch again; ${junit(PASSED + SKIPPED.replace("<skipped/>", '<failure message="broke"/>'))}; fi; exit 1`;
      const { exitCode, layer } = await check({ test: { ...TEST, run: failedThenSkipped }, retries: 1 });
      expect(exitCode).toBe(1);
      expect(layer.findings.map((finding: { subject: string }) => finding.subject)).toEqual(["A.later"]);
      expect(layer.notes.join("\n")).not.toContain("passed on a retry");
    });

    it("fails the layer when every test case was skipped", async () => {
      const { exitCode, layer } = await check({ test: { ...TEST, run: junit(SKIPPED + SKIPPED_TOO) } });
      expect(exitCode).toBe(1);
      expect(layer).toMatchObject({
        status: "failed",
        error: "test command at base (2.2.4): the result files hold no test case that ran (2 skipped)",
      });
    });
  });

  it("redacts the GitHub token a failing command printed, in the report and in its log file", async () => {
    const token = "ghs_0123456789abcdef";
    const { layer } = await check(
      { start: { run: 'echo "+ login -p $GH_TOKEN" >&2; exit 1' }, test: TEST },
      { env: { GH_TOKEN: token } },
    );
    const log = join(scratch, "logs", "behaviour", "check-start-revision.log");
    expect(layer.status).toBe("failed");
    expect(layer.outputs).toEqual([
      { command: "start command at revision (2.3.4) exited 1", tail: "+ login -p ***", log },
    ]);
    expect(readFileSync(log, "utf8")).toBe(
      '$ echo "+ login -p $GH_TOKEN" >&2; exit 1\n\n# stdout\n\n\n# stderr\n+ login -p ***\n',
    );
  });

  it("runs stop once when the check is interrupted while the tests run", async () => {
    const started = join(scratch, "test-started");
    const stopped = join(scratch, "stopped");
    const checking = check(
      {
        test: {
          ...TEST,
          run: `node -e "require('fs').writeFileSync(process.env.TEST_STARTED, 'running\\n'); setTimeout(() => {}, 600000)"`,
        },
        stop: { run: `node -e "require('fs').appendFileSync(process.env.STOPPED, 'stopped\\n')"` },
      },
      { env: { TEST_STARTED: started, STOPPED: stopped } },
    );
    await waitForLine(started, "running");
    // What the CLI does on SIGINT or SIGTERM, without ending this process.
    killWorkingProcessGroups();
    expect(await runInterruptCleanups(60_000)).toBe(true);
    expect(readFileSync(stopped, "utf8")).toBe("stopped\n");
    const { layer } = await checking;
    expect(layer.status).toBe("failed");
    expect(readFileSync(stopped, "utf8")).toBe("stopped\n");
  });

  it("lets a stop that already runs finish when the check is interrupted", async () => {
    const stopping = join(scratch, "stopping");
    const mayFinish = join(scratch, "may-finish");
    const stopped = join(scratch, "stopped");
    const checking = check(
      {
        test: { ...TEST, run: junit(PASSED) },
        stop: {
          run: 'echo running > "$STOPPING"; until [ -f "$MAY_FINISH" ]; do sleep 0.05; done; echo done > "$STOPPED"',
        },
      },
      { env: { STOPPING: stopping, MAY_FINISH: mayFinish, STOPPED: stopped } },
    );
    await waitForLine(stopping, "running");
    killWorkingProcessGroups();
    writeFileSync(mayFinish, "");
    const { layer } = await checking;
    expect(layer.status).toBe("ran");
    expect(readFileSync(stopped, "utf8")).toBe("done\n");
  });

  it("keeps a server that the start script left in the background until stop", async () => {
    const pidFile = join(scratch, "app.pid");
    const { layer } = await check(
      {
        start: {
          run: `node app/server.mjs > "$SCRATCH/server.log" 2>&1 & until [ -s "$APP_PID_FILE" ] && node -e "fetch('http://127.0.0.1:{port}/hc').catch(() => process.exit(1))"; do sleep 0.05; done`,
        },
        test: TEST,
        stop: { run: 'kill "$(cat "$APP_PID_FILE")"' },
      },
      { revision: "2.3.5", env: { APP_PID_FILE: pidFile, SCRATCH: scratch } },
    );
    expect(layer).toMatchObject({ status: "ran", findings: [] });
    const pid = Number(readFileSync(pidFile, "utf8"));
    while (isProcessAlive(pid)) await new Promise((done) => setTimeout(done, 20));
  });

  it("keeps every line of a failed start in its log and names it in the baseline failure", async () => {
    const lines = Array.from({ length: 60 }, (_, index) => `step ${index + 1}`);
    const { layer } = await check({
      start: { run: `node -e "for (let i = 1; i <= 60; i++) console.error('step ' + i); process.exit(1)"` },
      test: TEST,
      baseline: true,
    });
    const log = join(scratch, "logs", "behaviour", "baseline-start-base.log");
    expect(layer.status).toBe("failed");
    expect(layer.error).toBe(`baseline: start command at base (2.2.4) exited 1; full output in ${log}`);
    expect(layer.outputs).toEqual([
      {
        command: "baseline: start command at base (2.2.4) exited 1",
        tail: lines.slice(-40).join("\n"),
        log,
      },
    ]);
    expect(readFileSync(log, "utf8")).toContain(`# stderr\n${lines.join("\n")}\n`);
    expect(layer.notes).toContain(`command logs in ${join(scratch, "logs", "behaviour")}`);
  });

  it("runs collect after a failed test run and before stop", async () => {
    const order = join(scratch, "order");
    const append = (word: string) =>
      `node -e "require('fs').appendFileSync(process.env.ORDER_FILE, '${word} ' + process.env.COMPAT_SIDE + '\\n'); console.log('${word} output')"`;
    const { layer } = await check(
      { start: START, test: TEST, collect: { run: append("collect") }, stop: { run: append("stop") } },
      { env: { ORDER_FILE: order } },
    );
    expect(layer.status).toBe("ran");
    expect(readFileSync(order, "utf8")).toBe("collect revision\nstop revision\n");
    const log = join(scratch, "logs", "behaviour", "check-collect-revision.log");
    expect(layer.notes).toContain(`collect command output in ${log}`);
    expect(readFileSync(log, "utf8")).toContain("# stdout\ncollect output\n");
  });

  describe("verify", () => {
    const commitOf = (ref: string) => repo.git("rev-parse", `${ref}^{commit}`).trim();

    it("notes that the stack was not verified and how long start took", async () => {
      const { layer } = await check({ start: START, test: TEST, baseline: true });
      const revision = commitOf("2.3.4").slice(0, 12);
      const base = commitOf("2.2.4").slice(0, 12);
      expect(layer.notes).toContain(
        `the stack's code was not verified to be revision (2.3.4, ${revision}); set verify to prove it`,
      );
      expect(layer.notes).toContain(
        `baseline: the stack's code was not verified to be base (2.2.4, ${base}); set verify to prove it`,
      );
      expect(layer.notes).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^start command at revision \(2\.3\.4\) took \d+\.\d s$/),
          expect.stringMatching(/^baseline: start command at base \(2\.2\.4\) took \d+\.\d s$/),
        ]),
      );
    });

    it("runs the tests when the stack's URL reports the side's commit", async () => {
      const { layer } = await check({
        start: START,
        test: TEST,
        verify: { url: "http://127.0.0.1:{port}/version" },
      });
      expect(layer.status).toBe("ran");
      expect(layer.findings).toHaveLength(1);
      const commit = commitOf("2.3.4");
      expect(layer.notes).toContain(
        `verified the stack runs revision (2.3.4, ${commit.slice(0, 12)}): it reported ${commit}`,
      );
    });

    it("fails the layer, without running the tests, when the stack reports another commit, and still stops it", async () => {
      const stopMarker = join(scratch, "stopped");
      const stale = commitOf("2.2.4");
      const { exitCode, layer } = await check(
        {
          start: START,
          test: TEST,
          verify: { url: "http://127.0.0.1:{port}/version", expect: "{commit}" },
          stop: { run: `node -e "require('fs').writeFileSync(process.env.STOP_MARKER, '1')"` },
        },
        { env: { STALE_REVISION: stale, STOP_MARKER: stopMarker } },
      );
      expect(exitCode).toBe(1);
      expect(layer.status).toBe("failed");
      expect(layer.findings).toEqual([]);
      expect(layer.error).toMatch(
        new RegExp(
          `^verify URL http://127\\.0\\.0\\.1:\\d+/version at revision \\(2\\.3\\.4\\): ` +
            `the stack reported "${stale}", expected ${commitOf("2.3.4")}$`,
        ),
      );
      expect(existsSync(stopMarker)).toBe(true);
      expect(existsSync(join(scratch, "logs", "behaviour", "check-test-base.log"))).toBe(false);
    });

    it("accepts a short commit printed by a verify command at the stack's side", async () => {
      const { layer } = await check({
        start: START,
        test: TEST,
        verify: { run: `node -e "console.log('revision ' + process.env.COMPAT_COMMIT.slice(0, 7))"` },
      });
      expect(layer.status).toBe("ran");
      expect(layer.notes).toContain(
        `verified the stack runs revision (2.3.4, ${commitOf("2.3.4").slice(0, 12)}): it reported ${commitOf("2.3.4")}`,
      );
    });

    it("expands {ref} and names the log of a verify command that reports something else", async () => {
      const { layer } = await check({
        start: START,
        test: TEST,
        verify: { run: "echo 2.2.4", expect: "{ref}" },
      });
      const log = join(scratch, "logs", "behaviour", "check-verify-revision.log");
      expect(layer.status).toBe("failed");
      expect(layer.error).toBe(
        `verify command at revision (2.3.4): the stack reported "2.2.4", expected 2.3.4; full output in ${log}`,
      );
      expect(layer.outputs).toEqual([
        {
          command: 'verify command at revision (2.3.4): the stack reported "2.2.4", expected 2.3.4',
          tail: "2.2.4",
          log,
        },
      ]);
    });

    it("verifies the baseline stack against the test side's commit", async () => {
      const { layer } = await check(
        { start: START, test: TEST, baseline: true, verify: { url: "http://127.0.0.1:{port}/version" } },
        { env: { STALE_REVISION: "0000000" } },
      );
      expect(layer.status).toBe("failed");
      expect(layer.error).toMatch(
        /^baseline: verify URL \S+ at base \(2\.2\.4\): the stack reported "0000000", expected [0-9a-f]{40}$/,
      );
    });
  });

  it("runs the tests against a stack started outside the tool when only test is configured", async () => {
    // Nothing listens on the cycle's port, so both tests fail; the layer still runs and names the stack side.
    const { exitCode, layer } = await check({ test: TEST });
    expect(exitCode).toBe(1);
    expect(layer.status).toBe("ran");
    expect(layer.findings.map((finding: { subject: string }) => finding.subject)).toEqual([
      "Pets.Api.Tests.returns the pet count",
      "Pets.Api.Tests.answers the health check",
    ]);
    const revision = repo.git("rev-parse", "2.3.4^{commit}").trim().slice(0, 12);
    expect(layer.notes).toContain(
      `the stack's code was not verified to be revision (2.3.4, ${revision}); set verify to prove it`,
    );
    expect(layer.notes).toContain(
      "2 test(s) from base (2.2.4) ran against the revision (2.3.4) stack, 2 failed",
    );
  });

  it("does not run collect when every test passes", async () => {
    const order = join(scratch, "order");
    const { layer } = await check(
      {
        start: START,
        test: TEST,
        collect: { run: `node -e "require('fs').writeFileSync(process.env.ORDER_FILE, 'collect')"` },
      },
      { revision: "2.3.5", env: { ORDER_FILE: order } },
    );
    expect(layer.status).toBe("ran");
    expect(existsSync(order)).toBe(false);
  });
});
