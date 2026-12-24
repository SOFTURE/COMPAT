import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isLoweredBreaking } from "../../src/layers/openapi/classify.js";
import { main } from "../../src/main.js";
import { createRepo, type TestRepo, writeRepoFile } from "../helpers/git-repo.js";
import { findRealOasdiff, shouldSkipRealOasdiff } from "../helpers/oasdiff.js";
import { createIo } from "../helpers/stub-layer.js";

const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/openapi/f1-f2/${name}`, import.meta.url), "utf8");
const oasdiff = findRealOasdiff();
const F2 = { id: "request-property-became-not-nullable", operation: "POST /api/pets/{petId}/medications" };

let repo: TestRepo;

beforeAll(() => {
  repo = createRepo([
    { files: { "api/b2c.yaml": fixture("base.yaml") }, tag: "2.2.4" },
    { files: { "api/b2c.yaml": fixture("revision.yaml") }, tag: "2.3.4" },
  ]);
  const api = { name: "b2c", source: { kind: "file", path: "api/b2c.yaml" } };
  writeRepoFile(
    repo,
    "plain.json",
    JSON.stringify({ layers: { openapi: { apis: [api], oasdiff: { path: oasdiff ?? "oasdiff" } } } }),
  );
  writeRepoFile(
    repo,
    "accepted.json",
    JSON.stringify({
      layers: {
        openapi: {
          apis: [
            {
              ...api,
              accept: [{ ...F2, reason: "the old app always sends an array; the handler does ?? []" }],
            },
          ],
          oasdiff: { path: oasdiff ?? "oasdiff" },
        },
      },
    }),
  );
  writeRepoFile(repo, "missing.json", JSON.stringify({ layers: { openapi: { apis: [api] } } }));
});
afterAll(() => repo.cleanup());

const check = (config: string, ...extra: string[]) => [
  "check",
  "--base",
  "2.2.4",
  "--revision",
  "2.3.4",
  "--config",
  config,
  ...extra,
];

describe.skipIf(shouldSkipRealOasdiff(oasdiff))("openapi layer with real oasdiff (research F1, F2)", () => {
  it("reports F2 as breaking and F1 as safe, and fails the gate", async () => {
    const run = createIo(repo.dir);
    expect(await main(check("plain.json", "--format", "json"), run.io)).toBe(1);
    const report = JSON.parse(run.stdout());
    const [layer] = report.layers;
    expect(layer.status).toBe("ran");
    const summary = layer.findings.map((finding: { id: string; class: string; subject: string }) => [
      finding.class,
      finding.id,
      finding.subject,
    ]);
    expect(summary).toEqual(
      expect.arrayContaining([
        ["breaking", F2.id, F2.operation],
        ["safe", "endpoint-added", "GET /api/shop/items"],
        ["safe", "endpoint-added", "GET /api/feature-flags"],
      ]),
    );
    expect(summary).toHaveLength(3);
    const f2 = layer.findings.find((finding: { id: string }) => finding.id === F2.id);
    expect(f2.evidence).toEqual([
      expect.objectContaining({ side: "base", ref: "2.2.4", path: "api/b2c.yaml", line: expect.any(Number) }),
      expect.objectContaining({
        side: "revision",
        ref: "2.3.4",
        path: "api/b2c.yaml",
        line: expect.any(Number),
      }),
    ]);
  });

  it("passes the gate when F2 is accepted and lists it as accepted", async () => {
    const run = createIo(repo.dir);
    expect(await main(check("accepted.json"), run.io)).toBe(0);
    expect(run.stdout()).toContain("**Gate: PASS**");
    expect(run.stdout()).toContain("## Accepted (1)");
    expect(run.stdout()).toContain("accepted: the old app always sends an array; the handler does ?? \\[]");
  });
});

describe("openapi layer without oasdiff", () => {
  const env = { ...process.env, PATH: "/nonexistent", SOFTURE_COMPAT_OASDIFF: undefined };

  it("is skipped with --no-download and fails the gate", async () => {
    const run = createIo(repo.dir);
    expect(await main(check("missing.json", "--no-download"), { ...run.io, env })).toBe(1);
    expect(run.stdout()).toContain("| openapi | skipped |");
    expect(run.stdout()).toContain("go install github.com/oasdiff/oasdiff@v1.46.0");
    expect(run.stdout()).toContain("oasdiff not found on PATH");
  });

  it("passes with --allow-incomplete", async () => {
    const run = createIo(repo.dir);
    expect(await main(check("missing.json", "--no-download", "--allow-incomplete"), { ...run.io, env })).toBe(
      0,
    );
  });
});

describe.skipIf(shouldSkipRealOasdiff(oasdiff))(
  "openapi layer across OpenAPI versions with real oasdiff",
  () => {
    const spec = (openapi: string, name: object) =>
      JSON.stringify({
        openapi,
        info: { title: "t", version: "1" },
        paths: {
          "/pets": {
            post: {
              requestBody: {
                content: {
                  "application/json": { schema: { type: "object", properties: { name } } },
                },
              },
              responses: { "200": { description: "ok" } },
            },
          },
        },
      });
    const NULLABLE_30 = { type: "string", nullable: true };
    const NULLABLE_31 = { type: ["null", "string"] };

    it.each([
      ["the same contract", spec("3.1.1", NULLABLE_31), []],
      [
        "a property that is no longer nullable",
        spec("3.1.1", { type: "string" }),
        ["request-property-became-not-nullable"],
      ],
    ])("compares 3.0 with 3.1: %s", async (_, revision, expected) => {
      const versions = createRepo([
        { files: { "api.json": spec("3.0.1", NULLABLE_30) }, tag: "2.2.4" },
        { files: { "api.json": revision }, tag: "2.3.4" },
      ]);
      try {
        const api = { name: "pets", source: { kind: "file", path: "api.json" } };
        writeRepoFile(
          versions,
          "c.json",
          JSON.stringify({ layers: { openapi: { apis: [api], oasdiff: { path: oasdiff ?? "oasdiff" } } } }),
        );
        const run = createIo(versions.dir);
        await main(check("c.json", "--format", "json"), run.io);
        const [layer] = JSON.parse(run.stdout()).layers;
        expect(layer.status).toBe("ran");
        expect(layer.findings.map(({ id }: { id: string }) => id)).toEqual(expected);
      } finally {
        versions.cleanup();
      }
    });
  },
);

describe.skipIf(shouldSkipRealOasdiff(oasdiff))("openapi layer on spec shapes oasdiff plays down", () => {
  type Schema = Record<string, unknown>;

  /** The finding ids and classes between two specs that differ as given: parts of a JSON document, or whole YAML ones. */
  async function compare(base: Schema | string, revision: Schema | string): Promise<string[]> {
    const document = (parts: Schema | string) =>
      typeof parts === "string"
        ? parts
        : JSON.stringify({ openapi: "3.0.3", info: { title: "t", version: "1" }, ...parts });
    const shapes = createRepo([
      { files: { "api.json": document(base) }, tag: "2.2.4" },
      { files: { "api.json": document(revision) }, tag: "2.3.4" },
    ]);
    try {
      const api = { name: "pets", source: { kind: "file", path: "api.json" } };
      writeRepoFile(
        shapes,
        "c.json",
        JSON.stringify({ layers: { openapi: { apis: [api], oasdiff: { path: oasdiff ?? "oasdiff" } } } }),
      );
      const run = createIo(shapes.dir);
      await main(check("c.json", "--format", "json"), run.io);
      const [layer] = JSON.parse(run.stdout()).layers;
      expect(layer.status).toBe("ran");
      return layer.findings.map((finding: { id: string; class: string }) => `${finding.id} ${finding.class}`);
    } finally {
      shapes.cleanup();
    }
  }

  it("reports a changed parameter that is declared for the whole path", async () => {
    const paths = (type: string) => ({
      paths: {
        "/pets/{petId}": {
          parameters: [{ name: "petId", in: "path", required: true, schema: { type } }],
          get: { responses: { "200": { description: "ok" } } },
        },
      },
    });
    expect(await compare(paths("string"), paths("integer"))).toEqual([
      "request-parameter-type-changed breaking",
    ]);
  });

  describe("allOf", () => {
    const text = { type: "string" };
    const object = (properties: Schema, extra: Schema = {}) => ({ type: "object", properties, ...extra });
    const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
    /** One operation that takes and returns `Dog`. */
    const spec = (schemas: Schema) => {
      const content = { "application/json": { schema: ref("Dog") } };
      const responses = { "200": { description: "ok", content } };
      return {
        paths: { "/pets": { post: { requestBody: { content }, responses } } },
        components: { schemas },
      };
    };
    const inherited = (base: Schema, own: Schema, name = "Base") =>
      spec({ [name]: base, Dog: { allOf: [ref(name), own] } });
    const closed = { additionalProperties: false };
    const required = (...names: string[]) => ({ required: names });

    it.each([
      [
        "a type changed in the base class",
        inherited(object({ id: text }), object({ tag: text })),
        inherited(object({ id: { type: "integer" } }), object({ tag: text })),
        ["request-property-type-changed", "response-property-type-changed"],
      ],
      [
        "a required response property removed from closed classes",
        inherited(
          object({ id: text, at: text }, { ...required("id", "at"), ...closed }),
          object({ tag: text }, closed),
        ),
        inherited(object({ id: text }, { ...required("id"), ...closed }), object({ tag: text }, closed)),
        ["response-required-property-removed"],
      ],
    ])("keeps %s breaking", async (_, base, revision, expected) => {
      const breaking = (await compare(base, revision)).filter((finding) => finding.endsWith(" breaking"));
      expect(breaking).toEqual(expected.map((id) => `${id} breaking`));
    });

    it.each([
      [
        "block",
        "\n          type: object\n          additionalProperties: false\n          properties:\n            tag: { type: string }",
      ],
      ["flow", " { type: object, additionalProperties: false, properties: { tag: { type: string } } }"],
    ])("keeps a property removed from closed classes breaking in %s style YAML", async (_, own) => {
      const yaml = (required: string) => `openapi: 3.0.3
