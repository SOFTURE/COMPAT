import { describe, expect, it } from "vitest";
import { createRedactor, redactDeep } from "../../src/process/redact.js";

describe("createRedactor", () => {
  it("replaces every occurrence of each secret value", () => {
    const redact = createRedactor(["ghs_0123456789", "internal-key-1"]);
    expect(redact("+ login -p ghs_0123456789\nX-Key: internal-key-1 (ghs_0123456789)")).toBe(
      "+ login -p ***\nX-Key: *** (***)",
    );
  });

  it("leaves values shorter than 8 characters and unset ones alone", () => {
    const redact = createRedactor(["1234567", "", undefined, "12345678"]);
    expect(redact("a 1234567 b 12345678 c")).toBe("a 1234567 b *** c");
    expect(createRedactor([undefined, "short"])("short text")).toBe("short text");
  });

  it("replaces a secret that contains another one as a whole", () => {
    expect(createRedactor(["token-abc", "token-abc-and-more"])("x token-abc-and-more y token-abc")).toBe(
      "x *** y ***",
    );
  });
});

describe("redactDeep", () => {
  it("redacts every string of a nested value and keeps the rest", () => {
    const redact = createRedactor(["s3cret-value"]);
    const value = {
      error: "exited 1: key s3cret-value",
      outputs: [{ tail: "a\ns3cret-value", log: "/logs/start.log" }],
      count: 2,
      missing: null,
      flags: [true],
    };
    expect(redactDeep(value, redact)).toEqual({
      error: "exited 1: key ***",
      outputs: [{ tail: "a\n***", log: "/logs/start.log" }],
      count: 2,
      missing: null,
      flags: [true],
    });
    expect(value.error).toBe("exited 1: key s3cret-value");
  });
});
