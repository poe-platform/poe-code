import type { CommandContext } from "safe-bash-contracts";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { CodecInput } from "./codec.js";
import { createCodec } from "./codec-loader.js";
import { CompressedDataError, UnrecognizedCompressionFormatError } from "./errors.js";
import type { XzBlock, ZstdOptions } from "./options.js";

export interface CodecStep {
  readonly consumed: number;
  readonly produced: number;
  readonly status: "input" | "output" | "end" | "flushed";
}

export interface BoundedCodec {
  step(input: Uint8Array, output: Uint8Array, finish: boolean, flush?: "block" | "sync"): CodecStep;
  diagnostics?: () => string;
  selectXzFilters?: (chain: number) => void;
  close(): void;
}

export interface BoundedCodecOptions {
  readonly memoryBudget?: CommandContext["memoryBudget"];
  readonly format: "bzip2" | "xz" | "zstd";
  /** Explicit raw LZMA1 configuration for the liblzma asset; no XZ framing. */
  readonly lzma?: Readonly<{ dictionary: number; properties: number; eos: boolean; size: number }>;
  readonly decompress: boolean;
  readonly level: number;
  readonly extreme?: boolean;
  readonly xzDecompressMemory?: number | undefined;
  readonly xzCompressMemory?: number | undefined;
  readonly xzNoAdjust?: boolean | undefined;
  readonly onXzAdjust?: ((dictionary: number) => void | Promise<void>) | undefined;
  readonly xzCheck?: number | undefined;
  readonly xzIgnoreCheck?: boolean | undefined;
  readonly xzFormat?: "auto" | "xz" | "lzma" | "lzip" | "raw" | undefined;
  readonly xzFilters?: readonly string[] | undefined;
  readonly xzFilterSpec?: string | undefined;
  readonly xzFilterChains?: Readonly<Record<number, string>> | undefined;
  readonly xzBlockSize?: number | undefined;
  readonly xzBlockList?: readonly XzBlock[] | undefined;
  readonly xzFlushTimeout?: number | undefined;
  /** bzip2's reduced-memory decoder. */
  readonly small?: boolean | undefined;
  readonly bzip2Verbose?: number | undefined;
  readonly onBzip2Diagnostic?: ((text: string) => void | Promise<void>) | undefined;
  readonly zstd?: ZstdOptions | undefined;
  /** Stop at the first frame and return unread bytes to the input reader. */
  readonly singleMember?: boolean;
  readonly onFailure?: (error: unknown) => void;
  readonly onTrailingGarbage?: () => void;
}

export type CodecFactory = (options: BoundedCodecOptions, signal: AbortSignal) => BoundedCodec | Promise<BoundedCodec>;

