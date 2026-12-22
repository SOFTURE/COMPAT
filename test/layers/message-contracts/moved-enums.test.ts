import { describe, expect, it } from "vitest";
import { buildContractIndex } from "../../../src/layers/message-contracts/build-contract-index.js";
import { compareContracts } from "../../../src/layers/message-contracts/compare-contracts.js";
import { parseContracts } from "../../../src/layers/message-contracts/parse-contracts.js";

type Storage = "string" | "int";

function index(text: string[], storage: Storage) {
  const parsed = text.map((file, at) => ({ path: `${at}.cs`, ...parseContracts(file) }));
  return buildContractIndex(
    parsed.flatMap(({ path, types }) => types.map((type) => ({ source: "internal", path, type }))),
    parsed.flatMap(({ path, enums }) =>
      enums.map((contract) => ({ source: "internal", path, storage, contract })),
    ),
  );
}

/** Class, id and subject of every change that fails the default gate or may. */
const compare = (base: string[], revision: string[], storage: Storage = "string") =>
  compareContracts(index(base, storage), index(revision, storage))
    .filter((change) => change.class !== "safe")
    .map((change) => `${change.class} ${change.id} ${change.subject}`);

const placed = (type: string, namespace = "Acme.Enums") =>
  `using ${namespace};\nnamespace Acme.Orders;\npublic record Placed(${type} State);`;
const status = (members: string, namespace = "Acme.Enums") =>
  `namespace ${namespace};\npublic enum Status { ${members} }`;

describe("enums behind a property whose type reads the same", () => {
  const removed = "needs-action enum-removed Acme.Enums.Status";

  it.each<[string, string, Storage, string[]]>([
    ["nothing else", "New, Paid", "string", []],
    ["a removed member", "New", "string", ["breaking enum-member-removed Acme.Shared.Status.Paid"]],
    [
      "a renamed member",
      "New, Settled",
      "string",
      ["breaking enum-member-renamed Acme.Shared.Status.Paid -> Acme.Shared.Status.Settled"],
    ],
    [
      "an added member",
      "New, Paid, Sent",
      "string",
      ["rollback-risk enum-member-added Acme.Shared.Status.Sent"],
    ],
    [
      "other numbers",
      "Paid, New",
      "int",
      [
        "breaking enum-member-renumbered Acme.Shared.Status.Paid",
        "breaking enum-member-renumbered Acme.Shared.Status.New",
      ],
    ],
  ])("compares an enum that moved to another namespace with %s", (_, members, storage, expected) => {
    for (const type of ["Status", "Status?", "List<Status>"]) {
      const found = compare(
        [status("New, Paid"), placed(type)],
        [status(members, "Acme.Shared"), placed(type, "Acme.Shared")],
        storage,
      );
      expect(found).toEqual([removed, ...expected]);
    }
  });

  it("compares an enum that left the type around it", () => {
    const body = "namespace N; public class Placed { public Kind Kind { get; set; }";
    expect(compare([`${body} public enum Kind { A, B } }`], [`${body} }\npublic enum Kind { A }`])).toEqual([
      "needs-action enum-removed N.Placed+Kind",
      "breaking enum-member-removed N.Kind.B",
    ]);
  });

  it("does not compare two enums of one name that no message connects", () => {
    const base = [status("New, Paid"), "namespace N; public record Keep(int X);", placed("Status")];
    const revision = [
      "namespace N; public record Keep(int X);",
      status("Open, Closed", "Acme.Tickets"),
      "using Acme.Tickets;\nnamespace Acme.Support;\npublic record Opened(Status State, string Title);",
    ];
    expect(compare(base, revision)).toEqual(["needs-action message-removed Acme.Orders.Placed", removed]);
  });

  it.each(["Status", "Status?", "Dictionary<string, Status>"])(
    "reports an enum that became an object of the same name, and back: %s",
    (type) => {
      const smart = "namespace Acme.Enums;\npublic record Status(string Value);";
      const changed = "breaking message-property-type-changed Acme.Orders.Placed.State";
      expect(compare([status("New"), placed(type)], [smart, placed(type)])).toEqual([changed, removed]);
      expect(compare([smart, placed(type)], [status("New"), placed(type)])).toEqual([
        "needs-action message-removed Acme.Enums.Status",
        changed,
      ]);
    },
  );

  it("does not report a class that became a record or moved with its message", () => {
    const address = (kind: string, namespace: string) =>
      `namespace ${namespace};\npublic ${kind} Status { public string Value { get; init; } = ""; }`;
    expect(
      compare(
        [address("class", "Acme.Enums"), placed("Status")],
        [address("record", "Acme.Enums"), placed("Status")],
      ),
    ).toEqual([]);
  });
});
