import { UsageError } from "./internal.js";

export interface CompressionOptions {
  format: CompressionFormat;
  xzCheck?: number;
  xzIgnoreCheck?: boolean;
  xzFormat?: "auto" | "xz" | "lzma" | "lzip" | "raw";
  xzFilters?: string[];
  xzFilterSpec?: string;
  xzFilterChains?: Record<number, string>;
  xzBlockSize?: number;
  xzBlockList?: XzBlock[];
  xzFlushTimeout?: number;
  xzList?: boolean;
  xzMessage?: "version" | "long-help" | "filters-help" | "info-memory";
  xzFiles?: { name: string | undefined; delimiter: "\n" | "\0" };
  gzipList?: boolean;
  gzipLicense?: boolean;
  gzipVerbose?: boolean;
  gzipName?: boolean;
  gzipHeader?: import("./gunzip.js").GzipHeader;
  zstdList?: boolean;
  zstdBenchmark?: { end?: number; seconds?: number; blockSize?: number; separate?: boolean };
  zstdVerbose?: number;
  zstdVersion?: boolean;
  zstdWarnings?: string[];
  zstdFileLists?: string[];
  zstdOutputDirectory?: { path: string; mirror: boolean };
  zstdLevelWarning?: string;
  zstdDictionary?: string;
  zstdPatchFrom?: string;
  zstdTrain?: boolean;
  zstdDictSize?: number;
  zstdDictID?: number;
  xzRobot?: boolean;
  xzVerbose?: number;
  xzWarnings?: string[];
  bzip2Verbose?: number;
  bzip2License?: boolean;
  bzip2Warnings?: string[];
  onBzip2Diagnostic?: (text: string) => void | Promise<void>;
  statistics?: { inputBytes: number; outputBytes: number; gzipOverhead?: number };
  decompress: boolean;
  stdout: boolean;
  output?: string;
  keep: boolean;
  force: boolean;
  passthrough?: boolean;
  test: boolean;
  help: boolean;
  quiet: number;
  recursive: boolean;
  small?: boolean;
  level: number;
  extreme?: boolean;
  singleStream?: boolean;
  xzDecompressMemory?: number;
  xzCompressMemory?: number;
  xzNoAdjust?: boolean;
  onXzAdjust?: (dictionary: number) => void | Promise<void>;
  suffix?: string;
  zstd?: ZstdOptions;
  excludeCompressed?: boolean;
  asyncIO?: boolean;
  operands: string[];
}

export type XzBlock = number | { size: number; filter: number };

export const zstdDictionaryLimit = 32 * 1024 * 1024;

export interface ZstdOptions {
  dictionary?: Uint8Array;
  patch?: boolean;
  noDictID?: boolean;
  check: boolean;
  literals: number;
  row: number;
  window: number;
  streamSize?: number;
  contentSize?: boolean;
  sizeHint: number;
  memory?: number;
  parameters?: Record<number, number>;
}

// ZSTD_cParameter values from the pinned Zstandard header.
const zstdParameters: Readonly<Record<string, number>> = {
  windowLog: 101, wlog: 101, hashLog: 102, hlog: 102,
  chainLog: 103, clog: 103, searchLog: 104, slog: 104,
  minMatch: 105, mml: 105, targetLength: 106, tlen: 106,
  strategy: 107, strat: 107, overlapLog: 402, ovlog: 402,
  ldmHashLog: 161, lhlog: 161, ldmMinMatch: 162, lmml: 162,
  ldmBucketSizeLog: 163, lblog: 163, ldmHashRateLog: 164, lhrlog: 164,
};

function parseZstdSize(value: string | undefined, maximum = Number.MAX_SAFE_INTEGER): number {
  let end = 0;
  while (value && end < value.length && value[end]! >= "0" && value[end]! <= "9") end++;
  const suffix = value?.slice(end) ?? "";
  if (!end || !["", "K", "KB", "Ki", "KiB", "M", "MB", "Mi", "MiB"].includes(suffix)) throw new UsageError("invalid Zstandard size");
  const size = Number(value!.slice(0, end)) * (suffix.startsWith("K") ? 1024 : suffix.startsWith("M") ? 1048576 : 1);
  if (!Number.isSafeInteger(size) || size > maximum) throw new UsageError("Zstandard size exceeds the codec parameter limit");
  return size;
}

