import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { shellValueByteLength } from "safe-bash-contracts/value";
import { isFsError } from "safe-bash-contracts/errors";
import {
  commandRuntimeIdentity,
  getCommandArguments,
  writeText,
  type CommandContext,
  type CommandDefinition,
  type CommandResult,
  type VirtualShellPlugin,
} from "safe-bash-contracts";

export interface WhoamiLimits {
  readonly maxArgumentBytes: number;
  readonly maxPasswdBytes: number;
}

export interface WhoamiCommandsOptions {
  readonly replace?: boolean | undefined;
  readonly user?: string | undefined;
  readonly uid?: number | undefined;
  readonly euid?: number | undefined;
  readonly limits?: Partial<WhoamiLimits> | undefined;
}

export type WhoamiOptions = WhoamiCommandsOptions;

export function settings(options: WhoamiCommandsOptions = {}): WhoamiLimits {
  const limits: WhoamiLimits = {
    maxArgumentBytes: options.limits?.maxArgumentBytes ?? Infinity,
    maxPasswdBytes: options.limits?.maxPasswdBytes ?? Infinity,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) {
      throw new RangeError(`${name} must be a positive safe integer or Infinity`);
    }
  }
  return limits;
}

const HELP_TEXT = `Usage: whoami [OPTION]...
Print the user name associated with the current effective user ID.
Same as id -un.

      --help        display this help and exit
      --version     output version information and exit

GNU coreutils online help: <https://www.gnu.org/software/coreutils/>
Report any translation bugs to <https://translationproject.org/team/>
Full documentation <https://www.gnu.org/software/coreutils/whoami>
or available locally via: info '(coreutils) whoami invocation'
`;

const VERSION_TEXT = `whoami (GNU coreutils) 9.7
Copyright (C) 2025 Free Software Foundation, Inc.
License GPLv3+: GNU GPL version 3 or later <https://gnu.org/licenses/gpl.html>.
This is free software: you are free to change and redistribute it.
There is NO WARRANTY, to the extent permitted by law.

Written by Richard Mlynarik.
`;

async function resolvePasswdUser(context: CommandContext, euid: number, maxBytes: number): Promise<Uint8Array | undefined> {
  try {
    const bytes = await readFuseFile(context.fs, "/etc/passwd", { signal: context.signal, maxBytes });
    context.signal.throwIfAborted();
    for (let start = 0; start < bytes.length;) {
      const newline = bytes.indexOf(10, start);
      const end = newline === -1 ? bytes.length : newline;
      const row = start;
      start = end + 1;
      if (row === end || bytes[row] === 35) continue;
      let fields = 1, nameEnd = row, uidStart = row, uidEnd = row;
      for (let i = row; i < end; i++) {
        if (bytes[i] !== 58) continue;
        if (fields === 1) nameEnd = i;
        if (fields === 2) uidStart = i + 1;
        if (fields === 3) uidEnd = i;
        if (++fields > 7) break;
      }
      if (fields !== 7 || nameEnd === row || uidStart === uidEnd) continue;
      let value = 0;
      for (let i = uidStart; i < uidEnd; i++) {
        const byte = bytes[i]!;
        if (byte < 48 || byte > 57) { value = NaN; break; }
        value = value * 10 + byte - 48;
      }
      if (Number.isSafeInteger(value) && value === euid) return bytes.subarray(row, nameEnd);
    }
  } catch (error) {
    context.signal.throwIfAborted();
    if (isFsError(error, "EFBIG")) throw new RangeError("/etc/passwd exceeds size limit");
    if (!isFsError(error, "ENOENT")) throw error;
  }
  return undefined;
}

