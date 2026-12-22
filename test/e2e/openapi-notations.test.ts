import { describe, expect, it } from "vitest";
import { findRealOasdiff, shouldSkipRealOasdiff } from "../helpers/oasdiff.js";
import { compareOpenapiSpecs } from "../helpers/run-openapi.js";

type Schema = Record<string, unknown>;

const oasdiff = findRealOasdiff();
const text = { type: "string" };
const integer = { type: "integer" };
const nothing = { type: "null" };
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const map = (values: unknown) => ({ type: "object", additionalProperties: values });
const list = (items?: unknown) => ({ type: "array", ...(items === undefined ? {} : { items }) });

const SCHEMAS = {
  Address: { type: "object", required: ["street"], properties: { street: text } },
  Status: { type: "string", enum: ["New", "Old"] },
};

/** A request and a response that hold the schema as their `value`. */
function toSpec(version: string, value: Schema): Schema {
  const schema = { type: "object", required: ["value"], properties: { value } };
  const content = { "application/json": { schema } };
  const responses = { "200": { description: "ok", content } };
  return {
    openapi: version,
    info: { title: "t", version: "1" },
    paths: { "/orders": { post: { requestBody: { required: true, content }, responses } } },
    components: { schemas: SCHEMAS },
  };
}

const V30 = "3.0.3";
const V31 = "3.1.0";
const BYTES = "application/octet-stream";

/** One type as 3.0 and as 3.1 write it, and a 3.1 type that breaks a client of it. */
const PAIRS: [name: string, v30: Schema, v31: Schema, changed: Schema][] = [
  ["one value", { ...text, enum: ["a"] }, { ...text, const: "a" }, { ...text, const: "b" }],
  ["one value without a type", { ...text, enum: ["a"] }, { const: "a" }, { const: "b" }],
  ["one number", { ...integer, enum: [1] }, { ...integer, const: 1 }, { ...integer, const: 2 }],
  ["one number without a type", { ...integer, enum: [1] }, { const: 1 }, { const: 2 }],
  ["numbers without a type", { ...integer, enum: [1, 2] }, { oneOf: [{ const: 1 }, { const: 2 }] }, integer],
  ["one fraction without a type", { type: "number", enum: [0.5] }, { const: 0.5 }, { const: 1.5 }],
  ["one flag without a type", { type: "boolean", enum: [true] }, { const: true }, { const: false }],
  ["one flag", { type: "boolean", enum: [true] }, { type: "boolean", const: true }, text],
  [
    "one value or null",
    { ...text, enum: ["a"], nullable: true },
    { anyOf: [{ ...text, const: "a" }, nothing] },
    { ...text, const: "a" },
  ],
  [
    "values described one by one",
    { ...text, enum: ["a", "b"] },
    {
      oneOf: [
        { const: "a", description: "first" },
        { const: "b", description: "second" },
      ],
    },
    { oneOf: [{ const: "a" }, { const: "c" }] },
  ],
  ["null in the list of types", { ...text, nullable: true }, { type: ["string", "null"] }, text],
  ["null in a union", { ...text, nullable: true }, { anyOf: [text, nothing] }, text],
  ["null as a value in a union", { ...text, nullable: true }, { anyOf: [text, { const: null }] }, text],
  [
    "null among the values",
    { ...text, enum: ["a", null], nullable: true },
    { type: ["string", "null"], enum: ["a", null] },
    { ...text, enum: ["a"] },
  ],
  ["only null", { ...text, nullable: true, enum: [null] }, nothing, text],
  [
    "a reference or null, allOf",
    { nullable: true, allOf: [ref("Address")] },
    { oneOf: [ref("Address"), nothing] },
    ref("Address"),
  ],
  [
    "a reference or null, oneOf",
    { nullable: true, oneOf: [ref("Status")] },
    { anyOf: [nothing, ref("Status")] },
    ref("Status"),
  ],
  [
    "a described reference",
    { description: "d", allOf: [ref("Address")] },
    { ...ref("Address"), description: "d" },
    ref("Status"),
  ],
  ["any value", { nullable: true }, {}, text],
  ["any value, null not named", {}, { anyOf: [{}, nothing] }, text],
  ["a map of any value", map({ nullable: true }), map({}), map(text)],
  ["a map of any value as true", map({}), map(true), map(text)],
  ["a list of any value", list({}), list(), text],
  ["several types", { oneOf: [text, integer] }, { type: ["string", "integer"] }, text],
  [
    "several types or null",
    { nullable: true, anyOf: [text, integer] },
    { type: ["string", "integer", "null"] },
    { type: ["string", "integer"] },
  ],
  ["a list of one type", text, { type: ["string"] }, { type: ["integer"] }],
  [
    "a lower bound that is not included",
    { ...integer, minimum: 0, exclusiveMinimum: true },
    { ...integer, exclusiveMinimum: 0 },
    { ...integer, exclusiveMinimum: 1 },
  ],
  [
    "an upper bound that is not included",
    { ...integer, maximum: 9, exclusiveMaximum: true },
    { ...integer, exclusiveMaximum: 9 },
    { ...integer, exclusiveMaximum: 8 },
  ],
  ["a file", { ...text, format: "binary" }, { ...text, contentMediaType: BYTES }, integer],
  [
    "a file of another kind",
    { ...text, format: "binary" },
    { ...text, contentMediaType: BYTES },
    { ...text, contentMediaType: "image/png" },
  ],
  [
    "a file or null",
    { ...text, format: "binary", nullable: true },
    { type: ["string", "null"], contentMediaType: BYTES },
    { ...text, contentMediaType: BYTES },
  ],
  [
    "bytes in base64",
    { ...text, format: "byte" },
    { ...text, contentEncoding: "base64" },
    { ...text, contentEncoding: "base32" },
  ],
  ["an example", { ...text, example: "x" }, { ...text, examples: ["x"] }, integer],
];

