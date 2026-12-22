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
  it("compares the files with those of the same name that are gone, and names the pairs", async () => {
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
      'source "s": the base holds no file of it, so the files that the revision moved are compared: src/Contracts/OrderPlaced.cs with src/Messages/OrderPlaced.cs',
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

  it("compares a message that was dropped or renamed with the move of its whole folder", async () => {
    const { findings } = await check(
      "message-contracts",
      contracts(NEW),
      {
        "src/Messages/OrderPlaced.cs": PLACED,
        "src/Messages/Paid.cs": cs("Paid(Guid Id, decimal Total)"),
        "src/Messages/Lost.cs": cs("Lost(int Code)"),
      },
      {
        "src/Messages/OrderPlaced.cs": null,
        "src/Messages/Paid.cs": null,
        "src/Messages/Lost.cs": null,
        "src/Contracts/OrderPlaced.cs": PLACED,
        "src/Contracts/OrderPaid.cs": cs("OrderPaid(Guid Id, decimal Total)"),
      },
    );
    expect(findings).toEqual([
      "needs-action message-removed Acme.Lost",
      "breaking message-renamed Acme.Paid -> Acme.OrderPaid",
    ]);
  });

  it("takes no other file of a folder that the revision still has", async () => {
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

  it("says how to compare the files when no name pairs", async () => {
    const { findings, notes } = await check(
      "message-contracts",
      contracts(NEW),
      { "src/Messages/Events.cs": PLACED },
      { "src/Messages/Events.cs": null, "src/Contracts/OrderPlaced.cs": PLACED_CUT },
    );
    expect(findings).toEqual(["safe message-added Acme.OrderPlaced"]);
    expect(notes).toContain(
      'source "s": the base holds no file of it, so everything in it counts as new; the revision no longer has src/Messages/Events.cs: if its files moved, list the old globs beside the new ones, so that both refs are read',
    );
  });

  it("says so for the files without a pair beside others that have one", async () => {
    const { notes } = await check(
      "message-contracts",
      contracts(NEW),
      { "src/Messages/OrderPlaced.cs": PLACED },
      {
        "src/Messages/OrderPlaced.cs": null,
        "src/Contracts/OrderPlaced.cs": PLACED,
        "src/Contracts/Paid.cs": cs("Paid(Guid Id)"),
      },
    );
    expect(notes).toContain(
      'source "s": src/Contracts/Paid.cs is compared with no file of the base; if it moved too, list the old globs beside the new ones, so that both refs are read',
    );
  });

  it("adds no note for a first release", async () => {
    const { notes } = await check("message-contracts", contracts(NEW), {}, { "src/Contracts/P.cs": PLACED });
    expect(notes.filter((note) => note.includes("counts as new"))).toEqual([]);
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
