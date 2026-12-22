import { describe, expect, it } from "vitest";
import { messageContractsLayer } from "../../../src/layers/message-contracts/message-contracts-layer.js";
import { alignTypeNames, replaceTypeNames } from "../../../src/layers/message-contracts/resolve-types.js";
import { main } from "../../../src/main.js";
import { createRepo } from "../../helpers/git-repo.js";
import { createIo } from "../../helpers/stub-layer.js";

type Files = Record<string, string>;

/** Runs the layer on two sets of `.cs` files; a file the revision does not name stays as it is. */
async function run(base: Files, revision: Files) {
  const toFiles = (files: Files) =>
    Object.fromEntries(Object.entries(files).map(([path, text]) => [`contracts/${path}`, text]));
  const repo = createRepo([
    {
      files: {
        ...toFiles(base),
        "compat.config.json": JSON.stringify({
          layers: {
            [messageContractsLayer.name]: {
              sources: [{ name: "internal", language: "csharp", files: "contracts/**/*.cs" }],
            },
          },
        }),
      },
      tag: "v1",
    },
    { files: { ...toFiles(revision), "readme.txt": "revision" }, tag: "v2" },
  ]);
  try {
    const io = createIo(repo.dir);
    await main(["check", "--base", "v1", "--revision", "v2", "--format", "json"], io.io);
    const report = JSON.parse(io.stdout());
    const layer = report.layers.find((item: { layer: string }) => item.layer === messageContractsLayer.name);
    expect(layer.error).toBeUndefined();
    return {
      findings: layer.findings.map(
        (item: Record<string, string>) => `${item.class} ${item.id} ${item.subject}`,
      ),
      messages: layer.findings.map((item: Record<string, string>) => item.message),
      notes: layer.notes.filter((note: string) => note.includes("may mean")),
    };
  } finally {
    repo.cleanup();
  }
}

const event = (namespace: string, members = "public Guid Id { get; init; }") =>
  `namespace ${namespace};\npublic abstract record IntegrationEvent { ${members} }`;
const TENANT = "public string Tenant { get; init; }";

/** Where the message is written so that `IntegrationEvent` means the one of `Acme.Common`. */
const PLACES: Record<string, Files> = {
  "a using at the top of the file": {
    "Placed.cs":
      "using Acme.Common;\nnamespace Acme.Orders;\npublic record Placed(int X) : IntegrationEvent;",
  },
  "a using below a file-scoped namespace": {
    "Placed.cs": "namespace Acme.Orders;\nusing Common;\npublic record Placed(int X) : IntegrationEvent;",
  },
  "a using in a block namespace": {
    "Placed.cs":
      "using Acme.Billing;\nnamespace Acme.Orders\n{\n  using Acme.Common;\n  public record Placed(int X) : IntegrationEvent;\n}",
  },
  "a global using of another file": {
    "Placed.cs": "namespace Acme.Orders;\npublic record Placed(int X) : IntegrationEvent;",
    "GlobalUsings.cs": "global using System;\nglobal using global::Acme.Common;",
  },
  "a using with an alias": {
    "Placed.cs":
      "using IntegrationEvent = Acme.Common.IntegrationEvent;\nnamespace Acme.Orders;\npublic record Placed(int X) : IntegrationEvent;",
  },
  "an enclosing namespace": {
    "Placed.cs": "namespace Acme.Common.Orders;\npublic record Placed(int X) : IntegrationEvent;",
  },
  "a name with a part of its namespace": {
    "Placed.cs": "namespace Acme.Orders;\npublic record Placed(int X) : Common.IntegrationEvent;",
  },
  "a type nested in a class of the namespace": {
    "Placed.cs":
      "namespace Acme.Common;\npublic static class Orders { public record Placed(int X) : IntegrationEvent; }",
  },
};

