import { commandRuntimeIdentity, createBufferedOutput, withInputByteBudget, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { PublicDiagnostic, publicDiagnosticMessage } from "safe-bash-contracts/diagnostics";
import { writeDiagnostic } from "safe-bash-contracts/escaping";
import { define } from "safe-bash-io-engine/internal";
import { diagnostic, output } from "safe-bash-compression-engine/internal";
import { planOperands, verifyOperandDestinations } from "safe-bash-compression-engine/files";
import { createOptionsParser, formats } from "safe-bash-compression-engine/options";
import { runOperand } from "safe-bash-compression-engine/operand";
import { DecodedBudget, type CompressionCommandOptions } from "safe-bash-compression-engine/stream";
import { formatZstdListing, formatZstdVerboseListing, inspectZstd, type ZstdListing } from "./list.js";

import { loadZstdDictionary, trainDictionary } from "./dictionary.js";
import { benchmark } from "./benchmark.js";

export type { CompressionCommandOptions } from "safe-bash-compression-engine/stream";
export interface ZstdLimits { readonly maxDecodedBytes: number; }
export interface ZstdCommandsOptions extends CompressionCommandOptions {
  readonly limits?: Partial<ZstdLimits> | undefined;
  readonly replace?: boolean | undefined;
}
const version = "*** Zstandard CLI (32-bit) v1.5.7, by Yann Collet ***\n";
const names = ["zstd", "unzstd", "zstdcat"] as const;
const parseZstdOptions = createOptionsParser([{ ...formats.zstd, format: "zstd", names }]);

export function createZstdCommand(config: ZstdCommandsOptions = {}, name: typeof names[number] = "zstd"): CommandDefinition {
  const maxDecodedBytes = config.limits?.maxDecodedBytes ?? config.maxDecodedBytes;
  if (maxDecodedBytes !== undefined && maxDecodedBytes !== Infinity && (!Number.isSafeInteger(maxDecodedBytes) || maxDecodedBytes < 0)) {
    throw new RangeError("maxDecodedBytes must be a nonnegative safe integer or Infinity");
  }
  const command = define(name, async (context) => {
    const options = parseZstdOptions(name, context.args, context.env);
    if (options.zstdVersion) { await output(context, version); return { exitCode: 0 }; }
    if (options.help) {
      await output(context, `Usage: ${name} [OPTION]... [FILE]...\n-c, --stdout, --to-stdout\n-d, --decompress, --uncompress\n-r, --recursive\n--filelist FILE\n--output-dir-flat DIR\n--output-dir-mirror DIR\n-o FILE (use - for stdout)\n-D FILE (compression/decompression dictionary)\n--patch-from=FILE (reference file for a patch)\n--train [--maxdict=BYTES] [--dictID=ID] (write dictionary, or -o FILE)\n-k, --keep\n-f, --force\n-t, --test\n-l, --list (frame and size information; named files only)\n-b[LEVEL] (benchmark, default level 3)\n-eLEVEL (benchmark through LEVEL)\n-iSECONDS (minimum time per stage, default 3; 0 runs once)\n-BBYTES (independent benchmark blocks)\n-S (benchmark each file separately)\n--content-size, --no-content-size (include or omit known frame size)\n--stream-size=BYTES (pledged size for stdin)\n-1..-19, --best (level 9)\n--ultra enables levels 20..22\n--fast[=NUM] selects faster compression (default acceleration: 1)\n-q, --quiet (repeat to suppress errors)\nDefault compression level: ${options.level}.\n-v, --verbose\n-V, --version\n-h, -H, --help\nNo FILE or FILE '-' uses stdin; file output uses private VFS staging.\n`);
      return { exitCode: 0 };
    }
    for (const warning of options.zstdWarnings ?? []) await writeDiagnostic(context.stderr, warning, context.signal);
    if (options.zstdVerbose) await writeDiagnostic(context.stderr, version, context.signal);
    if (options.zstdLevelWarning && !options.quiet) await writeDiagnostic(context.stderr, options.zstdLevelWarning, context.signal);
    let plans: Awaited<ReturnType<typeof planOperands>> = [];
    let dictionaryPlans: typeof plans = [];
    try {
    let planningFailed = false;
    try {
      if (options.zstdTrain) {
        await trainDictionary(context, options);
        return { exitCode: 0 };
      }
      dictionaryPlans = await loadZstdDictionary(context, options);
      plans = await planOperands(context, options.zstdBenchmark ? { ...options, stdout: true, keep: true } : options, async error => {
        planningFailed = true;
        if (options.quiet < 2) await diagnostic(context, error);
      });
      await verifyOperandDestinations(context, [...plans, ...dictionaryPlans]);
    }
    catch (error) {
      context.signal.throwIfAborted();
      if (options.quiet < 2) throw error;
      return { exitCode: 1 };
    }
    const decodedBudget = new DecodedBudget(maxDecodedBytes);
    if (options.zstdBenchmark) {
      await benchmark(context, options, plans, decodedBudget);
      return { exitCode: planningFailed ? 1 : 0 };
    }
    let exitCode = planningFailed ? 1 : 0;
    let testedFiles = 0;
    let testedBytes = 0;
    const multipleFiles = options.operands.length > 1 || plans.length > 1;
    let listedFiles = 0;
    const totals: ZstdListing = { frames: 0, skips: 0, compressed: 0, uncompressed: 0n, knownSize: true, checksummed: true };
    const listingOutput = options.zstdList ? createBufferedOutput(context.stdout, context.signal) : undefined;
    const listingContext = listingOutput ? { ...context, stdout: listingOutput } : context;
    if (options.zstdList && !options.zstdVerbose && plans.some(plan => plan.source !== "-")) {
      await output(listingContext, "Frames  Skips  Compressed  Uncompressed  Ratio  Check  Filename\n");
    }
    for (const plan of plans) {
      try {
        if (options.zstdList) {
          const listing = await inspectZstd(context, plan);
          await output(listingContext, (options.zstdVerbose ? formatZstdVerboseListing : formatZstdListing)(listing, plan.name ?? plan.source));
          totals.frames += listing.frames;
          totals.skips += listing.skips;
          totals.compressed += listing.compressed;
          totals.uncompressed += listing.uncompressed;
          totals.knownSize &&= listing.knownSize;
          totals.checksummed &&= listing.checksummed;
          listedFiles++;
          continue;
        }
        const before = decodedBudget.size;
        const statistics = { inputBytes: 0, outputBytes: 0 };
        const warned = await runOperand(context, plan, { ...options, statistics }, decodedBudget);
        if (options.zstdVerbose && !options.test && !warned) {
          const source = plan.source === "-" ? "/*stdin*\\" : plan.name ?? plan.source;
          const destination = plan.destination ?? "/*stdout*\\";
          const summary = options.decompress ? ` ${statistics.outputBytes} bytes \n`
            : `${(statistics.inputBytes ? statistics.outputBytes / statistics.inputBytes * 100 : 0).toFixed(2)}%   (${String(statistics.inputBytes).padStart(6)} B => ${String(statistics.outputBytes).padStart(6)} B, ${destination}) \n`;
          await writeDiagnostic(context.stderr, `${source.padEnd(20)} :${summary}`, context.signal);
        }
        if (options.test && !warned) {
          testedFiles++;
          testedBytes += decodedBudget.size - before;
          if (!options.quiet && !multipleFiles) {
            const source = plan.source === "-" ? "/*stdin*\\" : options.operands[0] ?? plan.source;
            await writeDiagnostic(context.stderr, `${source.padEnd(20)}: ${testedBytes} bytes \n`, context.signal);
          }
        }
        if (warned) {
          if (!options.quiet) await diagnostic(context, new PublicDiagnostic(`${plan.source}: decompression OK, trailing garbage ignored`));
          if (exitCode === 0) exitCode = 2;
        }
      } catch (error) {
        context.signal.throwIfAborted();
        if (options.quiet < 2) await diagnostic(context, error instanceof PublicDiagnostic
          ? new PublicDiagnostic(`${plan.source === "-" ? "stdin" : plan.source}: ${publicDiagnosticMessage(error, context.onInternalError)}`)
          : error);
        exitCode = 1;
        if (decodedBudget.exceeded) break;
      }
    }
    if (options.zstdList && !options.zstdVerbose && multipleFiles && listedFiles > 0) {
      await output(listingContext, "----------------------------------------------------------------- \n" + formatZstdListing(totals, `${listedFiles} files`, totals.checksummed));
    }
    await listingOutput?.flush();
    if (options.test && !options.quiet && multipleFiles && testedFiles > 0) {
      await writeDiagnostic(context.stderr, `${testedFiles} files decompressed :   ${testedBytes} bytes total \n`, context.signal);
    }
    return { exitCode };
    } finally { await Promise.all([...plans, ...dictionaryPlans].map(plan => plan.release())); }
  });
  // Normalize the command handler's sync-or-async result for the budget lifetime.
  return { ...command, runtimeIdentity: commandRuntimeIdentity, execute: withInputByteBudget(async context => command.execute(context)) };
}

export function createZstdCommands(options: ZstdCommandsOptions = {}): readonly CommandDefinition[] {
  return names.map(name => createZstdCommand(options, name));
}

export function zstdCommands(options: ZstdCommandsOptions = {}): VirtualShellPlugin {
  const commands = createZstdCommands(options);
  return {
    name: "zstd-commands",
    setup(host) {
      if (!options.replace) {
        for (const command of commands) {
          if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
        }
      }
      for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
    },
  };
}
