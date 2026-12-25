import { inheritYieldCheckpoint, yieldTurn } from "safe-bash-contracts/yield";
import { FsError, readBytes, type ByteSource, type CommandContext } from "safe-bash-contracts";
import type { CompressionOptions } from "./options.js";
import { zstdDecode } from "./zstd-decode.js";
import { gunzipMembers } from "./gunzip.js";
import { codec, CodecReader } from "./codec.js";
import { boundedCodec, type BoundedCodecOptions } from "./bounded-codec.js";

export const chunkBytes = 64 * 1024;
export const stagingLimit = Infinity;

async function* passthroughStream(reader: InstanceType<typeof CodecReader>, options: BoundedCodecOptions, signal: AbortSignal): ByteSource {
  if (options.format === "zstd") {
    yield* zstdDecode(reader, options, signal, true);
    return;
  }
  const releaseHeader = options.memoryBudget?.reserve(options.format === "xz" ? 13 : 4);
  let releaseRestored: (() => void) | undefined;
  try {
    const header = new Uint8Array(options.format === "xz" ? 13 : 4);
    let length = 0;
    while (length < header.length) {
      const bytes = await reader.chunk();
      if (!bytes) break;
      const count = Math.min(bytes.length, header.length - length);
      header.set(bytes.subarray(0, count), length);
      length += count;
      reader.restore(bytes.subarray(count));
    }
    // Probe once: force may copy unknown input, never recover from a codec failure.
    const view = new DataView(header.buffer);
    let recognized: boolean;
    if (options.format === "bzip2") {
      const magic = [0x42, 0x5a, 0x68];
      recognized = magic.every((byte, index) => index >= length || header[index] === byte) &&
        (length < 4 || (header[3]! >= 0x31 && header[3]! <= 0x39));
    } else {
      recognized = options.xzFormat !== "lzma" && options.xzFormat !== "lzip" && length >= 6 && [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0].every((byte, index) => header[index] === byte);
      if (!recognized && options.xzFormat !== "xz" && options.xzFormat !== "lzma" && length >= 4) {
        recognized = [0x4c, 0x5a, 0x49, 0x50].every((byte, index) => header[index] === byte);
      }
      if (!recognized && length === 13 && options.xzFormat !== "xz" && options.xzFormat !== "lzip") {
        // XZ auto-detection also recognizes legacy LZMA headers. Unsupported or
        // damaged recognized streams must still fail rather than become plaintext.
        const properties = header[0]!;
        const dictionary = view.getUint32(1, true);
        const dictionaryBase = dictionary % 3 === 0 ? dictionary / 3 : dictionary;
        const size = view.getBigUint64(5, true);
        recognized = properties < 225 && properties % 9 + Math.floor(properties / 9) % 5 <= 4 &&
          (dictionary === 0xffffffff || (dictionary > 0 && (dictionaryBase & (dictionaryBase - 1)) === 0)) &&
          (size <= 0x4000000000n || size === 0xffffffffffffffffn);
      }
    }

    if (!recognized && (length || options.format === "xz")) {
      yield header.subarray(0, length);
      for (;;) {
        const bytes = await reader.chunk();
        if (!bytes) return;
        yield bytes;
      }
    }
    const remainder = await reader.chunk();
    releaseRestored = options.memoryBudget?.reserve(length + (remainder?.length ?? 0));
    const restored = new Uint8Array(length + (remainder?.length ?? 0));
    restored.set(header.subarray(0, length));
    if (remainder) restored.set(remainder, length);
    reader.restore(restored);
    yield* boundedCodec(reader, options, signal);
  } finally { releaseRestored?.(); releaseHeader?.(); }
}

export interface CompressionCommandOptions {
  /** Optional cumulative decoded bytes per invocation, including discarded and passthrough bytes. */
  readonly maxDecodedBytes?: number;
}

export class DecodedBudget {
  #size = 0;
  exceeded = false;

  constructor(readonly limit = Infinity) {}