describe("a type name that several types of the sources have", () => {
  it.each(Object.entries(PLACES))("is found by %s", async (_, placed) => {
    const both = { "Common.cs": event("Acme.Common", `public Guid Id { get; init; } ${TENANT}`), ...placed };
    const added = await run(both, { "Billing.cs": event("Acme.Billing", "") });
    expect(added.findings).toEqual(["safe message-added Acme.Billing.IntegrationEvent"]);
    expect(added.notes).toEqual([]);
    // The members come from this type and not from the other one.
    const lost = await run(
      { ...both, "Billing.cs": event("Acme.Billing") },
      { "Common.cs": event("Acme.Common") },
    );
    const placedName = lost.findings.find((finding: string) => finding.endsWith("Placed.Tenant"));
    expect(placedName).toMatch(/^breaking message-property-removed Acme\./);
    expect(lost.findings).toHaveLength(2);
  });

  it("keeps a member that moves up into the base type", async () => {
    const placed = (member: string) =>
      `using Acme.Common;\nnamespace Acme.Orders;\npublic record Placed : IntegrationEvent { ${member} }`;
    const other = { "Billing.cs": event("Acme.Billing") };
    const { findings } = await run(
      { ...other, "Common.cs": event("Acme.Common"), "Placed.cs": placed(TENANT) },
      {
        "Common.cs": event("Acme.Common", `public Guid Id { get; init; } ${TENANT}`),
        "Placed.cs": placed(""),
      },
    );
    expect(findings).toEqual(["rollback-risk message-property-added Acme.Common.IntegrationEvent.Tenant"]);
  });

  it("reports a base type and a property type that a changed using replaces", async () => {
    const types = (namespace: string) =>
      `namespace ${namespace};\npublic interface IEvent { }\npublic record Address(string Street);\npublic enum Kind { ${namespace.at(-1)} }`;
    const placed = (namespace: string) =>
      `using ${namespace};\nnamespace Acme.Orders;\npublic record Placed(List<Address> To, Kind Kind) : IEvent;`;
    const base = { "A.cs": types("Acme.A"), "B.cs": types("Acme.B"), "Placed.cs": placed("Acme.A") };
    const { findings, messages } = await run(base, { "Placed.cs": placed("Acme.B") });
    expect(findings).toEqual([
      "breaking message-base-removed Acme.Orders.Placed : IEvent",
      "safe message-base-added Acme.Orders.Placed : IEvent",
      "breaking message-property-type-changed Acme.Orders.Placed.To",
      "breaking enum-member-renamed Acme.B.Kind.A -> Acme.B.Kind.B",
    ]);
    expect(messages[2]).toContain("List<Acme.A.Address> -> List<Acme.B.Address>");
  });

  it("does not report the property of an enum that only moved to another namespace", async () => {
    const kind = (namespace: string) => `namespace ${namespace};\npublic enum Kind { A }`;
    const placed = (namespace: string) =>
      `using ${namespace};\nnamespace Acme.Orders;\npublic record Placed(Kind Kind);`;
    const { findings } = await run(
      { "Kind.cs": kind("Acme.A"), "Other.cs": kind("Acme.B"), "Placed.cs": placed("Acme.A") },
      { "Kind.cs": kind("Acme.C"), "Placed.cs": placed("Acme.C") },
    );
    expect(findings).toEqual(["needs-action enum-removed Acme.A.Kind", "safe enum-added Acme.C.Kind"]);
  });
});

describe("the usings that reach a type", () => {
  const contracts = {
    "Common/Event.cs": event("Acme.Common"),
    "Orders/Orders.csproj": '<Project><ItemGroup><Using Include="Acme.Common" /></ItemGroup></Project>',
    "Orders/Placed.cs": "namespace Acme.Orders;\npublic record Placed(int X) : IntegrationEvent;",
  };
  const billing = {
    "Billing/Billing.csproj": "<Project />",
    "Billing/Event.cs": event("Acme.Billing.Common"),
    "Billing/GlobalUsings.cs": "global using Acme.Billing.Common;",
    "Billing/Paid.cs": "namespace Acme.Billing;\npublic record Paid(int X) : IntegrationEvent;",
  };
  const added = [
    "safe message-added Acme.Billing.Common.IntegrationEvent",
    "safe message-added Acme.Billing.Paid",
  ];

  it("are no global using of another project", async () => {
    const { findings, notes } = await run(contracts, billing);
    expect(findings).toEqual(added);
    expect(notes).toEqual([expect.stringContaining("in 1 place(s)")]);
  });

  it("are a global using of a file outside every project", async () => {
    const shared = { "GlobalUsings.cs": "global using Acme.Common;" };
    const own = { ...billing, "Billing/GlobalUsings.cs": "namespace Acme;" };
    const { findings, notes } = await run({ ...contracts, ...shared }, own);
    expect(findings).toEqual(added);
    expect(notes).toEqual([]);
  });

  it("are first those of the file itself", async () => {
    const own = {
      "Event.cs": event("Acme.Common"),
      "Placed.cs": `using Acme.Common;\n${contracts["Orders/Placed.cs"]}`,
    };
    const { findings, notes } = await run(own, {
      "GlobalUsings.cs": "global using Acme.Billing;",
      "Billing.cs": event("Acme.Billing"),
    });
    expect(findings).toEqual(["safe message-added Acme.Billing.IntegrationEvent"]);
    expect(notes).toEqual([]);
  });

  it("are for each part of a partial type those of its own file", async () => {
    const base = {
      "Billing.cs": event("Acme.Billing"),
      "Common.cs": event("Acme.Common", TENANT),
      "0-Placed.cs":
        "using Acme.Billing;\nnamespace Acme.Orders;\npublic partial record Placed { public int X { get; set; } }",
      "1-Placed.cs":
        "using Acme.Common;\nnamespace Acme.Orders;\npublic partial record Placed : IntegrationEvent { public IntegrationEvent? Last { get; set; } }",
    };
    const { findings } = await run(base, { "Common.cs": event("Acme.Common", "") });
    expect(findings).toEqual([
      "breaking message-property-removed Acme.Orders.Placed.Tenant",
      "breaking message-property-removed Acme.Common.IntegrationEvent.Tenant",
    ]);
    const { findings: moved } = await run(base, {
      "1-Placed.cs": (base["1-Placed.cs"] as string)
        .replace(": IntegrationEvent", "")
        .replace("using Acme.Common;", "using Acme.Billing;"),
    });
    expect(moved).toContain("breaking message-property-type-changed Acme.Orders.Placed.Last");
  });
});

