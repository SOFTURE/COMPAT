import { describe, expect, it } from "vitest";
import { openapiConfigSchema } from "../../../src/layers/openapi/config.js";

const api = (source: unknown, extra: object = {}) => ({ name: "b2c", source, ...extra });
const parse = (config: unknown) => openapiConfigSchema.safeParse(config);
const firstIssue = (config: unknown) => {
  const result = parse(config);
  return result.success
    ? undefined
    : `${result.error.issues[0]?.path.join(".")}: ${result.error.issues[0]?.message}`;
};

describe("openapi config", () => {
  it("accepts each source kind", () => {
    expect(parse({ apis: [api({ kind: "file", path: "openapi/b2c.json" })] }).success).toBe(true);
    expect(
      parse({
        apis: [api({ kind: "command", run: "make spec", output: "out/spec.json", timeoutSeconds: 60 })],
      }).success,
    ).toBe(true);
    expect(
      parse({ apis: [api({ kind: "url", base: "https://a.test/s.json", revision: "http://b.test/s.json" })] })
        .success,
    ).toBe(true);
  });

  it("rejects an unknown source kind", () => {
    expect(firstIssue({ apis: [api({ kind: "docker", image: "x" })] })).toMatch(/^apis\.0\.source\.kind: /);
  });

  it("rejects duplicate API names and an empty list", () => {
    const source = { kind: "file", path: "a.json" };
    expect(firstIssue({ apis: [api(source), api(source)] })).toBe("apis: API names must be unique");
    expect(firstIssue({ apis: [] })).toMatch(/^apis: Too small/);
  });

  it.each([
    [{ kind: "command", run: "x", output: "./openapi.json" }, false],
    [{ kind: "file", path: "openapi.json" }, false],
    [{ kind: "command", run: "x", output: "admin.json" }, true],
    [{ kind: "file", path: "admin.json" }, true],
  ])("rejects an output file that another API also uses: %o", (other, isValid) => {
    const own = api({ kind: "command", run: "x", output: "openapi.json" });
    const parsed = parse({ apis: [own, { ...api(other), name: "admin" }] });
    expect(parsed.success).toBe(isValid);
    if (!isValid) expect(parsed.error?.issues[0]?.message).toContain("needs its own output file");
  });

  it("accepts a change of a webhook", () => {
    const accept = [{ id: "request-property-removed", operation: "POST webhook:newPet", reason: "r" }];
    expect(parse({ apis: [api({ kind: "file", path: "a.json" }, { accept })] }).success).toBe(true);
  });

  it("rejects a nested typo", () => {
    expect(firstIssue({ apis: [api({ kind: "file", path: "a.json" }, { acept: [] })] })).toBe(
      'apis.0: Unrecognized key: "acept"',
    );
  });

  it("accepts a setup command and a concurrency of 1 or 2", () => {
    const source = { kind: "file", path: "a.json" };
    const setup = { run: "dotnet build App.slnx", timeoutSeconds: 900 };
    expect(parse({ apis: [api(source)], setup, concurrency: 1 }).success).toBe(true);
    expect(parse({ apis: [api(source)], setup: { run: "make" }, concurrency: 2 }).success).toBe(true);
  });

  it("rejects an empty setup command, a setup typo and a concurrency outside 1..2", () => {
    const source = { kind: "file", path: "a.json" };
    expect(firstIssue({ apis: [api(source)], setup: { run: "" } })).toMatch(/^setup\.run: Too small/);
    expect(firstIssue({ apis: [api(source)], setup: { run: "make", timeout: 5 } })).toBe(
      'setup: Unrecognized key: "timeout"',
    );
    expect(firstIssue({ apis: [api(source)], concurrency: 3 })).toMatch(/^concurrency: Too big/);
    expect(firstIssue({ apis: [api(source)], concurrency: 0 })).toMatch(/^concurrency: Too small/);
  });

  it("accepts a serve source with {port} in its URLs", () => {
    const source = {
      kind: "serve",
      run: "dotnet run --no-launch-profile --project src/Api",
      url: "http://127.0.0.1:{port}/swagger/v1/swagger.json",
      ready: "http://127.0.0.1:{port}/hc",
      env: { ASPNETCORE_URLS: "http://127.0.0.1:{port}" },
      headers: { "X-Internal-Api-Key": "$" + "{INTERNAL_API_KEY}" },
      timeoutSeconds: 180,
    };
    expect(parse({ apis: [api(source)] }).success).toBe(true);
  });

  it("rejects a serve source with a non-http URL, a bad env name or a typo", () => {
    const serve = { kind: "serve", run: "npm start", url: "http://127.0.0.1:{port}/spec.json" };
    expect(firstIssue({ apis: [api({ ...serve, url: "ftp://host/spec.json" })] })).toBe(
      "apis.0.source.url: must be an http(s) URL; '{port}' is allowed",
    );
    expect(firstIssue({ apis: [api({ ...serve, env: { "1BAD": "x" } })] })).toMatch(
      /^apis\.0\.source\.env\.1BAD: /,
    );
    expect(firstIssue({ apis: [api({ ...serve, readyTimeout: 5 })] })).toBe(
      'apis.0.source: Unrecognized key: "readyTimeout"',
    );
  });

  it("rejects paths that leave the repository", () => {
    expect(firstIssue({ apis: [api({ kind: "file", path: "../secrets.json" })] })).toBe(
      "apis.0.source.path: must not contain '..'",
    );
    expect(firstIssue({ apis: [api({ kind: "file", path: "/etc/passwd" })] })).toBe(
      "apis.0.source.path: must be a relative path",
    );
  });

  it("rejects oasdiff args that override the output format or exit code", () => {
    const source = { kind: "file", path: "a.json" };
    expect(firstIssue({ apis: [api(source)], oasdiff: { args: ["--flatten-allof", "--format=yaml"] } })).toBe(
      "oasdiff.args: must not set --format, -f, --fail-on, -o",
    );
    expect(parse({ apis: [api(source)], oasdiff: { args: ["--flatten-allof"] } }).success).toBe(true);
  });

  it("requires accept operations in METHOD /path form", () => {
    const source = { kind: "file", path: "a.json" };
    expect(
      firstIssue({ apis: [api(source, { accept: [{ id: "x", operation: "/api/x", reason: "r" }] })] }),
    ).toBe("apis.0.accept.0.operation: must look like 'POST /api/pets/{petId}'");
  });
});