export const formats = {
  gzip: { suffix: ".gz", level: 6, minimumLevel: 1, keep: false },
  bzip2: { suffix: ".bz2", level: 9, minimumLevel: 1, keep: false },
  xz: { suffix: ".xz", level: 6, minimumLevel: 0, keep: false },
  zstd: { suffix: ".zst", level: 3, minimumLevel: -131072, keep: true },
} as const;

export type CompressionFormat = keyof typeof formats;
export interface CompressionProfile {
  readonly format: CompressionFormat;
  readonly names: readonly string[];
  readonly suffix: string;
  readonly level: number;
  readonly minimumLevel: number;
  readonly keep: boolean;
}

export const profiles = [
  { ...formats.gzip, format: "gzip", names: ["gzip", "gunzip", "zcat"] },
  { ...formats.bzip2, format: "bzip2", names: ["bzip2", "bunzip2", "bzcat"] },
  { ...formats.zstd, format: "zstd", names: ["zstd", "unzstd", "zstdcat"] },
] as const;

const aliases: Readonly<Record<string, string>> = {
  stdout: "c", "to-stdout": "c", decompress: "d", uncompress: "d", keep: "k",
  force: "f", test: "t", best: "9", "no-name": "n", name: "N", help: "h", quiet: "q", recursive: "r", compress: "z", small: "s",
  verbose: "v", list: "l",
};