describe.skipIf(shouldSkipRealOasdiff(oasdiff))("one type in two notations with real oasdiff", () => {
  const getBreaks = async (base: Schema, revision: Schema) => {
    const { findings, notes } = await compareOpenapiSpecs(base, revision, oasdiff ?? "oasdiff");
    expect(notes.join()).not.toContain("by their schema names only");
    return findings.filter((finding) => finding.class === "breaking").map(({ id }) => id);
  };

  it.each(PAIRS)(
    "%s: the same in 3.0 and 3.1, and a real change is a break",
    async (_, v30, v31, changed) => {
      expect(await getBreaks(toSpec(V30, v30), toSpec(V31, v31))).toEqual([]);
      expect(await getBreaks(toSpec(V31, v31), toSpec(V30, v30))).toEqual([]);
      expect(await getBreaks(toSpec(V30, v30), toSpec(V31, changed))).not.toEqual([]);
      expect(await getBreaks(toSpec(V31, v31), toSpec(V31, changed))).not.toEqual([]);
    },
  );

  describe("one value that became several, in two 3.1 specs", () => {
    const one = toSpec(V31, { ...text, const: "a" });
    const several = toSpec(V31, { ...text, enum: ["a", "b"] });

    it("breaks only the readers of the response", async () => {
      expect(await getBreaks(one, several)).toEqual(["response-property-enum-value-added"]);
    });

    it("breaks the request when it goes back to one", async () => {
      expect(await getBreaks(several, one)).toEqual(["request-property-enum-value-removed"]);
    });

    it("is the same with the value written as const, as enum or as both", async () => {
      const both = toSpec(V31, { ...text, const: "a", enum: ["a"] });
      expect(await getBreaks(both, one)).toEqual([]);
      expect(await getBreaks(one, both)).toEqual([]);
    });
  });

  it("keeps an any value that lost its nullable in two 3.0 specs a break of the request", async () => {
    expect(await getBreaks(toSpec(V30, { nullable: true }), toSpec(V30, {}))).toEqual([
      "request-property-became-not-nullable",
    ]);
  });

  it("takes the values of a map written as true for ones that may be null in two 3.0 specs", async () => {
    const nullable = map({ ...text, nullable: true });
    expect(await getBreaks(toSpec(V30, map(true)), toSpec(V30, nullable))).toEqual([
      "request-property-type-changed",
    ]);
    expect(await getBreaks(toSpec(V30, nullable), toSpec(V30, map(true)))).toEqual([
      "response-property-type-changed",
    ]);
    for (const same of [map({}), map({ nullable: true })]) {
      expect(await getBreaks(toSpec(V30, map(true)), toSpec(V30, same))).toEqual([]);
      expect(await getBreaks(toSpec(V30, same), toSpec(V30, map(true)))).toEqual([]);
    }
  });

  it("breaks a request whose number became one of a few values without a type", async () => {
    const few = toSpec(V31, { oneOf: [{ const: 1 }, { const: 2 }] });
    expect(await getBreaks(toSpec(V31, integer), few)).toContain("request-property-became-enum");
  });

  it("lets the request of a type that allows null take any value", async () => {
    const nullable = toSpec(V31, { type: ["string", "null"] });
    expect(await getBreaks(nullable, toSpec(V31, {}))).toEqual(["response-property-type-changed"]);
    expect(await getBreaks(toSpec(V31, {}), toSpec(V31, text))).toEqual(["request-property-type-changed"]);
  });

  it("knows a renamed type by its content in the other notation", async () => {
    const holder = (value: Schema) => ({
      type: "object",
      required: ["kind"],
      properties: { value, kind: text },
    });
    const either = (version: string, name: string, value: Schema) => {
      const spec = toSpec(version, { oneOf: [ref(name), ref("Address")] });
      return { ...spec, components: { schemas: { ...SCHEMAS, [name]: holder(value) } } };
    };
    expect(await getBreaks(either(V30, "Box", { nullable: true }), either(V31, "Crate", {}))).toEqual([]);
    expect(await getBreaks(either(V30, "Box", map({})), either(V31, "Crate", map(true)))).toEqual([]);
  });

  it("does not take a union for a list when its types overlap or say more", async () => {
    const number = { type: "number" };
    const numbers = toSpec(V31, { type: ["integer", "number"] });
    expect(await getBreaks(numbers, toSpec(V30, { oneOf: [integer, number] }))).not.toEqual([]);
    const limited = toSpec(V30, { anyOf: [{ ...text, maxLength: 3 }, integer] });
    expect(await getBreaks(toSpec(V31, { type: ["string", "integer"] }), limited)).not.toEqual([]);
  });
});
