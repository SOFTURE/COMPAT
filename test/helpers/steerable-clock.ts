import { readFile } from "node:fs/promises";
import { vi } from "vitest";

/**
 * Fakes `Date` only, and lets it keep pace with real time. A test that needs a deadline to pass gives it a
 * generous timeout, waits until it has seen what must happen first and then moves the clock with `passTime`,
 * so the outcome never depends on how fast the machine is.
 */
export function useSteerableClock(): void {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
}

export function restoreClock(): void {
  vi.useRealTimers();
}

/** Moves the clock forward. */
export function passTime(ms: number): void {
  vi.setSystemTime(Date.now() + ms);
}

/** Resolves once `file` holds `line`; the test's own timeout is the only limit. */
export async function waitForLine(file: string, line: string): Promise<void> {
  for (;;) {
    const text = await readFile(file, "utf8").catch(() => "");
    if (text.split("\n").includes(line)) return;
    await new Promise((done) => setTimeout(done, 20));
  }
}
