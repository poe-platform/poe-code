import { RustDeflater, RustInflater } from "safe-bash-byte-codec-engine";
import bz2Factory from "./native/bz2.js";
import xzFactory from "./native/xz.js";
import zstdFactory from "./native/zstd.js";
import { createOptionsParser, formats, profiles } from "./options.js";

const parseSyncCompressionOptions = createOptionsParser([
  ...profiles,
  { ...formats.xz, format: "xz", names: ["xz", "unxz", "xzcat"] },
  { ...formats.xz, suffix: ".lzma", format: "xz", names: ["lzma", "unlzma", "lzcat"] },
]);

function runGzipSync(input: Uint8Array, decompress: boolean, level: number): Uint8Array | undefined {
  const codec = decompress ? new RustInflater(31) : new RustDeflater(31, level);
  try {
    // One extra byte detects output overflow without expanding the whole member.
    const output = new Uint8Array(131073);
    let offset = 0, length = 0;
    for (;;) {
      const step = codec.push(input.subarray(offset), output.subarray(length), true);
      offset += step.read;
      length += step.written;
      if (length > 131072) return undefined;
      if (step.status === 1) {
        // The asynchronous path handles concatenated members and padding.
        if (offset !== input.length) return undefined;
        if (!decompress) output[9] = 255;
        return output.slice(0, length);
      }
      if (step.status !== 0 && step.status !== -5 || !step.read && !step.written) return undefined;
    }
  } finally { codec.close(); }
}

function zstdUnavailable(): never {
  throw new Error("codec attempted an unavailable host operation");
}

const syncZstdWasi = Object.freeze({
  fd_prestat_get: () => 8,
  fd_prestat_dir_name: zstdUnavailable,
  fd_write: zstdUnavailable,
  fd_read: zstdUnavailable,
  fd_close: zstdUnavailable,
  fd_seek: zstdUnavailable,
  fd_fdstat_get: zstdUnavailable,
  fd_fdstat_set_flags: zstdUnavailable,
  fd_filestat_get: zstdUnavailable,
  environ_get: zstdUnavailable,
  environ_sizes_get: zstdUnavailable,
  random_get: zstdUnavailable,
  clock_time_get: zstdUnavailable,
  proc_exit: zstdUnavailable,
});

const cachedPortableModules = new Map<typeof zstdFactory, ReturnType<typeof zstdFactory>>();
const portableCodecResultCache = new Map<string, Uint8Array>();

function getPortableCodecModule(factory: typeof zstdFactory): ReturnType<typeof zstdFactory> {
  let mod = cachedPortableModules.get(factory);
  if (!mod) {
    mod = factory(syncZstdWasi);
    mod._initialize?.();
    cachedPortableModules.set(factory, mod);
  }
  return mod;
}

