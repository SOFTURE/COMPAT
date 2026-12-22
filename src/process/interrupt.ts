/** What must still happen when the CLI is interrupted, for example stopping a stack that a layer started. */
type Cleanup = () => Promise<unknown>;

const cleanups = new Set<Cleanup>();

/** Registers `cleanup` for an interrupt (SIGINT, SIGTERM); the returned function removes it again. */
export function onInterrupt(cleanup: Cleanup): () => void {
  cleanups.add(cleanup);
  return () => {
    cleanups.delete(cleanup);
  };
}

/**
 * Runs every registered cleanup at once and waits for them, at most `timeoutMs`. Best effort: a cleanup that
 * fails is ignored. Returns whether all of them finished in time.
 */
export async function runInterruptCleanups(timeoutMs: number): Promise<boolean> {
  const running = Promise.allSettled([...cleanups].map(async (cleanup) => cleanup()));
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  const isFinished = await Promise.race([running.then(() => true), timedOut]);
  clearTimeout(timer);
  return isFinished;
}