export function createOptionsParser(profiles: readonly CompressionProfile[]): (command: string, args: readonly string[], env?: Readonly<Record<string, string>>) => CompressionOptions {
  return (command, commandArgs, env = {}) => {
  const profile = profiles.find(value => value.names.some(name => name === command));
  if (!profile) throw new UsageError(`unknown compression command '${command}'`);
  const result: CompressionOptions = {
    format: profile.format,
    decompress: command !== profile.names[0], stdout: false, keep: profile.keep,
    force: false, test: false, help: false, quiet: 0, recursive: false, level: profile.level, operands: [],
    ...(profile.format === "xz" && profile.names[0] === "lzma" ? { xzFormat: "lzma" as const } : {}),
    ...(command === "zstdcat" ? { passthrough: true } : {}),
    ...(profile.format === "zstd" ? { zstd: { check: true, literals: 0, row: 0, window: 0, sizeHint: 0 } } : {}),
  };
  let zstdUltra = false;
  let zstdBenchmark = false;
  let zstdThreads = 0;
  if (result.zstd) {
    for (const name of ["ZSTD_CLEVEL", "ZSTD_NBTHREADS"] as const) {
      const value = env[name];
      if (value === undefined) continue;
      const digits = name === "ZSTD_CLEVEL" && (value.startsWith("-") || value.startsWith("+")) ? value.slice(1) : value;
      const number = Number(value);
      if (!digits || ![...digits].every(character => character >= "0" && character <= "9")
        || !Number.isSafeInteger(number) || number > 0x7fffffff || number < -0x80000000) {
        (result.zstdWarnings ??= []).push(`Ignore environment variable setting ${name}=${value}: not a valid ${name === "ZSTD_CLEVEL" ? "integer" : "unsigned"} value \n`);
      } else if (name === "ZSTD_CLEVEL") result.level = Math.max(formats.zstd.minimumLevel, number || formats.zstd.level);
      else zstdThreads = number;
    }
  }
  const groups = profile.format === "xz"
    ? [environmentArgs(env.XZ_DEFAULTS), environmentArgs(env.XZ_OPT), commandArgs] : [commandArgs];
  for (const args of groups) {
  // bzip2 applies all short options before any long options.
  for (let pass = 0; pass < (profile.format === "bzip2" ? 2 : 1); pass++) {
  let ended = false;
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    if (ended || argument === "-" || !argument.startsWith("-")) {
      if (pass === 0 && args === commandArgs) result.operands.push(argument);
      continue;
    }
    if (argument === "--") { ended = true; continue; }
    if (profile.format === "bzip2" && argument.startsWith("--") !== (pass === 1)) continue;
    if (result.zstd && argument.startsWith("--")) {
      const equal = argument.indexOf("=");
      const name = equal < 0 ? argument.slice(2) : argument.slice(2, equal);
      const value = equal < 0 ? undefined : argument.slice(equal + 1);
      if (name === "version" && value === undefined) { result.zstdVersion = true; return result; }
      if (name === "filelist" || name === "output-dir-flat" || name === "output-dir-mirror") {
        const supplied = value ?? args[++index];
        if (!supplied) throw new UsageError(`--${name} requires a path`);
        if (name === "filelist") (result.zstdFileLists ??= []).push(supplied);
        else result.zstdOutputDirectory = { path: supplied, mirror: name === "output-dir-mirror" };
        continue;
      }
      if (name === "patch-from") {
        const supplied = value ?? args[++index];
        if (!supplied) throw new UsageError("--patch-from requires a file");
        result.zstdPatchFrom = supplied;
        continue;
      }
      if (name === "maxdict" || name === "dictID") {
        const supplied = value ?? args[++index];
        if (!supplied || ![...supplied].every(character => character >= "0" && character <= "9")) throw new UsageError(`invalid --${name} value`);
        const number = Number(supplied);
        if (!Number.isSafeInteger(number) || number > 0xffffffff || (name === "maxdict" && number < 256)) throw new UsageError(`invalid --${name} value`);
        if (name === "maxdict") result.zstdDictSize = number;
        else result.zstdDictID = number;
        continue;
      }
      if (name === "zstd" && value !== undefined) {
        for (const entry of value.split(",")) {
          const [key, supplied, extra] = entry.split("=");
          const parameter = zstdParameters[key!];
          if (typeof parameter !== "number" || extra !== undefined) throw new UsageError("invalid --zstd parameter");
          (result.zstd.parameters ??= {})[parameter] = parseZstdSize(supplied, 0x7fffffff);
        }
        continue;
      }
      if (["memory", "memlimit", "memlimit-decompress"].includes(name)) {
        result.zstd.memory = parseZstdSize(value ?? args[++index], 0xffffffff);
        continue;
      }
      if (name === "adapt" || name === "rsyncable") throw new UsageError(`--${name} requires multithreading, which is unavailable in the single-threaded Zstandard codec`);
      if (["threads", "format", "stream-size", "size-hint", "long", "auto-threads"].includes(name)) {
        const supplied = value ?? (name === "long" ? "27" : args[++index]);
        if (name === "format") {
          if (supplied !== "zstd") throw new UsageError("only --format=zstd is supported");
        } else if (name === "auto-threads") {
          if (supplied !== "physical" && supplied !== "logical") throw new UsageError("invalid automatic thread selection");
        } else {
          if (name === "stream-size" || name === "size-hint") {
            const size = parseZstdSize(supplied, name === "size-hint" ? 0x7fffffff : Number.MAX_SAFE_INTEGER);
            if (name === "stream-size") result.zstd.streamSize = size;
            else result.zstd.sizeHint = size;
            continue;
          }
          if (!supplied || ![...supplied].every(character => character >= "0" && character <= "9") || !Number.isSafeInteger(Number(supplied))) throw new UsageError(`invalid --${name} value`);
          const number = Number(supplied);
          if (name === "threads") zstdThreads = number;
          if (name === "long") {
            if (number < 10 || number > 30) throw new UsageError("long-distance matching requires a window log from 10 through 30");
            result.zstd.window = number;
          }
        }
        continue;
      }
      if (value === undefined) {
        if (name === "ultra") { zstdUltra = true; continue; }
        if (name === "train") { result.zstdTrain = true; continue; }
        if (name === "no-dictID") { result.zstd.noDictID = true; continue; }
        if (name === "single-thread") { zstdThreads = 1; continue; }
        if (["no-progress", "no-sparse"].includes(name)) continue;
        if (name === "asyncio" || name === "no-asyncio") { result.asyncIO = name === "asyncio"; continue; }
        if (name === "content-size" || name === "no-content-size") { result.zstd.contentSize = name === "content-size"; continue; }
        if (name === "check" || name === "no-check") { result.zstd.check = name === "check"; continue; }
        if (name === "pass-through" || name === "no-pass-through") { result.passthrough = name === "pass-through"; continue; }
        if (name === "compress-literals" || name === "no-compress-literals") { result.zstd.literals = name === "compress-literals" ? 1 : 2; continue; }
        if (name === "row-match-finder" || name === "no-row-match-finder") { result.zstd.row = name === "row-match-finder" ? 1 : 2; continue; }
        if (name === "rm") { result.keep = false; continue; }
        if (name === "exclude-compressed") { result.excludeCompressed = true; continue; }
        if (name === "progress") throw new UsageError(`--${name} is unsupported by the bounded streaming Zstandard frontend`);
      }
    }
    if (profile.format === "zstd" && (argument === "--fast" || argument.startsWith("--fast="))) {
      const acceleration = argument === "--fast" ? "1" : argument.slice("--fast=".length);
      if (!acceleration || ![...acceleration].every(character => character >= "0" && character <= "9")
        || !Number.isSafeInteger(Number(acceleration)) || Number(acceleration) < 1 || Number(acceleration) > 0xffffffff) {
        throw new UsageError(`invalid fast acceleration '${acceleration}'`);
      }
      result.level = Math.max(formats.zstd.minimumLevel, -Number(acceleration));
      continue;
    }
    if (profile.format === "xz") {
      if (["--version", "--long-help", "--filters-help", "--info-memory"].includes(argument)) {
        result.xzMessage = argument.slice(2) as NonNullable<CompressionOptions["xzMessage"]>;
        return result;
      }
      if (argument === "--files" || argument === "--files0" || argument.startsWith("--files=") || argument.startsWith("--files0=")) {
        if (result.xzFiles) throw new UsageError("Only one file can be specified with '--files' or '--files0'.");
        const equal = argument.indexOf("=");
        result.xzFiles = { name: equal < 0 ? undefined : argument.slice(equal + 1), delimiter: argument.startsWith("--files0") ? "\0" : "\n" };
        continue;
      }
      if (argument === "--list") { result.xzList = true; result.test = false; continue; }
      if (argument === "--robot") { result.xzRobot = true; continue; }
      if (["--block-size", "--block-list", "--flush-timeout"].some(name => argument === name || argument.startsWith(name + "="))) {
        const equal = argument.indexOf("=");
        const name = equal < 0 ? argument : argument.slice(0, equal);
        const value = equal < 0 ? args[++index] : argument.slice(equal + 1);
        if (name === "--block-list") {
          const blocks: XzBlock[] = [];
          for (const entry of (value ?? "").split(",")) {
            if (!entry && blocks.length) blocks.push(blocks[blocks.length - 1]!);
            else if (entry[1] === ":" && entry[0]! >= "0" && entry[0]! <= "9") blocks.push({ filter: Number(entry[0]), size: parseXzMemory(entry.slice(2)) });
            else blocks.push(parseXzMemory(entry));
          }
          if (blocks.slice(0, -1).some(block => (typeof block === "number" ? block : block.size) === 0)) throw new UsageError("0 can only be used as the last element in --block-list");
          result.xzBlockList = blocks;
        }
        else if (name === "--block-size") {
          result.xzBlockSize = parseXzMemory(value);
        } else {
          if (!value || ![...value].every(character => character >= "0" && character <= "9") || !Number.isSafeInteger(Number(value))) throw new UsageError("invalid flush timeout");
          result.xzFlushTimeout = Number(value);
        }
        continue;
      }
      const equal = argument.indexOf("=");
      const filter = argument.slice(2, equal < 0 ? undefined : equal);
      if (argument.startsWith("--") && (filter === "filters" || filter.length === 8 && filter.startsWith("filters") && filter[7]! >= "1" && filter[7]! <= "9")) {
        const value = equal < 0 ? args[++index] : argument.slice(equal + 1);
        if (!value || value.includes("\0")) throw new UsageError(`invalid --${filter} value`);
        if (filter === "filters") {
          result.xzFilterSpec = value;
          delete result.xzFilters;
          result.level = 6;
          result.extreme = false;
        } else (result.xzFilterChains ??= {})[Number(filter[7])] = value;
        continue;
      }
      if (argument.startsWith("--") && ["lzma1", "lzma2", "delta", "x86", "arm", "armthumb", "arm64", "powerpc", "ia64", "sparc", "riscv"].includes(filter)) {
        const value = equal < 0 ? "" : argument.slice(equal + 1);
        if (value.includes("--") || [...value].some(character => character.charCodeAt(0) <= 32)) throw new UsageError("invalid filter options");
        (result.xzFilters ??= []).push(filter + (value ? `:${value}` : ""));
        delete result.xzFilterSpec;
        result.level = 6;
        result.extreme = false;
        if (result.xzFilters.length > 4) throw new UsageError("the maximum number of filters is four");
        continue;
      }
      if (argument === "--memlimit" || argument.startsWith("--memlimit=")
        || argument === "--memlimit-compress" || argument.startsWith("--memlimit-compress=")
        || argument === "--memlimit-decompress" || argument.startsWith("--memlimit-decompress=")
        || argument === "--memlimit-mt-decompress" || argument.startsWith("--memlimit-mt-decompress=")) {
        const equal = argument.indexOf("=");
        const name = equal < 0 ? argument.slice(2) : argument.slice(2, equal);
        const value = equal < 0 ? args[++index] : argument.slice(equal + 1);
        const memory = parseXzMemory(value);
        // The codec is single-threaded: the MT soft limit never applies.
        if (name === "memlimit-decompress" || name === "memlimit") result.xzDecompressMemory = memory;
        if (name === "memlimit-compress" || name === "memlimit") result.xzCompressMemory = memory;
        continue;
      }
      if (argument === "--no-adjust") { result.xzNoAdjust = true; continue; }
      if (argument === "--ignore-check") { result.xzIgnoreCheck = true; continue; }
      if (argument === "--check" || argument.startsWith("--check=")) {
        result.xzCheck = parseXzCheck(argument === "--check" ? args[++index] : argument.slice("--check=".length));
        continue;
      }
      if (argument === "--single-stream") { result.singleStream = true; continue; }
      // The frontend already writes dense output and emits no XZ warnings.
      if (argument === "--no-sparse" || argument === "--no-warn") continue;
      if (argument === "--format" || argument.startsWith("--format=")) {
        const format = argument === "--format" ? args[++index] : argument.slice("--format=".length);
        if (format !== "auto" && format !== "xz" && format !== "lzma" && format !== "alone" && format !== "lzip" && format !== "raw") throw new UsageError("unsupported XZ format");
        result.xzFormat = format === "alone" ? "lzma" : format;
        continue;
      }
      if (argument === "--compress") { result.decompress = false; result.test = false; delete result.xzList; continue; }
      if (argument === "--extreme") { result.extreme = true; delete result.xzFilters; delete result.xzFilterSpec; continue; }
      if (argument === "--threads" || argument.startsWith("--threads=")) {
        const threads = argument === "--threads" ? args[++index] : argument.slice("--threads=".length);
        validateXzThreads(threads);
        continue;
      }
    }
    if ((profile.format === "gzip" || profile.format === "xz") && (argument === "--suffix" || argument.startsWith("--suffix="))) {
      const suffix = argument === "--suffix" ? args[++index] : argument.slice("--suffix=".length);
      if (suffix === undefined) throw new UsageError("option '--suffix' requires an argument");
      if (!suffix || suffix.includes("/")) throw new UsageError(`incorrect suffix '${suffix}'`);
      result.suffix = suffix;
      continue;
    }
    if (profile.format === "gzip" && argument === "--license") {
      result.gzipLicense = true;
      return result;
    }
    if (profile.format === "bzip2") {
      if (argument === "--version" || argument === "--license") {
        result.bzip2License = true;
        return result;
      }
      if (argument === "--repetitive-fast" || argument === "--repetitive-best") {
        (result.bzip2Warnings ??= []).push(`${argument} is redundant in versions 0.9.5 and above`);
        continue;
      }
    }
    const flags = argument === "--fast" ? String(profile.minimumLevel)
      : argument === "--silent" && profile.format === "gzip" ? "q"
      : argument.startsWith("--") ? aliases[argument.slice(2)] : argument.slice(1);
    if (!flags) throw new UsageError(`unrecognized option '${argument}'`);
    for (let offset = 0; offset < flags.length; offset++) {
      const flag = flags[offset]!;
      if (profile.format === "zstd" && ["b", "e", "i", "B", "S"].includes(flag)) {
        const benchmark = result.zstdBenchmark ??= {};
        if (flag === "S") { benchmark.separate = true; continue; }
        let end = offset + 1;
        while (end < flags.length && flags[end]! >= "0" && flags[end]! <= "9") end++;
        if (flag === "B") while (end < flags.length && "KMiB".includes(flags[end]!)) end++;
        const supplied = flags.slice(offset + 1, end);
        const value = supplied ? parseZstdSize(supplied, 0x7fffffff) : flag === "b" ? 3 : undefined;
        if (value === undefined || flag === "B" && value === 0) throw new UsageError(`invalid -${flag} value`);
        if (flag === "b") { result.level = value || 3; zstdBenchmark = true; }
        else if (flag === "e") benchmark.end = value || 3;
        else if (flag === "i") benchmark.seconds = value;
        else benchmark.blockSize = value;
        offset = end - 1;
        continue;
      }
      if (profile.format === "zstd" && flag >= "0" && flag <= "9") {
        let end = offset + 1;
        while (end < flags.length && flags[end]! >= "0" && flags[end]! <= "9") end++;
        result.level = Number(flags.slice(offset, end));
        if (!Number.isSafeInteger(result.level) || result.level > 0x7fffffff) throw new UsageError("invalid compression level");
        if (result.level === 0) result.level = formats.zstd.level;
        offset = end - 1;
        continue;
      }
      switch (flag) {
        case "H":
          if (profile.format === "gzip") { result.help = true; break; }
          if (profile.format === "zstd") { result.help = true; return result; }
          if (profile.format !== "xz") throw new UsageError(`invalid option -- '${flag}'`);
          result.xzMessage = "long-help";
          return result;
        case "V":
          if (profile.format === "zstd") { result.zstdVersion = true; return result; }
          if (profile.format === "xz") { result.xzMessage = "version"; return result; }
          // Fall through to the bzip2 license output.
        case "L":
          if (flag === "L" && profile.format === "gzip") { result.gzipLicense = true; return result; }
          if (profile.format !== "bzip2") throw new UsageError(`invalid option -- '${flag}'`);
          result.bzip2License = true;
          return result;
        case "D": {
          if (profile.format !== "zstd") throw new UsageError(`invalid option -- '${flag}'`);
          const dictionary = flags.slice(offset + 1) || args[++index];
          if (!dictionary) throw new UsageError("option '-D' requires a file");
          result.zstdDictionary = dictionary;
          offset = flags.length;
          break;
        }
        case "o": {
          if (profile.format !== "zstd") throw new UsageError(`invalid option -- '${flag}'`);
          const output = flags.slice(offset + 1) || args[++index];
          if (output === undefined) throw new UsageError("option '-o' requires an argument");
          result.output = output;
          result.stdout = output === "-";
          offset = flags.length;
          break;
        }
        case "C": {
          if (profile.format !== "xz") throw new UsageError(`invalid option -- '${flag}'`);
          result.xzCheck = parseXzCheck(flags.slice(offset + 1) || args[++index]);
          offset = flags.length;
          break;
        }
        case "F": {
          if (profile.format !== "xz") throw new UsageError(`invalid option -- '${flag}'`);
          const format = flags.slice(offset + 1) || args[++index];
          if (format !== "auto" && format !== "xz" && format !== "lzma" && format !== "alone" && format !== "lzip" && format !== "raw") throw new UsageError("unsupported XZ format");
          result.xzFormat = format === "alone" ? "lzma" : format;
          offset = flags.length;
          break;
        }
        case "e":
          if (profile.format !== "xz") throw new UsageError(`invalid option -- '${flag}'`);
          result.extreme = true;
          delete result.xzFilters;
          delete result.xzFilterSpec;
          break;
        case "T": {
          if (profile.format !== "xz" && profile.format !== "zstd") throw new UsageError(`invalid option -- '${flag}'`);
          const threads = flags.slice(offset + 1) || args[++index];
          if (profile.format === "xz") validateXzThreads(threads);
          else {
            if (!threads || ![...threads].every(character => character >= "0" && character <= "9") || !Number.isSafeInteger(Number(threads))) throw new UsageError("invalid thread count");
            zstdThreads = Number(threads);
          }
          offset = flags.length;
          break;
        }
        case "M": {
          if (result.zstd) {
            result.zstd.memory = parseZstdSize(flags.slice(offset + 1) || args[++index], 0xffffffff);
            offset = flags.length;
            break;
          }
          if (profile.format !== "xz") throw new UsageError(`invalid option -- '${flag}'`);
          const memory = parseXzMemory(flags.slice(offset + 1) || args[++index]);
          result.xzCompressMemory = memory;
          result.xzDecompressMemory = memory;
          offset = flags.length;
          break;
        }
        case "S": {
          if (profile.format !== "gzip" && profile.format !== "xz") throw new UsageError(`invalid option -- '${flag}'`);
          const suffix = flags.slice(offset + 1) || args[++index];
          if (suffix === undefined) throw new UsageError("option '-S' requires an argument");
          if (!suffix || suffix.includes("/")) throw new UsageError(`incorrect suffix '${suffix}'`);
          result.suffix = suffix;
          offset = flags.length;
          break;
        }
        case "c": result.stdout = true; break;
        case "v":
          if (profile.format === "zstd") {
            if (result.quiet) { result.quiet--; result.zstdVerbose ??= 0; }
            else result.zstdVerbose = (result.zstdVerbose ?? 0) + 1;
          }
          if (profile.format === "gzip") { result.gzipVerbose = true; result.quiet = 0; }
          if (profile.format === "xz") {
            if (result.quiet) result.quiet--;
            else result.xzVerbose = Math.min(2, (result.xzVerbose ?? 0) + 1);
          }
          if (profile.format === "bzip2") result.bzip2Verbose = Math.min(4, (result.bzip2Verbose ?? 0) + 1);
          break;
        case "l":
          if (profile.format === "gzip") { result.gzipList = true; result.decompress = true; result.stdout = true; break; }
          if (profile.format === "zstd") { result.zstdList = true; result.test = false; break; }
          if (profile.format !== "xz") throw new UsageError(`invalid option -- '${flag}'`);
          result.xzList = true; result.test = false; break;
        case "d":
          result.decompress = true;
          if (profile.format === "bzip2" || profile.format === "xz") result.test = false;
          delete result.xzList;
          delete result.zstdList;
          break;
        case "z":
          if (profile.format !== "bzip2" && profile.format !== "xz" && profile.format !== "zstd") {
            throw new UsageError(`invalid option -- '${flag}'`);
          }
          result.decompress = false;
          result.test = false;
          delete result.xzList;
          delete result.zstdList;
          break;
        case "s":
          if (profile.format !== "bzip2") throw new UsageError(`invalid option -- '${flag}'`);
          result.small = true;
          break;
        case "k": result.keep = true; break;
        case "f": result.force = true; break;
        case "t": result.test = true; result.decompress = true; delete result.xzList; delete result.zstdList; break;
        case "h": result.help = true; if (profile.format === "xz" || profile.format === "bzip2") return result; break;
        case "q":
          if (profile.format === "zstd" && result.zstdVerbose) { result.zstdVerbose--; break; }
          if (profile.format === "xz" && result.xzVerbose) { result.xzVerbose--; break; }
          if (profile.format === "gzip") result.gzipVerbose = false;
          result.quiet = profile.format === "gzip" || profile.format === "bzip2" ? 1 : result.quiet + 1;
          break;
        case "r":
          if (profile.format !== "gzip" && profile.format !== "zstd") throw new UsageError(`invalid option -- '${flag}'`);
          result.recursive = true;
          break;
        case "n":
        case "N":
          if (profile.format !== "gzip") throw new UsageError(`invalid option -- '${flag}'`);
          result.gzipName = flag === "N";
          break;
        default:
          if (flag >= String(profile.minimumLevel) && flag <= "9") {
            result.level = Number(flag);
            if (profile.format === "xz") { delete result.xzFilters; delete result.xzFilterSpec; }
          }
          else throw new UsageError(`invalid option -- '${flag}'`);
      }
    }
  }
  }
  }
  if (profile.format === "zstd" && zstdThreads !== 0 && zstdThreads !== 1) throw new UsageError("only --threads=0 or --threads=1 is supported by the single-threaded Zstandard codec");
  if (profile.format === "zstd" && result.level > (zstdUltra ? 22 : 19)) {
    result.level = zstdUltra ? 22 : 19;
    result.zstdLevelWarning = `Warning : compression level higher than max, reduced to ${result.level} \n`;
  }
  if (!zstdBenchmark) delete result.zstdBenchmark;
  if (result.zstdBenchmark?.end !== undefined) result.zstdBenchmark.end = Math.min(result.zstdBenchmark.end, zstdUltra ? 22 : 19);
  if (result.zstdBenchmark && (result.test || result.zstdList || result.zstdPatchFrom)) throw new UsageError("benchmarking cannot be combined with testing, listing, or patch input");
  if (result.zstdDictionary !== undefined && result.zstdPatchFrom !== undefined) throw new UsageError("-D and --patch-from cannot be combined");
  if (result.zstdTrain && (result.zstdBenchmark || result.decompress || result.test || result.zstdList || result.zstdDictionary !== undefined || result.zstdPatchFrom !== undefined)) throw new UsageError("dictionary training cannot be combined with benchmarking, decoding, listing, or dictionary input");
  if (result.zstdPatchFrom !== undefined && result.operands.length > 1) throw new UsageError("--patch-from accepts one input file");
  if (result.suffix === "" && !result.decompress) throw new UsageError("invalid suffix ''");
  if (result.small && !result.decompress) result.level = Math.min(result.level, 2);
  if (result.xzFormat === "lzip" && !result.decompress && !result.xzList) throw new UsageError("compression of lzip files is not supported");
  if (result.xzFormat === "lzma" && !result.decompress && result.xzCheck !== undefined && result.xzCheck !== 0) {
    throw new UsageError("the LZMA format supports only --check=none");
  }
  if (!result.operands.length && !result.xzFiles && !result.zstdFileLists && !result.zstdBenchmark) result.operands.push("-");
  if (result.xzList || result.zstdList || command === profile.names[2] &&
    !(profile.format === "bzip2" && result.test && result.operands.every(operand => operand === "-"))) result.stdout = true;
  if (result.xzList && result.xzFormat !== undefined && result.xzFormat !== "auto" && result.xzFormat !== "xz") throw new UsageError("--list works only on .xz files (--format=xz or --format=auto)");
  if (result.xzRobot && !result.xzList) throw new UsageError("robot mode is only supported for --list");
  return result;
  };
}

