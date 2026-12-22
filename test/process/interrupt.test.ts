import { describe, expect, it } from "vitest";
import { onInterrupt, runInterruptCleanups } from "../../src/process/interrupt.js";

describe("runInterruptCleanups", () => {
  it("runs every registered cleanup and no removed one", async () => {
    const ran: string[] = [];
    const forgetFirst = onInterrupt(async () => ran.push("first"));
    const forgetSecond = onInterrupt(async () => ran.push("second"));
    const forgetRemoved = onInterrupt(async () => ran.push("removed"));
    forgetRemoved();
    try {
      expect(await runInterruptCleanups(60_000)).toBe(true);
      expect(ran).toEqual(["first", "second"]);
    } finally {
      forgetFirst();
      forgetSecond();
    }
  });

  it("ignores a cleanup that fails", async () => {
    const ran: string[] = [];
    const forgetFailing = onInterrupt(() => {
      throw new Error("cannot stop");
    });
    const forgetRejecting = onInterrupt(() => Promise.reject(new Error("cannot stop either")));
    const forgetWorking = onInterrupt(async () => ran.push("stopped"));
    try {
      expect(await runInterruptCleanups(60_000)).toBe(true);
      expect(ran).toEqual(["stopped"]);
    } finally {
      forgetFailing();
      forgetRejecting();
      forgetWorking();
    }
  });

  it("gives up on a cleanup that never finishes", async () => {
    const forget = onInterrupt(() => new Promise(() => {}));
    try {
      expect(await runInterruptCleanups(1)).toBe(false);
    } finally {
      forget();
    }
  });
});
