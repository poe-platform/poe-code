import { shellValueByteLength, writeText, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";

export interface AliasLimits { readonly maxArgumentBytes: number; readonly maxAliasBytes: number }
export interface AliasCommandsOptions {
  readonly aliases?: Map<string, string>;
  readonly posix?: boolean;
  readonly limits?: Partial<AliasLimits>;
  readonly replace?: boolean;
}

export function createAliasCommand(options: AliasCommandsOptions = {}): CommandDefinition {
  const aliases = options.aliases ?? new Map<string, string>();
  const limits = { maxArgumentBytes: 1024 * 1024, maxAliasBytes: 1024 * 1024, ...options.limits };
  for (const value of Object.values(limits)) if (value !== Infinity && (!Number.isSafeInteger(value) || value < 0)) throw new RangeError("Invalid alias limit");
  return { name: "alias", async execute(context) {
    context.signal.throwIfAborted();
    const encoder = new TextEncoder();
    let argumentBytes = 0;
    for (const arg of context.args) {
      context.signal.throwIfAborted();
      for (const char of arg) {
        const code = char.codePointAt(0)!;
        // Lone surrogates become U+FFFD, which also takes three UTF-8 bytes.
        argumentBytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
        if (argumentBytes > limits.maxArgumentBytes) throw new RangeError("alias argument limit exceeded");
      }
    }
    let index = 0;
    let print = false;
    for (; index < context.args.length; index++) {
      const arg = context.args[index]!;
      if (arg === "--") { index++; break; }
      if (!arg.startsWith("-") || arg === "-") break;
      if (arg === "--help") {
        await writeText(context.stdout, "alias: alias [-p] [name[=value] ... ]\n"
          + "    Define or display aliases.\n    \n"
          + "    Without arguments, `alias' prints the list of aliases in the reusable\n"
          + "    form `alias NAME=VALUE' on standard output.\n    \n"
          + "    Otherwise, an alias is defined for each NAME whose VALUE is given.\n"
          + "    A trailing space in VALUE causes the next word to be checked for\n"
          + "    alias substitution when the alias is expanded.\n    \n"
          + "    Options:\n      -p\tprint all defined aliases in a reusable format\n    \n"
          + "    Exit Status:\n"
          + "    alias returns true unless a NAME is supplied for which no alias has been\n"
          + "    defined.\n");
        return { exitCode: 2 };
      }
      const invalid = [...arg.slice(1)].find(flag => flag !== "p");
      if (invalid !== undefined) {
        await writeText(context.stderr, `alias: -${invalid}: invalid option\nalias: usage: alias [-p] [name[=value] ... ]\n`);
        return { exitCode: 2 };
      }
      print = true;
    }
    const emit = async (name: string): Promise<void> => {
      const prefix = options.posix && !print ? "" : `alias ${name.startsWith("-") ? "-- " : ""}`;
      await writeText(context.stdout, `${prefix}${name}='${aliases.get(name)!.split("'").join("'\\''")}'\n`);
    };
    if (print || index === context.args.length) {
      // Encode once per name: Bash orders UTF-8 bytes, not UTF-16 code units.
      const names = Array.from(aliases.keys(), name => {
        context.signal.throwIfAborted();
        return { name, bytes: encoder.encode(name) };
      });
      names.sort((a, b) => {
        for (let i = 0; i < Math.min(a.bytes.length, b.bytes.length); i++) {
          const difference = a.bytes[i]! - b.bytes[i]!;
          if (difference !== 0) return difference;
        }
        return a.bytes.length - b.bytes.length;
      });
      for (const { name } of names) {
        context.signal.throwIfAborted();
        await emit(name);
      }
      return { exitCode: 0 };
    }
    let exitCode = 0;
    let aliasBytes: number | undefined;
    for (const arg of context.args.slice(index)) {
      context.signal.throwIfAborted();
      const equal = arg.indexOf("=");
      if (equal <= 0) {
        if (aliases.has(arg)) await emit(arg);
        else { await writeText(context.stderr, `alias: ${arg}: not found\n`); exitCode = 1; }
        continue;
      }
      const name = arg.slice(0, equal);
      let valid = true;
      for (const char of name) {
        if (" /$`=;|&()<>'\"\\\t\n".includes(char)) { valid = false; break; }
      }
      if (!valid) {
        await writeText(context.stderr, `alias: \`${name}': invalid alias name\n`);
        exitCode = 1;
        continue;
      }
      const value = arg.slice(equal + 1);
      if (aliasBytes === undefined) {
        aliasBytes = 0;
        for (const [key, existing] of aliases) {
          context.signal.throwIfAborted();
          aliasBytes += shellValueByteLength(key) + shellValueByteLength(existing);
        }
      }
      const existing = aliases.get(name);
      const bytes = aliasBytes + shellValueByteLength(value)
        + (existing === undefined ? shellValueByteLength(name) : -shellValueByteLength(existing));
      if (bytes > limits.maxAliasBytes) throw new RangeError("alias storage limit exceeded");
      aliases.set(name, value);
      aliasBytes = bytes;
    }
    return { exitCode };
  } };
}

export function createAliasCommands(options: AliasCommandsOptions = {}): CommandDefinition[] {
  return [createAliasCommand(options)];
}
export function aliasCommands(options: AliasCommandsOptions = {}): VirtualShellPlugin {
  return { name: "alias", setup(host) {
    for (const command of createAliasCommands(options)) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
