import { describe, expect, it } from "vitest";
import { configLayer } from "../../src/layers/config/config-layer.js";
import { dependenciesLayer } from "../../src/layers/dependencies/dependencies-layer.js";
import { errorCodesLayer } from "../../src/layers/error-codes/error-codes-layer.js";
import { messageContractsLayer } from "../../src/layers/message-contracts/message-contracts-layer.js";
import { outboundLayer } from "../../src/layers/outbound/outbound-layer.js";
import { main } from "../../src/main.js";
import type { LayerResult } from "../../src/model/finding.js";
import { createRepo, writeRepoFile } from "../helpers/git-repo.js";
import { createIo } from "../helpers/stub-layer.js";

const LAYERS = [configLayer, dependenciesLayer, errorCodesLayer, messageContractsLayer, outboundLayer];

type Files = Record<string, string | null>;

/** Runs one layer over two commits; the second changes the files of the first. */
async function check(layer: string, config: object, base: Files, revision: Files) {
  const repo = createRepo([
    { files: { "README.md": "1", ...base }, tag: "1" },
    { files: { "README.md": "2", ...revision }, tag: "2" },
  ]);
  try {
    writeRepoFile(repo, "c.json", JSON.stringify({ layers: { [layer]: config } }));
    const run = createIo(repo.dir, LAYERS);
    const args = ["--base", "1", "--revision", "2", "--config", "c.json", "--format", "json"];
    const exitCode = await main(["check", ...args], run.io);
    const { layers } = JSON.parse(run.stdout()) as { layers: LayerResult[] };
    const result = layers.find((item) => item.layer === layer);
    if (result?.status !== "ran") throw new Error(JSON.stringify(result));
    const findings = result.findings.map((finding) => `${finding.class} ${finding.id} ${finding.subject}`);
    return { exitCode, findings, notes: result.notes, evidence: result.findings[0]?.evidence };
  } finally {
    repo.cleanup();
  }
}

const cs = (type: string) => `namespace Acme;\npublic record ${type};\n`;
const PLACED = cs("OrderPlaced(Guid Id, string Customer)");
const PLACED_CUT = cs("OrderPlaced(Guid Id)");
const contracts = (files: string | string[]) => ({ sources: [{ name: "s", language: "csharp", files }] });
const NEW = "src/Contracts/**/*.cs";

