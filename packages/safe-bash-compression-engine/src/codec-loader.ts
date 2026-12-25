import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { scheduleTurn } from "safe-bash-contracts/yield";
import type { BoundedCodec, BoundedCodecOptions } from "./bounded-codec.js";
import { CodecMemory } from "./native/memory.js";
import type { RawCodecFactory } from "./native/types.js";
import { formats, zstdDictionaryLimit } from "./options.js";
import { CompressedDataError, UnrecognizedCompressionFormatError } from "./errors.js";

function unavailable(): never { throw new Error("codec attempted an unavailable host operation"); }

const cachedFactories: Partial<Record<BoundedCodecOptions["format"], RawCodecFactory>> = {};

export async function loadRawCodecFactory(format: BoundedCodecOptions["format"]): Promise<RawCodecFactory> {
  let factory = cachedFactories[format];
  if (!factory) {
    switch (format) {
      case "bzip2": factory = (await import("./native/bz2.js")).default; break;
      case "xz": factory = (await import("./native/generated/xz.mjs")).default; break;
      case "zstd": factory = (await import("./native/generated/zstd.mjs")).default; break;
    }
    cachedFactories[format] = factory;
  }
  return factory;
}

const wasi = Object.freeze({
  fd_prestat_get: () => 8,
  fd_prestat_dir_name: unavailable,
  fd_write: unavailable,
  fd_read: unavailable,
  fd_close: unavailable,
  fd_seek: unavailable,
  fd_fdstat_get: unavailable,
  fd_fdstat_set_flags: unavailable,
  fd_filestat_get: unavailable,
  environ_get: unavailable,
  environ_sizes_get: unavailable,
  random_get: unavailable,
  clock_time_get: unavailable,
  proc_exit: unavailable,
});