export const parseOptions = createOptionsParser(profiles);

// XZ Utils built without threading validates -T but always uses its serial
// codec. Match that mode without probing host CPUs or acquiring host workers.
function validateXzThreads(value: string | undefined): void {
  let number = value?.startsWith("+") ? value.slice(1) : value;
  while (number?.startsWith(" ") || number?.startsWith("\t")) number = number.slice(1);
  if (number !== "max" && parseXzMemory(number) > 16384) throw new UsageError("thread count must be between 0 and 16384");
}

/** Absolute XZ memory limits; host RAM percentages have no virtual-shell meaning. */
function parseXzMemory(value: string | undefined): number {
  if (!value) throw new UsageError("memory limit requires a value");
  let end = 0;
  while (end < value.length && value[end]! >= "0" && value[end]! <= "9") end++;
  const suffix = value.slice(end);
  const units = ["", "k", "m", "g"];
  const unit = suffix.toLowerCase();
  const power = units.indexOf(unit.endsWith("ib") ? unit.slice(0, -2)
    : unit.endsWith("b") || unit.endsWith("i") ? unit.slice(0, -1) : unit);
  if (!end || power < 0 || (suffix && power === 0)) throw new UsageError(`invalid memory limit '${value}'`);
  const bytes = BigInt(value.slice(0, end)) * 1024n ** BigInt(power);
  if (bytes > BigInt(Number.MAX_SAFE_INTEGER)) throw new UsageError("memory limit exceeds exact integer representation");
  return Number(bytes);
}

function parseXzCheck(value: string | undefined): number {
  const checks: Readonly<Record<string, number>> = { none: 0, crc32: 1, crc64: 4, sha256: 10 };
  const check = value !== undefined && Object.hasOwn(checks, value) ? checks[value] : undefined;
  if (check === undefined) throw new UsageError(`unsupported XZ integrity check '${value ?? ""}'`);
  return check;
}

/** XZ uses C whitespace, with no shell quoting or expansion. */
function environmentArgs(value = ""): string[] {
  const args: string[] = [];
  let word = "";
  for (const character of value) {
    if (character === "\0") break;
    if (" \t\n\r\v\f".includes(character)) {
      if (word) args.push(word);
      word = "";
    } else word += character;
  }
  if (word) args.push(word);
  return args;
}
