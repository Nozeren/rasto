/**
 * What to undo when a job is stopped halfway (the app cancels it or quits): close the headless Chrome, stop ffmpeg,
 * remove the half-written files. Each stage registers its cleanups while it runs; worker.ts runs them on SIGTERM.
 */
type Cleanup = () => unknown;

const cleanups = new Set<Cleanup>();

/** Registers a cleanup; call the returned function once the stage no longer needs it. */
export function onAbort(cleanup: Cleanup): () => void {
  cleanups.add(cleanup);
  return () => cleanups.delete(cleanup);
}

/** Runs every registered cleanup (newest first), each at most `timeoutMs`. */
export async function abortAll(timeoutMs = 4000): Promise<void> {
  const list = [...cleanups].reverse();
  cleanups.clear();
  for (const cleanup of list) {
    await Promise.race([Promise.resolve().then(cleanup).catch(() => undefined), new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
  }
}
