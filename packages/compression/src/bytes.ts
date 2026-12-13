import {RustDeflater, RustInflater} from "safe-bash-byte-codec-engine";
import {Z_OK, Z_STREAM_END, Z_BUF_ERROR} from "./runtime.js";

export interface ByteCodecOptions {
  readonly direction: "encode" | "decode";
  readonly format: "raw" | "zlib" | "gzip" | "zlib-or-gzip";
  readonly chunkSize?: number;
  readonly level?: number;
  /** Charges decoder storage and live output buffers. Encoder backend storage
   * and caller-owned inputs/results are excluded. */
  readonly memoryBudget?: {reserve(bytes: number): () => void};
}

export class ByteCodecError extends Error {
  constructor(readonly code: "invalid" | "truncated", message: string) {
    super(message);
    this.name = "ByteCodecError";
  }
}

export interface ByteCodec {
  readonly complete: boolean;
  /** Bytes consumed from the most recent push; trailing bytes remain with the caller. */
  readonly consumed: number;
  /** Drain or return this iterator before another push. Each yielded chunk is owned. */
  push(input: Uint8Array, final?: boolean): Generator<Uint8Array>;
  close(): void;
}

/** Synchronous bounded steps for callers that already own byte buffers. Gzip accepts concatenated members and terminal zero padding. */
export function createByteCodec(options: ByteCodecOptions): ByteCodec {
  const requested = options.chunkSize ?? 64 * 1024;
  if (!Number.isSafeInteger(requested) || requested <= 0) throw new RangeError("invalid codec chunk size");
  const chunkSize = Math.min(requested, 64 * 1024);
  if (options.direction !== "encode" && options.direction !== "decode") throw new RangeError("invalid codec direction");
  const encode = options.direction === "encode";
  if (encode && options.format === "zlib-or-gzip") throw new RangeError("zlib-or-gzip is decode-only");
  const bits = ({ raw: -15, zlib: 15, gzip: 31, "zlib-or-gzip": 47 } as const)[options.format];
  if (typeof bits !== "number") throw new RangeError("invalid codec format");
  const level = options.level ?? 6;
  if (encode && (!Number.isInteger(level) || level < -1 || level > 9)) throw new ByteCodecError("invalid", "stream error");
  const inflater = encode ? undefined : new RustInflater(bits, options.memoryBudget);
  const backend = encode ? new RustDeflater(bits, level) : inflater!;
  let closed = false;
  let complete = false;
  let active = false;
  let consumed = 0;
  let memberEnded = false;
  let padding = false;
  function close(): void {
    if (closed) return;
    closed = true;
    backend.close();
  }
  return {
    get complete() { return complete; },
    get consumed() { return consumed; },
    close,
    *push(input, final = false) {
      if (closed) throw new Error("codec is closed");
      if (active) throw new Error("codec push is already active");
      if (complete) throw new Error("codec is complete");
      active = true;
      let drained = false;
      consumed = 0;
      try {
        do {
          if (memberEnded) {
            if (consumed === input.length) { complete = final; drained = true; return; }
            if (padding || input[consumed] === 0) {
              padding = true;
              consumed = input.length;
              complete = final;
              drained = true;
              return;
            }
            inflater!.reset();
            memberEnded = false;
          }
          const end = Math.min(input.length, consumed + 64 * 1024);
          const release = options.memoryBudget?.reserve(chunkSize);
          try {
            const output = new Uint8Array(chunkSize);
            const before = consumed;
            const step = backend.push(input.subarray(consumed, end), output, final && end === input.length);
            consumed += step.read;
            const produced = step.written;
            const result = step.status;
            if (result !== Z_OK && result !== Z_STREAM_END && result !== Z_BUF_ERROR) {
              throw new ByteCodecError("invalid", step.message || "invalid compressed data");
            }
            if (produced) {
              yield output.subarray(0, produced);
              if (closed) throw new Error("codec is closed");
            }
            if (result === Z_STREAM_END) {
              // Only gzip admits subsequent wrapped members. Explicit gzip remains
              // strict; the compatibility selection also admits a following zlib member.
              const gzipMember = inflater?.gzip;
              if (!encode && (options.format === "gzip" || options.format === "zlib-or-gzip" && gzipMember)) {
                memberEnded = true;
                continue;
              }
              complete = true; drained = true; return;
            }
            if (consumed === before && !produced) {
              if (final) throw new ByteCodecError("truncated", "unexpected end of file");
              if (consumed < input.length) throw new ByteCodecError("invalid", step.message || "invalid compressed data");
              break;
            }
            if (!final && consumed === input.length && produced < output.length) break;
          } finally { release?.(); }
        } while (true);
        drained = true;
      } finally {
        active = false;
        if (!drained) close();
      }
    }
  };
}

/** In-memory convenience only. File workflows should use createCompressionCodec. */
export function transformBytes(input: Uint8Array, options: ByteCodecOptions): Uint8Array {
  const codec = createByteCodec(options);
  const chunks: Uint8Array[] = [];
  const releases: Array<() => void> = [];
  let length = 0;
  try {
    for (const chunk of codec.push(input, true)) {
      const release = options.memoryBudget?.reserve(chunk.buffer.byteLength);
      if (release) releases.push(release);
      chunks.push(chunk);
      length += chunk.length;
    }
    codec.close();
    const release = options.memoryBudget?.reserve(length);
    if (release) releases.push(release);
    const output = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
    return output;
  } finally {
    codec.close();
    for (const release of releases) release();
  }
}
