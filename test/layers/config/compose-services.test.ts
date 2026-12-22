// biome-ignore-all lint/suspicious/noTemplateCurlyInString: Compose interpolation syntax is the test input
import { describe, expect, it } from "vitest";
import { readServiceEnvironment } from "../../../src/layers/config/compose-services.js";

const COMPOSE = [
  "services:",
  "  api:",
  "    image: api",
  "    environment:",
  "      - Stripe__SecretKey=${STRIPE_SECRET_KEY}",
  '      - "Shop__ApiKey=${SHOP_API_KEY}"',
  "      - PASS_THROUGH",
  "    ports: ['80']",
  "  worker:",
  "    environment:",
  "      # Stripe__SecretKey: commented out",
  "      Stripe__WebhookSecret: ${STRIPE_WEBHOOK_SECRET}",
  "      Nested:",
  "        Deeper: x",
  "  flow:",
  "    environment: [A=1, B]",
  "  bare:",
  "    image: bare",
  "",
].join("\n");

describe("readServiceEnvironment", () => {
  it("reads sequence entries of one service with their lines and values", () => {
    expect(readServiceEnvironment(COMPOSE, "api")).toEqual([
      { key: "Stripe__SecretKey", line: 5, value: "${STRIPE_SECRET_KEY}" },
      { key: "Shop__ApiKey", line: 6, value: "${SHOP_API_KEY}" },
      { key: "PASS_THROUGH", line: 7, value: null },
    ]);
  });

  it("reads mapping entries and skips comments", () => {
    expect(readServiceEnvironment(COMPOSE, "worker")).toEqual([
      { key: "Stripe__WebhookSecret", line: 12, value: "${STRIPE_WEBHOOK_SECRET}" },
      { key: "Nested", line: 13, value: null },
    ]);
  });

  it("reads a one-line flow list", () => {
    expect(readServiceEnvironment(COMPOSE, "flow")).toEqual([
      { key: "A", line: 16, value: "1" },
      { key: "B", line: 16, value: null },
    ]);
  });

  it("reads a one-line flow mapping with quoted and null values", () => {
    const text = ["services:", "  api:", "    environment: { A: 'x y', B: ~, C }", ""].join("\n");
    expect(readServiceEnvironment(text, "api")).toEqual([
      { key: "A", line: 3, value: "x y" },
      { key: "B", line: 3, value: null },
      { key: "C", line: 3, value: null },
    ]);
  });

  it("reads a key with a colon in it", () => {
    const block =
      "services:\n  api:\n    environment:\n      Stripe:SecretKey: ${KEY}\n      Shop:Url: http://shop:80/a\n";
    expect(readServiceEnvironment(block, "api")).toEqual([
      { key: "Stripe:SecretKey", line: 4, value: "${KEY}" },
      { key: "Shop:Url", line: 5, value: "http://shop:80/a" },
    ]);
    const flow = "services:\n  api:\n    environment: { Stripe:SecretKey: x, B: http://b:80 }\n";
    expect(readServiceEnvironment(flow, "api")).toEqual([
      { key: "Stripe:SecretKey", line: 3, value: "x" },
      { key: "B", line: 3, value: "http://b:80" },
    ]);
  });

  it("reads an environment with an anchor, an alias and merge keys, its own entries first", () => {
    const text = [
      "x-shared: &shared",
      "  Shop__BaseUrl: ${SHARED_URL}",
      "  Shared: s",
      "services:",
      "  api:",
      "    environment: &api-env",
      "      <<: *shared",
      "      Shop__BaseUrl: ${SHOP_BASE_URL}",
      "  worker:",
      "    environment: *api-env",
      "  list:",
      "    environment: &list",
      "      - A=1",
      "",
    ].join("\n");
    const read = (service: string) =>
      readServiceEnvironment(text, service)?.map(({ key, line, value }) => `${line} ${key}=${value}`);
    const entries = ["8 Shop__BaseUrl=${SHOP_BASE_URL}", "2 Shop__BaseUrl=${SHARED_URL}", "3 Shared=s"];
    expect(read("api")).toEqual(entries);
    expect(read("worker")).toEqual(entries);
    expect(read("list")).toEqual(["13 A=1"]);
  });

  it("gives no keys for a service without environment and null for a missing service", () => {
    expect(readServiceEnvironment(COMPOSE, "bare")).toEqual([]);
    expect(readServiceEnvironment(COMPOSE, "image")).toBeNull();
    expect(readServiceEnvironment("version: '3'\n", "api")).toBeNull();
  });

  it("reads a value with blanks before a line separator character once", () => {
    const text = `services:\n  api:\n    environment:\n      LABEL:${" ".repeat(300_000)}\u2028x\u2028\n      PASSED:\n`;
    expect(readServiceEnvironment(text, "api")?.map(({ key }) => key)).toEqual(["LABEL", "PASSED"]);
  });

  it("reads an entry with a long run of blanks once", () => {
    const blanks = " ".repeat(300_000);
    const text = [
      "services:",
      "  api:",
      "    environment:",
      `      note${blanks}text`,
      `      LABEL: left${blanks}right`,
      `      SPACED${blanks}: value`,
      "      PASSED:",
    ].join("\n");
    expect(
      readServiceEnvironment(text, "api")?.map(({ key, line, value }) => [key, line, value?.length ?? null]),
    ).toEqual([
      ["LABEL", 5, 300_009],
      ["SPACED", 6, 5],
      ["PASSED", 7, null],
    ]);
  });
});
