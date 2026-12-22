import { describe, expect, it } from "vitest";
import { rankProductionName } from "../../src/resolve/deployments.js";

describe("rankProductionName", () => {
  it.each([
    ["prod", 2],
    ["Production", 2],
    ["prod-eu", 2],
    ["web_production", 2],
    ["myprod", 1],
    ["preprod", 0],
    ["pre-production", 0],
    ["non-production", 0],
    ["nonprod-eu", 0],
    ["staging", 0],
  ])("ranks %s as %i", (name, rank) => {
    expect(rankProductionName(name)).toBe(rank);
  });
});
