import { ProgramError } from "safe-bash-io-engine/commands/text-programs/shared";

/** Logical invocation-owned text, independent of per-buffer limits and RSS. */
export class AwkRetention {
  private retained = 0;
  constructor(readonly capacity: number, private readonly signal?: AbortSignal) {
    if ((capacity !== Infinity && !Number.isSafeInteger(capacity)) || capacity < 0) throw new ProgramError("retained text capacity must be a nonnegative safe integer");
  }
  get retainedBytes(): number { return this.retained; }

  admit(previousBytes: number, nextBytes: number): void {
    if (this.signal?.aborted) this.signal.throwIfAborted();
    if (!Number.isSafeInteger(previousBytes) || previousBytes < 0 || previousBytes > this.retained
      || !Number.isSafeInteger(nextBytes) || nextBytes < 0) throw new ProgramError("invalid retained text accounting");
    const nextRetained = this.retained - previousBytes + nextBytes;
    if (nextRetained > this.capacity) throw new ProgramError("awk retained text limit exceeded");
    if (!Number.isSafeInteger(nextRetained)) throw new ProgramError("invalid retained text accounting");
    this.retained = nextRetained;
  }

  replace<T>(previousBytes: number, nextBytes: number, create: () => T): T {
    this.signal?.throwIfAborted();
    if (!Number.isSafeInteger(previousBytes) || previousBytes < 0 || previousBytes > this.retained
      || !Number.isSafeInteger(nextBytes) || nextBytes < 0) throw new ProgramError("invalid retained text accounting");
    const nextRetained = this.retained - previousBytes + nextBytes;
    if (nextRetained > this.capacity) throw new ProgramError("awk retained text limit exceeded");
    if (!Number.isSafeInteger(nextRetained)) throw new ProgramError("invalid retained text accounting");
    const value = create();
    this.retained = nextRetained;
    return value;
  }

  release(bytes: number): void {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.retained) throw new ProgramError("invalid retained text release");
    this.retained -= bytes;
  }
}
