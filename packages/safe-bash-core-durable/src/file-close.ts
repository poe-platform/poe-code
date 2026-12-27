import type { FileBinding } from './machine.js';

export type FileCloseRecovery = (context: FileBinding, request: Readonly<{ id: string }>) => void | Promise<void>;

/** File cleanup completes independently of accepting its durable receipt. */
export class FileClose {
  readonly finished: Promise<void>;
  done = false;
  failure: { reason: unknown } | undefined;

  constructor(readonly id: string, execute: () => void | Promise<void>, wake: () => void) {
    this.finished = (async () => {
      try {
        const result = await execute();
        if (result !== undefined) throw new TypeError('Invalid file close result');
        this.done = true;
      } catch (reason) { this.failure = { reason }; }
      finally { wake(); }
    })();
  }
}
