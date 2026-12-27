import { getCommandArguments, shellValueByteLength, writeBytes, type ByteSink, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";

export interface UnaliasLimits { readonly maxArgumentBytes: number }
export interface UnaliasCommandsOptions {
  readonly aliases?: Map<string, string>;
  readonly limits?: Partial<UnaliasLimits>;
  readonly replace?: boolean;
}
export function createUnaliasCommand(options: UnaliasCommandsOptions = {}): CommandDefinition {
  const aliases = options.aliases ?? new Map<string, string>();
  const maximum = options.limits?.maxArgumentBytes ?? 1024 * 1024;
  if (maximum !== Infinity && (!Number.isSafeInteger(maximum) || maximum < 0)) throw new RangeError("Invalid unalias limit");
  return { name: "unalias", async execute(context) {
    context.signal.throwIfAborted();
    context.checkBudget?.();
    const write = async (sink: ByteSink, text: string): Promise<void> => {
      const encoder = new TextEncoder();
      for (let start = 0; start < text.length;) {
        context.signal.throwIfAborted();
        // Match writeText's 48 KiB scratch bound without splitting surrogate pairs.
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
            // Cancellation may finish execute before the sink retires these bytes.
            const retire = release;
            release = undefined;
            return Promise.resolve(pending).finally(retire);
          } }, chunk, context.signal);
        } finally { release?.(); }
        start = end;
      }
    };
    let bytes = 0;
    for (const arg of getCommandArguments(context).values) {
      context.signal.throwIfAborted();
      bytes += shellValueByteLength(arg);
      if (bytes > maximum) throw new RangeError("unalias argument limit exceeded");
    }
    let index = 0;
    let all = false;
    for (; index < context.args.length; index++) {
      const arg = context.args[index]!;
      if (arg === "--") { index++; break; }
      if (!arg.startsWith("-") || arg === "-") break;
      if (arg === "--help") {
        await write(context.stdout, "unalias: unalias [-a] name [name ...]\n"
          + "    Remove each NAME from the list of defined aliases.\n    \n"
          + "    Options:\n      -a\tremove all alias definitions\n    \n"
          + "    Return success unless a NAME is not an existing alias.\n");
        return { exitCode: 2 };
      }
      for (const flag of arg.slice(1)) {
        if (flag === "a") all = true;
        else {
          await write(context.stderr, `unalias: -${flag}: invalid option\nunalias: usage: unalias [-a] name [name ...]\n`);
          return { exitCode: 2 };
        }
      }
    }
    if (all) { aliases.clear(); return { exitCode: 0 }; }
    if (index === context.args.length) {
      await write(context.stderr, "unalias: usage: unalias [-a] name [name ...]\n");
      return { exitCode: 2 };
    }
    let exitCode = 0;
    for (const name of context.args.slice(index)) {
      context.signal.throwIfAborted();
      if (!aliases.delete(name)) { await write(context.stderr, `unalias: ${name}: not found\n`); exitCode = 1; }
    }
    return { exitCode };
  } };
}
export function createUnaliasCommands(options: UnaliasCommandsOptions = {}): CommandDefinition[] {
  return [createUnaliasCommand(options)];
}
export function unaliasCommands(options: UnaliasCommandsOptions = {}): VirtualShellPlugin {
  return { name: "unalias", setup(host) {
    for (const command of createUnaliasCommands(options)) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
