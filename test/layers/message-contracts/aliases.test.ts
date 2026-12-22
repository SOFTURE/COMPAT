import { describe, expect, it } from "vitest";
import { buildContractIndex } from "../../../src/layers/message-contracts/build-contract-index.js";
import { compareContracts } from "../../../src/layers/message-contracts/compare-contracts.js";
import { parseContracts } from "../../../src/layers/message-contracts/parse-contracts.js";

/** Two types of every name the messages use, so only the compiler's rules tell which one is meant. */
const DECLARED = ["Acme.Shipping", "Acme.Billing"].map(
  (namespace, at) => `namespace ${namespace};
public record Address(string Street, string ${at === 0 ? "City" : "VatId"});
public interface IEvent { Guid Id { get; } string ${at === 0 ? "Carrier" : "Payer"} { get; } }
public record Envelope<T>(T Data, string ${at === 0 ? "Carrier" : "Payer"});
public enum Kind { A }`,
);

/** The index of the messages in `text` next to the declared types, or alone. */
function index(text: string, declared = DECLARED) {
  const files = [...declared, text].map(parseContracts);
  const globalUsings = files.flatMap((file) => file.globalUsings);
  expect(files.flatMap(({ failures }) => failures)).toEqual([]);
  return buildContractIndex(
    files.flatMap(({ types }) =>
      types.map((type) => ({
        source: "internal",
        path: "a.cs",
        type: { ...type, usings: [...type.usings, ...globalUsings] },
      })),
    ),
    files.flatMap(({ enums }) =>
      enums.map((contract) => ({ source: "internal", path: "a.cs", storage: "string" as const, contract })),
    ),
  );
}

const compare = (base: string, revision: string, declared = DECLARED) =>
  compareContracts(index(base, declared), index(revision, declared)).map(
    ({ class: findingClass, id, subject }) => `${findingClass} ${id} ${subject}`,
  );

/** An alias, the type it stands for, and another type to point it at. */
const KINDS: Record<string, { target: string; other: string; isSameOnTheWire?: true }> = {
  "a declared type": { target: "Acme.Shipping.Address", other: "Acme.Billing.Address" },
  "a declared type with global::": { target: "global::Acme.Shipping.Address", other: "Acme.Billing.Address" },
  "an enum": { target: "Acme.Shipping.Kind", other: "Acme.Billing.Kind", isSameOnTheWire: true },
  "a type of .NET": { target: "System.Guid", other: "System.String" },
  "a type of a package": { target: "Vendor.Money", other: "Other.Money" },
  "a keyword": { target: "int", other: "long" },
  "a generic type of .NET": {
    target: "System.Collections.Generic.Dictionary<string, Acme.Shipping.Address>",
    other: "System.Collections.Generic.Dictionary<string, Acme.Billing.Address>",
  },
  "a declared generic type": {
    target: "Acme.Shipping.Envelope<System.Guid>",
    other: "Acme.Shipping.Envelope<int>",
  },
  "a tuple": { target: "(int X, Acme.Shipping.Address Y)", other: "(int X, Acme.Billing.Address Y)" },
  "an array": { target: "Acme.Shipping.Address[]", other: "Acme.Billing.Address[]" },
};

const PLACES: Record<string, (name: string) => string> = {
  "a property": (name) => `public record Placed { public ${name} Value { get; init; } }`,
  "a positional parameter": (name) => `public record Placed(${name} Value);`,
  "a nullable property": (name) => `public record Placed(${name}? Value);`,
  "an array": (name) => `public record Placed(${name}[] Value);`,
  "a type argument": (name) => `public record Placed(IReadOnlyList<${name}> Value);`,
  "a type argument of a declared type": (name) =>
    `public record Box<T>(T Item); public record Placed(Box<${name}> Value);`,
};

const DIRECTIVES: Record<string, (target: string) => string> = {
  "at the top of the file": (target) => `using Alias = ${target};\nnamespace Acme.Orders;`,
  "below the namespace": (target) => `namespace Acme.Orders;\nusing Alias = ${target};`,
  "as a global using": (target) => `global using Alias = ${target};\nnamespace Acme.Orders;`,
};

