import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readTypescriptClient } from "../../../src/layers/client-usage/read-typescript-client.js";
import { refineFindings } from "../../../src/layers/client-usage/refine.js";
import { runOasdiffChangelog } from "../../../src/layers/openapi/oasdiff.js";
import { findRealOasdiff, shouldSkipRealOasdiff } from "../../helpers/oasdiff.js";
import { createFinding } from "../../helpers/stub-layer.js";

type Schema = Record<string, unknown>;
type Form = {
  /** The body schema around the schema whose property `x` becomes required. */
  schema: (leaf: Schema) => Schema;
  /** The property path oasdiff writes. */
  path: string;
  /** The members of the client type `Body`, or the whole type of the body when it starts with `=`. */
  type: string;
  isProven: boolean;
};

const LEAF = { $ref: "#/components/schemas/Leaf" };
const OTHER = { $ref: "#/components/schemas/Other" };
const toObject = (properties: Schema): Schema => ({ type: "object", properties });
const toArray = (items: Schema): Schema => ({ type: "array", items });

/**
 * Every form in which oasdiff 1.33 writes the way to a request property. `Leaf` always holds `x`; `Loose` and the
 * types around it only hold it where the finding does not mean it.
 */
const FORMS: Record<string, Form> = {
  "the body": { schema: () => LEAF, path: "x", type: "= Leaf", isProven: true },
  "a property": { schema: () => toObject({ p: LEAF }), path: "p/x", type: "p: Leaf;", isProven: true },
  "an array body": { schema: () => toArray(LEAF), path: "items/x", type: "= Leaf[]", isProven: true },
  "an array body whose items hold a property called items": {
    schema: () => toArray(LEAF),
    path: "items/x",
    type: "= Loose[]",
    isProven: false,
  },
  "an array": {
    schema: () => toObject({ p: toArray(LEAF) }),
    path: "p/items/x",
    type: "p: Leaf[];",
    isProven: true,
  },
  "an array written as Array": {
    schema: () => toObject({ p: toArray(LEAF) }),
    path: "p/items/x",
    type: "p: Array<Leaf>;",
    isProven: true,
  },
  "an array whose items hold a property called items": {
    schema: () => toObject({ p: toArray(LEAF) }),
    path: "p/items/x",
    type: "p: Loose[];",
    isProven: false,
  },
  "a property called items of a property": {
    schema: () => toObject({ p: toObject({ items: LEAF }) }),
    path: "p/items/x",
    type: "p: Loose;",
    isProven: true,
  },
  "a property called items": {
    schema: () => toObject({ items: LEAF }),
    path: "items/x",
    type: "items: Leaf;",
    isProven: true,
  },
  "an array called items": {
    schema: () => toObject({ items: toArray(LEAF) }),
    path: "items/items/x",
    type: "items: Leaf[];",
    isProven: true,
  },
  "an array of arrays": {
    schema: () => toObject({ p: toArray(toArray(LEAF)) }),
    path: "p/items/items/x",
    type: "p: Leaf[][];",
    isProven: true,
  },
  "an array of arrays declared one level short": {
    schema: () => toObject({ p: toArray(toArray(LEAF)) }),
    path: "p/items/items/x",
    type: "p: Leaf[];",
    isProven: false,
  },
  "a map": {
    schema: () => toObject({ p: { type: "object", additionalProperties: LEAF } }),
    path: "p/additionalProperties/x",
    type: "p: Record<string, Leaf>;",
    isProven: true,
  },
  "a map of arrays in the form of NSwag": {
    schema: () => toObject({ p: { type: "object", additionalProperties: toArray(LEAF) } }),
    path: "p/additionalProperties/items/x",
    type: "p: { [key: string]: Leaf[]; };",
    isProven: true,
  },
  "a property called additionalProperties": {
    schema: () => toObject({ additionalProperties: LEAF }),
    path: "additionalProperties/x",
    type: "additionalProperties: Leaf;",
    isProven: false,
  },
  "a referenced part of an allOf": {
    schema: () => ({ allOf: [LEAF, OTHER] }),
    path: "allOf[#/components/schemas/Leaf]/x",
    type: "= Leaf",
    isProven: true,
  },
  "an inline part of an allOf": {
    schema: (leaf) => ({ allOf: [OTHER, leaf] }),
    path: "allOf[subschema #2]/x",
    type: "= Both",
    isProven: true,
  },
  "an allOf in an allOf in an array": {
    schema: () => toObject({ p: toArray({ allOf: [{ allOf: [LEAF] }] }) }),
    path: "p/items/allOf[subschema #1]/allOf[#/components/schemas/Leaf]/x",
    type: "p: Leaf[];",
    isProven: true,
  },
  "a oneOf": {
    schema: () => toObject({ p: { oneOf: [LEAF, OTHER] } }),
    path: "p/oneOf[#/components/schemas/Leaf]/x",
    type: "p: Leaf;",
    isProven: false,
  },
  "an anyOf": {
    schema: (leaf) => ({ anyOf: [leaf, { type: "string" }] }),
    path: "anyOf[subschema #1]/x",
    type: "= Leaf",
    isProven: false,
  },
  "a not": { schema: () => ({ not: LEAF }), path: "/not/x", type: "not: Leaf;", isProven: false },
  "a property with a slash": {
    schema: () => toObject({ "a/b": LEAF }),
    path: "a/b/x",
    type: '"a/b": Loose; a: AtB;',
    isProven: false,
  },
  "a tuple": {
    schema: () => toObject({ p: { type: "array", prefixItems: [LEAF] } }),
    path: "p/prefixItems[#/components/schemas/Leaf]/x",
    type: "p: Leaf[];",
    isProven: false,
  },
  "a pattern of names": {
    schema: () => ({ type: "object", patternProperties: { "^a": LEAF } }),
    path: "/patternProperties[^a]/x",
    type: "= Record<string, Leaf>",
    isProven: false,
  },
  "a condition": {
    schema: () => ({ type: "object", if: toObject({ k: { const: 1 } }), else: LEAF }),
    path: "/else/x",
    type: "else: Leaf;",
    isProven: false,
  },
  "a dependent schema": {
    schema: () => ({ type: "object", dependentSchemas: { d: LEAF } }),
    path: "/dependentSchemas[d]/x",
    type: "d: Leaf;",
    isProven: false,
  },
  "a contained item": {
    schema: () => toObject({ p: { type: "array", contains: LEAF } }),
    path: "p/contains/x",
    type: "p: { contains: Leaf }[];",
    isProven: false,
  },
  "unevaluated items": {
    schema: () => toObject({ p: { type: "array", unevaluatedItems: LEAF } }),
    path: "p/unevaluatedItems/x",
    type: "p: Leaf[];",
    isProven: false,
  },
  "unevaluated properties": {
    schema: () => ({ type: "object", unevaluatedProperties: LEAF }),
    path: "/unevaluatedProperties/x",
    type: "= Record<string, Leaf>",
    isProven: false,
  },
  "the names of properties": {
    schema: () => ({ type: "object", propertyNames: LEAF }),
    path: "/propertyNames/x",
    type: "= Leaf",
    isProven: false,
  },
};

