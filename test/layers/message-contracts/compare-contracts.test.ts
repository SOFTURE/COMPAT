import { describe, expect, it } from "vitest";
import {
  buildContractIndex,
  type ContractIndex,
} from "../../../src/layers/message-contracts/build-contract-index.js";
import { compareContracts } from "../../../src/layers/message-contracts/compare-contracts.js";
import { parseContracts } from "../../../src/layers/message-contracts/parse-contracts.js";

/** One index from `path -> C# text`, all in the source `internal`. */
function index(files: Record<string, string>, storage: "string" | "int" = "string"): ContractIndex {
  const types = [];
  const enums = [];
  for (const [path, text] of Object.entries(files)) {
    const parsed = parseContracts(text);
    if (parsed.failures.length > 0) throw new Error(JSON.stringify(parsed.failures));
    types.push(...parsed.types.map((type) => ({ source: "internal", path, type })));
    enums.push(...parsed.enums.map((contract) => ({ source: "internal", path, storage, contract })));
  }
  return buildContractIndex(types, enums);
}

const compare = (base: Record<string, string>, revision: Record<string, string>) =>
  compareContracts(index(base), index(revision)).map((change) => [change.id, change.class, change.subject]);

describe("compareContracts", () => {
  it("reports nothing for identical contracts with different trivia", () => {
    expect(
      compare(
        { "a.cs": "namespace N;\npublic record A(System.Int32 X, string? Y);" },
        { "a.cs": "namespace N;\n\n// moved\npublic record A(\n  int X,\n  String? Y);" },
      ),
    ).toEqual([]);
  });

  it("classifies added and removed types", () => {
    expect(
      compare(
        { "a.cs": "namespace N; public record Old(int X);" },
        { "a.cs": "namespace N; public record Fresh(string Y);" },
      ),
    ).toEqual([
      ["message-removed", "needs-action", "N.Old"],
      ["message-added", "safe", "N.Fresh"],
    ]);
  });

  it("reports a namespace move as message-renamed, breaking, with its property changes", () => {
    expect(
      compare(
        { "a.cs": "namespace N.Old; public record Moved(Guid Id);" },
        { "b.cs": "namespace N.New; public record Moved(Guid Id, string? Note);" },
      ),
    ).toEqual([
      ["message-renamed", "breaking", "N.Old.Moved -> N.New.Moved"],
      ["message-property-added", "safe", "N.New.Moved.Note"],
    ]);
  });

  it("fills the type arguments of a base type into the properties it gives", () => {
    const own =
      "public record D(int X); public class A { public D Data { get; set; } public List<D>? All { get; set; } }";
    const moved = (argument: string) =>
      `public record D(int X); public record F(int X); public class E<TKey, T> { public T Data { get; set; } public List<T>? All { get; set; } }
public class A : E<Dictionary<string, int>, ${argument}> { }`;
    const changes = (revision: string) =>
      compare({ "a.cs": `namespace N; ${own}` }, { "a.cs": `namespace N; ${revision}` }).filter(([id]) =>
        id?.startsWith("message-property"),
      );
    expect(changes(moved("D"))).toEqual([]);
    expect(changes(moved("F"))).toEqual([
      ["message-property-type-changed", "breaking", "N.A.Data"],
      ["message-property-type-changed", "breaking", "N.A.All"],
    ]);
  });

  it("ignores the namespace written in front of a type the sources declare once", () => {
    const address = "public record Address(string Street); public interface IEvent { }";
    const message = (type: string, base = "IEvent") =>
      `namespace N.Messages; public record Placed(${type} Home, List<${type}> Others) : ${base}; ${address}`;
    const plain = { "a.cs": message("Address") };
    expect(compare(plain, { "a.cs": message("N.Messages.Address", "Messages.IEvent") })).toEqual([]);
    expect(compare({ "a.cs": message("Messages.Address") }, plain)).toEqual([]);
    expect(compare(plain, { "a.cs": message("Messages.Address?") })[0]).toEqual([
      "message-property-nullability-changed",
      "rollback-risk",
      "N.Messages.Placed.Home",
    ]);
    // Another namespace, or a second type of the name, may be another type.
    expect(compare(plain, { "a.cs": message("Other.Address") })[0]?.[1]).toBe("breaking");
    const second = { "b.cs": "namespace N.Old; public record Address(string City);" };
    const both = compare({ ...plain, ...second }, { "a.cs": message("N.Old.Address"), ...second });
    expect(both.map(([, findingClass]) => findingClass)).toEqual(["breaking", "breaking"]);
  });

  it("reads interfaces of .NET that carry no message as no base type", () => {
    const placed = (bases: string, more = "") => ({
      "a.cs": `namespace N; public record Placed(int X)${bases}; ${more}`,
    });
    const system = " : IEquatable<Placed>, System.IComparable<Placed>, ICloneable, IDisposable";
    expect(compare(placed(system), placed(""))).toEqual([]);
    expect(compare(placed(""), placed(system))).toEqual([]);
    // One the sources declare is a message type like any other.
    const own = "public interface IEquatable<T> { }";
    expect(compare(placed(" : IEquatable<Placed>", own), placed("", own))).toEqual([
      ["message-base-removed", "breaking", "N.Placed : IEquatable<Placed>"],
    ]);
  });

  it("takes a base type outside the sources that is written out in full for the same", () => {
    const placed = (bases: string) => ({
      "a.cs": `namespace N; public record Placed(Kernel.Money M) : ${bases};`,
    });
    expect(compare(placed("IEvent"), placed("Acme.Kernel.IEvent"))).toEqual([]);
    expect(compare(placed("Acme.Kernel.IEvent"), placed("Acme.Other.IEvent")).map(([id]) => id)).toEqual([
      "message-base-removed",
      "message-base-added",
    ]);
  });

  it("pairs a renamed type by its unique wire shape, never by an empty or shared one", () => {
    expect(
      compare(
        {
          "a.cs": "namespace N; public record OrderPlaced(Guid OrderId, decimal Total); public record Ping;",
        },
        {
          "a.cs": "namespace N; public record OrderCreated(Guid OrderId, decimal Total); public record Pong;",
        },
      ),
    ).toEqual([
      ["message-renamed", "breaking", "N.OrderPlaced -> N.OrderCreated"],
      ["message-removed", "needs-action", "N.Ping"],
      ["message-added", "safe", "N.Pong"],
    ]);
    expect(
      compare(
        { "a.cs": "namespace N; public record A(Guid Id); public record B(Guid Id);" },
        { "a.cs": "namespace N; public record C(Guid Id); public record D(Guid Id);" },
      ).map(([id]) => id),
    ).toEqual(["message-removed", "message-removed", "message-added", "message-added"]);
  });

  it("keeps the identity of a type with [MessageUrn] across a rename", () => {
    expect(
      compare(
        { "a.cs": 'namespace N; [MessageUrn("orders")] public record Old(int X);' },
        { "a.cs": 'namespace M; [MessageUrn("orders")] public record New(int X);' },
      ),
    ).toEqual([]);
  });

  it("classifies added properties by nullability, default and requiredness", () => {
    const changes = compare(
      { "a.cs": "namespace N; public class C { public int A { get; set; } }" },
      {
        "a.cs": [
          "namespace N; public class C {",
          "  public int A { get; set; }",
          "  public int? Nullable { get; set; }",
          "  public int Defaulted { get; set; } = 3;",
          "  public int Plain { get; set; }",
          "  public string Text { get; set; } = null!;",
          "  public required string Must { get; init; }",
          "}",
        ].join("\n"),
      },
    );
    expect(changes).toEqual([
      ["message-property-added", "safe", "N.C.Nullable"],
      ["message-property-added", "safe", "N.C.Defaulted"],
      ["message-property-added", "rollback-risk", "N.C.Plain"],
      ["message-property-added", "rollback-risk", "N.C.Text"],
      ["message-property-added", "breaking", "N.C.Must"],
    ]);
  });

  it("reports removed, retyped and nullability-changed properties, ignoring case and JSON names", () => {
    const changes = compare(
      {
        "a.cs":
          'namespace N; public class C { public int Gone { get; set; } public int Count { get; set; } public int Score { get; set; } public string Name { get; set; } [JsonPropertyName("ext")] public string Wire { get; set; } }',
      },
      {
        "a.cs":
          'namespace N; public class C { public long Count { get; set; } public int? Score { get; set; } public string NAME { get; set; } [JsonPropertyName("ext")] public string Renamed { get; set; } }',
      },
    );
    expect(changes).toEqual([
      ["message-property-removed", "breaking", "N.C.Gone"],
      ["message-property-type-changed", "breaking", "N.C.Count"],
      ["message-property-nullability-changed", "rollback-risk", "N.C.Score"],
    ]);
  });

  it.each([
    ["Dictionary<string, object>", "Dictionary<string, object?>", "nullability-changed"],
    ["List<string>", "List<string?>", "nullability-changed"],
    ["string[]", "string?[]", "nullability-changed"],
    ["List<Address>", "List<Address?>?", "nullability-changed"],
    ["Dictionary<string, List<int[]?>?>", "Dictionary<string, List<int[]>>", "nullability-changed"],
    ["(string A, int B)", "(string? A, int B)", "nullability-changed"],
    ["List<int>", "List<int?>", "type-changed"],
    ["Status[]", "Status?[]", "type-changed"],
    ["List<Money>", "List<Money?>", "type-changed"],
    ["List<(int, string)>", "List<(int, string)?>", "type-changed"],
    ["List<External>", "List<External?>", "type-changed"],
    ["List<string>", "List<object?>", "type-changed"],
  ])("reads %s to %s as %s", (before, after, id) => {
    const declarations =
      "public enum Status { Open } public struct Money { public int A { get; set; } } public class Address { public int B { get; set; } }";
    const file = (type: string) => ({
      "a.cs": `namespace N; ${declarations} public class C { public ${type} P { get; set; } }`,
    });
    const kind = id === "type-changed" ? "breaking" : "rollback-risk";
    expect(compare(file(before), file(after))).toEqual([[`message-property-${id}`, kind, "N.C.P"]]);
  });

  it("says that a null inside a collection of references deserializes", () => {
    const type = (inner: string) =>
      index({ "a.cs": `namespace N; public class C { public ${inner} P { get; set; } }` });
    const [change] = compareContracts(
      type("KeyValuePair<string, string>"),
      type("KeyValuePair<string, string?>"),
    );
    expect(change?.message).toMatch(/a null sent by one build still deserializes in the other/);
  });

  it("explains a nullability change by the kind of the property type (issue #45)", () => {
    const declarations = [
      "public enum Status { Open }",
      "public struct Money { public decimal Amount { get; set; } }",
      "public class Address { public string City { get; set; } }",
    ].join(" ");
    const members = (mark: string) =>
      ["int", "DateTime", "Status", "Money", "List<DayOfWeek>", "string", "Address", "int[]", "External"]
        .map((type, position) => `public ${type}${mark} P${position} { get; set; }`)
        .join(" ");
    const messages = compareContracts(
      index({ "a.cs": `namespace N; ${declarations} public class C { ${members("?")} }` }),
      index({ "a.cs": `namespace N; ${declarations} public class C { ${members("")} }` }),
    ).map((change) => [change.subject, change.message]);
    const value = "a null sent by one build fails to deserialize or reads as a default in the other";
    const reference =
      "a null sent by one build still deserializes in the other (nullable reference annotations are not enforced); code there that dereferences it throws";
    const unknown =
      "a null sent by one build fails to deserialize or reads as a default in the other for a value type, and for a reference type deserializes but throws where code dereferences it";
    expect(messages).toEqual([
      ["N.C.P0", `int? -> int: ${value}`],
      ["N.C.P1", `DateTime? -> DateTime: ${value}`],
      ["N.C.P2", `Status? -> Status: ${value}`],
      ["N.C.P3", `Money? -> Money: ${value}`],
      ["N.C.P4", `List<DayOfWeek>? -> List<DayOfWeek>: ${reference}`],
      ["N.C.P5", `string? -> string: ${reference}`],
      ["N.C.P6", `Address? -> Address: ${reference}`],
      ["N.C.P7", `int[]? -> int[]: ${reference}`],
      ["N.C.P8", `External? -> External: ${unknown}`],
    ]);
  });

  it("reports an existing property that became required (impl review F2)", () => {
    expect(
      compare(
        {
          "a.cs":
            "namespace N; public class C { public string? Note { get; set; } public int A { get; set; } }",
        },
        {
          "a.cs":
            "namespace N; public class C { public required string? Note { get; set; } [JsonRequired] public int A { get; set; } }",
        },
      ),
    ).toEqual([
      ["message-property-required", "breaking", "N.C.Note"],
      ["message-property-required", "breaking", "N.C.A"],
    ]);
  });

  it("flattens base types of the sources and compares base lists and entity names", () => {
    const changes = compare(
      {
        "a.cs": [
          "namespace N;",
          "public abstract record Event(Guid EventId);",
          "public interface IAudited { string By { get; } }",
          '[EntityName("placed")] public record Placed(int X) : Event(Guid.Empty), IAudited { public string By { get; init; } = ""; }',
        ].join("\n"),
      },
      {
        "a.cs": [
          "namespace N;",
          "public abstract record Event(Guid EventId, string? Trace);",
          "public interface IAudited { string By { get; } }",
          '[EntityName("placed-v2")] public record Placed(int X) : Event(Guid.Empty, null) { public string By { get; init; } = ""; }',
        ].join("\n"),
      },
    );
    expect(changes).toEqual([
      ["message-property-added", "safe", "N.Event.Trace"],
      ["message-entity-name-changed", "breaking", "N.Placed"],
      ["message-base-removed", "breaking", "N.Placed : IAudited"],
      ["message-property-added", "safe", "N.Placed.Trace"],
    ]);
  });

  describe("base types reached through other types of the sources", () => {
    const EVENTS = "public interface IEvent { } public interface IOrderEvent : IEvent { }";
    const of = (...declarations: string[]) => ({
      "a.cs": `namespace N; ${EVENTS} ${declarations.join(" ")}`,
    });
    const compareBases = (base: Record<string, string>, revision: Record<string, string>) =>
      compare(base, revision).filter(([id]) => id?.startsWith("message-base"));

    it.each<[string, string[], string[]]>([
      [
        "a new base record in between",
        ["public record Placed(int X) : IEvent;"],
        ["public abstract record Order(int X) : IEvent;", "public record Placed(int X) : Order(X);"],
      ],
      [
        "a new interface in between",
        ["public record Placed(int X) : IEvent;"],
        ["public record Placed(int X) : IOrderEvent;"],
      ],
      [
        "two types in between",
        ["public record Placed(int X) : IEvent;"],
        ["public abstract record Order : IOrderEvent;", "public record Placed(int X) : Order;"],
      ],
      [
        "an interface no longer repeated",
        ["public record Placed(int X) : IOrderEvent, IEvent;"],
        ["public record Placed(int X) : IOrderEvent;"],
      ],
      [
        "an interface outside the sources",
        ["public record Placed(int X) : Shared.IAudited;"],
        ["public abstract record Order : Shared.IAudited;", "public record Placed(int X) : Order;"],
      ],
      [
        "the type argument of a generic base",
        ["public record Placed(int X) : IHas<int>;"],
        ["public abstract record Of<TKey> : IHas<TKey>;", "public record Placed(int X) : Of<int>;"],
      ],
    ])("keeps %s", (_, base, revision) => {
      const removed = compareBases(of(...base), of(...revision)).filter(
        ([id]) => id === "message-base-removed",
      );
      expect(removed).toEqual([]);
    });

    it.each<[string, string[], string[], string]>([
      [
        "a new type in between that lost it",
        ["public record Placed(int X) : IEvent;"],
        ["public abstract record Order;", "public record Placed(int X) : Order;"],
        "N.Placed : IEvent",
      ],
      [
        "another type argument",
        ["public record Placed(int X) : IHas<int>;"],
        ["public abstract record Of<TKey> : IHas<TKey>;", "public record Placed(int X) : Of<string>;"],
        "N.Placed : IHas<int>",
      ],
      [
        "another type of the same simple name",
        ["public class Outer { public interface IMark { } }", "public record Placed(int X) : Outer.IMark;"],
        [
          "public class Outer { public interface IMark { } }",
          "public interface IMark { }",
          "public abstract record Order : IMark;",
          "public record Placed(int X) : Order;",
        ],
        "N.Placed : Outer.IMark",
      ],
    ])("still reports %s", (_, base, revision, subject) => {
      expect(compareBases(of(...base), of(...revision))).toContainEqual([
        "message-base-removed",
        "breaking",
        subject,
      ]);
    });

    it("does not call a base type new that the message had through another", () => {
      const revision = of("public record Placed(int X) : IOrderEvent, IEvent;");
      expect(compareBases(of("public record Placed(int X) : IOrderEvent;"), revision)).toEqual([]);
    });
  });

  it("compares types with letters beyond ASCII", () => {
    const of = (types: string) => ({ "a.cs": `namespace N.Café; ${types}` });
    const menu = "public record Résumé(int X);";
    expect(
      compare(
        of(`${menu} public record Opened(List<Résumé> A, (Résumé Résumé, int B) C) : IHas<Résumé>;`),
        of(
          `${menu} public record Opened(List<N.Café.Résumé?> A, (N.Café.Résumé? Résumé, int B) C) : IHas<N.Café.Résumé>;`,
        ),
      ),
    ).toEqual([
      ["message-property-nullability-changed", "rollback-risk", "N.Café.Opened.A"],
      ["message-property-nullability-changed", "rollback-risk", "N.Café.Opened.C"],
    ]);
  });

  it.each([
    ["a renamed type parameter", "E<T>(Guid Id, T Data)", "E<TData>(Guid Id, TData Data)", []],
    ["a nullable one inside a type", "E<T>(List<T?> Data)", "E<TItem>(List<TItem?> Data)", []],
    ["one in a base type", "E<T>(T Data) : IHas<T>", "E<TData>(TData Data) : IHas<TData>", []],
    ["two that swap places", "E<A, B>(A X)", "E<B, A>(A X)", ["message-property-type-changed"]],
    ["a renamed one of another property", "E<A, B>(A X)", "E<A, C>(C X)", ["message-property-type-changed"]],
  ])("reads type parameters by their place: %s", (_, base, revision, expected) => {
    const changes = compare(
      { "a.cs": `namespace N; public record ${base};` },
      { "a.cs": `namespace N; public record ${revision};` },
    );
    expect(changes.map(([id]) => id)).toEqual(expected);
  });

  it("merges partial declarations and rejects other duplicates", () => {
    const partial = index({
      "a.cs": "namespace N; public partial class C { public int A { get; set; } }",
      "b.cs": "namespace N; public partial class C { public int B { get; set; } }",
    });
    expect(partial.failures).toEqual([]);
    expect(partial.types.get("N.C")?.type.properties.map((property) => property.name)).toEqual(["A", "B"]);
    const duplicate = index({
      "a.cs": "namespace N; public class C { }",
      "b.cs": "namespace N; public class C { }",
    });
    expect(duplicate.failures).toEqual(['"N.C" is declared more than once without partial (a.cs:1, b.cs:1)']);
  });

  it("compares enums of the sources with the persisted-enums rules", () => {
    const changes = compareContracts(
      index({ "e.cs": "namespace N; public enum Status { Active, Closed } public enum Old { A }" }),
      index({
        "e.cs": "namespace N; public enum Status { Active, Archived, Closed } public enum Fresh { A }",
      }),
    );
    expect(changes.map((change) => [change.id, change.class, change.subject])).toEqual([
      ["enum-member-added", "rollback-risk", "N.Status.Archived"],
      ["enum-removed", "needs-action", "N.Old"],
      ["enum-added", "safe", "N.Fresh"],
    ]);
    expect(changes[0]?.message).toContain("string serialization: ");
    expect(changes[0]?.message).not.toContain("row");
  });
});
