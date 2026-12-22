import { expect, it } from "vitest";
import type { RefTree } from "../../../src/git/ref-tree.js";
import { findBrokerUsage } from "../../../src/layers/message-contracts/broker-usage.js";
import { ok } from "../../../src/result.js";

it("finds the publisher and the consumer of a message with letters beyond ASCII", async () => {
  const files: Record<string, string> = {
    "Api/Api.csproj": "",
    "Api/Menu.cs": "bus.Publish(new Messages.CaféOpened(id));",
    "Worker/Worker.csproj": "",
    "Worker/Menu.cs": "class Menu : IConsumer<CaféOpened> { }",
  };
  const tree = {
    listFiles: async () => ok(Object.keys(files)),
    readFile: async (path: string) => ok(files[path] ?? null),
  } as Partial<RefTree> as RefTree;
  const usage = await findBrokerUsage(tree, new Set(["CaféOpened"]));
  const found = usage.ok ? usage.value.get("CaféOpened") : undefined;
  expect([...(found?.publishers.keys() ?? [])]).toEqual(["Api"]);
  expect([...(found?.consumers.keys() ?? [])]).toEqual(["Worker"]);
});
