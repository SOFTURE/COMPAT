import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// SHA-256 of the lowercase names of private adopting apps. The names themselves must not appear in this public
// repository, so only their hashes are kept here.
const PRIVATE_NAME_HASHES: ReadonlyMap<number, ReadonlySet<string>> = new Map([
  [6, new Set(["fe6a51938d1a3677df78cda32905e90400390ece1f5e2c9f2876d02809d0659f"])],
]);

function hashOf(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function findPrivateNames(text: string, hashesByLength = PRIVATE_NAME_HASHES): string[] {
  const found: string[] = [];
  for (const run of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    for (const [length, hashes] of hashesByLength) {
      for (let start = 0; start + length <= run.length; start += 1) {
        const window = run.slice(start, start + length);
        if (hashes.has(hashOf(window))) found.push(window);
      }
    }
  }
  return found;
}

describe("public text", () => {
  it("finds a hashed name in any case, inside a longer identifier", () => {
    const hashes = new Map([[5, new Set([hashOf("token")])]]);
    expect(findPrivateNames("const TokenDbContext = load('src/MyTOKEN.cs');", hashes)).toEqual([
      "token",
      "token",
    ]);
    expect(findPrivateNames("no match here", hashes)).toEqual([]);
  });

  it("names no private adopting app in any tracked file or file name", () => {
    const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
    const hits = files.filter(
      (file) => findPrivateNames(`${file}\n${readFileSync(file, "utf8")}`).length > 0,
    );
    expect(hits).toEqual([]);
  });
});
