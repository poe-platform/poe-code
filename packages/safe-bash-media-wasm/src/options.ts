/** Supplies trusted Wasm bytes, including read-only host mappings, without copying. */
export type MediaWasmByteLoader = (url: URL, signal?: AbortSignal) => Uint8Array<ArrayBuffer> | Promise<Uint8Array<ArrayBuffer>>;

export interface MediaWasmLimits {
  readonly memoryBytes: number;
  readonly maxInputBytes: number;
  readonly maxOutputBytes: number;
  readonly maxFileBytes: number;
  readonly maxOpenFiles: number;
  readonly maxOperations: number;
  readonly timeoutMs: number;
}

export function mediaWasmLimits(values: Partial<MediaWasmLimits> = {}): MediaWasmLimits {
  const limits = { memoryBytes: 256 * 1024 * 1024, maxInputBytes: 512 * 1024 * 1024,
    maxOutputBytes: 512 * 1024 * 1024, maxFileBytes: 512 * 1024 * 1024,
    maxOpenFiles: 64, maxOperations: 1000000, timeoutMs: 300000 };
  for (const name of Object.keys(values)) {
    if (!Object.hasOwn(limits, name)) throw new RangeError(`Unknown media limit: ${name}`);
  }
  Object.assign(limits, values);
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`Invalid media limit: ${name}`);
  }
  if (limits.memoryBytes < 32 * 1024 * 1024 || limits.memoryBytes > 512 * 1024 * 1024 || limits.memoryBytes % 65536) {
    throw new RangeError('Media memoryBytes must be a multiple of 65536 between 32 and 512 MiB');
  }
  return limits;
}

