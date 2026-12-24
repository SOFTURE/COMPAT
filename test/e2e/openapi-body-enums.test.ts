import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

    it("writes a whole number as the spec does", async () => {
      const [base, revision] = [
        [0, 1],
        [0, 1, 200],
      ].map((listed) => toSpec(STATUS, { type: "integer", enum: listed })) as [object, object];
      expect((await compare(base, revision)).map(({ message }) => message)).toEqual([
        "added the new `200` enum value to the response body for the response status `200`",
      ]);
      const versions = await compare(toSpec(STATUS), toSpec(STATUS, values("New", "Paid", "2.00")));
      expect(versions[0]?.message).toContain("`2.00`");
    });

    it("reports one value once, however many media types return it", async () => {
      const mediaTypes = ["text/plain", "application/json", "text/json"];
      const base = toSpec(STATUS, undefined, mediaTypes);
      expect(await compare(base, toSpec(STATUS, MORE, mediaTypes))).toHaveLength(1);
    });

    it("reports a new value of a body written in place once, as for a reference", async () => {
      const mediaTypes = ["application/json", "text/json"];
      const [base, revision] = [values("New", "Paid"), MORE].map((body) =>
        toSpec(body, undefined, mediaTypes),
      ) as [object, object];
      const findings = await compare(base, revision);
      expect(findings.map(({ id, message, class: found }) => [id, found, message])).toEqual([
        [
          ID,
          "breaking",
          "added the new `Refunded` enum value to the response body for the response status `200`",
        ],
      ]);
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

    describe("with the settings of oasdiff", () => {
      const at = (path: string, extra: Schema, status?: Schema) => {
        const { paths, ...spec } = toSpec(STATUS, status);
        return { ...spec, paths: { [path]: { get: { ...paths["/status/{id}"].get, ...extra } } } };
      };
      const getIds = async (path: string, extra: Schema, args: string[], revisionPath = path) => {
        const [base, revision] = [at(path, extra), at(revisionPath, extra, MORE)];
        const { findings } = await compareOpenapiSpecs(base, revision, oasdiff ?? "oasdiff", args);
        return findings.map((finding) => `${finding.class} ${finding.id}`);
      };
      const FOUND = [`breaking ${ID}`];
      const INTERNAL = "/internal/status/{id}";

      it("leaves out an operation that --unmatch-path or --match-path leaves out", async () => {
        expect(await getIds(INTERNAL, {}, ["--unmatch-path", "^/internal"])).toEqual([]);
        expect(await getIds(INTERNAL, {}, ["--match-path", "^/public"])).toEqual([]);
        expect(await getIds("/public/status/{id}", {}, ["--unmatch-path", "^/internal"])).toEqual(FOUND);
      });

      it("leaves out an operation that --filter-extension leaves out", async () => {
        const args = ["--filter-extension", "x-internal"];
        expect(await getIds(INTERNAL, { "x-internal": true }, args)).toEqual([]);
        expect(await getIds(INTERNAL, {}, args)).toEqual(FOUND);
      });

      it("leaves out an operation whose x-stability-level promises nothing", async () => {
        expect(await getIds(INTERNAL, { "x-stability-level": "alpha" }, [])).toEqual([]);
        expect(await getIds(INTERNAL, { "x-stability-level": "stable" }, [])).toEqual(FOUND);
      });

      it("finds it when the prefixes that are stripped differ", async () => {
        const args = ["--strip-prefix-base", "/v1", "--strip-prefix-revision", "/v2"];
        expect(await getIds("/v1/status/{id}", {}, args, "/v2/status/{id}")).toEqual(FOUND);
      });

      it("takes the value of an --err-ignore line and the level of a --severity-levels file", async () => {
        const dir = mkdtempSync(join(tmpdir(), "body-enums-"));
        try {
          const [ignore, levels] = [join(dir, "ignore.txt"), join(dir, "levels.txt")];
          const line = (value: string) =>
            `GET /status/{id} added the new \`${value}\` enum value to the \`whole-body\` response property for the response status \`200\`\n`;
          writeFileSync(ignore, line("Refunded"));
          expect(await getIds("/status/{id}", {}, ["--err-ignore", ignore])).toEqual([]);
          writeFileSync(ignore, line("Lost"));
          expect(await getIds("/status/{id}", {}, ["--err-ignore", ignore])).toEqual(FOUND);
          writeFileSync(levels, "response-property-enum-value-added warn\n");
          expect(await getIds("/status/{id}", {}, ["--severity-levels", levels])).toEqual([
            `needs-action ${ID}`,
          ]);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      });

      it("never shows the name oasdiff gets for the body", async () => {
        const other: Schema = { type: "integer", enum: [1, 2] };
        const bodies: Schema[] = [STATUS, { type: "string" }, other, { type: "array", items: STATUS }, {}];
        const union = { oneOf: [STATUS, { type: "object", properties: { a: other } }] };
        for (const lang of ["en", "es"]) {
          for (const body of [...bodies, union]) {
            for (const [base, revision] of [
              [STATUS, body],
              [body, STATUS],
            ] as const) {
              const specs = [
                toSpec(base, undefined, ["text/plain", "application/json"]),
                toSpec(revision, MORE, ["text/plain", "application/json"]),
              ] as const;
              const run = await compareOpenapiSpecs(...specs, oasdiff ?? "oasdiff", ["--lang", lang]);
              expect(JSON.stringify(run)).not.toContain("whole-body");
            }
          }
        }
      });

      it("keeps the changes of a property that has that name", async () => {
        const toBody = (status: Schema) => ({ type: "object", properties: { "whole-body": status } });
        const findings = await compare(toSpec(toBody(values("New"))), toSpec(toBody(values("New", "Paid"))));
        expect(findings.map(({ id }) => id)).toEqual(["response-property-enum-value-added"]);
      });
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
