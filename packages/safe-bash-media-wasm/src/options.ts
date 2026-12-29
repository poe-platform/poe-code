/** Supplies trusted Wasm bytes, including read-only host mappings, without copying. */
export type MediaWasmByteLoader = (url: URL, signal?: AbortSignal) => Uint8Array<ArrayBuffer> | Promise<Uint8Array<ArrayBuffer>>;

export interface MediaWasmLimits {
  /** Infinity selects the compiled engine capacity supplied to mediaWasmLimits. */
  readonly memoryBytes: number;
  readonly maxInputBytes: number;
  readonly maxOutputBytes: number;
  readonly maxFileBytes: number;
  readonly maxOpenFiles: number;
  /** Omitted means no directory entry quota. */
  readonly maxDirectoryEntries?: number;
  readonly maxOperations: number;
  readonly timeoutMs: number;
}

export function mediaWasmLimits(values: Partial<MediaWasmLimits> = {}, memoryCapacityBytes = 256 * 1024 * 1024): MediaWasmLimits {
  if (!Number.isSafeInteger(memoryCapacityBytes) || memoryCapacityBytes < 32 * 1024 * 1024
    || memoryCapacityBytes > 512 * 1024 * 1024 || memoryCapacityBytes % 65536) {
    throw new RangeError('Media memory capacity must be a multiple of 65536 between 32 and 512 MiB');
  }
  const limits = { memoryBytes: memoryCapacityBytes, maxInputBytes: Infinity,
    maxOutputBytes: Infinity, maxFileBytes: Infinity,
    maxOpenFiles: Infinity, maxDirectoryEntries: Infinity, maxOperations: Infinity, timeoutMs: Infinity };
  for (const name of Object.keys(values)) {
    if (!Object.hasOwn(limits, name)) throw new RangeError(`Unknown media limit: ${name}`);
  }
  Object.assign(limits, values);
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) throw new RangeError(`Invalid media limit: ${name}`);
  }
  if (limits.memoryBytes !== Infinity && (limits.memoryBytes < 32 * 1024 * 1024 || limits.memoryBytes > 512 * 1024 * 1024 || limits.memoryBytes % 65536)) {
    throw new RangeError('Media memoryBytes must be a multiple of 65536 between 32 and 512 MiB');
  }
  limits.memoryBytes = Math.min(limits.memoryBytes, memoryCapacityBytes);
  return limits;
}

