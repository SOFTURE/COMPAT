import { describe, expect, it } from "vitest";
import { buildContractIndex } from "../../../src/layers/message-contracts/build-contract-index.js";
import { compareContracts } from "../../../src/layers/message-contracts/compare-contracts.js";
import { parseContracts } from "../../../src/layers/message-contracts/parse-contracts.js";

function index(text: string) {
  const parsed = parseContracts(text);
  if (parsed.failures.length > 0) throw new Error(JSON.stringify(parsed.failures));
  return buildContractIndex(
    parsed.types.map((type) => ({ source: "internal", path: "a.cs", type })),
    [],
  );
}

const compare = (base: string, revision: string) => {
  const [before, after] = [index(base), index(revision)];
  expect([...before.failures, ...after.failures]).toEqual([]);
  return compareContracts(before, after).map((change) => `${change.class} ${change.id} ${change.subject}`);
};

const inOrders = (body: string) => `namespace Acme.Orders { ${body} }`;
const inShared = (body: string) => `namespace Acme.Shared { ${body} }`;
const RECORD = "public record Placed(int X);";
const NESTED = (attribute: string) => `public static class Orders { ${attribute} ${RECORD} }`;
const RENAMED = "breaking message-renamed Acme.Orders.Placed -> Acme.Shared.Placed";

describe("the identity of a message", () => {
  it.each<[string, string[]]>([
    ['[MessageUrn("Acme.Orders:Placed")]', []],
    ['[MessageUrn("urn:message:Acme.Orders:Placed", false)]', []],
    ['[MessageUrn("urn:message:Acme.Orders:Placed", useDefaultPrefix: false)]', []],
    ['[MessageUrn(useDefaultPrefix: true, urn: "Acme.Orders:Placed")]', []],
    ['[MessageUrn("Acme.Orders.Placed")]', [RENAMED]],
    ['[MessageUrn("orders:placed")]', [RENAMED]],
    ["", [RENAMED]],
  ])("of a type moved to another namespace with %s", (attribute, expected) => {
    const moved = inShared(`${attribute} ${RECORD}`);
    expect(compare(inOrders(RECORD), moved)).toEqual(expected);
    expect(compare(moved, inOrders(RECORD))).toHaveLength(expected.length);
  });

  it("is the same when [MessageUrn] writes out the URN of the type in place", () => {
    expect(compare(inOrders(RECORD), inOrders(`[MessageUrn("Acme.Orders:Placed")] ${RECORD}`))).toEqual([]);
    expect(compare(RECORD, `[MessageUrn("Placed")] ${RECORD}`)).toEqual([]);
  });

  it("depends on useDefaultPrefix, unless the text holds the prefix itself", () => {
    const placedAs = (args: string) => inOrders(`[MessageUrn(${args})] ${RECORD}`);
    const renamed = ["breaking message-renamed Acme.Orders.Placed -> Acme.Orders.Placed"];
    expect(compare(placedAs('"placed"'), placedAs('"placed", useDefaultPrefix: false'))).toEqual(renamed);
    expect(compare(placedAs('"placed", false'), placedAs('"placed", true'))).toEqual(renamed);
    expect(compare(placedAs('"placed", false'), placedAs('"placed", useDefaultPrefix: false'))).toEqual([]);
    expect(compare(placedAs('"placed"'), placedAs('"placed", true'))).toEqual([]);
    expect(compare(placedAs('"placed"'), placedAs('"urn:message:placed", false'))).toEqual([]);
  });

  it("reports what a contract loses once when the one whose URN it takes goes", () => {
    const next = inShared(`[MessageUrn("Acme.Orders:Placed")] [EntityName("Acme.Orders:Placed")] ${RECORD}`);
    const lost = "breaking message-property-removed Acme.Shared.Placed.X";
    expect(compare(`${inOrders(RECORD)} ${next}`, next.replace("int X", ""))).toEqual([lost]);
  });

  it("is written with a + for a nested type", () => {
    const moved = inShared(`[MessageUrn("Acme.Orders:Orders+Placed")] ${RECORD}`);
    expect(compare(inOrders(NESTED("")), moved)).toEqual([]);
  });

  it("is no URN of a plain name for a generic type", () => {
    const generic = "public record Envelope<T>(T Data);";
    expect(compare(inOrders(generic), inShared(`[MessageUrn("Acme.Orders:Envelope")] ${generic}`))).toEqual([
      "breaking message-renamed Acme.Orders.Envelope`1 -> Acme.Shared.Envelope`1",
    ]);
  });

  it("lets a contract stand next to the one whose URN it takes", () => {
    const both = `${inOrders(RECORD)} ${inShared(`[MessageUrn("Acme.Orders:Placed")] ${RECORD}`)}`;
    expect(compare(inOrders(RECORD), both)).toEqual(["safe message-added Acme.Shared.Placed"]);
    expect(compare(both, both)).toEqual([]);
  });

  it("compares a contract with itself when the one whose URN it takes goes or comes back", () => {
    const moved = (total: string) =>
      inShared(`[MessageUrn("Acme.Orders:Placed")] public record Placed(int X, ${total} Total);`);
    const next = (total: string) => `${inOrders(RECORD)} ${moved(total)}`;
    const changed = "breaking message-property-type-changed Acme.Shared.Placed.Total";
    const added = "rollback-risk message-property-added Acme.Shared.Placed.Total";
    expect(compare(next("decimal"), moved("decimal"))).toEqual([added]);
    expect(compare(next("decimal"), moved("string"))).toEqual([added, changed]);
    expect(compare(moved("decimal"), next("string"))).toContain(changed);
    expect(compare(moved("decimal"), next("decimal"))).not.toContain(changed);
  });

  it("fails two types that write the same [MessageUrn]", () => {
    const twice = index(
      `namespace N; [MessageUrn("a")] public record A(int X); [MessageUrn("a")] public record B(int X);`,
    );
    expect(twice.failures).toEqual([expect.stringContaining('share the message identity "a"')]);
  });

  it.each([
    "[MessageUrn(Urns.Placed, false)]",
    '[MessageUrn("a", Urns.Prefix)]',
    '[MessageUrn("a" + "b")]',
    "[MessageUrn]",
  ])("fails %s, whose value the reader cannot tell", (attribute) => {
    expect(parseContracts(`${attribute} ${RECORD}`).failures).toEqual([
      expect.objectContaining({ error: expect.stringContaining("[MessageUrn] without a string literal") }),
    ]);
  });
});

