import { FsError, readBytes, type ByteSource, type CommandContext } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";

export interface ByteInputLimits {
  /** Optional maximum cumulative source bytes per invocation. Zero permits empty input. */
  readonly maxInputBytes: number;
}

/** Encoding/checksum input admission only; does not configure compression or shell limits. */
export interface ByteInputOptions {
  readonly limits?: Partial<ByteInputLimits>;
}

export function resolveInputLimit(options: ByteInputOptions): number {
  const maxInputBytes = options.limits?.maxInputBytes;
  if (maxInputBytes === undefined) return Infinity;
  validateInputLimit(maxInputBytes);
  return maxInputBytes;
}

function validateInputLimit(maxInputBytes: number): void {
  if (maxInputBytes !== Infinity && (!Number.isSafeInteger(maxInputBytes) || maxInputBytes < 0)) {
    throw new RangeError("maxInputBytes must be a nonnegative safe integer or Infinity");
  }
}

export class ByteInputBudget {
  #bytes = 0;
  #failure: { error: unknown } | undefined;

  constructor(readonly maxInputBytes: number, readonly inputBudget?: CommandContext["inputBudget"]) {
    validateInputLimit(maxInputBytes);
  }

  assertOpen(signal: AbortSignal): void {
    signal.throwIfAborted();
    if (this.#failure) throw this.#failure.error;
  }

  async *read(source: ByteSource, signal: AbortSignal): ByteSource {
    this.assertOpen(signal);
    let chunks = 0;
    for await (const chunk of readBytes(source, signal)) {
      this.assertOpen(signal);
      try {
        if (chunk.byteLength > this.maxInputBytes - this.#bytes) {
          throw new FsError("EFBIG", { message: "byte command input limit exceeded" });
        }
        this.#bytes += chunk.byteLength;
        this.inputBudget?.check(this.#bytes);
      } catch (error) {
        this.#failure = { error };
        throw error;
      }
      if (++chunks % 64 === 0) await yieldTurn(signal);
      this.assertOpen(signal);
      yield chunk;
      this.assertOpen(signal);
    }
    this.assertOpen(signal);
  }
}