describe("a type name whose using is not in the sources", () => {
  const placed = (members = "", base = "IntegrationEvent") => ({
    "Placed.cs": `namespace Acme.Orders;\npublic record Placed(int X) : ${base} { ${members} }`,
  });
  const both = { "Common.cs": event("Acme.Common"), "Billing.cs": event("Acme.Billing") };

  it("keeps the members when the other ref tells the base type", async () => {
    const one = { "Common.cs": event("Acme.Common"), ...placed() };
    const added = await run(one, { "Billing.cs": event("Acme.Billing") });
    expect(added.findings).toEqual(["safe message-added Acme.Billing.IntegrationEvent"]);
    expect(added.notes).toEqual([
      expect.stringMatching(
        /^at v2: "IntegrationEvent" may mean Acme\.Billing\.IntegrationEvent or Acme\.Common\.IntegrationEvent in 1 place\(s\)/,
      ),
    ]);
    // The other way round: the second type is gone from the revision.
    const removed = await run({ ...both, ...placed() }, { "Billing.cs": "namespace Acme.Billing;" });
    expect(removed.findings).toEqual(["needs-action message-removed Acme.Billing.IntegrationEvent"]);
  });

  it("reports nothing but a note when both refs leave it open", async () => {
    const { findings, notes } = await run({ ...both, ...placed() }, {});
    expect(findings).toEqual([]);
    expect(notes).toHaveLength(2);
  });

  it("asks to check a member that only the base type may still have", async () => {
    const own = placed("public Guid Id { get; init; }");
    const gone = await run({ ...both, ...own }, placed());
    expect(gone.findings).toEqual(["needs-action message-property-removed Acme.Orders.Placed.Id"]);
    expect(gone.messages[0]).toContain("Acme.Billing.IntegrationEvent or Acme.Common.IntegrationEvent");
    const required = placed("public required Guid Id { get; init; }");
    expect((await run({ ...both, ...placed() }, required)).findings).toEqual([
      "needs-action message-property-added Acme.Orders.Placed.Id",
    ]);
    // No type of that name has the member, so nothing is left open.
    const lost = await run({ ...both, ...placed(TENANT) }, placed());
    expect(lost.findings).toEqual(["breaking message-property-removed Acme.Orders.Placed.Tenant"]);
  });

  it("reads a type whole that also stands among the meanings of its own base type", async () => {
    // `Event` of `Placed` is the one of `Acme.B`; the one of `Acme.A` derives from `Placed`.
    const files = (member: string) => ({
      "A.cs": "namespace Acme.A;\npublic record Event : Acme.Orders.Placed;",
      "B.cs": "namespace Acme.B;\npublic record Event;",
      "0-Placed.cs": `namespace Acme.Orders;\npublic record Placed : Event { public int X { get; init; } ${member} }`,
    });
    const { findings } = await run(files(TENANT), files(""));
    expect(findings).toEqual([
      "breaking message-property-removed Acme.Orders.Placed.Tenant",
      "breaking message-property-removed Acme.A.Event.Tenant",
    ]);
  });

  it("does not take a hidden member of the base type for one that may be there", async () => {
    const own = placed("public Guid Id { get; init; }");
    const { findings } = await run({ ...both, ...own }, placed("[JsonIgnore] public Guid Id { get; init; }"));
    expect(findings).toEqual(["breaking message-property-removed Acme.Orders.Placed.Id"]);
  });
});

describe("type names", () => {
  it("replaces every name but those of tuple elements", () => {
    const seen: string[] = [];
    const text = replaceTypeNames("Dictionary<string, (A? City, B<C, D[]> Zip)>?", ({ name, arity }) => {
      seen.push(`${name}/${arity}`);
      return name.toLowerCase();
    });
    expect(seen).toEqual(["Dictionary/2", "string/0", "A/0", "B/2", "C/0", "D/0"]);
    expect(text).toBe("dictionary<string, (a? City, b<c, d[]> Zip)>?");
  });

  it("aligns only a name that is the end of the other one", () => {
    expect(alignTypeNames("List<N.A>", "List<A>")).toBe("List<N.A>");
    expect(alignTypeNames("A", "N.A?")).toBe("A?");
    expect(alignTypeNames("N.A", "M.A")).toBe("M.A");
    expect(alignTypeNames("N.BA", "A")).toBe("A");
    expect(alignTypeNames("A", "List<N.A>")).toBe("List<N.A>");
  });
});
