import type { DirectoryBinding } from './directory-read.js';

export type DirectoryCloseRecovery = (context: DirectoryBinding, request: Readonly<{ id: string }>) => void | Promise<void>;

/** Release can finish while paused; only the scheduler retires its authority. */
export class DirectoryClose {
  readonly finished: Promise<void>;
  done = false;
  failure: { reason: unknown } | undefined;

  constructor(readonly id: string, execute: () => void | Promise<void>, wake: () => void) {
    this.finished = (async () => {
      try {
        const result = await execute();
        if (result !== undefined) throw new TypeError('Invalid directory close result');
        this.done = true;
      } catch (reason) { this.failure = { reason }; }
      finally { wake(); }
    })();
  }
}
