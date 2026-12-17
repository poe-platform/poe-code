import { commandRuntimeIdentity, getCommandArguments, toByteSource, withInputByteBudget, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { collect, define, input, output, pathOf } from "safe-bash-io-engine/internal";
import { type GzipHelperOptions } from "safe-bash-compression-engine/decoded-input";
import { createGrepCommand, type GrepCommandsOptions } from "safe-bash-command-grep";
import { GREP_SHORT_OPTIONS, GREP_LONG_OPTIONS, normalizeGrepArguments } from "safe-bash-command-grep/grep";
import { decodedInput } from "safe-bash-compression-engine/decoded-input";
import { options as parseOptions, diagnostic, UsageError } from "safe-bash-io-engine/internal";
import { statFusePath } from "@poe-code/safe-fs/runtime-core";

export interface ZgrepLimits { readonly maxDecodedBytes: number; }
export interface ZgrepCommandsOptions extends GzipHelperOptions, GrepCommandsOptions {}

// gzip checks pattern sources in order, deferring regular files and regexes to grep.
async function informationOption(args: readonly string[], stopAtOperand: boolean, patternFile: (file: string, index: number, prefix: string) => Promise<void>): Promise<"--help" | "--version" | undefined> {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--" || stopAtOperand && (!arg.startsWith("-") || arg === "-")) break;
    if (arg.startsWith("--")) {
      const name = arg.slice(2);
      if (name && "help".startsWith(name)) return "--help";
      if (name && "version".startsWith(name)) return "--version";
      if (name.startsWith("di") || name.startsWith("rec") || name.startsWith("exc") || name.startsWith("inc") || name.startsWith("nu")) throw new UsageError(`option ${arg} is not supported by zgrep`);
      if (name.startsWith("file=")) await patternFile(name.slice(5), index, "--file=");
      if (name === "file" && args[index + 1] !== undefined) await patternFile(args[index + 1]!, index + 1, "");
      if (!name.includes("=") && (name.startsWith("binary-") || name === "file" || name.startsWith("la") || name.startsWith("ma") || name.startsWith("reg"))) index++;
    } else if (arg.startsWith("-")) {
      for (let offset = 1; offset < arg.length; offset++) {
        const flag = arg[offset]!;
        if (flag === "r" || flag === "R" || flag === "d" || flag === "z" || flag === "Z") throw new UsageError(`option -${flag} is not supported by zgrep`);
        if (flag === "V") return "--version";
        if (flag === "f") {
          const file = arg.slice(offset + 1) || args[index + 1];
          if (file !== undefined) await patternFile(file, offset < arg.length - 1 ? index : index + 1, offset < arg.length - 1 ? arg.slice(0, offset + 1) : "");
        }
        if ("ABCDXdefm".includes(flag)) {
          if (offset === arg.length - 1) index++;
          break;
        }
        if (!"0123456789EFGHIKLPRTUVZabchilnoqrsuvwxyz".includes(flag)) break;
      }
    }
  }
  return undefined;
}

