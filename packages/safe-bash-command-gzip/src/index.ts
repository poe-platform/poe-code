import { FsError, commandRuntimeIdentity, withInputByteBudget } from "safe-bash-contracts";
import { planOperands } from "safe-bash-compression-engine/files";
import { MultipleZipEntriesError } from "safe-bash-compression-engine/errors";
import { runOperand } from "safe-bash-compression-engine/operand";
import { parseOptions,profiles } from "safe-bash-compression-engine/options";
import { DecodedBudget,type CompressionCommandOptions } from "safe-bash-compression-engine/stream";
import type { CommandDefinition,VirtualShellPlugin } from "safe-bash-contracts";
import { PublicDiagnostic, publicDiagnosticMessage } from "safe-bash-contracts/diagnostics";
import { writeDiagnostic } from "safe-bash-contracts/escaping";
import { builtInDirectContextExecutors,define,diagnostic,output,pathOf } from "safe-bash-io-engine/internal";
import { gzipListEntry, gzipListName, gzipRatio, printGzipListEntry } from "./list.js";
export interface GzipLimits { readonly maxDecodedBytes: number; }
export interface GzipCommandsOptions extends CompressionCommandOptions { readonly replace?: boolean; }
export function createGzipCommands(config: GzipCommandsOptions = {}): readonly CommandDefinition[] {
  const maxDecodedBytes = config.maxDecodedBytes;
  if (maxDecodedBytes !== undefined && maxDecodedBytes !== Infinity && (!Number.isSafeInteger(maxDecodedBytes) || maxDecodedBytes < 0)) {
    throw new RangeError("maxDecodedBytes must be a nonnegative safe integer or Infinity");
  }
  const commands = profiles.filter(profile => profile.format === "gzip").flatMap(profile => profile.names.map((name) => {
    const command = define(name, async (context) => {
    const level = gzipEnvironmentLevel(context.env.GZIP);
    const options = parseOptions(name, level === undefined ? context.args : [`-${level}`, ...context.args]);
    if (options.gzipLicense) {
      await output(context, 'Safe Bash gzip (gzip, gunzip, zcat)\nCopyright (c) 2026 Poe Platform\nMIT License: permission to use, copy, modify, and distribute this software.\nThe software is provided "AS IS", without warranty of any kind.\nSee the package LICENSE for the full terms.\n');
      return { exitCode: 0 };
    }
    if (options.help) {
      await output(context, `Usage: ${name} [OPTION]... [FILE]...\n-c, --stdout, --to-stdout\n-d, --decompress, --uncompress\n-k, --keep\n-f, --force\n-t, --test\n-l, --list\n-v, --verbose (ratios, file results, and detailed listings)\n${options.format === "zstd" ? "-1..-9, --best\nHigher levels and --fast[=NUM] are unsupported by the bounded codec.\n" : "-1..-9, --fast, --best\n"}${options.format === "zstd" ? "-q, --quiet (repeat to suppress errors)\n" : ""}${options.format === "gzip" ? "-q, --quiet (suppress warnings)\n-r, --recursive (traverse directories without following symlinks)\n-n, --no-name (omit or ignore saved name and timestamp)\n-N, --name (save or restore name and timestamp)\n" : `Default compression level: ${options.level}.\n`}-L, --license\n-h, --help\nNo FILE or FILE '-' uses stdin; file output uses private VFS staging.\n`);
      return { exitCode: 0 };
    }
    let plans: Awaited<ReturnType<typeof planOperands>> = [];
    try {
    let planningFailed = false;
    try {
      plans = await planOperands(context, options, async error => {
        planningFailed = true;
        if (options.quiet < 2) await diagnostic(context, error);
      });
    }
    catch (error) {
      context.signal.throwIfAborted();
      if (options.quiet < 2) throw error;
      return { exitCode: 1 };
    }
    const decodedBudget = new DecodedBudget(maxDecodedBytes);
    let exitCode = planningFailed ? 1 : 0;
    let listed = 0;
    const totals = { compressed: 0, uncompressed: 0, overhead: 0 };
    for (const plan of plans) {
      const source = plan.source === "-" ? "stdin" : plan.source;
      try {
        if (options.gzipList) {
          const entry = await gzipListEntry(context, plan, decodedBudget, options.gzipName);
          if (!listed && !options.quiet) await output(context, `${options.gzipVerbose ? "method  crc     date  time  " : ""}         compressed        uncompressed  ratio uncompressed_name\n`);
          await printGzipListEntry(context, entry, gzipListName(plan, options.suffix, "name" in entry ? entry.name : undefined), options.gzipVerbose);
          listed++;
          totals.compressed += entry.compressed;
          totals.uncompressed += entry.uncompressed;
          // GNU's totals ratio subtracts the last input's header/trailer size.
          totals.overhead = entry.overhead;
          continue;
        }
        const statistics = { inputBytes: 0, outputBytes: 0, gzipOverhead: 0 };
        const warned = await runOperand(context, plan, options.gzipVerbose ? { ...options, statistics } : options, decodedBudget);
        if (warned) {
          if (!options.quiet) await diagnostic(context, new PublicDiagnostic(`${source}: decompression OK, trailing garbage ignored`));
          if (exitCode === 0) exitCode = 2;
        }
        if (options.gzipVerbose && (plan.source !== "-" || !options.decompress || options.test)) {
          const label = plan.name ?? options.operands.find(operand => pathOf(context, operand) === plan.source) ?? plan.source;
          const destination = plan.destination ? label.slice(0, label.lastIndexOf("/") + 1) + plan.destination.slice(plan.destination.lastIndexOf("/") + 1) : "stdout";
          const compressed = options.decompress ? statistics.inputBytes : statistics.outputBytes;
          const uncompressed = options.decompress ? statistics.outputBytes : statistics.inputBytes;
          const result = options.test ? " OK" : gzipRatio(compressed, uncompressed, statistics.gzipOverhead);
          const replacement = options.test || plan.source === "-" ? "" : ` -- ${options.keep && plan.destination ? "created" : "replaced with"} ${destination}`;
          await writeDiagnostic(context.stderr, `${plan.source === "-" ? "" : `${label}:\t`}${result}${replacement}\n`, context.signal);
        }
      } catch (error) {
        context.signal.throwIfAborted();
        if (error instanceof FsError && error.code === "EPIPE") throw error;
        if (error instanceof MultipleZipEntriesError) {
          if (plan.destination || !options.quiet) await diagnostic(context, new PublicDiagnostic(
            `${source} ${error.message}${plan.destination ? " -- unchanged" : "--rest ignored"}`));
          if (plan.destination) exitCode = 1;
          else if (exitCode === 0) exitCode = 2;
          continue;
        }
        if (options.quiet < 2) await diagnostic(context, error instanceof PublicDiagnostic
          ? new PublicDiagnostic(`${source}: ${publicDiagnosticMessage(error, context.onInternalError)}`)
          : error);
        exitCode = 1;
        if (decodedBudget.exceeded) break;
      }
    }
    if (options.operands.length > 1 && totals.compressed > 0 && totals.uncompressed > 0 && !options.quiet) await printGzipListEntry(context, totals, "(totals)", options.gzipVerbose);
    return { exitCode };
    } finally { await Promise.all(plans.map(plan => plan.release())); }
  });
    return { ...command, runtimeIdentity: commandRuntimeIdentity, execute: withInputByteBudget(async context => command.execute(context)) };
  }));
  if (maxDecodedBytes === undefined || maxDecodedBytes === Infinity) {
    for (const c of commands) builtInDirectContextExecutors.add(c.execute);
  }
  return commands;
}
export function createGzipCommand(options: GzipCommandsOptions = {}): CommandDefinition { return createGzipCommands(options)[0]!; }
export function gzipCommands(options: GzipCommandsOptions = {}): VirtualShellPlugin {
 const commands = createGzipCommands(options);
 return { name: "gzip-commands", setup(host) {
 if (!options.replace) for (const command of commands) if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
 for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
 } };
}

// GNU gzip 1.14: only performance options from GZIP take effect. Parse just
// the supported levels, retaining getopt argument consumption for -b/-S.
function gzipEnvironmentLevel(value = ""): string | undefined {
  let level: string | undefined;
  let skipArgument = false;
  for (let start = 0; start < value.length;) {
    if (value[start] === "\0") break;
    if (value[start] === " " || value[start] === "\t") { start++; continue; }
    let end = start;
    while (end < value.length && value[end] !== " " && value[end] !== "\t" && value[end] !== "\0") end++;
    const argument = value.slice(start, end);
    start = end;
    if (skipArgument) { skipArgument = false; continue; }
    if (argument === "--") break;
    if (argument.startsWith("--")) {
      if (argument === "--fast") level = "1";
      else if (argument === "--best") level = "9";
      else if (argument === "--suffix" || argument === "--bits") skipArgument = true;
    } else if (argument.startsWith("-")) {
      for (let index = 1; index < argument.length; index++) {
        const flag = argument[index]!;
        if (flag === "b" || flag === "S") {
          skipArgument = index + 1 === argument.length;
          break;
        }
        if (flag >= "1" && flag <= "9") level = flag;
      }
    }
  }
  return level;
}
