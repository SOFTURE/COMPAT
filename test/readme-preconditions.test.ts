import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/** The preconditions script of the README, run against a stand-in `psql`. */
const script = /```sh\n(#!\/usr\/bin\/env bash\n# scripts\/prod-max-ids\.sh\n[\s\S]*?)```/.exec(
  readFileSync(new URL("../README.md", import.meta.url), "utf8"),
)?.[1];
const dir = mkdtempSync(join(tmpdir(), "compat-readme-preconditions-"));

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function runScript(psql: string) {
  if (script === undefined) throw new Error("the README has no scripts/prod-max-ids.sh block");
  writeFileSync(join(dir, "psql"), `#!/usr/bin/env bash\n${psql}\n`);
  chmodSync(join(dir, "psql"), 0o755);
  return spawnSync("bash", ["-c", script], {
    encoding: "utf8",
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      PROD_READONLY_URL: "postgres://unused",
      COMPAT_TABLES: "dictionaries.PetBreeds\nPets",
    },
  });
}

describe("README preconditions script", () => {
  it("prints one line per table and quotes every part of its name", () => {
    const result = runScript('printf "%s\\n" "$*" >&2; echo 417');
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("dictionaries.PetBreeds\t417\nPets\t417\n");
    expect(result.stderr).toContain('FROM "dictionaries"."PetBreeds"\n');
    expect(result.stderr).toContain('FROM "Pets"\n');
  });

  it("fails when psql fails, so no table reads as empty", () => {
    const result = runScript("exit 2");
    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe("");
  });
});
