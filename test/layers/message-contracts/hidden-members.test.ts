import { describe, expect, it } from "vitest";
import { buildContractIndex } from "../../../src/layers/message-contracts/build-contract-index.js";
import { compareContracts } from "../../../src/layers/message-contracts/compare-contracts.js";
import { parseContracts } from "../../../src/layers/message-contracts/parse-contracts.js";

function index(text: string) {
  const parsed = parseContracts(`namespace N;\n${text}`);
  expect(parsed.failures).toEqual([]);
  return buildContractIndex(
    parsed.types.map((type) => ({ source: "internal", path: "a.cs", type })),
    [],
  );
}

const compare = (base: string, revision: string) =>
  compareContracts(index(base), index(revision)).map(
    (change) => `${change.class} ${change.id} ${change.subject}`,
  );

/** The members of `N.Placed`, by wire name. */
const wireNames = (text: string) =>
  index(text)
    .types.get("N.Placed")
    ?.type.properties.map(({ wireName }) => wireName)
    .sort();

const BASES = {
  interface: "public interface IPlaced { string Id { get; } }",
  "abstract class": "public abstract class IPlaced { public abstract string Id { get; set; } }",
  "virtual class": "public class IPlaced { public virtual string Id { get; set; } }",
  record: "public abstract record IPlaced { public string Id { get; init; } }",
  "abstract member of a record":
    "public abstract record IPlaced { public abstract string Id { get; init; } }",
  "level above": "public interface IRoot { string Id { get; } } public interface IPlaced : IRoot { }",
  "class above":
    "public abstract class Root { public virtual string Id { get; set; } } public abstract class IPlaced : Root { }",
};
type Base = keyof typeof BASES;

/** How the message declares the member that its base type declares too. */
const FORMS: Record<string, { bases: Base[]; write: (attribute: string) => string }> = {
  property: {
    bases: ["interface", "level above"],
    write: (attribute) =>
      `public class Placed : IPlaced { ${attribute} public string Id { get; set; } public int X { get; set; } }`,
  },
  "record property": {
    bases: ["interface", "level above"],
    write: (attribute) =>
      `public record Placed(int X) : IPlaced { ${attribute} public string Id { get; init; } }`,
  },
  "positional parameter": {
    bases: ["interface", "level above", "abstract member of a record"],
    write: (attribute) =>
      `public record Placed(${attribute.replace("[", "[property: ")} string Id, int X) : IPlaced;`,
  },
  override: {
    bases: ["abstract class", "virtual class", "class above"],
    write: (attribute) =>
      `public class Placed : IPlaced { ${attribute} public override string Id { get; set; } public int X { get; set; } }`,
  },
  new: {
    bases: ["record", "virtual class"],
    write: (attribute) =>
      `public record Placed(int X) : IPlaced { ${attribute} public new string Id { get; init; } }`,
  },
  "partial type": {
    bases: ["interface", "abstract class"],
    write: (attribute) =>
      `public partial class Placed : IPlaced { public int X { get; set; } } public partial class Placed { ${attribute} public string Id { get; set; } }`,
  },
};

const ATTRIBUTES: [attribute: string, names: string[]][] = [
  ["", ["Id", "X"]],
  ['[JsonPropertyName("event_id")]', ["X", "event_id"]],
  ["[JsonIgnore]", ["X"]],
  ["[JsonIgnore(Condition = JsonIgnoreCondition.Always)]", ["X"]],
  ["[JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]", ["Id", "X"]],
  ["[JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]", ["Id", "X"]],
  ["[JsonIgnore(Condition = JsonIgnoreCondition.Never)]", ["Id", "X"]],
];

const CASES = Object.entries(FORMS).flatMap(([form, { bases, write }]) =>
  bases.flatMap((base) =>
    ATTRIBUTES.map(([attribute, names]) => ({
      form,
      base,
      attribute,
      names,
      text: `${BASES[base]} ${write(attribute)}`,
      plain: `${BASES[base]} ${write("")}`,
    })),
  ),
);

