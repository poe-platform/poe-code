import { writeBytes, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";

const help = "enable: enable [-a] [-dnps] [-f filename] [name ...]\n"
  + "    Enable and disable shell builtins.\n    \n"
  + "    Enables and disables builtin shell commands.  Disabling allows you to\n"
  + "    execute a disk command which has the same name as a shell builtin\n"
  + "    without using a full pathname.\n    \n"
  + "    Options:\n"
  + "      -a\tprint a list of builtins showing whether or not each is enabled\n"
  + "      -n\tdisable each NAME or display a list of disabled builtins\n"
  + "      -p\tprint the list of builtins in a reusable format\n"
  + "      -s\tprint only the names of Posix `special' builtins\n    \n"
  + "    Options controlling dynamic loading:\n"
  + "      -f\tLoad builtin NAME from shared object FILENAME\n"
  + "      -d\tRemove a builtin loaded with -f\n    \n"
  + "    Without options, each NAME is enabled.\n    \n"
  + "    To use the `test' found in $PATH instead of the shell builtin\n"
  + "    version, type `enable -n test'.\n    \n"
  + "    Exit Status:\n"
  + "    Returns success unless NAME is not a shell builtin or an error occurs.\n";

const specialBuiltins = new Set([
  ".", ":", "break", "continue", "eval", "exec", "exit", "export",
  "readonly", "return", "set", "shift", "source", "times", "trap", "unset",
]);

export interface EnableLimits {
  readonly maxArgumentBytes: number;
  readonly maxOutputBytes: number;
  readonly maxBuiltins: number;
}
export interface EnableCommandsOptions {
  readonly builtins?: ReadonlySet<string>;
  readonly disabled?: Set<string>;
  readonly limits?: Partial<EnableLimits>;
  readonly replace?: boolean;
}

// Return as soon as the remaining budget is exceeded, without an encoded copy.
function byteLength(text: string, remaining: number, checkpoint: () => void): number {
  if (text.length > remaining) return text.length;
  let bytes = 0;
  let nextCheckpoint = 0;
  for (let index = 0; index < text.length; index++) {
    if (index >= nextCheckpoint) {
      checkpoint();
      nextCheckpoint = index + 1024;
    }
    const point = text.codePointAt(index)!;
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    if (bytes > remaining) return bytes;
    if (point > 0xffff) index++;
  }
  return bytes;
}

export function createEnableCommand(options: EnableCommandsOptions = {}): CommandDefinition {
  const builtins = options.builtins ?? new Set<string>();
  const disabled = options.disabled ?? new Set<string>();
  const limits = { maxArgumentBytes: 1024 * 1024, maxOutputBytes: 1024 * 1024, maxBuiltins: 4096, ...options.limits };
  for (const value of Object.values(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 0)) throw new RangeError("Invalid enable limit");
  }
  return { name: "enable", async execute(context) {
    const checkpoint = () => {
      context.signal.throwIfAborted();
      context.checkBudget?.();
    };
    checkpoint();
    if (builtins.size > limits.maxBuiltins) throw new RangeError("enable builtin limit exceeded");
    let argumentBytes = 0;
    for (const arg of context.args) {
      checkpoint();
      argumentBytes += byteLength(arg, limits.maxArgumentBytes - argumentBytes, checkpoint);
      if (argumentBytes > limits.maxArgumentBytes) throw new RangeError("enable argument limit exceeded");
    }
    let outputBytes = 0;
    const emit = async (prefix: string, value = "", suffix = "", diagnostic = false) => {
      checkpoint();
      const before = outputBytes;
      outputBytes += byteLength(prefix, limits.maxOutputBytes - outputBytes, checkpoint);
      outputBytes += byteLength(value, limits.maxOutputBytes - outputBytes, checkpoint);
      outputBytes += byteLength(suffix, limits.maxOutputBytes - outputBytes, checkpoint);
      if (outputBytes > limits.maxOutputBytes) throw new RangeError("enable output limit exceeded");
      // Help is borrowed; a formatted line owns both UTF-16 text and UTF-8 bytes.
      let release = context.memoryBudget?.reserve(outputBytes - before
        + (value || suffix ? (prefix.length + value.length + suffix.length) * 2 : 0));
      try {
        checkpoint();
        const bytes = new TextEncoder().encode(value || suffix ? prefix + value + suffix : prefix);
        const sink = diagnostic ? context.stderr : context.stdout;
        await writeBytes({ write(chunk) {
          const pending = Promise.resolve(sink.write(chunk));
          // Cancellation can finish the command while the sink still owns the buffer.
          const retire = release;
          release = undefined;
          return pending.finally(retire);
        } }, bytes, context.signal);
        checkpoint();
      } finally { release?.(); }
    };
    let disable = false;
    let all = false;
    let print = false;
    let special = false;
    let index = 0;
    for (; index < context.args.length; index++) {
      checkpoint();
      const arg = context.args[index]!;
      if (arg === "--") { index++; break; }
      if (!arg.startsWith("-") || arg === "-") break;
      if (arg === "--help") {
        await emit(help);
        return { exitCode: 2 };
      }
      for (let offset = 1; offset < arg.length; offset++) {
        checkpoint();
        const flag = arg.codePointAt(offset)!;
        if (flag === 110 /* n */) disable = true;
        else if (flag === 97 /* a */) all = true;
        else if (flag === 112 /* p */) print = true;
        else if (flag === 115 /* s */) special = true;
        else {
          const release = context.memoryBudget?.reserve(flag > 0xffff ? 4 : 2);
          try {
            await emit("enable: -", String.fromCodePoint(flag),
              ": invalid option\nenable: usage: enable [-a] [-dnps] [-f filename] [name ...]\n", true);
          } finally { release?.(); }
          return { exitCode: 2 };
        }
      }
    }

    if (print || index === context.args.length) {
      // Borrow the names; only the copied reference slots belong to this invocation.
      const release = builtins.size ? context.memoryBudget?.reserve(builtins.size * 8) : undefined;
      try {
        const names = new Array<string>(builtins.size);
        let count = 0;
        for (const name of builtins) {
          checkpoint();
          names[count++] = name;
        }
        // Allow a working copy and merge scratch in addition to the inventory.
        const releaseSort = names.length ? context.memoryBudget?.reserve(names.length * 16) : undefined;
        try {
          names.sort((a, b) => {
            checkpoint();
            return a < b ? -1 : a > b ? 1 : 0;
          });
        } finally { releaseSort?.(); }
        for (const name of names) {
          checkpoint();
          if (special && !specialBuiltins.has(name)) continue;
          const off = disabled.has(name);
          if (all || off === disable) await emit(off ? "enable -n " : "enable ", name, "\n");
        }
        return { exitCode: 0 };
      } finally { release?.(); }
    }
    let exitCode = 0;
    for (; index < context.args.length; index++) {
      checkpoint();
      const name = context.args[index]!;
      if (!builtins.has(name)) {
        await emit("enable: ", name, ": not a shell builtin\n", true);
        exitCode = 1;
      } else if (disable) disabled.add(name);
      else disabled.delete(name);
    }
    return { exitCode };
  } };
}

export function createEnableCommands(options: EnableCommandsOptions = {}): CommandDefinition[] {
  return [createEnableCommand(options)];
}
export function enableCommands(options: EnableCommandsOptions = {}): VirtualShellPlugin {
  return { name: "enable", setup(host) {
    for (const command of createEnableCommands(options)) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
