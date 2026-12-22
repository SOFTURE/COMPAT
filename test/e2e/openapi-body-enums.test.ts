import { describe, expect, it } from "vitest";
import { main } from "../../src/main.js";
import { createRepo, writeRepoFile } from "../helpers/git-repo.js";
import { findRealOasdiff, shouldSkipRealOasdiff } from "../helpers/oasdiff.js";
import { compareOpenapiSpecs } from "../helpers/run-openapi.js";
import { createIo } from "../helpers/stub-layer.js";

type Schema = Record<string, unknown>;

const oasdiff = findRealOasdiff();
const ID = "response-body-enum-value-added";
const values = (...listed: unknown[]) => ({ type: "string", enum: listed });
const STATUS = { $ref: "#/components/schemas/Status" };

/** `GET /status/{id}` that returns the schema; `Status` is a component. */
function toSpec(body: Schema, status: Schema = values("New", "Paid"), mediaTypes = ["application/json"]) {
  const content = Object.fromEntries(mediaTypes.map((name) => [name, { schema: body }]));
  const id = { name: "id", in: "path", required: true, schema: { type: "string" } };
  return {
    openapi: "3.0.3",
    info: { title: "t", version: "1" },
    paths: {
      "/status/{id}": { get: { parameters: [id], responses: { "200": { description: "ok", content } } } },
    },
    components: { schemas: { Status: status } },
  };
}

const MORE = values("New", "Paid", "Refunded");

describe.skipIf(shouldSkipRealOasdiff(oasdiff))(
  "an enum as the whole response body with real oasdiff",
  () => {
    const compare = async (base: object, revision: object) => {
      const { findings } = await compareOpenapiSpecs(base, revision, oasdiff ?? "oasdiff");
      return findings.filter((finding) => finding.class !== "safe");
    };

    it.each([
      ["a reference", STATUS],
      ["a nullable reference", { nullable: true, allOf: [STATUS] }],
    ])("reports a new value behind %s as breaking", async (_, body) => {
      const findings = await compare(toSpec(body), toSpec(body, MORE));
      expect(findings.map(({ id, message }) => [id, message])).toEqual([
        [ID, "added the new `Refunded` enum value to the response body for the response status `200`"],
      ]);
      expect(findings[0]?.class).toBe("breaking");
    });

    it("reports one value once, however many media types return it", async () => {
      const mediaTypes = ["text/plain", "application/json", "text/json"];
      const base = toSpec(STATUS, undefined, mediaTypes);
      expect(await compare(base, toSpec(STATUS, MORE, mediaTypes))).toHaveLength(1);
    });

    it("finds it when the media type has parameters in one spec only", async () => {
      const revision = toSpec(STATUS, MORE, ["application/json; charset=utf-8"]);
      expect((await compare(toSpec(STATUS), revision)).map(({ id }) => id)).toContain(ID);
    });

    it("says nothing when values are gone, moved or the body only became nullable", async () => {
      const getIds = async (base: object, revision: object) =>
        (await compare(base, revision)).map(({ id }) => id);
      expect(await getIds(toSpec(STATUS, MORE), toSpec(STATUS))).toEqual([]);
      expect(await getIds(toSpec(STATUS), toSpec(values("Paid", "New")))).toEqual([]);
      const nullable = toSpec({ ...values("New", "Paid", null), nullable: true });
      expect(await getIds(toSpec(STATUS), nullable)).toEqual(["response-body-became-nullable"]);
    });

    it("lets an accept entry name it", async () => {
      const repo = createRepo([
        { files: { "api.json": JSON.stringify(toSpec(STATUS)) }, tag: "1" },
        { files: { "api.json": JSON.stringify(toSpec(STATUS, MORE)) }, tag: "2" },
      ]);
      try {
        const accept = [{ id: ID, operation: "GET /status/{id}", reason: "clients fall back" }];
        const api = { name: "api", source: { kind: "file", path: "api.json" }, accept };
        const config = { layers: { openapi: { apis: [api], oasdiff: { path: oasdiff } } } };
        writeRepoFile(repo, "c.json", JSON.stringify(config));
        const run = createIo(repo.dir);
        expect(await main(["check", "--base", "1", "--revision", "2", "--config", "c.json"], run.io)).toBe(0);
        expect(run.stdout()).toContain("accepted: clients fall back");
      } finally {
        repo.cleanup();
      }
    });
  },
);
