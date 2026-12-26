import packageMetadata from "../package.json" with { type: "json" };
import {
  commandRuntimeIdentity, getCommandArguments,
  type CommandDefinition, type VirtualShellPlugin,
} from "safe-bash-contracts";
import { shellValueByteLength } from "safe-bash-contracts/value";
import { escapeText, quoteShellOperand, writeDiagnostic } from "safe-bash-contracts/escaping";

export interface StdbufLimits {
  readonly maxArgumentBytes: number;
}

export interface StdbufCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: Partial<StdbufLimits>;
}

function sizeError(mode: string, unicode: boolean): string | undefined {
  const invalid = `invalid mode '${unicode ? mode : escapeText(mode, "display").replaceAll("'", "\\'")}'`;
  const maxSize = 18446744073709551615n;
  let end = 0;
  const signed = mode[end] === "+";
  if (signed) end++;
  const start = end;
  while (end < mode.length && mode[end]! >= "0" && mode[end]! <= "9") end++;
  if (end === start && (signed || end === mode.length)) return invalid;
  // Buffer sizes are validated only; the virtual shell never allocates them.
  let size = end === start ? 1n : 0n;
  for (let index = start; index < end; index++) {
    size = size * 10n + BigInt(mode[index]!);
    if (size > maxSize) break;
  }
  const suffix = mode.slice(end);
  let multiplier = 1n;
  if (suffix) {
    const power = "KMGTPEZYRQ".indexOf(suffix[0] === "k" ? "K" : suffix[0]!) + 1;
    if (!power || !["", "B", "iB"].includes(suffix.slice(1))) {
      // A bad suffix retains strtoumax's errno when the digits overflowed.
      return invalid + (size > maxSize ? ": Numerical result out of range" : "");
    }
    multiplier = (suffix.slice(1) === "B" ? 1000n : 1024n) ** BigInt(power);
  }
  if (size * multiplier > maxSize) return `${invalid}: Value too large for defined data type`;
}

export function createStdbufCommand(options: StdbufCommandsOptions = {}): CommandDefinition {
  const maxArgumentBytes = options.limits?.maxArgumentBytes ?? Infinity;
  if (maxArgumentBytes !== Infinity && (!Number.isSafeInteger(maxArgumentBytes) || maxArgumentBytes < 1)) {
    throw new RangeError("maxArgumentBytes must be positive");
  }
  return {
    name: "stdbuf",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context) {
      context.signal.throwIfAborted();
      const fail = async (message: string, usage = false) => {
        await writeDiagnostic(context.stderr, `stdbuf: ${message}\n`
          + (usage ? "Try 'stdbuf --help' for more information.\n" : ""), context.signal);
        return { exitCode: 125 };
      };
      const arguments_ = getCommandArguments(context);
      let bytes = 0;
      for (const value of arguments_.values) {
        bytes += shellValueByteLength(value);
        if (bytes > maxArgumentBytes) return fail("argument byte limit exceeded");
      }
      const args = arguments_.args;
      let offset = 0;
      let hasMode = false;
      while (offset < args.length) {
        const arg = args[offset]!;
        if (arg === "--") { offset++; break; }
        if (arg === "-" || !arg.startsWith("-")) break;
        const equals = arg.indexOf("=");
        const option = equals < 0 ? arg : arg.slice(0, equals);
        const information = option.length > 2 && ["--help", "--version"].find(name => name.startsWith(option));
        if (information) {
          if (equals >= 0) return fail(`option '${information}' doesn't allow an argument`, true);
          await writeDiagnostic(context.stdout, information === "--help"
            ? `Usage: stdbuf OPTION... COMMAND [ARG]...
Validate buffering modes and run COMMAND; virtual streams are unchanged.

Mandatory arguments to long options are mandatory for short options too.
  -i, --input=MODE   request standard input stream buffering
  -o, --output=MODE  request standard output stream buffering
  -e, --error=MODE   request standard error stream buffering
      --help        display this help and exit
      --version     output version information and exit

If MODE is 'L' the corresponding stream is requested to be line buffered.
This option is invalid with standard input.
If MODE is '0' the corresponding stream is requested to be unbuffered.
Otherwise MODE requests a fully buffered stream with a size of MODE bytes.
MODE is a number which may be followed by one of the following suffixes:
KB 1000, K 1024, MB 1000*1000, M 1024*1024, and so on for G,T,P,E,Z,Y,R,Q.
Binary prefixes can be used, too: KiB=K, MiB=M, and so on.

Exit status:
  125  if stdbuf itself fails
  126  if COMMAND is found but cannot be invoked
  127  if COMMAND cannot be found
  otherwise the exit status of COMMAND
`
            : `stdbuf (safe-bash) ${packageMetadata.version}\n`, context.signal);
          return { exitCode: 0 };
        }
        let stream: string;
        let mode: string | undefined;
        if (arg.startsWith("--")) {
          const prefix = option.slice(2);
          const name = prefix && ["input", "output", "error"].find(name => name.startsWith(prefix));
          if (!name) return fail(`unrecognized option '${arg}'`, true);
          stream = name[0]!;
          mode = equals < 0 ? args[++offset] : arg.slice(equals + 1);
        } else {
          stream = String.fromCodePoint(arg.codePointAt(1)!);
          if (!["i", "o", "e"].includes(stream)) return fail(`invalid option -- '${stream}'`, true);
          mode = arg.length === 2 ? args[++offset] : arg.slice(2);
        }
        if (mode === undefined) return fail(arg.startsWith("--")
          ? `option '${arg}' requires an argument` : `option requires an argument -- '${stream}'`, true);
        let start = 0;
        while (start < mode.length && " \t\n\r\v\f".includes(mode[start]!)) start++;
        mode = mode.slice(start);
        if (mode.startsWith("L") && stream === "i") return fail("line buffering standard input is meaningless", true);
        if (mode !== "L") {
          const locale = context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG || "C";
          const error = sizeError(mode, /utf-?8/i.test(locale));
          if (error !== undefined) return fail(error);
        }
        hasMode = true;
        offset++;
      }
      const command = args[offset];
      if (command === undefined) return fail("missing operand", true);
      if (!hasMode) return fail("you must specify a buffering mode option", true);
      if (!context.invoke) return fail("command invocation is unavailable");
      const argumentValues = arguments_.slice(offset + 1);
      return context.invoke(command, argumentValues.args, {
        argumentValues, externalInvocation: true, signal: context.signal,
        onLaunchFailure: reason => writeDiagnostic(context.stderr, `stdbuf: failed to run command ${quoteShellOperand(command)}: ${reason}\n`, context.signal),
        stdin: context.stdin, stdout: context.stdout, stderr: context.stderr,
        ...(context.stdinIsDefault === undefined ? {} : { stdinIsDefault: context.stdinIsDefault }),
      });
    },
  };
}

export function createStdbufCommands(options: StdbufCommandsOptions = {}): readonly CommandDefinition[] {
  return [createStdbufCommand(options)];
}

export function stdbufCommands(options: StdbufCommandsOptions = {}): VirtualShellPlugin {
  const commands = createStdbufCommands(options);
  return {
    name: "stdbuf-commands",
    setup(host) {
      if (!options.replace) for (const command of commands) {
        if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
      }
      for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
    },
  };
}
