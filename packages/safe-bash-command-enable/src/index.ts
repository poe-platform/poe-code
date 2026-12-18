import { writeBytes, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";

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
    const emit = async (parts: readonly string[], diagnostic = false) => {
      checkpoint();
      for (const part of parts) {
        outputBytes += byteLength(part, limits.maxOutputBytes - outputBytes, checkpoint);
        if (outputBytes > limits.maxOutputBytes) throw new RangeError("enable output limit exceeded");
      }
      await writeBytes(diagnostic ? context.stderr : context.stdout, new TextEncoder().encode(parts.join("")), context.signal);
      checkpoint();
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
        await emit(["enable: enable [-a] [-dnps] [-f filename] [name ...]\n"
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
          + "    Returns success unless NAME is not a shell builtin or an error occurs.\n"]);
        return { exitCode: 2 };
      }
      for (const flag of arg.slice(1)) {
        checkpoint();
        if (flag === "n") disable = true;
        else if (flag === "a") all = true;
        else if (flag === "p") print = true;
        else if (flag === "s") special = true;
        else {
          await emit(["enable: -", flag, ": invalid option\nenable: usage: enable [-a] [-dnps] [-f filename] [name ...]\n"], true);
          return { exitCode: 2 };
        }
      }
    }
    if (print || index === context.args.length) {
      const names: string[] = [];
      for (const name of builtins) {
        checkpoint();
        names.push(name);
      }
      names.sort((a, b) => {
        checkpoint();
        return a < b ? -1 : a > b ? 1 : 0;
      });
      for (const name of names) {
        checkpoint();
        if (special && !specialBuiltins.has(name)) continue;
        const off = disabled.has(name);
        if (all || off === disable) await emit(["enable ", off ? "-n " : "", name, "\n"]);
      }
      return { exitCode: 0 };
    }
    let exitCode = 0;
    for (; index < context.args.length; index++) {
      checkpoint();
      const name = context.args[index]!;
      if (!builtins.has(name)) {
        await emit(["enable: ", name, ": not a shell builtin\n"], true);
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