describe("the exchange of a message", () => {
  const CHANGED = "breaking message-entity-name-changed";

  it.each<[string, string, string, string[]]>([
    [
      "the name it has anyway",
      inOrders(RECORD),
      inOrders(`[EntityName("Acme.Orders:Placed")] ${RECORD}`),
      [],
    ],
    [
      "the old name of a type that moved",
      inOrders(RECORD),
      inShared(`[MessageUrn("Acme.Orders:Placed")] [EntityName("Acme.Orders:Placed")] ${RECORD}`),
      [],
    ],
    [
      "the name of a nested type",
      inOrders(NESTED("")),
      inOrders(NESTED('[EntityName("Acme.Orders:Orders-Placed")]')),
      [],
    ],
    [
      "another name",
      inOrders(RECORD),
      inOrders(`[EntityName("placed")] ${RECORD}`),
      [`${CHANGED} Acme.Orders.Placed`],
    ],
    [
      "a name of a generic type",
      inOrders("public record Envelope<T>(T Data);"),
      inOrders('[EntityName("Acme.Orders:Envelope")] public record Envelope<T>(T Data);'),
      [`${CHANGED} Acme.Orders.Envelope\`1`],
    ],
  ])("with [EntityName] and %s", (_, base, revision, expected) => {
    expect(compare(base, revision)).toEqual(expected);
    expect(compare(revision, base).filter((change) => change.startsWith(CHANGED))).toHaveLength(
      expected.length,
    );
  });

  it("is not reported for a renamed message without [EntityName]", () => {
    expect(compare(inOrders(RECORD), inShared(RECORD))).toEqual([RENAMED]);
  });
});
