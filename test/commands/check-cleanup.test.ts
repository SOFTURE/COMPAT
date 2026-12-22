import { rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { runCheck } from "../../src/commands/check.js";
import { createRepo, type TestRepo, writeRepoFile } from "../helpers/git-repo.js";
import { createIo, createStubLayer } from "../helpers/stub-layer.js";

// A container that ran as another user leaves files this user cannot remove; no portable fixture can make those.
vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return { ...original, rm: vi.fn(original.rm) };
});

let repo: TestRepo;
beforeAll(() => {
  repo = createRepo([
    { files: { "a.txt": "1" }, tag: "v1" },
    { files: { "a.txt": "2" }, tag: "v2" },
  ]);
  writeRepoFile(repo, "safe.json", JSON.stringify({ layers: { stub: { level: "safe" } } }));
  writeRepoFile(repo, "breaking.json", JSON.stringify({ layers: { stub: { level: "breaking" } } }));
});
afterEach(() => vi.mocked(rm).mockReset());
afterAll(() => repo.cleanup());

describe("runCheck when the temp directory cannot be removed", () => {
  it.each([
    ["safe.json", 0],
    ["breaking.json", 1],
  ])("keeps the exit code of the gate and warns (%s)", async (configPath, exitCode) => {
    vi.mocked(rm).mockRejectedValue(Object.assign(new Error("denied"), { code: "EACCES" }));
    const run = createIo(repo.dir, [createStubLayer()]);
    const code = await runCheck(
      { base: "v1", revision: "v2", format: "md", failOn: "breaking", allowIncomplete: false, configPath },
      run.io,
    );
    expect(code).toBe(exitCode);
    expect(run.stderr()).toMatch(/warning: cannot remove the temp directory \/\S+ \(EACCES\)\n/);
    const [, kept = ""] = /temp directory (\/\S+) \(/.exec(run.stderr()) ?? [];
    rmSync(kept, { recursive: true });
  });
});