export function createWhoamiCommand(options: WhoamiCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return {
    name: "whoami",
    description: "Print effective username (Sandbox VFS-ish/GNU)",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context: CommandContext): Promise<CommandResult> {
      context.signal.throwIfAborted();
      const argv = getCommandArguments(context);
      let argBytes = 0;
      for (const arg of argv.values) {
        argBytes += shellValueByteLength(arg);
        if (argBytes > limits.maxArgumentBytes) {
          await writeText(context.stderr, "whoami: argument budget exceeded\n");
          return { exitCode: 1 };
        }
      }

      let endOfOptions = false;
      let operand: number | undefined;
      const hint = "\nTry 'whoami --help' for more information.\n";
      for (const [i, arg] of argv.args.entries()) {
        if (!endOfOptions && arg === "--") {
          endOfOptions = true;
        } else if (endOfOptions || arg === "-" || !arg.startsWith("-")) {
          operand ??= i;
          if (context.env.POSIXLY_CORRECT !== undefined) break;
        } else if (arg.startsWith("--")) {
          const prefix = arg.split("=", 1)[0]!;
          const option = ["--help", "--version"].find(name => name.startsWith(prefix));
          if (option && prefix !== "--") {
            if (prefix === arg) {
              const messages = context.env.LC_ALL || context.env.LC_MESSAGES || context.env.LANG || "C";
              const help = messages.startsWith("en_")
                ? HELP_TEXT.replace("Report any translation bugs to <https://translationproject.org/team/>\n", "")
                : HELP_TEXT;
              await writeText(context.stdout, option === "--help" ? help : VERSION_TEXT);
              return { exitCode: 0 };
            }
            await writeText(context.stderr, `whoami: option '${option}' doesn't allow an argument${hint}`);
          } else {
            const ambiguous = prefix === "--";
            await writeText(context.stderr, ambiguous ? "whoami: option '" : "whoami: unrecognized option '");
            await context.stderr.write(argv.bytes(i)!);
            await writeText(context.stderr, (ambiguous ? "' is ambiguous; possibilities: '--help' '--version'" : "'") + hint);
          }
          return { exitCode: 1 };
        } else {
          await writeText(context.stderr, "whoami: invalid option -- '");
          await context.stderr.write(argv.bytes(i)!.subarray(1, 2));
          await writeText(context.stderr, "'" + hint);
          return { exitCode: 1 };
        }
      }
      if (operand !== undefined) {
        const locale = (context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG || "C").toUpperCase().split("@")[0]!;
        const utf8 = locale.endsWith("UTF-8") || locale.endsWith("UTF8");
        const bytes = argv.bytes(operand)!;
        const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
        let quoted = utf8 ? "‘" : "'";
        for (let i = 0; i < bytes.length; i++) {
          const b = bytes[i]!;
          if (utf8 && b >= 0xc2 && b <= 0xf4) {
            const width = b < 0xe0 ? 2 : b < 0xf0 ? 3 : 4;
            let character: string | undefined;
            try { character = decoder.decode(bytes.subarray(i, i + width)); }
            catch { /* Invalid UTF-8 remains byte-escaped. */ }
            if (character !== undefined && !/[\p{Cc}\p{Cs}\p{Cn}\p{Zl}\p{Zp}]/u.test(character)) {
              quoted += character === "’" ? "\\’" : character;
              i += width - 1;
              continue;
            }
          }
          if ((!utf8 && b === 39) || b === 92) quoted += "\\" + String.fromCharCode(b);
          else if (b >= 7 && b <= 13) quoted += "\\" + "abtnvfr"[b - 7];
          else if (b >= 32 && b < 127) quoted += String.fromCharCode(b);
          else quoted += "\\" + b.toString(8).padStart(3, "0");
        }
        quoted += utf8 ? "’" : "'";
        await writeText(context.stderr, `whoami: extra operand ${quoted}${hint}`);
        return { exitCode: 1 };
      }

      const rawEuid = context.env.EUID ?? context.env.UID;
      const euid = options.euid ?? options.uid ?? (rawEuid !== undefined && /^\d+$/.test(rawEuid) ? Number(rawEuid) : undefined);
      let username: string | Uint8Array | undefined;
      if (euid !== undefined) {
        try {
          username = await resolvePasswdUser(context, euid, limits.maxPasswdBytes);
        } catch (error) {
          context.signal.throwIfAborted();
          if (!(error instanceof RangeError)) throw error;
          await writeText(context.stderr, `whoami: ${error.message}\n`);
          return { exitCode: 1 };
        }
        if (username === undefined) {
          if (euid === 0) username = "root";
          else if (euid === 65534) username = "nobody";
          else if (euid === 1) username = "daemon";
        }
        if (username === undefined) {
          await writeText(context.stderr, `whoami: cannot find name for user ID ${euid}\n`);
          return { exitCode: 1 };
        }
      }
      username ??= options.user ?? context.env.WHOAMI ?? context.env.USER ?? context.env.LOGNAME ?? "sandbox";
      if (typeof username === "string") await writeText(context.stdout, username);
      else await context.stdout.write(username);
      await writeText(context.stdout, "\n");
      return { exitCode: 0 };
    },
  };
}

export function createWhoamiCommands(options: WhoamiCommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createWhoamiCommand(options)]);
}

export function whoamiCommands(options: WhoamiCommandsOptions = {}): VirtualShellPlugin {
  const commands = createWhoamiCommands(options);
  return {
    name: "whoami-commands",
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
