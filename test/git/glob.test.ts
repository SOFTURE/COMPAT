import { describe, expect, it } from "vitest";
import { globSchema, matchesGlob } from "../../src/git/glob.js";

describe("matchesGlob", () => {
  it.each([
    ["openapi.yaml", "openapi.yaml", true],
    ["api/openapi.yaml", "*.yaml", false],
    ["api/openapi.yaml", "**/*.yaml", true],
    ["openapi.yaml", "**/*.yaml", true],
    ["db/migrations/0001_init.sql", "db/migrations/*.sql", true],
    ["db/migrations/sub/0001.sql", "db/migrations/*.sql", false],
    ["db/migrations/sub/0001.sql", "db/**/*.sql", true],
    ["a.json", "a.{json,yaml}", true],
    ["a.cs", "{**/*.cs,b.txt}", true],
    ["src/a.cs", "{b.txt,**/*.cs}", true],
    ["src/a.cs", "src/{b.txt,{c.txt,**/*.cs}}", true],
    ["src/ab.cs", "src/a{**/b.cs,c.cs}", false],
    ["src/ax/b.cs", "src/a{**/b.cs,c.cs}", true],
    ["a.yml", "a.{json,yaml}", false],
    ["a1.sql", "a?.sql", true],
    ["a+b.sql", "a+b.sql", true],
    ["axb.sql", "a.b.sql", false],
  ])("%s against %s is %s", (path, glob, expected) => {
    expect(matchesGlob(path, glob)).toBe(expected);
  });
});

describe("globSchema", () => {
  it.each(["**/*.cs", "src/{a,b}/**", "a}b", "docs/{api,{v1,v2}}/*.yaml"])("accepts %s", (glob) => {
    expect(globSchema.safeParse(glob).success).toBe(true);
  });

  it.each(["src/{a,b/**", "{", "docs/{api,{v1,v2}/*.yaml"])(
    "rejects %s, whose brace is never closed",
    (glob) => {
      const parsed = globSchema.safeParse(glob);
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues[0]?.message).toBe("is not a valid glob: a '{' is never closed");
    },
  );

  it("rejects an empty glob", () => {
    expect(globSchema.safeParse("").success).toBe(false);
  });
});