describe("message contracts whose folder the revision moved", () => {
  it("compares the types with those of the same full name that are gone, and names the pairs", async () => {
    const { exitCode, findings, notes, evidence } = await check(
      "message-contracts",
      contracts(NEW),
      { "src/Messages/OrderPlaced.cs": PLACED },
      { "src/Messages/OrderPlaced.cs": null, "src/Contracts/OrderPlaced.cs": PLACED_CUT },
    );
    expect(findings).toEqual(["breaking message-property-removed Acme.OrderPlaced.Customer"]);
    expect(exitCode).toBe(1);
    expect(evidence?.[0]).toMatchObject({ side: "base", path: "src/Messages/OrderPlaced.cs" });
    expect(notes).toContain(
      'source "s": the base holds no file of it, so its types are compared with those that are gone from the revision: Acme.OrderPlaced with src/Messages/OrderPlaced.cs',
    );
  });

  it("gives no finding for a move alone", async () => {
    const { exitCode, findings } = await check(
      "message-contracts",
      contracts(NEW),
      { "src/Messages/OrderPlaced.cs": PLACED, "src/Messages/Sub/Paid.cs": cs("Paid(Guid Id)") },
      {
        "src/Messages/OrderPlaced.cs": null,
        "src/Messages/Sub/Paid.cs": null,
        "src/Contracts/OrderPlaced.cs": PLACED.replaceAll("\n", "\r\n"),
        "src/Contracts/Sub/Paid.cs": cs("Paid(Guid Id)"),
      },
    );
    expect({ exitCode, findings }).toEqual({ exitCode: 0, findings: [] });
  });

  it("takes no other type of a folder that the revision still has", async () => {
    const { findings } = await check(
      "message-contracts",
      contracts(NEW),
      {
        "src/Api/OrderPlaced.cs": PLACED,
        "src/Api/OldDto.cs": cs("OldDto(int Code)"),
        "src/Api/Program.cs": "class Program { }",
      },
      { "src/Api/OrderPlaced.cs": null, "src/Api/OldDto.cs": null, "src/Contracts/OrderPlaced.cs": PLACED },
    );
    expect(findings).toEqual([]);
  });

  it("takes a file of the same name in a project that the release drops for another one", async () => {
    const usings = "global using System;\n";
    const { exitCode, findings } = await check(
      "message-contracts",
      contracts(NEW),
      {
        "src/Legacy/GlobalUsings.cs": usings,
        "src/Legacy/Report.cs": cs("Report(Guid Id, string Customer)"),
      },
      {
        "src/Legacy/GlobalUsings.cs": null,
        "src/Legacy/Report.cs": null,
        "src/Contracts/GlobalUsings.cs": usings,
        "src/Contracts/OrderPlaced.cs": PLACED,
      },
    );
    expect({ exitCode, findings }).toEqual({
      exitCode: 0,
      findings: ["safe message-added Acme.OrderPlaced"],
    });
  });

  it("counts a file of the base for one source only", async () => {
    const { exitCode, findings } = await check(
      "message-contracts",
      {
        sources: [
          { name: "old", language: "csharp", files: "src/Messages/**/*.cs" },
          { name: "new", language: "csharp", files: NEW },
        ],
      },
      { "src/Messages/OrderPlaced.cs": PLACED, "src/Messages/Paid.cs": cs("Paid(Guid Id)") },
      { "src/Messages/OrderPlaced.cs": null, "src/Contracts/OrderPlaced.cs": PLACED_CUT },
    );
    expect(findings).toEqual(["breaking message-property-removed Acme.OrderPlaced.Customer"]);
    expect(exitCode).toBe(1);
  });

  it("says how to compare the types when none pairs", async () => {
    const { findings, notes } = await check(
      "message-contracts",
      contracts(NEW),
      { "src/Messages/Paid.cs": cs("Paid(Guid Id)") },
      { "src/Messages/Paid.cs": null, "src/Contracts/OrderPlaced.cs": PLACED_CUT },
    );
    expect(findings).toEqual(["safe message-added Acme.OrderPlaced"]);
    expect(notes).toContain(
      'source "s": the base holds no file of it, so everything in it counts as new; the revision no longer has src/Messages/Paid.cs: if its files moved, list the old globs beside the new ones, so that both refs are read',
    );
  });

  it("fails for a contract that it cannot read at the base, as for one that did not move", async () => {
    const text = PLACED.replace(
      "Customer);",
      "Customer)\n{\n#if DEBUG\n  public int Debug { get; set; }\n#endif\n}",
    );
    await expect(
      check(
        "message-contracts",
        contracts(NEW),
        { "src/Messages/OrderPlaced.cs": text },
        { "src/Messages/OrderPlaced.cs": null, "src/Contracts/OrderPlaced.cs": PLACED },
      ),
    ).rejects.toThrow("src/Messages/OrderPlaced.cs: ");
  });

  it("adds no note for a new message of a source that stays", async () => {
    const { notes } = await check(
      "message-contracts",
      contracts(NEW),
      {
        "src/Contracts/Paid.cs": cs("Paid(Guid Id)"),
        "src/Old/OrderPlaced.cs": inNamespace(cs("OrderPlaced(int No)"), "Old"),
      },
      { "src/Old/OrderPlaced.cs": null, "src/Contracts/OrderPlaced.cs": PLACED },
    );
    expect(notes.filter((note) => note.includes("counted as new"))).toEqual([]);
  });

  it("adds no note for a first release", async () => {
    const { notes } = await check("message-contracts", contracts(NEW), {}, { "src/Contracts/P.cs": PLACED });
    expect(notes.filter((note) => note.includes("counts as new"))).toEqual([]);
  });
});

/** The files under a folder. */
const at = (folder: string, files: Record<string, string>) =>
  Object.fromEntries(Object.entries(files).map(([path, text]) => [`${folder}/${path}`, text]));

const PROJECT = '<Project Sdk="Microsoft.NET.Sdk" />\n';
const PAID = cs("Paid(Guid Id, decimal Total)");
const PAID_CUT = cs("Paid(Guid Id)");
const inNamespace = (text: string, name: string) => text.replace("namespace Acme;", `namespace ${name};`);
const ALIASED = {
  "M.csproj": PROJECT,
  "GlobalUsings.cs": "global using PaymentId = System.Guid;\nglobal using Acme.Common;\n",
  "Common/Address.cs": inNamespace(cs("Address(string City)"), "Acme.Common"),
  "Billing/Address.cs": inNamespace(cs("Address(int TaxId)"), "Acme.Billing"),
  "Events/Settled.cs": inNamespace(cs("Settled(PaymentId Id, Address To, string Note)"), "Acme.Events"),
};
const CUSTOMER = inNamespace(cs("Customer(Guid Id, string Email)"), "Shop.Models");

