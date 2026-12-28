import {
  commandRuntimeIdentity,
  getCommandArguments,
  writeBytes,
  type ByteSink,
  type CommandContext,
  type CommandDefinition,
  type CommandResult,
  type VirtualShellPlugin,
} from "safe-bash-contracts";
import { shellValueByteLength } from "safe-bash-contracts/value";

export interface NprocLimits {
  readonly maxArgumentBytes: number;
}

export interface NprocCommandsOptions {
  readonly replace?: boolean | undefined;
  readonly processors?: number | undefined;
  readonly limits?: Partial<NprocLimits> | undefined;
}

export type NprocOptions = NprocCommandsOptions;

export function settings(options: NprocCommandsOptions = {}): NprocLimits {
  const limits: NprocLimits = {
    maxArgumentBytes: options.limits?.maxArgumentBytes ?? Infinity,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) {
      throw new RangeError(`${name} must be a positive safe integer or Infinity`);
    }
  }
  return limits;
}

const HELP_TEXT = `Usage: nproc [OPTION]...
Print the number of processing units available to the current process,
which may be less than the number of online processors (Sandbox VFS-ish/GNU).

      --all      print the number of installed processors
      --ignore=N  if possible, exclude N processing units
      --help     display this help and exit
      --version  output version information and exit

GNU coreutils online help: <https://www.gnu.org/software/coreutils/>
Report any translation bugs to <https://translationproject.org/team/>
Full documentation <https://www.gnu.org/software/coreutils/nproc>
or available locally via: info '(coreutils) nproc invocation'
`;

const VERSION_TEXT = `nproc (Sandbox VFS-ish/GNU coreutils) 9.7
Packaged by Safe-Bash (Sandbox VFS-ish/GNU runtime)
`;

const ULONG_MAX = 18446744073709551615n;