/** Drives one bounded codec call at a time; the consumer owns each published slab. */
export async function* boundedCodec(
  input: CodecInput,
  options: BoundedCodecOptions,
  signal: AbortSignal,
  create: CodecFactory = createCodec,
): AsyncGenerator<Uint8Array> {
  signal.throwIfAborted();
  let stream: BoundedCodec | undefined;
  let current: Uint8Array = new Uint8Array();
  let offset = 0;
  let eof = false;
  let needsInput = true;
  let ended = false;
  let completedMember = false;
  let calls = 0;
  let work = 0;
  let failed = false;
  let headerOffset = 0;
  const blockMode = options.format === "xz" && !options.decompress && options.xzFormat !== "raw" && options.xzFormat !== "lzma";
  const flushMode = options.format === "xz" && !options.decompress && options.xzFormat !== "lzma";
  let listIndex = 0;
  const blocks = options.xzBlockList?.map(block => typeof block === "number" ? { size: block, filter: 0 } : block);
  let listRemaining = blocks?.[0]?.size || Infinity;
  let blockRemaining = blockMode ? Math.min(options.xzBlockSize || Infinity, listRemaining) : Infinity;
  let flushing: "block" | "sync" | undefined;
  let unflushed = false;
  let flushDeadline = 0;
  let pending: Promise<Uint8Array | undefined> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Zstd publishes each successful 128 KiB output read or exhausted input read.
  const zstdReads = options.format === "zstd" && options.decompress;
  // bzip2's CLI publishes full 5000-byte reads, or the final successful read.
  const bufferReads = zstdReads || options.format === "bzip2" && options.decompress;
  const outputSize = zstdReads ? 128 * 1024 : bufferReads ? 5000 : 64 * 1024;
  let releaseOutput: (() => void) | undefined;
  let buffered = 0;
  try {
    releaseOutput = options.memoryBudget?.reserve(outputSize);
    let output = new Uint8Array(outputSize);
    stream = await create(options, signal);
    for (;;) {
      signal.throwIfAborted();
      if (!flushing && blockRemaining === 0) flushing = "block";
      if (!flushing && (needsInput || ended) && offset === current.length && !eof) {
        pending ??= input.chunk();
        void pending.catch(() => {});
        let next: Uint8Array | undefined | "timeout";
        if (flushMode && unflushed && options.xzFlushTimeout) {
          do {
            next = await Promise.race([pending, new Promise<"timeout">(resolve => { timer = setTimeout(() => resolve("timeout"), Math.max(0, Math.min(flushDeadline - Date.now(), 0x7fffffff))); })]);
            clearTimeout(timer);
          } while (next === "timeout" && Date.now() < flushDeadline);
        } else next = await pending;
        if (next === "timeout") flushing = "sync";
        else {
          pending = undefined;
          current = next ?? new Uint8Array();
          offset = 0;
          eof = current.length === 0;
          signal.throwIfAborted();
        }
      }
      if (ended) {
        if (options.xzFormat === "lzma" || options.xzFormat === "raw") {
          if (eof) return;
          throw new CompressedDataError("Compressed data is corrupt");
        }
        if (options.format === "xz") {
          let padding = 0;
          while (!eof) {
            while (offset < current.length && current[offset] === 0) {
              offset++;
              padding = (padding + 1) % 4;
              if (++work >= 64 * 1024) { await yieldTurn(signal); work = 0; calls = 0; }
            }
            if (offset < current.length) break;
            current = await input.chunk() ?? new Uint8Array();
            offset = 0;
            eof = current.length === 0;
            signal.throwIfAborted();
          }
          if (padding) throw new PublicDiagnostic("invalid XZ stream padding");
        }
        if (eof) return;
        const previous = stream;
        stream = undefined;
        previous.close();
        stream = await create(options, signal);
        signal.throwIfAborted();
        ended = false;
        headerOffset = 0;
      }
      const bytes = flushing ? new Uint8Array() : current.subarray(offset, Math.min(current.length, offset + 64 * 1024, offset + blockRemaining));
      if (options.format === "bzip2" && options.decompress) {
        const magic = [0x42, 0x5a, 0x68];
        for (let index = 0; index < bytes.length && headerOffset + index < 4; index++) {
          const position = headerOffset + index;
          const byte = bytes[index]!;
          if (position < 3 ? byte !== magic[position] : byte < 0x31 || byte > 0x39) {
            if (completedMember) {
              options.onTrailingGarbage?.();
              return;
            }
            throw new UnrecognizedCompressionFormatError("bad magic number (file not created by bzip2)");
          }
        }
      }
      if (options.format === "xz" && options.decompress && (options.xzFormat === "xz" || options.xzFormat === "lzip")) {
        const magic = options.xzFormat === "lzip" ? [0x4c, 0x5a, 0x49, 0x50] : [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0];
        for (let index = 0; index < bytes.length && headerOffset + index < magic.length; index++) {
          if (bytes[index] !== magic[headerOffset + index]) throw new CompressedDataError("File format not recognized");
        }
      }
      const available = output.subarray(buffered, buffered + 64 * 1024);
      let result: CodecStep;
      try {
        result = stream.step(bytes, available, eof && !flushing, flushing);
      } finally {
        const diagnostics = stream.diagnostics?.();
        if (diagnostics) await options.onBzip2Diagnostic?.(diagnostics);
      }
      signal.throwIfAborted();
      if (!Number.isSafeInteger(result.consumed) || result.consumed < 0 || result.consumed > bytes.length ||
          !Number.isSafeInteger(result.produced) || result.produced < 0 || result.produced > available.length ||
          !["input", "output", "end", "flushed"].includes(result.status)) {
        throw new Error("invalid codec progress");
      }
      headerOffset = Math.min(6, headerOffset + result.consumed);
      offset += result.consumed;
      if (blockMode) { blockRemaining -= result.consumed; listRemaining -= result.consumed; }
      if (result.consumed) {
        if (!unflushed) flushDeadline = Date.now() + (options.xzFlushTimeout ?? 0);
        unflushed = true;
      }
      if (!result.consumed && !result.produced && result.status !== "end" && result.status !== "flushed") {
        if (eof) throw new CompressedDataError("unexpected end of file");
        if (bytes.length || result.status !== "input") throw new Error("codec made no progress");
      }
      buffered += result.produced;
      if (buffered && (!bufferReads || buffered === output.length || result.status === "end" || zstdReads && offset === current.length)) {
        yield output.subarray(0, buffered);
        signal.throwIfAborted();
        releaseOutput?.();
        releaseOutput = undefined;
        releaseOutput = options.memoryBudget?.reserve(outputSize);
        output = new Uint8Array(outputSize);
        buffered = 0;
      }
      signal.throwIfAborted();
      if (result.status === "flushed") {
        if (flushing === "block") {
          if (listRemaining === 0) {
            const previous = blocks?.[listIndex]?.filter;
            listIndex = Math.min(listIndex + 1, (blocks?.length ?? 1) - 1);
            listRemaining = blocks?.[listIndex]?.size || Infinity;
            const chain = blocks?.[listIndex]?.filter;
            if (chain !== undefined && chain !== previous) stream.selectXzFilters!(chain);
          }
          blockRemaining = Math.min(options.xzBlockSize || Infinity, listRemaining);
        }
        flushing = undefined;
        unflushed = false;
      }
      work += result.consumed + result.produced;
      if (++calls >= 64 || work >= 64 * 1024) {
        await yieldTurn(signal);
        calls = 0;
        work = 0;
      }
      if (result.status === "end") {
        if (!options.decompress) return;
        if (options.singleMember) {
          input.restore(current.subarray(offset));
          return;
        }
        ended = true;
        completedMember = true;
      }
      needsInput = result.status !== "output";
    }
  } catch (error) {
    failed = true;
    options.onFailure?.(error);
    throw error;
  } finally {
    clearTimeout(timer);
    releaseOutput?.();
    if (failed) {
      try { stream?.close(); } catch { /* Preserve the original failure. */ }
    } else {
      stream?.close();
    }
  }
}