/** Embedded codecs require no runtime fetch or native process. */
export async function createCodec(
  options: BoundedCodecOptions,
  signal: AbortSignal,
  factory?: RawCodecFactory,
): Promise<BoundedCodec> {
  signal.throwIfAborted();
  const minimumLevel = formats[options.format].minimumLevel;
  if (!Number.isInteger(options.level) || options.level < minimumLevel || options.level > (options.format === "zstd" ? 22 : 9)) throw new RangeError("invalid codec level");
  if (options.bzip2Verbose !== undefined && (options.format !== "bzip2" || !Number.isInteger(options.bzip2Verbose) || options.bzip2Verbose < 0 || options.bzip2Verbose > 4)) throw new RangeError("invalid bzip2 verbosity");
  if (options.extreme && options.format !== "xz") throw new RangeError("extreme preset requires XZ");
  if (options.zstd) {
    const value = options.zstd;
    if (value.dictionary !== undefined && (!(value.dictionary instanceof Uint8Array) || value.dictionary.length > zstdDictionaryLimit)) throw new PublicDiagnostic("Zstandard dictionary exceeds 32 MiB limit");
    if (options.format !== "zstd" || typeof value.check !== "boolean" || ![0, 1, 2].includes(value.literals) || ![0, 1, 2].includes(value.row)
      || !Number.isInteger(value.window) || value.window !== 0 && (value.window < 10 || value.window > 30)
      || !Number.isInteger(value.sizeHint) || value.sizeHint < 0 || value.sizeHint > 0x7fffffff
      || value.contentSize !== undefined && typeof value.contentSize !== "boolean"
      || value.memory !== undefined && (!Number.isInteger(value.memory) || value.memory < 0 || value.memory > 0xffffffff)
      || value.parameters !== undefined && Object.entries(value.parameters).some(([key, parameter]) => ![101, 102, 103, 104, 105, 106, 107, 161, 162, 163, 164, 402].includes(Number(key)) || !Number.isInteger(parameter) || parameter < 0 || parameter > 0x7fffffff)
      || value.streamSize !== undefined && (!Number.isSafeInteger(value.streamSize) || value.streamSize < 0)) throw new RangeError("invalid Zstandard codec parameters");
  }
  for (const memory of [options.xzDecompressMemory, options.xzCompressMemory]) {
    if (memory !== undefined && (options.format !== "xz" || !Number.isSafeInteger(memory) || memory < 0)) throw new RangeError("invalid XZ memory limit");
  }
  if (options.xzNoAdjust !== undefined && (options.format !== "xz" || typeof options.xzNoAdjust !== "boolean")) throw new RangeError("invalid XZ adjustment policy");
  if (options.xzFormat !== undefined && (options.format !== "xz" || !["auto", "xz", "lzma", "lzip", "raw"].includes(options.xzFormat))) throw new RangeError("invalid XZ format");
  if (options.xzFormat === "lzip" && !options.decompress) throw new PublicDiagnostic("compression of lzip files is not supported");
  if (options.xzBlockSize !== undefined && (options.format !== "xz" || !Number.isSafeInteger(options.xzBlockSize) || options.xzBlockSize < 0)) throw new RangeError("invalid XZ block size");
  if (options.xzFlushTimeout !== undefined && (options.format !== "xz" || !Number.isSafeInteger(options.xzFlushTimeout) || options.xzFlushTimeout < 0)) throw new RangeError("invalid XZ flush timeout");
  if (options.xzBlockList !== undefined && (options.format !== "xz" || !Array.isArray(options.xzBlockList) || !options.xzBlockList.length || options.xzBlockList.some((block, index) => {
    const size = typeof block === "number" ? block : block?.size;
    const filter = typeof block === "number" ? 0 : block?.filter;
    return !Number.isSafeInteger(size) || size < 0 || size === 0 && index !== options.xzBlockList!.length - 1 || !Number.isInteger(filter) || filter < 0 || filter > 9;
  }))) throw new RangeError("invalid XZ block list");
  if (options.xzFilters !== undefined && (options.format !== "xz" || !Array.isArray(options.xzFilters) || options.xzFilters.length < 1 || options.xzFilters.length > 4
    || options.xzFilters.some(value => typeof value !== "string" || !value || value.includes("--") || [...value].some(character => character.charCodeAt(0) <= 32)))) throw new RangeError("invalid XZ filters");
  if (options.xzFilterSpec !== undefined && (options.format !== "xz" || typeof options.xzFilterSpec !== "string" || !options.xzFilterSpec || options.xzFilterSpec.includes("\0"))) throw new RangeError("invalid XZ filter string");
  if (options.xzFilterChains !== undefined && (options.format !== "xz" || !options.xzFilterChains || Object.entries(options.xzFilterChains).some(([key, spec]) => key.length !== 1 || key < "1" || key > "9" || typeof spec !== "string" || !spec || spec.includes("\0")))) throw new RangeError("invalid XZ filter chains");
  let filterSpec = options.xzFilterSpec ?? options.xzFilters?.join(" ") ?? `${options.level}${options.extreme ? "e" : ""}`;
  const requestedMemory = options.format === "xz" ? (options.decompress ? options.xzDecompressMemory : options.xzCompressMemory) ?? 0 : 0;
  const memoryLimit = requestedMemory;
  if (memoryLimit !== 0 && memoryLimit < 1024) throw new PublicDiagnostic("codec memory limit exceeded");
  if (options.xzCheck !== undefined && (options.format !== "xz" || ![0, 1, 4, 10].includes(options.xzCheck))) throw new RangeError("invalid XZ integrity check");
  if (options.xzIgnoreCheck !== undefined && (options.format !== "xz" || typeof options.xzIgnoreCheck !== "boolean")) throw new RangeError("invalid XZ checksum policy");
  const lzma = options.lzma;
  if (lzma && (options.format !== "xz" || !Number.isInteger(lzma.dictionary) || lzma.dictionary < 0 || lzma.dictionary > 0xffffffff ||
      !Number.isInteger(lzma.properties) || lzma.properties < 0 || lzma.properties >= 225 || lzma.properties % 9 + Math.floor(lzma.properties / 9) % 5 > 4 ||
      typeof lzma.eos !== "boolean" || !Number.isSafeInteger(lzma.size) || lzma.size < 0)) throw new PublicDiagnostic("invalid LZMA properties or dictionary limit exceeded");
  if (!factory) {
    factory = await loadRawCodecFactory(options.format);
  }
  signal.throwIfAborted();
  // Factories contain immutable generated code; module memory belongs to one
  // invocation even after bridge_destroy has released its live allocations.
  { const gc = (globalThis as { gc?: () => void }).gc; if (typeof gc === "function") { try { gc(); } catch { /* Optional host GC is best-effort. */ } } }
  const storage = new CodecMemory(options.memoryBudget);
  let module: ReturnType<RawCodecFactory> | undefined;
  const close = (): void => {
    const closing = module;
    module = undefined;
    if (closing) {
      try { closing.bridge_destroy(); } finally { storage.close(); }
      scheduleTurn(() => {
        const gc = (globalThis as { gc?: () => void }).gc;
        if (typeof gc === "function") {
          try { gc(); gc(); } catch { /* Optional host GC is best-effort. */ }
        }
      });
    } else storage.close();
  };
  try {
    module = factory(wasi, options.format === "zstd" && !!options.zstd?.dictionary?.length, storage);
    module._initialize?.();
    const writeFilters = (spec: string): void => {
      const buffer = new Uint8Array(module!.memory.buffer, module!.bridge_input(), 65536);
      const { read, written } = new TextEncoder().encodeInto(spec, buffer.subarray(0, -1));
      if (read !== spec.length) throw new RangeError("XZ filter options exceed codec buffer");
      buffer[written] = 0;
    };
    const chains: Record<number, string> = { 0: filterSpec, ...options.xzFilterChains };
    const blockMode = options.format === "xz" && !options.decompress && options.xzFormat !== "raw" && options.xzFormat !== "lzma";
    const selected = blockMode ? options.xzBlockList?.map(block => typeof block === "number" ? 0 : block.filter) : undefined;
    for (const key of Object.keys(options.xzFilterChains ?? {})) {
      writeFilters(chains[Number(key)]!);
      if (module.bridge_xz_filters?.(module.bridge_input(), 0, 0, 0, 0) !== 0) throw new PublicDiagnostic("invalid XZ filter chain");
    }
    if (options.xzFilterSpec !== undefined) {
      writeFilters(filterSpec);
      if (module.bridge_xz_filters?.(module.bridge_input(), 1, 0, 0, 0) !== 0) throw new PublicDiagnostic("invalid XZ filter chain");
      chains[0] = new TextDecoder().decode(new Uint8Array(module.memory.buffer, module.bridge_output(), module.bridge_produced()));
    }
    if (selected) {
      for (const chain of new Set(selected)) {
        if (chains[chain] === undefined) throw new PublicDiagnostic(`filter chain ${chain} used by --block-list but not specified with --filters${chain}=`);
        writeFilters(chains[chain]!);
        if (module.bridge_xz_filters?.(module.bridge_input(), 2, memoryLimit >>> 0, Math.floor(memoryLimit / 0x100000000), Number(options.xzNoAdjust === true)) !== 0) throw new PublicDiagnostic("invalid XZ filter chain or codec memory limit exceeded");
        chains[chain] = new TextDecoder().decode(new Uint8Array(module.memory.buffer, module.bridge_output(), module.bridge_produced()));
        const adjusted = module.bridge_xz_adjusted_dictionary?.() ?? 0;
        if (adjusted) await options.onXzAdjust?.(adjusted);
        signal.throwIfAborted();
      }
    }
    if (!options.decompress && options.xzFlushTimeout) {
      const incompatible = [...new Set(selected ?? [0])].some(chain => chains[chain]!.split(" ").some(filter => {
        const name = filter.split(":")[0]!.split("=")[0]!;
        return !["delta", "lzma2"].includes(name) && ![...name].every(character => "0123456789e-".includes(character));
      }));
      if (options.xzFormat === "lzma" || incompatible) throw new PublicDiagnostic("filter chain is incompatible with --flush-timeout");
    }
    filterSpec = chains[selected?.[0] ?? 0]!;
    const custom = options.format === "xz" && (options.xzFormat === "raw" || options.xzFilters !== undefined || options.xzFilterSpec !== undefined || selected !== undefined);
    if (custom) writeFilters(filterSpec);
    const initialized = custom
      ? module.bridge_create_filters?.(Number(options.decompress), module.bridge_input(), Number(options.xzFormat === "raw"), Number(options.xzFormat === "lzma"), options.xzCheck ?? 4, memoryLimit >>> 0, Math.floor(memoryLimit / 0x100000000), Number(options.xzNoAdjust === true), Number(options.xzIgnoreCheck === true))
      : lzma
      ? module.bridge_create_lzma?.(Number(options.decompress), options.level, memoryLimit >>> 0, lzma!.dictionary, lzma!.properties, Number(lzma!.eos), lzma!.size >>> 0, Math.floor(lzma!.size / 0x100000000), Math.floor(memoryLimit / 0x100000000))
      : module.bridge_create(Number(options.decompress), options.extreme ? options.level | 0x80000000 : options.level, memoryLimit >>> 0, 30, options.format === "xz" ? options.xzCheck ?? 4 : Number(options.small === true), Number(options.xzIgnoreCheck === true), Number(options.xzFormat === "lzma"), Math.floor(memoryLimit / 0x100000000), Number(options.xzNoAdjust === true), options.bzip2Verbose ?? 0);
    signal.throwIfAborted();
    if (initialized !== 0) throw new PublicDiagnostic("codec initialization failed or memory limit exceeded");
    if (options.format === "xz" && !options.decompress && !lzma) {
      const adjusted = module.bridge_xz_adjusted_dictionary?.() ?? 0;
      if (adjusted) await options.onXzAdjust?.(adjusted);
      signal.throwIfAborted();
    }
    if (options.format === "zstd" && options.decompress) {
      const value = options.zstd;
      const window = value?.parameters?.[101] || value?.window || 27;
      if (!Number.isInteger(window) || window < 10 || window > 30) throw new PublicDiagnostic("invalid Zstandard decoder window");
      const memory = value?.memory || 2 ** window;
      if (module.bridge_zstd_memory?.(memory) !== 0) throw new PublicDiagnostic("invalid Zstandard decoder memory limit");
    }
    if (options.zstd) {
      const value = options.zstd;
      const size = value.streamSize ?? 0;
      if (module.bridge_zstd_config?.(Number(value.check), value.literals, value.row, value.window, size >>> 0, Math.floor(size / 0x100000000), Number(value.streamSize !== undefined), value.sizeHint, Number(value.contentSize === false)) !== 0) throw new PublicDiagnostic("unsupported Zstandard codec parameters");
    }
    if (options.zstd?.dictionary !== undefined || options.zstd?.noDictID) {
      const dictionary = options.zstd.dictionary ?? new Uint8Array();
      const pointer = module.bridge_zstd_alloc?.(dictionary.length);
      if (!pointer) throw new PublicDiagnostic("dictionary exceeds codec memory limit");
      try {
        new Uint8Array(module.memory.buffer, pointer, dictionary.length).set(dictionary);
        if (module.bridge_zstd_dictionary?.(pointer, dictionary.length, Number(options.zstd.patch === true), Number(options.zstd.noDictID === true)) !== 0) throw new PublicDiagnostic("invalid Zstandard dictionary or codec memory limit exceeded");
      } finally { module.bridge_zstd_free!(pointer); }
    }
    if (!options.decompress) {
      for (const [parameter, value] of Object.entries(options.zstd?.parameters ?? {})) {
        if (module.bridge_zstd_parameter?.(Number(parameter), value) !== 0) throw new PublicDiagnostic("invalid Zstandard compression parameter");
      }
    }
    const inputPointer = module.bridge_input();
    const outputPointer = module.bridge_output();
    let pendingError: CompressedDataError | undefined;
    return {
      ...(module.diagnostics ? { diagnostics: () => module?.diagnostics?.() ?? "" } : {}),
      ...(selected ? { selectXzFilters(chain: number) {
        signal.throwIfAborted();
        if (!module) throw new Error("codec is closed");
        writeFilters(chains[chain]!);
        if (module.bridge_xz_filters?.(inputPointer, 3, memoryLimit >>> 0, Math.floor(memoryLimit / 0x100000000), 1) !== 0) throw new PublicDiagnostic("XZ filter update failed or codec memory limit exceeded");
      } } : {}),
      step(input, output, finish, flush) {
        signal.throwIfAborted();
        const active = module;
        if (!active) throw new Error("codec is closed");
        if (pendingError) throw pendingError;
        if (input.length > 65536 || output.length < 1 || output.length > 65536) throw new RangeError("invalid codec buffer size");
        new Uint8Array(active.memory.buffer, inputPointer, input.length).set(input);
        let status = active.bridge_step(inputPointer, input.length, outputPointer, output.length, flush === "block" ? 2 : flush === "sync" ? 3 : Number(finish));
        signal.throwIfAborted();
        if (status === -6) throw new CompressedDataError("data integrity (CRC) error");
        if (status === -7) throw new UnrecognizedCompressionFormatError("bad magic number (file not created by bzip2)");
        if (status === -4) throw new CompressedDataError("unexpected end of file");
        if (status === -5) throw new CompressedDataError("Restored data doesn't match checksum");
        if (status === -2 || status === -3) {
          const error = new CompressedDataError("invalid compressed data or codec memory limit exceeded");
          if (status !== -3 || options.format !== "xz" || !options.decompress || active.bridge_produced() === 0) throw error;
          // liblzma may decode bytes and detect corruption in the same step.
          // Drain those bytes before failing, without reading more input or stepping again.
          pendingError = error;
          status = 3;
        }
        if (status !== 1 && status !== 2 && status !== 3 && status !== 4) throw new Error(`invalid codec status ${status}`);
        const consumed = active.bridge_consumed();
        const produced = active.bridge_produced();
        if (!Number.isSafeInteger(consumed) || consumed < 0 || consumed > input.length ||
            !Number.isSafeInteger(produced) || produced < 0 || produced > output.length) throw new Error("invalid codec progress");
        output.set(new Uint8Array(active.memory.buffer, outputPointer, produced));
        return { consumed, produced, status: status === 1 ? "end" : status === 4 ? "flushed" : status === 3 ? "output" : "input" };
      },
      close,
    };
  } catch (error) {
    try { close(); } catch { /* Preserve the acquisition failure. */ }
    throw error;
  }
}