async function writeOutput(context: CommandContext, sink: ByteSink, text: string): Promise<void> {
  const encoder = new TextEncoder();
  // Retain writeText's bounded scratch size without splitting surrogate pairs.
  for (let start = 0; start < text.length;) {
    context.signal.throwIfAborted();
    let end = Math.min(start + 16_384, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
    let bytes = 0;
    for (let i = start; i < end; i++) {
      const code = text.codePointAt(i)!;
      bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
      if (code > 0xffff) i++;
    }
    let release = context.memoryBudget?.reserve(bytes);
    try {
      context.signal.throwIfAborted();
      const chunk = encoder.encode(text.slice(start, end));
      await writeBytes({ write(chunk) {
        const pending = sink.write(chunk);
        // An aborted command returns promptly; the sink still borrows its buffer.
        const retire = release;
        release = undefined;
        return Promise.resolve(pending).finally(retire);
      } }, chunk, context.signal);
    } finally { release?.(); }
    start = end;
  }
}

// Call only after validating the full decimal token. Preserve overflow for the
// caller to clamp or reject without constructing an arbitrarily large integer.
function parseBoundedDecimal(value: string): bigint {
  const start = value.search(/[1-9]/);
  if (start === -1) return 0n;
  if (value.length - start > 20) return ULONG_MAX + 1n;
  return BigInt(value.slice(start));
}

function parseOmpPositiveInt(raw: string | undefined): bigint | undefined {
  // C-locale whitespace only; stop at the first comma without allocating the list.
  const first = raw?.match(/^[ \t\n\v\f\r]*([0-9]+)[ \t\n\v\f\r]*(?:,|$)/)?.[1];
  if (first === undefined) return undefined;
  const val = parseBoundedDecimal(first);
  if (val === 0n) return undefined;
  return val > ULONG_MAX ? ULONG_MAX : val;
}

export function createNprocCommand(options: NprocCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  const defaultProcessors = options.processors ?? 4;
  if (!Number.isSafeInteger(defaultProcessors) || defaultProcessors < 1) {
    throw new RangeError("processors must be a positive safe integer");
  }
  return {
    name: "nproc",
    description: "Print the number of processing units available (Sandbox VFS-ish/GNU)",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context: CommandContext): Promise<CommandResult> {
      context.signal.throwIfAborted();
      context.checkBudget?.();
      let argBytes = 0;
      const values = context.argumentValues === undefined ? context.args : getCommandArguments(context).values;
      for (const arg of values) {
        if (typeof arg === "string") {
          for (const character of arg) {
            const codePoint = character.codePointAt(0)!;
            argBytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
            if (argBytes > limits.maxArgumentBytes) break;
          }
        } else {
          argBytes += shellValueByteLength(arg);
        }
        if (argBytes > limits.maxArgumentBytes) {
          await writeOutput(context, context.stderr, "nproc: argument budget exceeded\n");
          return { exitCode: 1 };
        }
      }

      let all = false;
      let ignore = 0n;
      let endOfOptions = false;
      let operand: string | undefined;

      for (let i = 0; i < context.args.length; i++) {
        const arg = context.args[i]!;
        if (!endOfOptions && arg === "--") {
          endOfOptions = true;
          continue;
        }
        if (endOfOptions || !arg.startsWith("-") || arg === "-") {
          operand ??= arg;
          if (context.env.POSIXLY_CORRECT !== undefined) endOfOptions = true;
          continue;
        }
        const equals = arg.indexOf("=");
        const name = equals === -1 ? arg : arg.slice(0, equals);
        const option = name.length > 2 && arg.startsWith("--")
          ? ["--all", "--ignore", "--help", "--version"].find(candidate => candidate.startsWith(name))
          : undefined;
        if (option !== undefined && option !== "--ignore" && equals !== -1) {
          await writeOutput(context, context.stderr, `nproc: option '${name}' doesn't allow an argument\nTry 'nproc --help' for more information.\n`);
          return { exitCode: 1 };
        }
        if (option === "--help") {
          await writeOutput(context, context.stdout, HELP_TEXT);
          return { exitCode: 0 };
        }
        if (option === "--version") {
          await writeOutput(context, context.stdout, VERSION_TEXT);
          return { exitCode: 0 };
        }
        if (option === "--all") {
          all = true;
          continue;
        }
        if (option === "--ignore") {
          const valStr = equals === -1 ? context.args[++i] : arg.slice(equals + 1);
          if (valStr === undefined) {
            await writeOutput(context, context.stderr, `nproc: option '${name}' requires an argument\nTry 'nproc --help' for more information.\n`);
            return { exitCode: 1 };
          }
          // C-locale leading whitespace only; `$` would accept a final line break.
          if (!/^[ \t\n\v\f\r]*[+]?\d+(?![\s\S])/.test(valStr)) {
            await writeOutput(context, context.stderr, `nproc: invalid number: '${valStr}'\n`);
            return { exitCode: 1 };
          }
          const parsed = parseBoundedDecimal(valStr);
          if (parsed > ULONG_MAX) {
            await writeOutput(context, context.stderr, `nproc: invalid number: '${valStr}'\n`);
            return { exitCode: 1 };
          }
          ignore = parsed;
          continue;
        }
        await writeOutput(context, context.stderr, `nproc: unrecognized option '${arg}'\nTry 'nproc --help' for more information.\n`);
        return { exitCode: 1 };
      }
      if (operand !== undefined) {
        await writeOutput(context, context.stderr, `nproc: extra operand '${operand}'\nTry 'nproc --help' for more information.\n`);
        return { exitCode: 1 };
      }

      // NPROC is a virtual profile value; retain its existing Unicode trimming.
      const nproc = context.env.NPROC ?? "";
      const comma = nproc.indexOf(",");
      const envProcs = parseOmpPositiveInt((comma === -1 ? nproc : nproc.slice(0, comma)).trim());
      const installed = envProcs ?? BigInt(defaultProcessors);
      let count = installed;

      if (!all) {
        const ompThreads = parseOmpPositiveInt(context.env.OMP_NUM_THREADS);
        const ompLimit = parseOmpPositiveInt(context.env.OMP_THREAD_LIMIT);
        if (ompThreads !== undefined) {
          count = ompThreads;
        }
        if (ompLimit !== undefined && count > ompLimit) {
          count = ompLimit;
        }
      }

      const result = count > ignore ? count - ignore : 1n;
      await writeOutput(context, context.stdout, `${result}\n`);
      return { exitCode: 0 };
    },
  };
}

export function createNprocCommands(options: NprocCommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createNprocCommand(options)]);
}

export function nprocCommands(options: NprocCommandsOptions = {}): VirtualShellPlugin {
  const commands = createNprocCommands(options);
  return {
    name: "nproc-commands",
    setup(host) {
      if (!options.replace) {
        for (const command of commands) {
          if (host.commands.has(command.name)) {
            throw new Error(`Command already registered: ${command.name}`);
          }
        }
      }
      for (const command of commands) {
        host.commands.register(command, { replace: options.replace ?? false });
      }
    },
  };
}
