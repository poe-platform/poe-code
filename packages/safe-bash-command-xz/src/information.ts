import type { CommandContext } from "safe-bash-contracts";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { loadRawCodecFactory } from "safe-bash-compression-engine/codec-loader";
import { diagnostic } from "safe-bash-compression-engine/internal";
import type { CompressionOptions } from "safe-bash-compression-engine/options";

const help = `-z, --compress                 Compress (default)
-d, --decompress, --uncompress  Decompress
-t, --test                     Test compressed integrity
-l, --list                     List .xz metadata; -v/-vv adds details
-c, --stdout, --to-stdout       Write to stdout
-k, --keep                     Keep input files
-f, --force                    Replace output files
-0..-9, --fast, --best          Compression preset (default: 6)
-e, --extreme                  Use extra compression effort
-T, --threads=NUM              Validate thread count; codec runs serially
-F, --format=FORMAT            auto, xz, lzma (alone), lzip, or raw
-C, --check=CHECK              none, crc32, crc64, or sha256
-S, --suffix=SUFFIX            Override output suffix
    --files[=FILE]             Read newline-delimited names (default: stdin)
    --files0[=FILE]            Read NUL-delimited names (default: stdin)
-q, --quiet                    Suppress warnings; repeat for errors
-v, --verbose                  Report sizes; repeat for filters and memory
-h, --help                     Show help
-H, --long-help                Show all options
-V, --version                  Show XZ/liblzma version
    --robot                   Machine-readable list/version/memory output
    --info-memory             Show virtual runtime memory limits
`;
const advancedHelp = `-M, --memlimit=LIMIT           Set compression and decompression limits
    --memlimit-compress=LIMIT  Set compression memory limit
    --memlimit-decompress=LIMIT Set decompression memory limit
    --memlimit-mt-decompress=LIMIT Validate unused threaded soft limit
    --no-adjust               Fail instead of reducing the dictionary
    --single-stream           Decode only the first stream
    --ignore-check            Skip integrity-check verification
    --no-sparse, --no-warn     Dense output; ignore warning exit status
    --block-size=SIZE          Split .xz output into blocks
    --block-list=SIZES         Set block sizes
    --flush-timeout=MSEC       Flush supported filters while streaming
    --lzma1[=OPTS], --lzma2[=OPTS], --delta[=OPTS]
    --x86[=OPTS], --arm[=OPTS], --armthumb[=OPTS], --arm64[=OPTS]
    --powerpc[=OPTS], --ia64[=OPTS], --sparc[=OPTS], --riscv[=OPTS]
    --filters=FILTERS         Set a filter chain or preset
    --filters1=FILTERS .. --filters9=FILTERS  Define block filter chains
    --filters-help            Describe compiled filters and their options
`;

export async function information(context: CommandContext, options: CompressionOptions): Promise<string> {
  if (options.help || options.xzMessage === "long-help") return `Usage: ${context.command} [OPTION]... [FILE]...\n${help}${options.xzMessage === "long-help" ? advancedHelp : ""}
Options are read from XZ_DEFAULTS, then XZ_OPT, then the command line.
No FILE or FILE '-' uses stdin; filename lists treat '-' as a literal name.
Files stay inside the virtual filesystem; output uses private staging.
`;
  if (options.xzMessage === "info-memory") {
    const compress = options.xzCompressMemory ?? 0;
    const decompress = options.xzDecompressMemory ?? 0;
    if (options.xzRobot) return `0\t${compress}\t${decompress}\t0\t0\t1\n`;
    const limit = (bytes: number) => bytes ? `${Math.ceil(bytes / 1024 ** 2)} MiB (${bytes} B)` : "Disabled";
    return `Hardware information:\n  Physical memory: unavailable in the virtual runtime\n  Number of processor threads: 1\n\nMemory usage limits:\n  Compression: ${limit(compress)}\n  Decompression: ${limit(decompress)}\n  Multi-threaded decompression: Disabled\n  Default for -T0: Disabled\n`;
  }
  const module = (await loadRawCodecFactory("xz"))({});
  try {
    context.signal.throwIfAborted();
    module._initialize?.();
    if (module.bridge_xz_info?.(0, options.xzMessage === "version" ? 0 : 1, 0) !== 0) throw new PublicDiagnostic("unable to read liblzma information");
    const text = new TextDecoder().decode(new Uint8Array(module.memory.buffer, module.bridge_output(), module.bridge_produced()));
    if (options.xzMessage === "version") {
      const [major, minor, patch] = text.split(".").map(Number);
      const version = major! * 10000000 + minor! * 10000 + patch! * 10 + 2;
      return options.xzRobot ? `XZ_VERSION=${version}\nLIBLZMA_VERSION=${version}\n` : `xz (XZ Utils) ${text}\nliblzma ${text}\n`;
    }
    return `${options.xzRobot ? "" : "Supported filters and options:\n"}${text}\n`;
  } finally { module.bridge_destroy(); }
}

export async function filterDiagnostics(context: CommandContext, options: CompressionOptions): Promise<void> {
  const module = (await loadRawCodecFactory("xz"))({});
  try {
    context.signal.throwIfAborted();
    module._initialize?.();
    const spec = options.xzFilterSpec ?? options.xzFilters?.join(" ") ?? `${options.level}${options.extreme ? "e" : ""}`;
    const bytes = new TextEncoder().encode(spec + "\0");
    if (bytes.length > 65536) throw new PublicDiagnostic("filter options exceed codec buffer");
    new Uint8Array(module.memory.buffer, module.bridge_input(), bytes.length).set(bytes);
    if (module.bridge_xz_info?.(module.bridge_input(), 2, Number(options.xzFormat === "lzma")) !== 0) throw new PublicDiagnostic("invalid filter options");
    const memory = new DataView(module.memory.buffer, module.bridge_output(), 16);
    const encoder = Math.ceil(memory.getFloat64(0, true) / 1024 ** 2);
    const decoder = Math.ceil(memory.getFloat64(8, true) / 1024 ** 2);
    const filters = new TextDecoder().decode(new Uint8Array(module.memory.buffer, module.bridge_output() + 16, module.bridge_produced() - 16));
    await diagnostic(context, new PublicDiagnostic(`Filter chain: ${filters}`));
    const limit = options.xzCompressMemory;
    await diagnostic(context, new PublicDiagnostic(`${encoder} MiB of memory is required. ${limit ? `The limit is ${limit < 1024 ** 2 ? `${limit} B` : `${Math.ceil(limit / 1024 ** 2)} MiB`}.` : "The limiter is disabled."}`));
    await diagnostic(context, new PublicDiagnostic(`Decompression will need ${decoder} MiB of memory.`));
  } finally { module.bridge_destroy(); }
}

export function progress(name: string, options: CompressionOptions): string {
  const { inputBytes, outputBytes } = options.statistics!;
  const compressed = options.decompress ? inputBytes : outputBytes;
  const uncompressed = options.decompress ? outputBytes : inputBytes;
  const size = (bytes: number) => {
    const units = ["B", "KiB", "MiB", "GiB", "TiB"];
    let unit = 0;
    while (bytes >= 10000 && unit < units.length - 1) { bytes /= 1024; unit++; }
    return `${unit ? bytes.toFixed(1) : bytes} ${units[unit]}`;
  };
  const ratio = uncompressed ? compressed / uncompressed : Infinity;
  return `${name === "-" ? "(stdin)" : name}: ${size(compressed)} / ${size(uncompressed)} ${ratio > 9.999 ? "> 9.999" : `= ${ratio.toFixed(3)}`}\n`;
}
