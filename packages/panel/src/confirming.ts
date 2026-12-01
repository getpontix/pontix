/**
 * The confirmations running in the background, one per module and account.
 *
 * A capture can take a minute against a slow service, and nobody should wait on
 * it with a spinner: the request that started it answers at once, and the panel
 * shows the outcome when it lands. Held here so the same run is shared by every
 * request, and so a double-click or a second tab never starts a second capture
 * against somebody's account.
 */
export class BackgroundConfirmations {
  readonly #runs = new Map<string, Promise<void>>();

  /**
   * Starts `task` unless this key already has one running. Never rejects: a
   * failed run is reported to `onError` and then forgotten, because nothing is
   * waiting on it to say what went wrong.
   */
  start(key: string, task: () => Promise<unknown>, onError: (error: unknown) => void): void {
    if (this.#runs.has(key)) return;
    const run = (async () => {
      try {
        await task();
      } catch (error: unknown) {
        onError(error);
      }
    })().finally(() => {
      this.#runs.delete(key);
    });
    this.#runs.set(key, run);
  }

  /** Whether any account of this module has a run in flight. */
  isRunning(id: string): boolean {
    for (const key of this.#runs.keys()) if (key.startsWith(`${id}@`)) return true;
    return false;
  }

  /** Resolves once everything running now has finished; for tests and for shutdown. */
  async idle(): Promise<void> {
    await Promise.all([...this.#runs.values()]);
  }
}
