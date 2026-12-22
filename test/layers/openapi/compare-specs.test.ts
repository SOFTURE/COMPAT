import { mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compareSpecs } from "../../../src/layers/openapi/compare-specs.js";
import { findRealOasdiff, shouldSkipRealOasdiff } from "../../helpers/oasdiff.js";

const oasdiff = findRealOasdiff();
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

/** An operation that returns a type with a base class, so the specs are compared on copies too. */
const spec = (id: string) => ({
  openapi: "3.0.3",
  info: { title: "t", version: "1" },
  paths: {
    "/dogs": {
      get: {
        responses: { "200": { description: "ok", content: { "application/json": { schema: ref("Dog") } } } },
      },
    },
  },
  components: {
    schemas: {
      Pet: { type: "object", properties: { id: { type: id } } },
      Dog: { allOf: [ref("Pet"), { type: "object" }] },
    },
  },
});

let dir: string;
const at = (name: string) => join(dir, name);

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "compat-compare-specs-")));
  await writeFile(at("base.json"), JSON.stringify(spec("string")));
  await writeFile(at("revision.json"), JSON.stringify(spec("integer")));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const compare = () =>
  compareSpecs({
    oasdiff: { path: oasdiff ?? "oasdiff", version: "", source: "path" },
    baseFile: at("base.json"),
    revisionFile: at("revision.json"),
    env: process.env,
  });

describe.skipIf(shouldSkipRealOasdiff(oasdiff))("compareSpecs with real oasdiff", () => {
  it("writes its copies to new files only and removes them", async () => {
    await writeFile(at("kept.txt"), "kept");
    const names = ["base-base.json", "revision-revision.json"].map((name) => `.softure-compat-${name}`);
    for (const name of names) await symlink(at("kept.txt"), at(name));
    const before = await readdir(dir);
    const compared = await compare();
    expect(compared.ok && compared.value.changes.map(({ id }) => id)).toEqual([
      "response-property-type-changed",
    ]);
    expect(await readFile(at("kept.txt"), "utf8")).toBe("kept");
    expect(await readdir(dir)).toEqual(before);
  });
});