export function createZgrepCommand(options: ZgrepCommandsOptions = {}): CommandDefinition {
  const grep = createGrepCommand(options);
  const command = define("zgrep", async context => {
    const carrier = getCommandArguments(context);
    const stopAtOperand = context.env.POSIXLY_CORRECT !== undefined;
    const patternChunks: Uint8Array[] = [];
    const searchValues = [...carrier.values];
    let patternBytes = 0, hasStdinPatterns = false;
    const information = await informationOption(context.args, stopAtOperand, async (file, index, prefix) => {
      if (file !== "-" && (await statFusePath(context.fs, pathOf(context, file), {signal: context.signal})).type === "file") return;
      if (file !== "-" || !hasStdinPatterns) {
        const bytes = await collect(input(context, file), context.signal, (options.maxPatternBytes ?? Infinity) - patternBytes);
        patternChunks.push(bytes);
        patternBytes += bytes.length;
      }
      if (file === "-") hasStdinPatterns = true;
      searchValues[index] = prefix + "-";
    });
    // GNU zgrep's temporary-pattern cleanup exits with 2 after information.
    const informationExitCode = patternChunks.length ? 2 : 0;
    if (information === "--help") {
      await output(context, `Usage: zgrep [OPTION]... PATTERN [FILE]...
Search gzip-compressed or plain files for lines matching PATTERN.
With no FILE, or FILE -, read standard input.

  -E, --extended-regexp     Use extended regular expressions
  -F, --fixed-strings       Use fixed strings
  -e, --regexp=PATTERN      Add a pattern (repeatable)
  -f, --file=FILE           Read patterns from FILE
  -i, --ignore-case         Ignore case distinctions
  -v, --invert-match        Select nonmatching lines
  -w, --word-regexp         Match whole words
  -x, --line-regexp         Match whole lines
  -n, --line-number         Print line numbers
  -H, --with-filename       Print filenames
  -h, --no-filename         Suppress filenames
  -o, --only-matching       Print only matching parts
  -c, --count               Print matching line counts
  -l, --files-with-matches  Print filenames with matches
  -L, --files-without-match Print filenames without matches
  -q, --quiet, --silent     Suppress normal output
  -m, --max-count=NUM       Stop after NUM selected lines per file
  -A, --after-context=NUM   Print NUM lines after selected lines
  -B, --before-context=NUM  Print NUM lines before selected lines
  -C, --context=NUM         Print NUM lines before and after selected lines
      --help                Display this help and exit
  -V, --version             Display implementation information and exit
      --                    End options

Recursive, directory and device traversal are not supported.
Include/exclude filters and NUL delimiters (-z/-Z) are also unsupported.
Exit status: 0 when a line is selected, 1 when none is selected, 2 on error.
Regular expression support depends on the configured regex executor.
`);
      return {exitCode: informationExitCode};
    }
    if (information) {
      const args = carrier.withValues([information]);
      const result = await grep.execute({...context, args: args.args, argumentValues: args});
      return {...result, exitCode: result.exitCode || informationExitCode};
    }
    const operands: number[] = [];
    const parsed = parseOptions(normalizeGrepArguments(context.args), GREP_SHORT_OPTIONS, GREP_LONG_OPTIONS, stopAtOperand, index => operands.push(index));
    if (parsed.flags.has("help") || parsed.flags.has("V")) return grep.execute(context);
    for (const flag of ["r", "R", "d", "Z"]) if (parsed.flags.has(flag)) throw new UsageError(`option -${flag} is not supported by zgrep`);
    if (!parsed.flags.has("e") && !parsed.flags.has("f")) {
      if (!operands.length) throw new UsageError("missing pattern");
      operands.shift();
    }
    const fileIndices = new Set(operands);
    const search = carrier.withValues(searchValues).select(context.args.map((_, index) => index).filter(index => !fileIndices.has(index)));
    const files = operands.length ? operands.map(index => context.args[index]!) : ["-"];
    // GNU zgrep concatenates consumable pattern sources into one reusable file.
    const searchCommand = patternChunks.length
      ? createGrepCommand(options, { async *[Symbol.asyncIterator]() { yield* patternChunks; } })
      : grep;
    const decode = decodedInput(context, options);
    const zeroCount = Number(parsed.values.get("m")?.at(-1)) === 0;
    const listFiles = parsed.flags.has("l") || parsed.flags.has("L");
    let status = 1;
    for (const file of files) {
      try {
        let result = 1;
        const prefix = [...(files.length > 1 ? ["-H"] : []), ...(zeroCount || listFiles ? ["-q"] : []), `--label=${file === "-" ? "(standard input)" : file}`];
        const args = carrier.withValues(prefix).concat(search);
        const { stdinInput: ignoredStdinInput, ...rest } = context;
        const stdin = hasStdinPatterns && file === "-" ? toByteSource("") : (async function* () {
          try {
            yield* decode(file);
          } catch (error) {
            context.signal.throwIfAborted();
            // gzip diagnostics are independent of grep's --no-messages option.
            await diagnostic(context, error);
            status = 2;
          }
        })();
        result = (await searchCommand.execute({ ...rest, args: args.args, argumentValues: args, stdin, stdinIsDefault: false })).exitCode;
        if (parsed.flags.has("l") ? result === 0 : parsed.flags.has("L") && result === 1) {
          await output(context, file + "\n");
        }
        if (result < 2) {
          // grep can exit without pulling input; gzip must still open and decode it.
          for await (const ignoredChunk of stdin) break;
        }
        if (result > 1) status = 2;
        else if (result === 0 && status !== 2) status = 0;
      } catch (error) {
        context.signal.throwIfAborted();
        await diagnostic(context, error);
        status = 2;
      }
    }
    return { exitCode: status };
  }, 2);
  return { ...command, runtimeIdentity: commandRuntimeIdentity, execute: withInputByteBudget(async context => command.execute(context)) };
}

export function createZgrepCommands(options: ZgrepCommandsOptions = {}): readonly CommandDefinition[] {
  return [createZgrepCommand(options)];
}

export function zgrepCommands(options: ZgrepCommandsOptions = {}): VirtualShellPlugin {
  const commands = createZgrepCommands(options);
  return { name: "zgrep-commands", setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