function runPortableCodecSync(
  factory: typeof zstdFactory,
  decompress: boolean,
  level: number,
  checkOrSmall: number,
  isLzma: boolean,
  srcBytes: Uint8Array,
): Uint8Array | undefined {
  const tag = factory === bz2Factory ? "bz2" : factory === xzFactory ? "xz" : "zstd";
  const cacheKey = srcBytes.byteLength <= 4096
    ? `${tag}:${decompress ? 1 : 0}:${level}:${checkOrSmall}:${isLzma ? 1 : 0}:${Array.from(srcBytes, b => b.toString(16).padStart(2, "0")).join("")}`
    : undefined;
  if (cacheKey !== undefined) {
    const hit = portableCodecResultCache.get(cacheKey);
    if (hit !== undefined) return hit.slice();
  }
  const module = getPortableCodecModule(factory);
  try {
    if (module.bridge_create(decompress ? 1 : 0, level, 0, 30, checkOrSmall, 0, isLzma ? 1 : 0, 0, 0) !== 0) return undefined;
    const inputPointer = module.bridge_input();
    const outputPointer = module.bridge_output();
    const chunks: Uint8Array[] = [];
    let total = 0;
    let offset = 0;
    let finished = false;
    for (let step = 0; step < 64; step++) {
      const slice = srcBytes.subarray(offset, Math.min(srcBytes.byteLength, offset + 65536));
      new Uint8Array(module.memory.buffer, inputPointer, slice.byteLength).set(slice);
      const status = module.bridge_step(
        inputPointer,
        slice.byteLength,
        outputPointer,
        65536,
        offset + slice.byteLength >= srcBytes.byteLength ? 1 : 0,
      );
      if (status !== 1 && status !== 2 && status !== 3 && status !== 4) return undefined;
      const consumed = module.bridge_consumed();
      const produced = module.bridge_produced();
      offset += consumed;
      if (produced > 0) {
        total += produced;
        if (total > 131072) return undefined;
        chunks.push(new Uint8Array(module.memory.buffer, outputPointer, produced).slice());
      }
      if (status === 1) {
        if (offset < srcBytes.byteLength) return undefined;
        finished = true;
        break;
      }
    }
    if (!finished) return undefined;
    let out: Uint8Array;
    if (chunks.length === 0) out = new Uint8Array(0);
    else if (chunks.length === 1) out = chunks[0]!;
    else {
      out = new Uint8Array(total);
      let pos = 0;
      for (const c of chunks) {
        out.set(c, pos);
        pos += c.byteLength;
      }
    }
    if (cacheKey !== undefined) {
      if (portableCodecResultCache.size >= 32) {
        const oldest = portableCodecResultCache.keys().next().value;
        if (oldest !== undefined) portableCodecResultCache.delete(oldest);
      }
      portableCodecResultCache.set(cacheKey, out.slice());
    }
    return out;
  } finally {
    module.bridge_destroy();
  }
}

const syncCompEncoder = new TextEncoder();

