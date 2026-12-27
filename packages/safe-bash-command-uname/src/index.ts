import {
  commandRuntimeIdentity,
  getCommandArguments,
  shellValueByteLength,
  writeBytes,
  type ByteSink,
  type CommandContext,
  type CommandDefinition,
  type CommandResult,
  type VirtualShellPlugin,
} from "safe-bash-contracts";

export interface UnameLimits {
  readonly maxArgumentBytes: number;
}

export interface UnameCommandsOptions {
  readonly replace?: boolean | undefined;
  readonly kernelName?: string | undefined;
  readonly nodename?: string | undefined;
  readonly kernelRelease?: string | undefined;
  readonly kernelVersion?: string | undefined;
  readonly machine?: string | undefined;
  readonly processor?: string | undefined;
  readonly hardwarePlatform?: string | undefined;
  readonly operatingSystem?: string | undefined;
  readonly limits?: Partial<UnameLimits> | undefined;
}

export type UnameOptions = UnameCommandsOptions;

export function settings(options: UnameCommandsOptions = {}): UnameLimits {
  const limits: UnameLimits = {
    maxArgumentBytes: options.limits?.maxArgumentBytes ?? Infinity,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) {
      throw new RangeError(`${name} must be a positive safe integer or Infinity`);
    }
  }
  return limits;
}

const LONG_OPTIONS: Readonly<Record<string, string>> = {
  "--all": "-a",
  "--kernel-name": "-s",
  "--nodename": "-n",
  "--kernel-release": "-r",
  "--kernel-version": "-v",
  "--machine": "-m",
  "--processor": "-p",
  "--hardware-platform": "-i",
  "--operating-system": "-o",
  "--sysname": "-s",
  "--release": "-r",
  "--help": "--help",
  "--version": "--version",
};

const HELP_TEXT = `Usage: uname [OPTION]...
Print certain system information.  With no OPTION, same as -s.
Reports the Sandbox VFS-ish/GNU virtual platform identity.

  -a, --all                print all information, in the following order,
                             except omit -p and -i if unknown:
  -s, --kernel-name        print the kernel name
  -n, --nodename           print the network node hostname
  -r, --kernel-release     print the kernel release
  -v, --kernel-version     print the kernel version
  -m, --machine            print the machine hardware name
  -p, --processor          print the processor type (non-portable)
  -i, --hardware-platform  print the hardware platform (non-portable)
  -o, --operating-system   print the operating system
      --help               display this help and exit
      --version            output version information and exit

GNU coreutils online help: <https://www.gnu.org/software/coreutils/>
Report any translation bugs to <https://translationproject.org/team/>
Full documentation <https://www.gnu.org/software/coreutils/uname>
or available locally via: info '(coreutils) uname invocation'
`;

const VERSION_TEXT = `uname (Sandbox VFS-ish/GNU coreutils) 9.7
Packaged by Safe-Bash (Sandbox VFS-ish/GNU runtime)
`;

