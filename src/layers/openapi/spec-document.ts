import { err, ok, type Result } from "../../result.js";

/** The top-level key that says what a spec document is, and the version it declares. */
type SpecDeclaration = { key: "openapi" | "swagger"; version: string };

const YAML_DECLARATION = /^["']?(openapi|swagger)["']?\s*:[ \t]*["']?([^\s"'#]*)/m;

/** Reads the top-level `openapi` or `swagger` key of a JSON or YAML document, or `null` when it has neither. */
export function findSpecDeclaration(text: string): SpecDeclaration | null {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== "object" || parsed === null) return null;
    const document = parsed as Record<string, unknown>;
    if ("openapi" in document) return { key: "openapi", version: String(document.openapi) };
    if ("swagger" in document) return { key: "swagger", version: String(document.swagger) };
    return null;
  } catch {
    const match = YAML_DECLARATION.exec(body);
    return match === null ? null : { key: match[1] as SpecDeclaration["key"], version: match[2] ?? "" };
  }
}

/**
 * Whether oasdiff can compare the document. It reads any JSON or YAML as a spec: of a Swagger 2.0 document it sees
 * the paths and parameters but no schema, and of any other file nothing, so both would compare as "no change". Returns the version it declares.
 */
export function checkSpecDocument(text: string): Result<string> {
  const declaration = findSpecDeclaration(text);
  if (declaration === null) return err('is not an OpenAPI document: it has no top-level "openapi" key');
  if (declaration.key === "swagger") {
    return err(
      `is a Swagger ${declaration.version || "2.0"} document, which oasdiff compares without its schemas; convert it to OpenAPI 3 or export OpenAPI 3`,
    );
  }
  if (!/^3(?:\.|$)/.test(declaration.version)) {
    return err(`declares openapi "${declaration.version}"; only OpenAPI 3.x documents are compared`);
  }
  return ok(declaration.version);
}