const NO_PAIR = "is compared with no type of the base";
const CUT_PAID = ["breaking message-property-removed Acme.Paid.Total"];
const ONE = contracts(NEW);

type Scenario = {
  config?: object;
  base: Record<string, string>;
  revision: Record<string, string>;
  /** Without the break. */
  findings?: string[];
  /** Files of the revision with a break, over those of `revision`; `null` deletes one. */
  broken: Files;
  /** What the break adds to the findings. */
  found?: string[];
  /** What a note says about the break when it is no finding. */
  named?: string;
};

const SCENARIOS: Record<string, Scenario> = {
  "a renamed project": {
    base: at("src/Messages", { "A/OrderPlaced.cs": PLACED, "B/Paid.cs": PAID }),
    revision: at("src/Contracts", { "A/OrderPlaced.cs": PLACED, "B/Paid.cs": PAID }),
    broken: { "src/Contracts/B/Paid.cs": PAID_CUT },
    found: CUT_PAID,
  },
  "types in files of another name": {
    base: { "src/Messages/Events.cs": `${PLACED}public record Paid(Guid Id, decimal Total);\n` },
    revision: at("src/Contracts", { "OrderPlaced.cs": PLACED, "Paid.cs": PAID }),
    broken: { "src/Contracts/Paid.cs": PAID_CUT },
    found: CUT_PAID,
  },
  "another namespace, which is a break itself": {
    base: at("src/Messages", { "OrderPlaced.cs": PLACED }),
    revision: at("src/Contracts", { "OrderPlaced.cs": inNamespace(PLACED, "Acme.New") }),
    findings: ["breaking message-renamed Acme.OrderPlaced -> Acme.New.OrderPlaced"],
    broken: { "src/Contracts/OrderPlaced.cs": inNamespace(PLACED_CUT, "Acme.New") },
    found: ["breaking message-property-removed Acme.New.OrderPlaced.Customer"],
  },
  "another namespace with the old URN": {
    base: at("src/Messages", { "OrderPlaced.cs": PLACED }),
    revision: at("src/Contracts", {
      "Placed.cs":
        'namespace Acme.New;\n[MessageUrn("Acme:OrderPlaced")]\npublic record Placed(Guid Id, string Customer);\n',
    }),
    broken: {
      "src/Contracts/Placed.cs":
        'namespace Acme.New;\n[MessageUrn("Acme:OrderPlaced")]\npublic record Placed(Guid Id);\n',
    },
    found: ["breaking message-property-removed Acme.New.Placed.Customer"],
  },
  "equal copies of several services in one project": {
    base: {
      ...at("src/Orders/Contracts", { "OrderPlaced.cs": PLACED, "Lost.cs": cs("Lost(int Code)") }),
      ...at("src/Billing/Contracts", { "OrderPlaced.cs": `// a copy\n${PLACED}`, "Paid.cs": PAID }),
    },
    revision: at("src/Contracts", {
      "OrderPlaced.cs": PLACED,
      "Paid.cs": PAID,
      "Lost.cs": cs("Lost(int Code)"),
    }),
    broken: { "src/Contracts/OrderPlaced.cs": PLACED_CUT },
    found: ["breaking message-property-removed Acme.OrderPlaced.Customer"],
  },
  "different copies of several services in one project": {
    base: {
      ...at("src/Billing/Contracts", { "OrderPlaced.cs": PLACED_CUT, "Paid.cs": PAID }),
      ...at("src/Orders/Contracts", { "OrderPlaced.cs": PLACED }),
    },
    revision: at("src/Contracts", { "OrderPlaced.cs": PLACED, "Paid.cs": PAID }),
    broken: { "src/Contracts/OrderPlaced.cs": PLACED_CUT },
    found: ["breaking message-property-removed Acme.OrderPlaced.Customer"],
    named:
      "the base holds different copies of Acme.OrderPlaced; that of src/Orders/Contracts/OrderPlaced.cs is compared, not src/Billing/Contracts/OrderPlaced.cs",
  },
  "one source split into two": {
    config: {
      sources: ["A", "B"].map((name) => ({ name, language: "csharp", files: `src/${name}/**/*.cs` })),
    },
    base: at("src/Messages", { "OrderPlaced.cs": PLACED, "Paid.cs": PAID }),
    revision: { "src/A/OrderPlaced.cs": PLACED, "src/B/Paid.cs": PAID },
    broken: { "src/B/Paid.cs": PAID_CUT },
    found: CUT_PAID,
  },
  "two projects of files with one name, moved together": {
    base: {
      "a/Orders/Created.cs": inNamespace(PAID, "Orders"),
      "a/Billing/Created.cs": inNamespace(PAID, "Billing"),
    },
    revision: {
      "src/Contracts/Billing.Api/Created.cs": inNamespace(PAID, "Billing"),
      "src/Contracts/Orders.Api/Created.cs": inNamespace(PAID, "Orders"),
    },
    broken: { "src/Contracts/Orders.Api/Created.cs": inNamespace(PAID_CUT, "Orders") },
    found: ["breaking message-property-removed Orders.Paid.Total"],
  },
  "a folder that also held types of another kind": {
    base: at("src/Models", { "OrderPlaced.cs": PLACED, "Customer.cs": CUSTOMER }),
    revision: {
      "src/Contracts/OrderPlaced.cs": PLACED,
      "src/Contracts/Registered.cs": cs("Registered(Guid Id, string Email)"),
      "src/Domain/Customer.cs": CUSTOMER,
    },
    findings: ["safe message-added Acme.Registered"],
    broken: { "src/Contracts/OrderPlaced.cs": PLACED_CUT },
    found: ["breaking message-property-removed Acme.OrderPlaced.Customer"],
  },
  "global usings in the root of the project": {
    base: at("src/Messages", ALIASED),
    revision: at("src/Contracts", ALIASED),
    broken: {
      "src/Contracts/Events/Settled.cs": inNamespace(cs("Settled(PaymentId Id, Address To)"), "Acme.Events"),
    },
    found: ["breaking message-property-removed Acme.Events.Settled.Note"],
  },
  "global usings of a project that stays, outside the globs": {
    base: at("src", {
      "App/App.csproj": PROJECT,
      "App/GlobalUsings.cs": "global using PaymentId = System.Guid;\n",
      "App/Messages/Paid.cs": cs("Paid(PaymentId Id, decimal Total)"),
    }),
    revision: at("src", {
      "App/App.csproj": PROJECT,
      "App/GlobalUsings.cs": "global using PaymentId = System.Guid;\n",
      "Contracts/Paid.cs": PAID,
    }),
    broken: { "src/Contracts/Paid.cs": PAID.replace("Guid", "int") },
    found: ["breaking message-property-type-changed Acme.Paid.Id"],
  },
  "a base type that is gone after the move": {
    base: at("src/Messages", {
      "Event.cs": "namespace Acme;\npublic abstract class Event { public Guid EventId { get; set; } }\n",
      "Paid.cs": "namespace Acme;\npublic class Paid : Event { public decimal Total { get; set; } }\n",
    }),
    revision: at("src/Contracts", {
      "Event.cs": "namespace Acme;\npublic abstract class Event { public Guid EventId { get; set; } }\n",
      "Paid.cs": "namespace Acme;\npublic class Paid : Event { public decimal Total { get; set; } }\n",
    }),
    broken: {
      "src/Contracts/Event.cs": null,
      "src/Contracts/Paid.cs": "namespace Acme;\npublic class Paid { public decimal Total { get; set; } }\n",
    },
    found: [
      "needs-action message-removed Acme.Event",
      "breaking message-base-removed Acme.Paid : Event",
      "breaking message-property-removed Acme.Paid.EventId",
    ],
  },
  "an unrelated project that is deleted": {
    base: { "src/OldApi/Models/Customer.cs": cs("Customer(int Number)").replace("Acme", "OldApi") },
    revision: { "src/Contracts/Customer.cs": cs("Customer(Guid Id, string Email)") },
    findings: ["safe message-added Acme.Customer"],
    broken: {},
    named: `Acme.Customer ${NO_PAIR}, because it may be another one than OldApi.Customer (src/OldApi/Models/Customer.cs)`,
  },
  "two gone types of the name of a new one": {
    base: {
      "src/A/Paid.cs": inNamespace(PAID, "A"),
      "src/B/Paid.cs": inNamespace(PAID, "B"),
    },
    revision: { "src/Contracts/Paid.cs": PAID },
    findings: ["safe message-added Acme.Paid"],
    broken: { "src/Contracts/Paid.cs": PAID_CUT },
    named: `Acme.Paid ${NO_PAIR}, because it may be another one than A.Paid (src/A/Paid.cs), B.Paid (src/B/Paid.cs)`,
  },
  "a project merged into one that stays, without its old glob": {
    base: { "src/Contracts/OrderPlaced.cs": PLACED, "src/Billing.Contracts/Paid.cs": PAID },
    revision: at("src/Contracts", { "OrderPlaced.cs": PLACED, "Billing/Paid.cs": PAID }),
    findings: ["safe message-added Acme.Paid"],
    broken: { "src/Contracts/Billing/Paid.cs": PAID_CUT },
    named:
      "counted as new, but likely moved into its globs: Acme.Paid from src/Billing.Contracts/Paid.cs; to compare what moved, list the old globs",
  },
  "a message that is renamed with the move": {
    base: at("src/Messages", { "OrderPlaced.cs": PLACED, "Paid.cs": PAID }),
    revision: at("src/Contracts", { "OrderPlaced.cs": PLACED, "Paid.cs": PAID }),
    broken: {
      "src/Contracts/Paid.cs": null,
      "src/Contracts/Settled.cs": cs("Settled(Guid Id, decimal Total)"),
    },
    found: ["safe message-added Acme.Settled"],
    named: "the revision no longer declares Acme.Paid (src/Messages/Paid.cs); if one was a message, drain",
  },
};

