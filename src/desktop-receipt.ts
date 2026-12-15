// Keep only the completed response in memory for less than one 180s lease.
// Transport loss can hide a successful commit. Reuse /complete's original
// installation and lease, never run a second model turn or desktop operation.
export async function deliverDesktopReceipt(
  send: (signal: AbortSignal) => Promise<unknown>,
  stillSignedIn: () => boolean,
  sleep: (delay: number) => Promise<void> = (ms) =>
    new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => number = Date.now,
) {
  const until = now() + 120000;
  for (
    let attempt = 0;
    attempt < 18 && stillSignedIn() && now() < until;
    attempt++
  ) {
    const signal = AbortSignal.timeout(8000);
    try {
      await send(signal);
      return true;
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      const transient =
        signal.aborted ||
        status === 0 ||
        status === 408 ||
        status === 429 ||
        (typeof status === "number" &&
          (status >= 500 || (status >= 200 && status < 300)));
      if (!transient || !stillSignedIn() || now() >= until || attempt === 17)
        throw error;
      await sleep(
        Math.min(
          until - now(),
          status === 429 ? 10000 : 500 * 2 ** Math.min(attempt, 4),
        ),
      );
    }
  }
  return false;
}