  get size(): number { return this.#size; }

  admit(bytes: number): void {
    if (bytes > this.limit - this.#size) {
      this.exceeded = true;
      throw new FsError("EFBIG", { message: "decompression decoded byte limit exceeded" });
    }
    this.#size += bytes;
  }
}

async function* split(source: ByteSource, signal: AbortSignal, fail: (error: unknown) => void, prefetch = true, statistics?: CompressionOptions["statistics"], memoryBudget?: CommandContext["memoryBudget"]): ByteSource {
  signal.throwIfAborted();
  const sourceIterator = source[Symbol.asyncIterator]();
  const iterator = readBytes({
    [Symbol.asyncIterator]() {
      return {
        next() {
          try {
            return Promise.resolve(sourceIterator.next()).catch(error => { fail(error); throw error; });
          } catch (error) { fail(error); throw error; }
        },
        ...(sourceIterator.return ? { return: sourceIterator.return.bind(sourceIterator) } : {}),
      };
    },
  }, signal);
  let pending = iterator.next();
  void pending.catch(() => {});
  let emptyChunks = 0;
  try {
    for (;;) {
      const next = await pending;
      if (next.done) return;
      const chunk = next.value;
      if (statistics) statistics.inputBytes += chunk.byteLength;
      if (!chunk.byteLength) {
        if (++emptyChunks >= 64) { await yieldTurn(signal); emptyChunks = 0; }
        pending = iterator.next();
        void pending.catch(() => {});
        continue;
      }
      emptyChunks = 0;
      for (let offset = 0; offset < chunk.byteLength; offset += chunkBytes) {
        signal.throwIfAborted();
        const release = memoryBudget?.reserve(Math.min(chunkBytes, chunk.byteLength - offset));
        try {
          const bytes = new Uint8Array(chunk.subarray(offset, offset + chunkBytes));
          if (prefetch && offset + chunkBytes >= chunk.byteLength) {
            pending = iterator.next();
            void pending.catch(() => {});
          }
          yield bytes;
        } finally { release?.(); }
        if (!prefetch && offset + chunkBytes >= chunk.byteLength) {
          pending = iterator.next();
          void pending.catch(() => {});
        }
      }
    }
  } finally { await iterator.return(undefined); }
}

export async function transform(
  source: ByteSource | ((signal: AbortSignal) => ByteSource),
  consume: (output: ByteSource, signal: AbortSignal) => Promise<void>,
  options: CompressionOptions,
  parentSignal: AbortSignal,
  maxOutput = Infinity,
  decodedBudget = new DecodedBudget(stagingLimit),
  memoryBudget?: CommandContext["memoryBudget"],
): Promise<boolean> {
  const controller = new AbortController();
  const signal = AbortSignal.any([parentSignal, controller.signal]);
  inheritYieldCheckpoint(parentSignal, signal);
  let failure: unknown;
  let hasFailure = false;
  const fail = (error: unknown): void => {
    if (!controller.signal.aborted) { hasFailure = true; failure = error; controller.abort(error); }
  };
  // A single member can finish before EOF; do not leave a speculative read
  // pending when closing its input normally.
  const singleStream = options.decompress && options.singleStream === true;
  let prepared: ByteSource = split(typeof source === "function" ? source(signal) : source, signal, fail, options.asyncIO !== false && !singleStream, options.statistics, memoryBudget);
  let warned = false;
  if (options.format === "gzip" && options.decompress) prepared = gunzipMembers(prepared, signal, options.force, () => { warned = true; }, options.statistics, memoryBudget);
  const reader = options.format === "gzip" && options.decompress ? undefined : new CodecReader(prepared, signal);
  const nativeTransform = options.decompress && options.xzFormat !== "raw" && !options.test && (options.passthrough || (options.force && (options.stdout || options.format === "bzip2") && options.passthrough !== false))
    ? passthroughStream : options.format === "zstd" && options.decompress ? zstdDecode : boundedCodec;
  const transformed = options.format !== "gzip"
    ? nativeTransform(reader!, { memoryBudget, format: options.format, decompress: options.decompress, level: options.level, extreme: options.extreme ?? false, xzFormat: options.xzFormat, xzFilters: options.xzFilters, xzFilterSpec: options.xzFilterSpec, xzFilterChains: options.xzFilterChains, xzBlockSize: options.xzBlockSize, xzBlockList: options.xzBlockList, xzFlushTimeout: options.xzFlushTimeout, xzCheck: options.xzCheck, xzIgnoreCheck: options.xzIgnoreCheck, xzDecompressMemory: options.xzDecompressMemory, xzCompressMemory: options.xzCompressMemory, xzNoAdjust: options.xzNoAdjust, onXzAdjust: options.onXzAdjust, small: options.small, bzip2Verbose: options.bzip2Verbose, onBzip2Diagnostic: options.onBzip2Diagnostic, zstd: options.zstd, singleMember: options.singleStream === true, onTrailingGarbage: () => { warned = true; }, onFailure: fail }, signal)
    : reader ? codec(reader, { mode: "gzip", level: options.level, onFailure: fail }, signal) : prepared;
  let gzipOffset = 0;
  let consumed = false;
  const output = (async function* (): AsyncGenerator<Uint8Array> {
    let size = 0;
    let releaseName: (() => void) | undefined;
    try {
      const name = options.format === "gzip" && !options.decompress ? options.gzipHeader?.name : undefined;
      let gzipName: Uint8Array | undefined;
      if (name) {
        let length = 1;
        for (const character of name) {
          const code = character.codePointAt(0)!;
          length += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
        }
        releaseName = memoryBudget?.reserve(length);
        gzipName = new Uint8Array(length);
        new TextEncoder().encodeInto(name, gzipName);
      }
      if (options.format === "gzip" && !options.decompress && options.statistics) options.statistics.gzipOverhead = 18 + (gzipName?.length ?? 0);

      for await (const chunk of readBytes(transformed, signal)) {
        if (options.decompress) decodedBudget.admit(chunk.byteLength);
        let releaseOutput: (() => void) | undefined;
        try {
          let bytes = chunk;
          if (options.format === "gzip" && !options.decompress && gzipOffset < 10) {
            const end = Math.min(chunk.length, 10 - gzipOffset);
            const insertName = gzipOffset + end === 10 ? gzipName : undefined;
            releaseOutput = memoryBudget?.reserve(chunk.length + (insertName?.length ?? 0));
            bytes = new Uint8Array(chunk.length + (insertName?.length ?? 0));
            bytes.set(chunk.subarray(0, end));
            for (let offset = 0; offset < end; offset++) {
              const index = gzipOffset + offset;
              if (index === 3) bytes[offset] = gzipName ? 8 : 0;
              if (index >= 4 && index <= 7) bytes[offset] = (options.gzipHeader?.mtime ?? 0) >>> ((index - 4) * 8) & 255;
              if (index === 9) bytes[offset] = 255;
            }
            if (insertName) bytes.set(insertName, end);
            bytes.set(chunk.subarray(end), end + (insertName?.length ?? 0));
            gzipOffset += end;
          }
          if (bytes.length > maxOutput - size) throw new FsError("EFBIG", { message: `staged output exceeds ${maxOutput} bytes` });
          size += bytes.length;
          if (options.statistics) options.statistics.outputBytes += bytes.length;
          yield bytes;
        } finally { releaseOutput?.(); }
      }
      consumed = true;
    } catch (error) { fail(error); throw error; }
    finally { releaseName?.(); }
  })();
  let consuming: Promise<void> | undefined;
  try {
    consuming = consume(output, signal);
    await consuming;
    if (!consumed) throw new FsError("EIO", { message: "output consumer did not consume the complete stream" });
  } catch (error) {
    fail(error);
    parentSignal.throwIfAborted();
    throw hasFailure ? failure : error;
  } finally {
    // Successful single-stream completion must not cancel the unfinished source.
    // Failures already abort through fail().
    if (!singleStream) controller.abort();
    await output.return(undefined);
    await reader?.close();
    await consuming?.catch(() => {});
  }
  return warned;
}