info: { title: t, version: "1" }
paths:
  /pets:
    get:
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Dog" }
components:
  schemas:
    Base:
      type: object
      additionalProperties: false # closed
      required: [${required}]
      properties:
        id: { type: string }
${required.includes("at") ? "        at: { type: string }\n" : ""}    Dog:
      allOf:
        - $ref: "#/components/schemas/Base"
        -${own}
`;
      expect(await compare(yaml("id, at"), yaml("id"))).toEqual([
        "response-required-property-removed breaking",
      ]);
    });

    const flat = spec({ Dog: object({ id: text, at: text, tag: text }, required("id", "at")) });
    const extracted = inherited(object({ id: text, at: text }, required("id", "at")), object({ tag: text }));
    const kind = { type: "string", enum: ["A", "B"] };
    const address = object({ city: text }, required("city"));

    it.each([
      ["wrapped", { allOf: [ref("Address")] }],
      ["bare", ref("Address")],
    ])("reports a %s reference that changes its nullability", async (_, plain) => {
      const nullable = { nullable: true, allOf: [ref("Address")] };
      const at = (reference: Schema) => spec({ Address: address, Dog: object({ at: reference }) });
      const getBreaks = async (base: Schema, revision: Schema) =>
        (await compare(at(base), at(revision))).filter((finding) => finding.endsWith(" breaking"));
      expect(await getBreaks(plain, nullable)).toEqual(["response-property-became-nullable breaking"]);
      expect(await getBreaks(nullable, plain)).toEqual(["request-property-became-not-nullable breaking"]);
    });

    it("tells a break of the request from a refactoring of the response", async () => {
      const own = (request: Schema, response: Schema) => {
        const at = (schema: Schema) => ({ content: { "application/json": { schema } } });
        const responses = { "200": { description: "ok", ...at(response) } };
        return { paths: { "/pets": { post: { requestBody: at(request), responses } } } };
      };
      const flatResponse = object({ id: text }, required("id"));
      expect(
        await compare(
          own({ allOf: [object({ a: text })] }, { allOf: [object({}), flatResponse] }),
          own(
            { allOf: [object({ a: text, w: text }, required("w"))] },
            { allOf: [flatResponse, object({})] },
          ),
        ),
      ).toEqual(expect.arrayContaining(["new-required-request-property breaking"]));
      const findings = await compare(
        own({ allOf: [object({ a: text })] }, { allOf: [object({}), flatResponse] }),
        own({ allOf: [object({ a: text, w: text }, required("w"))] }, { allOf: [flatResponse, object({})] }),
      );
      expect(findings.filter((finding) => /^response.* breaking$/.test(finding))).toEqual([]);
    });
    it.each([
      ["a base class extracted", flat, extracted],
      ["a base class inlined", extracted, flat],
      [
        "a base class extracted from a closed class",
        spec({ Dog: object({ id: text, tag: text }, { ...required("id"), ...closed }) }),
        inherited(object({ id: text }, { ...required("id"), ...closed }), object({ tag: text }, closed)),
      ],
      [
        "a base class renamed",
        inherited(object({ id: text }, required("id")), object({ tag: text })),
        inherited(object({ id: text }, required("id")), object({ tag: text }), "BaseDto"),
      ],
      [
        "a required property moved to the base class",
        inherited(object({ id: text }), object({ at: text }, required("at"))),
        inherited(object({ id: text, at: text }, required("at")), object({})),
      ],
      [
        "a reference to an object with a required property wrapped for its description",
        spec({ Address: address, Dog: object({ at: ref("Address") }) }),
        spec({ Address: address, Dog: object({ at: { description: "x", allOf: [ref("Address")] } }) }),
      ],
      [
        "the same wrapper removed",
        spec({ Address: address, Dog: object({ at: { description: "x", allOf: [ref("Address")] } }) }),
        spec({ Address: address, Dog: object({ at: ref("Address") }) }),
      ],
      [
        "a reference wrapped for its description",
        spec({ Kind: kind, Dog: object({ kind: ref("Kind") }) }),
        spec({ Kind: kind, Dog: object({ kind: { description: "x", allOf: [ref("Kind")] } }) }),
      ],
    ])("does not call %s breaking", async (_, base, revision) => {
      expect((await compare(base, revision)).filter((finding) => finding.endsWith(" breaking"))).toEqual([]);
    });
  });

  describe("types named in a discriminator mapping", () => {
    const text = { type: "string" };
    const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
    const json = (schema: Schema) => ({ content: { "application/json": { schema } } });
    const CARD = {
      type: "object",
      required: ["last4"],
      properties: { last4: text },
      additionalProperties: false,
    };
    const TRANSFER = { type: "object", properties: { iban: text } };
    /** The spec NSwag writes for a base class with derived classes: it takes one payment and returns a list. */
    const payments = (own: Record<string, Schema>, id: Schema = text) => ({
      paths: {
        "/payments": {
          post: {
            requestBody: { required: true, ...json(ref("Payment")) },
            responses: { "200": { description: "ok", ...json({ type: "array", items: ref("Payment") }) } },
          },
        },
      },
      components: {
        schemas: {
          Payment: {
            type: "object",
            discriminator: {
              propertyName: "kind",
              mapping: Object.fromEntries(Object.keys(own).map((name) => [name, ref(name).$ref])),
            },
            required: ["kind"],
            properties: { kind: text, id },
            additionalProperties: false,
          },
          ...Object.fromEntries(
            Object.entries(own).map(([name, schema]) => [name, { allOf: [ref("Payment"), schema] }]),
          ),
        },
      },
    });
    const both = { Card: CARD, Transfer: TRANSFER };

    it("reports breaking changes of a derived type", async () => {
      const revision = {
        ...both,
        Card: { ...CARD, required: ["threeDsId"], properties: { threeDsId: text } },
      };
      expect((await compare(payments(both), payments(revision))).sort()).toEqual([
        "new-required-request-property breaking",
        "request-property-removed needs-action",
        "response-required-property-added safe",
        "response-required-property-removed breaking",
      ]);
    });

    it("reports a derived type that is gone as breaking and a new one as needs-action", async () => {
      const getOneOf = async (base: Schema, revision: Schema) =>
        (await compare(base, revision)).filter((finding) => finding.includes("one-of"));
      const one = payments({ Card: CARD });
      expect(await getOneOf(payments(both), one)).toEqual([
        "request-body-one-of-removed breaking",
        "response-property-one-of-removed safe",
      ]);
      expect(await getOneOf(one, payments(both))).toEqual([
        "response-property-one-of-added needs-action",
        "request-body-one-of-added safe",
      ]);
    });

    it("reports a change of the base type once per operation side, and nothing when nothing changed", async () => {
      expect(await compare(payments(both), payments(both))).toEqual([]);
      expect(await compare(payments(both), payments(both, { type: "integer" }))).toEqual([
        "request-property-type-changed breaking",
        "response-property-type-changed breaking",
      ]);
    });
  });

  it("knows which checks oasdiff rates as a warning by themselves", () => {
    const listed = execFileSync(oasdiff ?? "oasdiff", ["checks", "changelog", "--format", "json"], {
      encoding: "utf8",
    });
    const checks = JSON.parse(listed) as { id: string; level: string }[];
    const kept = checks.filter(
      ({ id }) => !isLoweredBreaking({ id, text: "t", level: 2, disclaimers: ["all-of-not-flattened"] }),
    );
    expect(kept.map(({ id }) => id)).toEqual(
      checks.filter(({ level }) => level === "warning").map(({ id }) => id),
    );
    expect(kept.length).toBeGreaterThan(0);
  });
});