async function writeOutput(context: CommandContext, sink: ByteSink, text: string): Promise<void> {
  const encoder = new TextEncoder();
  // Preserve writeText's bounded scratch size and complete surrogate pairs.
  for (let start = 0; start < text.length;) {
    context.signal.throwIfAborted();
    let end = Math.min(start + 16_384, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
    const part = text.slice(start, end);
    let release = context.memoryBudget?.reserve(shellValueByteLength(part));
    try {
      context.signal.throwIfAborted();
      const chunk = encoder.encode(part);
      await writeBytes({ write(chunk) {
        const pending = sink.write(chunk);
        // Cancellation returns promptly, but the sink still borrows these bytes.
        const retire = release;
        release = undefined;
        return Promise.resolve(pending).finally(retire);
      } }, chunk, context.signal);
    } finally { release?.(); }
    start = end;
  }
}

export function createUnameCommand(options: UnameCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return {
    name: "uname",
    description: "Print Sandbox VFS-ish/GNU platform and kernel information",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context: CommandContext): Promise<CommandResult> {
      context.signal.throwIfAborted();
      context.checkBudget?.();
      let argBytes = 0;
      for (const arg of getCommandArguments(context).values) {
        argBytes += shellValueByteLength(arg);
        if (argBytes > limits.maxArgumentBytes) {
          await writeOutput(context, context.stderr, "uname: argument budget exceeded\n");
          return { exitCode: 1 };
        }
      }

      let flagAll = false;
      let flagS = false;
      let flagN = false;
      let flagR = false;
      let flagV = false;
      let flagM = false;
      let flagP = false;
      let flagI = false;
      let flagO = false;
      let endOfOptions = false;
      let firstOperand: string | undefined;

      for (let i = 0; i < context.args.length; i++) {
        let arg = context.args[i]!;
        if (!endOfOptions && arg === "--") {
          endOfOptions = true;
          continue;
        }
        if (!endOfOptions && arg.startsWith("--") && arg.length > 2) {
          const equals = arg.indexOf("=");
          const name = equals === -1 ? arg : arg.slice(0, equals);
          const matches = Object.hasOwn(LONG_OPTIONS, name)
            ? [name]
            : Object.keys(LONG_OPTIONS).filter(option => name.length > 2 && option.startsWith(name));
          if (matches.length !== 1) {
            const message = matches.length === 0
              ? `unrecognized option '${arg}'`
              : `option '${arg}' is ambiguous; possibilities: ${matches.map(option => `'${option}'`).join(" ")}`;
            await writeOutput(context, context.stderr, `uname: ${message}\nTry 'uname --help' for more information.\n`);
            return { exitCode: 1 };
          }
          if (equals !== -1) {
            await writeOutput(context, context.stderr, `uname: option '${matches[0]}' doesn't allow an argument\nTry 'uname --help' for more information.\n`);
            return { exitCode: 1 };
          }
          arg = LONG_OPTIONS[matches[0]!]!;
        }
        if (!endOfOptions && arg === "--help") {
          await writeOutput(context, context.stdout, HELP_TEXT);
          return { exitCode: 0 };
        }
        if (!endOfOptions && arg === "--version") {
          await writeOutput(context, context.stdout, VERSION_TEXT);
          return { exitCode: 0 };
        }
        if (!endOfOptions && arg.startsWith("-") && arg.length > 1) {
          for (let j = 1; j < arg.length; j++) {
            const ch = arg[j]!;
            switch (ch) {
              case "a":
                flagAll = true;
                break;
              case "s":
                flagS = true;
                break;
              case "n":
                flagN = true;
                break;
              case "r":
                flagR = true;
                break;
              case "v":
                flagV = true;
                break;
              case "m":
                flagM = true;
                break;
              case "p":
                flagP = true;
                break;
              case "i":
                flagI = true;
                break;
              case "o":
                flagO = true;
                break;
              default:
                await writeOutput(context, context.stderr, `uname: invalid option -- '${ch}'\nTry 'uname --help' for more information.\n`);
                return { exitCode: 1 };
            }
          }
          continue;
        }
        firstOperand ??= arg;
        if (endOfOptions || context.env.POSIXLY_CORRECT !== undefined) break;
      }

      if (firstOperand !== undefined) {
        // GNU C-locale quoting for ASCII; leave other characters unchanged.
        const quoted = firstOperand.replace(/['\\\x00-\x1f\x7f]/g, character => {
          const code = character.charCodeAt(0);
          if (character === "'" || character === "\\") return "\\" + character;
          if (code >= 7 && code <= 13) return "\\" + "abtnvfr"[code - 7];
          return "\\" + code.toString(8).padStart(3, "0");
        });
        await writeOutput(context, context.stderr, `uname: extra operand '${quoted}'\nTry 'uname --help' for more information.\n`);
        return { exitCode: 1 };
      }

      if (!flagAll && !flagS && !flagN && !flagR && !flagV && !flagM && !flagP && !flagI && !flagO) {
        flagS = true;
      }

      const kernelName = options.kernelName ?? context.env.UNAME_S ?? "Linux";
      const nodename = options.nodename ?? context.env.UNAME_N ?? context.env.HOSTNAME ?? "sandbox";
      const kernelRelease = options.kernelRelease ?? context.env.UNAME_R ?? "6.6.0-sandbox-vfs";
      const kernelVersion = options.kernelVersion ?? context.env.UNAME_V ?? "#1 SMP Sandbox VFS-ish/GNU";
      const machine = options.machine ?? context.env.UNAME_M ?? "x86_64";
      const processor = options.processor ?? context.env.UNAME_P ?? "unknown";
      const hardwarePlatform = options.hardwarePlatform ?? context.env.UNAME_I ?? "unknown";
      const operatingSystem = options.operatingSystem ?? context.env.UNAME_O ?? "GNU/Linux";

      const fields: string[] = [];
      if (flagAll || flagS) fields.push(kernelName);
      if (flagAll || flagN) fields.push(nodename);
      if (flagAll || flagR) fields.push(kernelRelease);
      if (flagAll || flagV) fields.push(kernelVersion);
      if (flagAll || flagM) fields.push(machine);
      if (flagAll ? processor !== "unknown" : flagP) fields.push(processor);
      if (flagAll ? hardwarePlatform !== "unknown" : flagI) fields.push(hardwarePlatform);
      if (flagAll || flagO) fields.push(operatingSystem);

      await writeOutput(context, context.stdout, `${fields.join(" ")}\n`);
      return { exitCode: 0 };
    },
  };
}

export function createUnameCommands(options: UnameCommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createUnameCommand(options)]);
}

export function unameCommands(options: UnameCommandsOptions = {}): VirtualShellPlugin {
  const commands = createUnameCommands(options);
  return {
    name: "uname-commands",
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