const createClient = (type: string) => `
export interface Leaf { x: string }
export interface Other { o: string }
export interface Loose { x?: string; items: Leaf }
export interface AtB { b: Leaf }
export type Both = Other & { x: string };
export ${type.startsWith("=") ? "interface Unused {}" : `interface Body { ${type} }`}
export const save = (body: ${type.startsWith("=") ? type.slice(2) : "Body"}) => axios.post("/api/save", body);
`;

const RULE = "request-property-became-required";

function refine(path: string, type: string): string | undefined {
  const finding = createFinding("breaking", {
    layer: "openapi",
    scope: "shop",
    id: RULE,
    subject: "POST /api/save",
    message: `the request property \`${path}\` became required`,
  });
  const model = readTypescriptClient(createClient(type));
  const usage = {
    client: "web",
    api: "shop",
    ref: "1.0.0",
    commit: "c".repeat(40),
    clientPath: "api.ts",
    model,
  };
  return refineFindings([finding], [usage]).revisions[0]?.finding.class;
}

describe("the property paths of oasdiff", () => {
  it.each(Object.entries(FORMS))(
    "follows %s only through a type that makes it",
    (_, { path, type, isProven }) => {
      expect(refine(path, type)).toBe(isProven ? "safe" : "breaking");
    },
  );

  it.each([
    ["the items of an array themselves", "p/items/", "p: Body2;", "request property"],
    ["a name with a back-quote", "x`y", "x: string;", "request property"],
  ])("proves nothing from %s", (_, path, type) => {
    expect(refine(path, `${type} } export interface Body2 { items: string `)).toBe("breaking");
  });

  const oasdiff = findRealOasdiff();
  it.skipIf(shouldSkipRealOasdiff(oasdiff))("are the ones the real oasdiff writes", async () => {
    const forms = Object.values(FORMS);
    const createSpec = (isRequired: boolean) => {
      const leaf = { ...toObject({ x: { type: "string" } }), ...(isRequired ? { required: ["x"] } : {}) };
      const paths = forms.map(({ schema }, index) => {
        const content = { "application/json": { schema: schema(leaf) } };
        const post = { requestBody: { required: true, content }, responses: { 200: { description: "ok" } } };
        return [`/form${index}`, { post }];
      });
      return JSON.stringify({
        openapi: "3.1.0",
        info: { title: "forms", version: "1" },
        paths: Object.fromEntries(paths),
        components: { schemas: { Leaf: leaf, Other: toObject({ o: { type: "string" } }) } },
      });
    };
    const folder = mkdtempSync(join(tmpdir(), "compat-forms-"));
    try {
      const [baseFile, revisionFile] = [join(folder, "base.json"), join(folder, "revision.json")];
      writeFileSync(baseFile, createSpec(false));
      writeFileSync(revisionFile, createSpec(true));
      const changes = await runOasdiffChangelog({
        oasdiff: { path: oasdiff as string, version: "1.33.0", source: "path" },
        baseFile,
        revisionFile,
        env: process.env,
      });
      if (!changes.ok) throw new Error(changes.error);
      const written = forms.map((_, index) =>
        changes.value
          .filter(({ id, path }) => id === RULE && path === `/form${index}`)
          .map(({ text }) => text),
      );
      expect(written).toEqual(forms.map(({ path }) => [`the request property \`${path}\` became required`]));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