describe("message contracts that the revision moved, and one break with the move", () => {
  const run = (scenario: Scenario, revision: Files, config = scenario.config ?? ONE) =>
    check("message-contracts", config, scenario.base, {
      ...Object.fromEntries(Object.keys(scenario.base).map((path) => [path, null])),
      ...Object.fromEntries(Object.entries(revision).filter(([, text]) => text !== null)),
    });

  it.each(Object.entries(SCENARIOS))("compares %s", async (_, scenario) => {
    const { findings } = await run(scenario, scenario.revision);
    expect(findings).toEqual(scenario.findings ?? []);
  });

  it.each(Object.entries(SCENARIOS))("finds or names a break in %s", async (_, scenario) => {
    const { findings, notes } = await run(scenario, { ...scenario.revision, ...scenario.broken });
    expect(findings.toSorted()).toEqual([...(scenario.findings ?? []), ...(scenario.found ?? [])].toSorted());
    expect(notes.join("\n")).toContain(scenario.named ?? "");
  });
});

const CODE = 'new Error("Shop.NotFound")';
const CLIENT = { name: "web", refs: ["1"], files: ["errors.ts"], pattern: '"(?<code>[\\w.]+)"' };

describe("other sources whose files the revision moved", () => {
  it.each([
    [
      "config",
      { sources: [{ kind: "compose", files: ["new/compose.yml"] }] },
      ["old/compose.yml", "new/compose.yml", `services:\n  a:\n    image: "\${A}"\n`],
      'source "compose"',
    ],
    [
      "dependencies",
      { sources: [{ kind: "npm", files: ["new/package.json"] }] },
      ["old/package.json", "new/package.json", '{"dependencies":{"pg":"1.0.0"}}'],
      "npm source",
    ],
    [
      "outbound",
      { targets: [{ name: "t", files: ["new/*.cs"], pattern: '"(?<host>https://[\\w.]+)' }] },
      ["old/A.cs", "new/A.cs", '"https://a.example.com"'],
      'target source "t"',
    ],
    [
      "error-codes",
      { codes: [{ name: "c", files: ["new/*.cs"], pattern: '"(?<code>[\\w.]+)"' }], clients: [CLIENT] },
      ["old/E.cs", "new/E.cs", CODE],
      'code source "c"',
    ],
    [
      "message-contracts",
      {
        ...contracts("src/*.cs"),
        queues: [{ kind: "regex", name: "q", files: "new/Q.cs", pattern: '"(?<queue>q\\.\\w+)"' }],
      },
      ["old/Q.cs", "new/Q.cs", '"q.one"'],
      'queue source "q"',
    ],
    [
      "message-contracts",
      {
        ...contracts("src/*.cs"),
        consumers: [
          { kind: "regex", name: "k", files: "new/*.cs", pattern: "IConsumer<(?<message>\\w+)>", queue: "q" },
        ],
      },
      ["old/C.cs", "new/C.cs", "class C : IConsumer<OrderPlaced> { }"],
      'consumer source "k"',
    ],
  ])("says for %s that nothing was compared, and how to compare", async (layer, config, files, label) => {
    const [from, to, text] = files as [string, string, string];
    const shared = { "errors.ts": '"Shop.NotFound"', "src/P.cs": PLACED };
    const { notes } = await check(layer, config, { ...shared, [from]: text }, { [from]: null, [to]: text });
    expect(notes).toContain(
      `${label}: the base holds no file of it, so everything in it counts as new; the revision no longer has ${from}: if its files moved, list the old globs beside the new ones, so that both refs are read`,
    );
  });
});