const CASES = Object.entries(KINDS).flatMap(([kind, types]) =>
  Object.entries(PLACES).flatMap(([place, write]) =>
    Object.entries(DIRECTIVES).map(([where, direct]) => ({ kind, place, where, ...types, write, direct })),
  ),
);

describe("an alias with a name of its own", () => {
  it.each(CASES)(
    "of $kind in $place, $where, reads as its target",
    ({ target, other, isSameOnTheWire, write, direct }) => {
      const plain = `namespace Acme.Orders;\n${write(target)}`;
      const aliased = `${direct(target)}\n${write("Alias")}`;
      expect(compare(plain, aliased)).toEqual([]);
      expect(compare(aliased, plain)).toEqual([]);
      // Two enums with the same members, of which the wire holds nothing else.
      expect(compare(aliased, `${direct(other)}\n${write("Alias")}`)).toEqual(
        isSameOnTheWire ? [] : ["breaking message-property-type-changed Acme.Orders.Placed.Value"],
      );
    },
  );

  it("is no change when a second type of the name makes it necessary", () => {
    expect(
      compare(
        "using Acme.Shipping;\nnamespace Acme.Orders;\npublic record Placed(Address To);",
        "using ShippingAddress = Acme.Shipping.Address;\nusing BillingAddress = Acme.Billing.Address;\nnamespace Acme.Orders;\npublic record Placed(ShippingAddress To, BillingAddress? Bill);",
      ),
    ).toEqual(["safe message-property-added Acme.Orders.Placed.Bill"]);
  });

  it.each([
    ["Acme.Shipping.IEvent", "Acme.Billing.IEvent", "Carrier"],
    ["Acme.Shipping.Envelope<System.Guid>", "Acme.Billing.Envelope<System.Guid>", "Carrier"],
  ])("gives the members of a base type %s", (target, other, member) => {
    const write = (name: string) => `public class Placed : ${name} { public int X { get; set; } }`;
    const plain = `namespace Acme.Orders;\n${write(target)}`;
    for (const direct of Object.values(DIRECTIVES)) {
      const aliased = `${direct(target)}\n${write("Alias")}`;
      expect(compare(plain, aliased)).toEqual([]);
      expect(compare(aliased, `${direct(other)}\n${write("Alias")}`)).toEqual([
        "breaking message-base-removed Acme.Orders.Placed : Alias",
        "safe message-base-added Acme.Orders.Placed : Alias",
        `breaking message-property-removed Acme.Orders.Placed.${member}`,
        "rollback-risk message-property-added Acme.Orders.Placed.Payer",
      ]);
    }
  });

  it("of a namespace is no part of the type", () => {
    const placed = (using: string, name: string) =>
      `using ${using};\nnamespace Acme.Orders;\npublic record Placed(${name} To);`;
    const plain = placed("Acme.Shipping", "Address");
    expect(compare(plain, placed("Ship = Acme.Shipping", "Ship.Address"))).toEqual([]);
    expect(compare(plain, placed("Ship = Acme.Billing", "Ship.Address"))).toEqual([
      "breaking message-property-type-changed Acme.Orders.Placed.To",
    ]);
    expect(compare(placed("Vendor", "Vendor.Money"), placed("Pay = Vendor", "Pay.Money"), [])).toEqual([]);
  });

  it("makes an added property optional when its target is nullable", () => {
    expect(
      compare(
        "namespace Acme.Orders;\npublic record Placed(int X);",
        "using Count = int?;\nnamespace Acme.Orders;\npublic record Placed(int X, Count Y);",
      ),
    ).toEqual(["safe message-property-added Acme.Orders.Placed.Y"]);
  });

  it("reaches only its own scope and takes no type arguments", () => {
    const text = (alias: string) =>
      `namespace Acme.Other { using ${alias}; }\nnamespace Acme.Orders { public record Placed(Alias To, Id<int> Key); }`;
    expect(compare(text("Alias = System.Guid"), text("Alias = System.String"))).toEqual([]);
    const generic = (target: string) =>
      `using Id = ${target};\nnamespace Acme.Orders;\npublic record Placed(Id<int> Key);`;
    expect(compare(generic("System.Guid"), generic("System.String"))).toEqual([]);
  });
});
