import { describe, expect, it } from "vitest";
import { checkSpecDocument } from "../../../src/layers/openapi/spec-document.js";

describe("checkSpecDocument", () => {
  it.each([
    ["JSON", '{"info":{},"openapi":"3.0.1"}', "3.0.1"],
    ["JSON with a BOM", '\uFEFF{"openapi":"3.1.0"}', "3.1.0"],
    ["YAML", "# a comment\ninfo:\n  title: x\nopenapi: 3.0.3\n", "3.0.3"],
    ["YAML with quotes", "\"openapi\": '3.1.0' # latest\n", "3.1.0"],
  ])("accepts OpenAPI 3 as %s and returns its version", (_, text, version) => {
    expect(checkSpecDocument(text)).toEqual({ ok: true, value: version });
  });

  it.each([
    ["Swagger 2.0 as JSON", '{"swagger":"2.0"}', "is a Swagger 2.0 document"],
    ["Swagger 2.0 as YAML", 'swagger: "2.0"\npaths: {}\n', "is a Swagger 2.0 document"],
    ["another version", '{"openapi":"4.0.0"}', 'declares openapi "4.0.0"'],
    ["other JSON", '{"error":"not found"}', "is not an OpenAPI document"],
    ["a JSON array", "[]", "is not an OpenAPI document"],
    ["YAML with the key deeper down", "x:\n  openapi: 3.0.0\n", "is not an OpenAPI document"],
    ["an empty file", "", "is not an OpenAPI document"],
  ])("refuses %s", (_, text, reason) => {
    const checked = checkSpecDocument(text);
    expect(!checked.ok && checked.error).toContain(reason);
  });
});
