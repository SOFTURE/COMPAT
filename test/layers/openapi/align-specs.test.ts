import { describe, expect, it } from "vitest";
import { alignSpecs } from "../../../src/layers/openapi/align-specs.js";
import type { Schema, SchemaDocument } from "../../../src/layers/openapi/schema-document.js";

const TYPES = 12;
const LINKS = 4;
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

/** Types that all use each other through references written by `toUse`, each returned by an operation of its own. */
function toSpec(toUse: (ref: Schema) => Schema): SchemaDocument {
  const names = Array.from({ length: TYPES }, (_, index) => `T${index}`);
  const toType = (index: number) => {
    const links = Array.from({ length: LINKS }, (_, link) => [
      `link${link}`,
      toUse(ref(`T${(index + link + 1) % TYPES}`)),
    ]);
    return { type: "object", properties: { id: { type: "string" }, ...Object.fromEntries(links) } };
  };
  const toPath = (name: string) => ({
    get: {
      responses: { "200": { description: "ok", content: { "application/json": { schema: ref(name) } } } },
    },
  });
  return {
    openapi: "3.0.3",
    paths: Object.fromEntries(names.map((name) => [`/${name}`, toPath(name)])),
    components: { schemas: Object.fromEntries(names.map((name, index) => [name, toType(index)])) },
  };
}

describe("alignSpecs", () => {
  // oasdiff follows every path through types with different names, so one name per use takes minutes in such a spec.
  it.each([
    ["references", (use: Schema) => use, TYPES + 1],
    ["an allOf with nullable", (use: Schema) => ({ nullable: true, allOf: [use] }), 2 * TYPES + 1],
    ["a oneOf with null", (use: Schema) => ({ oneOf: [use, { type: "null" }] }), 2 * TYPES + 1],
    ["described references", (use: Schema) => ({ description: "a link", allOf: [use] }), TYPES + 1],
    ["arrays", (use: Schema) => ({ type: "array", nullable: true, items: use }), 2 * TYPES + 1],
  ])("writes a type once however many places use it: %s", (_, toUse, count) => {
    const { documents } = alignSpecs(toSpec(toUse), toSpec(toUse));
    for (const { components } of documents) expect(Object.keys(components.schemas)).toHaveLength(count);
  });
});