/** Train a standard dictionary with the pinned, single-threaded Zstandard trainer. */
export async function trainZstdDictionary(samples: readonly Uint8Array[], capacity: number, id: number, signal: AbortSignal): Promise<Uint8Array> {
  signal.throwIfAborted();
  const size = samples.reduce((sum, sample) => sum + sample.length, 0);
  if (!Number.isSafeInteger(capacity) || capacity < 256 || capacity > zstdDictionaryLimit || size > zstdDictionaryLimit || samples.length > 65536) throw new PublicDiagnostic("Zstandard training exceeds dictionary or sample limit (32 MiB, 65536 samples)");
  if (!Number.isInteger(id) || id < 0 || id > 0xffffffff) throw new RangeError("invalid dictionary ID");
  const factory = await loadRawCodecFactory("zstd");
  signal.throwIfAborted();
  const module = factory(wasi, true);
  const allocations: number[] = [];
  try {
    module._initialize?.();
    if (module.bridge_create(0, 3, 0, 30) !== 0) throw new PublicDiagnostic("dictionary trainer initialization failed");
    const allocate = (bytes: number): number => {
      const pointer = module.bridge_zstd_alloc?.(bytes);
      if (!pointer) throw new PublicDiagnostic("dictionary training memory limit exceeded");
      allocations.push(pointer);
      return pointer;
    };
    const dictionary = allocate(capacity);
    const input = allocate(size);
    const sizes = allocate(samples.length * 4);
    let offset = input;
    for (let index = 0; index < samples.length; index++) {
      signal.throwIfAborted();
      const sample = samples[index]!;
      new Uint8Array(module.memory.buffer, offset, sample.length).set(sample);
      new DataView(module.memory.buffer).setUint32(sizes + index * 4, sample.length, true);
      offset += sample.length;
    }
    const length = module.bridge_zstd_train?.(dictionary, capacity, input, sizes, samples.length, id);
    signal.throwIfAborted();
    if (length === undefined || length < 0) throw new PublicDiagnostic("dictionary training failed: provide enough representative samples");
    return new Uint8Array(module.memory.buffer, dictionary, length).slice();
  } finally {
    for (const pointer of allocations) module.bridge_zstd_free!(pointer);
    module.bridge_destroy();
  }
}