describe("a member that a base type declares too", () => {
  it.each(CASES)(
    "$form over $base with '$attribute' is on the wire as the message says",
    ({ names, text }) => {
      expect(wireNames(text)).toEqual(names);
    },
  );

  it.each(CASES)("reports $form over $base that gets '$attribute'", ({ names, plain, text }) => {
    const changes = compare(plain, text);
    expect(changes.includes("breaking message-property-removed N.Placed.Id")).toBe(!names.includes("Id"));
    expect(compare(text, text)).toEqual([]);
  });

  it("does not add a member under two names with an interface", () => {
    const placed = (base: string) =>
      `${BASES.interface} public record Placed([property: JsonPropertyName("event_id")] string Id)${base};`;
    expect(compare(placed(""), placed(" : IPlaced"))).toEqual(["safe message-base-added N.Placed : IPlaced"]);
  });

  it.each([
    ["renamed", '[JsonPropertyName("event_id")]', ["event_id"]],
    ["ignored", "[JsonIgnore]", []],
    ["as it is", "", ["Id"]],
  ])("takes a member of a base class that is %s before the one of an interface", (_, attribute, names) => {
    const root = `public abstract class Root : IPlaced { ${attribute} public string Id { get; set; } }`;
    for (const list of ["Root, IPlaced", "Root"]) {
      expect(wireNames(`${BASES.interface} ${root} public class Placed : ${list} { }`)).toEqual(names);
    }
    const parts = "public partial class Placed : IPlaced { } public partial class Placed : Root { }";
    expect(wireNames(`${BASES.interface} ${root} ${parts}`)).toEqual(names);
  });

  it.each([
    "string IPlaced.Id => Key;",
    "string N.IPlaced.Id { get { return Key; } }",
    "string IPlaced.Id { get; } = null!;",
  ])("does not take `%s` for a public member", (explicit) => {
    const placed = (member: string) =>
      `${BASES.interface} public class Placed : IPlaced { public string Key { get; set; } ${member} }`;
    expect(wireNames(placed(explicit))).toEqual(["Key"]);
    expect(compare(placed("public string Id { get; set; }"), placed(explicit))).toEqual([
      "breaking message-property-removed N.Placed.Id",
    ]);
    expect(wireNames(placed(`public string Id { get; set; } ${explicit}`))).toEqual(["Id", "Key"]);
  });

  it("reads an explicit member of a generic interface, and no method as one", () => {
    const generic = "public interface IOf<T> { T Id { get; } T Get(); }";
    expect(
      wireNames(
        `${generic} public class Placed : IOf<List<int>> { List<int> IOf<List<int>>.Id => []; List<int> IOf<List<int>>.Get() => []; }`,
      ),
    ).toEqual([]);
    expect(
      wireNames(`${generic} public class Placed : IOf<int> { int IOf<int>.Get() { return 1; } }`),
    ).toEqual(["Id"]);
  });

  it.each([
    ["IKeyed, IOf<Guid>", "string IKeyed.Id => Key;"],
    ["IOf<Guid>, IKeyed", "string N.IKeyed.Id => Key;"],
    ["IOf<Guid>", "Guid IOther.Id => Guid.Empty;"],
  ])("keeps the computed member of `%s` next to `%s`", (bases, explicit) => {
    const declared =
      "public interface IKeyed { string Id { get; } } public interface IOf<T> { T Id { get; } } ";
    const placed = (list: string, member: string) =>
      `${declared} public class Placed : ${list} { public string Key { get; set; } public Guid Id => Read(); ${member} }`;
    expect(wireNames(placed(bases, explicit))).toEqual(["Id", "Key"]);
    expect(
      compare(placed("IOf<Guid>", ""), placed(bases, explicit)).filter(
        (change) => !change.startsWith("safe"),
      ),
    ).toEqual([]);
    // Nothing public stands for the member of an interface with another type.
    expect(wireNames(placed("IKeyed", explicit.replace("N.", "")))).toEqual(["Key"]);
  });

  const EVENT_ID = '[property: JsonPropertyName("event_id")]';
  it.each([
    ["positional", (attribute: string) => `public abstract record Event(${attribute} Guid Id);`],
    [
      "declared",
      (attribute: string) =>
        `public abstract record Event { ${attribute.replace("property: ", "")} public Guid Id { get; init; } }`,
    ],
    [
      "inherited",
      (attribute: string) =>
        `public abstract record Root(${attribute} Guid Id); public abstract record Event(Guid Id) : Root(Id);`,
    ],
  ])("takes the wire name of a %s member that a positional parameter only passes on", (_, event) => {
    const passed = (attribute: string, parameter = "Guid Id, ") =>
      `${event(attribute)} public record Placed(${parameter}int X) : Event(Read());`;
    expect(wireNames(passed(""))).toEqual(["Id", "X"]);
    expect(wireNames(passed(EVENT_ID))).toEqual(["X", "event_id"]);
    expect(wireNames(passed("[property: JsonIgnore]"))).toEqual(["X"]);
    // An attribute of the parameter has no member to stand on.
    expect(wireNames(passed("", `${EVENT_ID} Guid Id, `))).toEqual(["Id", "X"]);
    expect(wireNames(passed("", "[property: JsonIgnore] Guid Id, "))).toEqual(["Id", "X"]);
    for (const attribute of ["", EVENT_ID, "[property: JsonIgnore]"]) {
      expect(
        compare(passed(attribute), passed(attribute, "")).filter((c) => c.startsWith("breaking")),
      ).toEqual([]);
    }
    expect(compare(passed(""), passed(EVENT_ID))).toContain("breaking message-property-removed N.Placed.Id");
  });

  it("keeps the public member of a base class next to an explicit one", () => {
    const root = "public class Root { public string Id { get; set; } }";
    expect(
      wireNames(
        `${BASES.interface} ${root} public class Placed : Root, IPlaced { string IPlaced.Id => Id; }`,
      ),
    ).toEqual(["Id"]);
  });

  it("keeps a member that a default of an interface stands for", () => {
    expect(
      wireNames(
        `${BASES.interface} public interface IMore : IPlaced { string IPlaced.Id => ""; } public class Placed : Lib.Root, IMore { }`,
      ),
    ).toEqual(["Id"]);
  });

  it.each([
    ["public string Id => Key;", ["Id", "Key"]],
    ["[JsonIgnore] public string Id => Key;", ["Key"]],
    ['[JsonPropertyName("event_id")] public string Id => Key;', ["Key"]],
    ['[JsonPropertyName("Id")] public string Id => Key;', ["Id", "Key"]],
  ])("reads the computed member `%s`", (member, names) => {
    expect(wireNames(`${BASES.interface} public record Placed(string Key) : IPlaced { ${member} }`)).toEqual(
      names,
    );
  });

  it("drops a positional parameter whose member the body ignores", () => {
    const ignored = "[JsonIgnore] public string Id { get; init; } = Id;";
    expect(wireNames(`public record Placed(string Id, int X) { ${ignored} }`)).toEqual(["X"]);
    expect(
      wireNames(
        `public partial record Placed(string Id, int X); public partial record Placed { ${ignored} }`,
      ),
    ).toEqual(["X"]);
    expect(
      wireNames(
        "public record Placed([property: JsonIgnore] string Id) { public string Id { get; init; } = Id; }",
      ),
    ).toEqual(["Id"]);
  });
});