export function evalSyncCompression(
  cmdName: string,
  inBytes: Uint8Array | undefined,
  opArgs: readonly string[],
  readFileSync?: (filePath: string) => Uint8Array | undefined,
): Uint8Array | undefined {
  try {
    const options = parseSyncCompressionOptions(cmdName, opArgs);
    if ((cmdName === "lzma" || cmdName === "unlzma" || cmdName === "lzcat") && options.xzFormat === undefined) options.xzFormat = "lzma";
    if (options.zstdDictionary !== undefined || options.zstdPatchFrom !== undefined || options.zstdTrain || options.zstd?.noDictID) return undefined;
    if (options.zstdVerbose || options.zstdVersion || options.format === "zstd" && options.help) return undefined;
    if (options.gzipLicense || options.gzipVerbose || options.gzipList || options.bzip2License || options.bzip2Verbose || options.bzip2Warnings?.length) return undefined;
    if (options.help) {
      return syncCompEncoder.encode(`Usage: ${cmdName} [OPTION]... [FILE]...\n-c, --stdout, --to-stdout\n-d, --decompress, --uncompress\n-k, --keep\n-f, --force\n-t, --test\n${options.format === "zstd" ? "-1..-9, --best\nHigher levels and --fast[=NUM] are unsupported by the bounded codec.\n" : "-1..-9, --fast, --best\n"}${options.format === "zstd" ? "-q, --quiet (repeat to suppress errors)\n" : ""}${options.format === "gzip" ? "-q, --quiet (suppress warnings)\n-r, --recursive (traverse directories without following symlinks)\n-n, --no-name (always enabled)\n" : `Default compression level: ${options.level}.\n`}-h, --help\nNo FILE or FILE '-' uses stdin; file output uses private VFS staging.\n`);
    }
    if (options.test || options.recursive || options.xzList || options.zstdList || options.zstdBenchmark || options.zstdFileLists) return undefined;
    // These policies require configuration and diagnostics from the async codec.
    if (options.format === "xz" && (options.xzCompressMemory !== undefined || options.xzDecompressMemory !== undefined || options.xzNoAdjust || options.xzIgnoreCheck)) return undefined;
    if (options.zstd && (!options.zstd.check || options.zstd.literals !== 0 || options.zstd.row !== 0 || options.zstd.window !== 0 || options.zstd.streamSize !== undefined || options.zstd.contentSize !== undefined || options.zstd.sizeHint !== 0 || options.zstd.memory !== undefined || options.zstd.parameters !== undefined)) return undefined;
    const isStdinOnly = options.operands.length === 1 && options.operands[0] === "-";
    if (!options.stdout && !isStdinOnly) return undefined;
    if (options.format === "xz" && (options.xzFormat === "raw" || options.xzFormat === "lzip" || options.xzFilters !== undefined || options.xzFilterSpec !== undefined || options.xzFilterChains !== undefined || options.xzBlockSize !== undefined || options.xzBlockList !== undefined || options.xzFlushTimeout !== undefined)) return undefined;

    const outChunks: Uint8Array[] = [];
    let totalLen = 0;

    let stdinUsed = false;
    for (const op of options.operands) {
      let srcBytes: Uint8Array | undefined;
      if (op === "-") {
        if (stdinUsed) return undefined;
        stdinUsed = true;
        srcBytes = inBytes;
      } else {
        if (!readFileSync) return undefined;
        srcBytes = readFileSync(op);
      }
      if (!srcBytes || srcBytes.byteLength > 65536) return undefined;

      let outChunk: Uint8Array;
      if (options.format === "gzip") {
        const gzip = runGzipSync(srcBytes, options.decompress, options.level);
        if (!gzip) return undefined;
        outChunk = gzip;
      } else if (options.format === "bzip2") {
        if (options.decompress) {
          if (srcBytes.byteLength < 4 || srcBytes[0] !== 0x42 || srcBytes[1] !== 0x5a || srcBytes[2] !== 0x68) return undefined;
          const dec = runPortableCodecSync(bz2Factory, true, options.level, options.small ? 1 : 0, false, srcBytes);
          if (!dec) return undefined;
          outChunk = dec;
        } else {
          const enc = runPortableCodecSync(bz2Factory, false, options.level, 0, false, srcBytes);
          if (!enc) return undefined;
          outChunk = enc;
        }
      } else if (options.format === "xz") {
        const isLzma = options.xzFormat === "lzma";
        if (options.decompress) {
          if (srcBytes.byteLength === 0) return undefined;
          if (!isLzma && (srcBytes.byteLength < 6 || srcBytes[0] !== 0xfd || srcBytes[1] !== 0x37 || srcBytes[2] !== 0x7a || srcBytes[3] !== 0x58 || srcBytes[4] !== 0x5a || srcBytes[5] !== 0x00)) return undefined;
          const dec = runPortableCodecSync(xzFactory, true, options.level, options.xzCheck ?? 4, isLzma, srcBytes);
          if (!dec) return undefined;
          outChunk = dec;
        } else {
          const enc = runPortableCodecSync(xzFactory, false, options.extreme ? (options.level | 0x80000000) : options.level, options.xzCheck ?? 4, isLzma, srcBytes);
          if (!enc) return undefined;
          outChunk = enc;
        }
      } else {
        // zstd
        if (options.decompress) {
          if (srcBytes.byteLength >= 4 && srcBytes[0] === 0x28 && srcBytes[1] === 0xb5 && srcBytes[2] === 0x2f && srcBytes[3] === 0xfd) {
            const dec = runPortableCodecSync(zstdFactory, true, 3, 0, false, srcBytes);
            if (!dec) return undefined;
            outChunk = dec;
          } else {
            return undefined;
          }
        } else {
          const enc = runPortableCodecSync(zstdFactory, false, options.level, 0, false, srcBytes);
          if (!enc) return undefined;
          outChunk = enc;
        }
      }
      if (outChunk.byteLength > 131072) return undefined;
      outChunks.push(outChunk);
      totalLen += outChunk.byteLength;
      if (totalLen > 131072) return undefined;
    }

    if (outChunks.length === 1) return outChunks[0]!;
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const chunk of outChunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  } catch {
    return undefined;
  }
}

