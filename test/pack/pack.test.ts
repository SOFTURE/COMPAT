// biome-ignore-all lint/suspicious/noTemplateCurlyInString: Compose interpolation syntax is the test input
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createRepo, writeRepoFile } from "../helpers/git-repo.js";
import { waitForLine } from "../helpers/steerable-clock.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const cliPath = `${root}dist/cli.js`;

describe("published package", () => {
  it("has a built CLI with a node shebang", () => {
    expect(existsSync(cliPath), "run `npm run build` before `npm run test:pack`").toBe(true);
    expect(readFileSync(cliPath, "utf8").startsWith("#!/usr/bin/env node\n")).toBe(true);
  });

  it("packs dist only, with the CLI", () => {
    const output = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd: root,
      encoding: "utf8",
    });
    const [pack] = JSON.parse(output) as [{ files: { path: string }[] }];
    const paths = pack.files.map((file) => file.path);
    expect(paths).toContain("dist/cli.js");
    expect(paths).toContain("package.json");
    expect(paths).toContain("LICENSE");
    expect(paths).toContain("README.md");
    expect(
      paths.filter(
        (path) => path.startsWith("src/") || path.startsWith("test/") || path.startsWith("context/"),
      ),
    ).toEqual([]);
  });

  it("runs --help from the built CLI", () => {
    const output = execFileSync("node", [cliPath, "--help"], { encoding: "utf8" });
    expect(output).toContain("Usage: softure-compat check");
  });

  it("runs init and then check from the built CLI", () => {
    const repo = createRepo([
      { files: { "compose.yaml": "services:\n  api:\n    environment:\n      A: ${A:-1}\n" }, tag: "v1" },
    ]);
    try {
      const init = spawnSync("node", [cliPath, "init"], { cwd: repo.dir, encoding: "utf8" });
      expect(init.status, init.stderr).toBe(0);
      expect(init.stderr).toContain("config enabled: compose.yaml");
      writeRepoFile(
        repo,
        "compose.yaml",
        "services:\n  api:\n    environment:\n      A: ${A:-1}\n      B: ${B}\n",
      );
      repo.git("commit", "-q", "-am", "v2");
      const check = spawnSync("node", [cliPath, "check", "--base", "v1", "--revision", "HEAD"], {
        cwd: repo.dir,
        encoding: "utf8",
      });
      expect(check.status, check.stderr).toBe(0);
      expect(check.stdout).toContain("config-key-added-required");
      const strict = spawnSync(
        "node",
        [cliPath, "check", "--base", "v1", "--revision", "HEAD", "--fail-on", "needs-action"],
        { cwd: repo.dir, encoding: "utf8" },
      );
      expect(strict.status).toBe(1);
    } finally {
      repo.cleanup();
    }
  });

  it("runs the stop command of the behaviour layer when the built CLI gets SIGTERM", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "compat-pack-"));
    const started = join(scratch, "test-started");
    const stopped = join(scratch, "stopped");
    const repo = createRepo([
      { files: { "a.txt": "1" }, tag: "v1" },
      { files: { "a.txt": "2" }, tag: "v2" },
    ]);
    try {
      writeRepoFile(
        repo,
        "compat.config.json",
        JSON.stringify({
          layers: {
            behaviour: {
              test: {
                run: `node -e "require('fs').writeFileSync(process.env.TEST_STARTED, 'running\\n'); setTimeout(() => {}, 600000)"`,
                results: { kind: "junit", path: "results/*.xml" },
              },
              stop: {
                run: `node -e "require('fs').writeFileSync(process.env.STOPPED, process.env.COMPAT_SIDE)"`,
              },
            },
          },
        }),
      );
      const cli = spawn(
        "node",
        [cliPath, "check", "--base", "v1", "--revision", "v2", "--log-dir", scratch],
        {
          cwd: repo.dir,
          env: { ...process.env, TEST_STARTED: started, STOPPED: stopped },
          stdio: ["ignore", "ignore", "pipe"],
        },
      );
      let stderr = "";
      cli.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      const exited = new Promise<number | null>((resolve) => cli.once("exit", (code) => resolve(code)));
      await waitForLine(started, "running");
      cli.kill("SIGTERM");
      expect(await exited, stderr).toBe(143);
      expect(stderr).toContain("softure-compat: interrupted by SIGTERM");
      expect(readFileSync(stopped, "utf8")).toBe("revision");
    } finally {
      repo.cleanup();
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
