import { BytePath } from "@poe-code/safe-fs/contracts";
import { isFsError, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { escapeText, quoteShellOperand } from "safe-bash-contracts/escaping";
import { yieldTurn } from "safe-bash-contracts/yield";
import {
  commandRuntimeIdentity,
  getCommandArguments,
  shellValueByteLength,
  shellValueBytes,
  writeBytes,
  writeText,
  type CommandContext,
  type CommandDefinition,
  type CommandResult,
  type VirtualShellPlugin,
} from "safe-bash-contracts";

export interface PathchkLimits {
  readonly maxArgumentBytes: number;
}

export interface PathchkCommandsOptions {
  readonly replace?: boolean | undefined;
  readonly limits?: Partial<PathchkLimits> | undefined;
}

export type PathchkOptions = PathchkCommandsOptions;

export function settings(options: PathchkCommandsOptions = {}): PathchkLimits {
  const limits: PathchkLimits = {
    maxArgumentBytes: options.limits?.maxArgumentBytes ?? Infinity,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) {
      throw new RangeError(`${name} must be a positive safe integer or Infinity`);
    }
  }
  return limits;
}

const HELP_TEXT = `Usage: pathchk [OPTION]... NAME...
Diagnose invalid or unportable file names.

  -p                  check for most POSIX systems
  -P                  check for empty names and leading "-"
      --portability   check for all POSIX systems (equivalent to -p -P)
      --help          display this help and exit
      --version       output version information and exit
`;

const VERSION_TEXT = `pathchk (Sandbox VFS-ish/GNU coreutils) 9.7
`;

// GNU shell-escape-always quoting in the C locale, without decoding filename bytes.
function quoteBytes(bytes: Uint8Array): string {
  if (bytes.every(byte => byte >= 32 && byte < 127)) {
    return quoteShellOperand(new TextDecoder().decode(bytes));
  }
  const escapes: Readonly<Record<number, string>> = { 7: "\\a", 8: "\\b", 9: "\\t", 10: "\\n", 11: "\\v", 12: "\\f", 13: "\\r" };
  let result = "'", escaped = false;
  for (const byte of bytes) {
    const special = byte < 32 || byte >= 127;
    if (special !== escaped) {
      result += special ? "'$'" : byte === 39 ? "" : "''";
      escaped = special;
    }
    result += special ? escapes[byte] ?? `\\${byte.toString(8).padStart(3, "0")}`
      : byte === 39 ? "'\\''" : String.fromCharCode(byte);
  }
  return `${result}'`;
}

export function createPathchkCommand(options: PathchkCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return {
    name: "pathchk",
    description: "Check whether file names are valid or portable",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context: CommandContext): Promise<CommandResult> {
      context.signal.throwIfAborted();
      const stderr = { write: (chunk: Uint8Array) => writeBytes(context.stderr, chunk, context.signal) };
      const stdout = { write: (chunk: Uint8Array) => writeBytes(context.stdout, chunk, context.signal) };
      const carrier = getCommandArguments(context);
      const args = carrier.args;
      let argBytes = 0;
      for (const value of carrier.values) {
        argBytes += shellValueByteLength(value);
        if (argBytes > limits.maxArgumentBytes) {
          await writeText(stderr, "pathchk: argument budget exceeded\n");
          return { exitCode: 1 };
        }
      }

      let checkBasicPosix = false;
      let checkExtraPosix = false;
      const operands: number[] = [];
      let endOfOptions = false;

      for (let i = 0; i < args.length; i++) {
        const arg = args[i]!;
        if (!endOfOptions && arg === "--") {
          endOfOptions = true;
          continue;
        }
        if (!endOfOptions && arg.startsWith("--") && arg.length > 2) {
          const equals = arg.indexOf("=");
          const name = equals === -1 ? arg : arg.slice(0, equals);
          const option = name.length > 2
            ? ["--help", "--version", "--portability"].find(candidate => candidate.startsWith(name))
            : undefined;
          if (option !== undefined && equals !== -1) {
            await writeText(stderr, `pathchk: option '${option}' doesn't allow an argument\nTry 'pathchk --help' for more information.\n`);
            return { exitCode: 1 };
          }
          if (option === "--help") {
            await writeText(stdout, HELP_TEXT);
            return { exitCode: 0 };
          }
          if (option === "--version") {
            await writeText(stdout, VERSION_TEXT);
            return { exitCode: 0 };
          }
          if (option === "--portability") {
            checkBasicPosix = true;
            checkExtraPosix = true;
            continue;
          }
          await writeText(stderr, `pathchk: unrecognized option '${arg}'\nTry 'pathchk --help' for more information.\n`);
          return { exitCode: 1 };
        }
        if (!endOfOptions && arg.startsWith("-") && arg.length > 1) {
          for (let j = 1; j < arg.length; j++) {
            const ch = arg[j]!;
            if (ch === "p") checkBasicPosix = true;
            else if (ch === "P") checkExtraPosix = true;
            else {
              await writeText(stderr, `pathchk: invalid option -- '${ch}'\nTry 'pathchk --help' for more information.\n`);
              return { exitCode: 1 };
            }
          }
          continue;
        }
        endOfOptions = true;
        operands.push(i);
      }

      if (operands.length === 0) {
        await writeText(stderr, "pathchk: missing operand\nTry 'pathchk --help' for more information.\n");
        return { exitCode: 1 };
      }

      let exitCode = 0;

      let checked = 0;
      for (const position of operands) {
        const name = args[position]!;
        const value = carrier.values[position]!;
        context.signal.throwIfAborted();
        if ((checked++ & 127) === 0) await yieldTurn(context.signal);
        const bytes = typeof value === "string" ? undefined : shellValueBytes(value);
        if (name.length === 0) {
          if (checkBasicPosix || checkExtraPosix) {
            await writeText(stderr, "pathchk: empty file name\n");
          } else {
            await writeText(stderr, "pathchk: '': No such file or directory\n");
          }
          exitCode = 1;
          continue;
        }

        if (checkExtraPosix && (name.startsWith("-") || name.includes("/-"))) {
          await writeText(stderr, `pathchk: leading '-' in a component of file name ${bytes ? quoteBytes(bytes) : quoteShellOperand(name)}\n`);
          exitCode = 1;
          continue;
        }
        let badByte: number | undefined;
        if (checkBasicPosix) {
          for (let index = 0; index < (bytes?.length ?? name.length); index++) {
            const code = bytes ? bytes[index]! : name.charCodeAt(index);
            if (!(code >= 65 && code <= 90 || code >= 97 && code <= 122
              || code >= 48 && code <= 57 || code === 46 || code === 95 || code === 45 || code === 47)) {
              badByte = bytes ? code : shellValueBytes(String.fromCodePoint(name.codePointAt(index)!))[0]!;
              break;
            }
          }
        }
        if (badByte !== undefined) {
          const badChar = String.fromCharCode(badByte);
          const quoted = badByte >= 128 ? `\\${badByte.toString(8).padStart(3, "0")}`
            : badChar === "\u0007" ? "\\a" : badChar === "'" ? "\\'" : escapeText(badChar, "display");
          await writeText(stderr, `pathchk: non-portable character '${quoted}' in file name ${bytes ? quoteBytes(bytes) : quoteShellOperand(name)}\n`);
          exitCode = 1;
          continue;
        }

        // Portable characters are all ASCII, so string lengths are byte lengths.
        if (checkBasicPosix && name.length >= 256) {
          await writeText(
            stderr,
            `pathchk: limit 255 exceeded by length ${name.length} of file name ${quoteShellOperand(name)}\n`
          );
          exitCode = 1;
          continue;
        }

        let componentFailed = false;
        for (const comp of checkBasicPosix ? name.split("/") : []) {
          if (comp.length > 14) {
            await writeText(
              stderr,
              `pathchk: limit 14 exceeded by length ${comp.length} of file name component ${quoteShellOperand(comp)}\n`
            );
            componentFailed = true;
            break;
          }
        }

        if (componentFailed) {
          exitCode = 1;
          continue;
        }

        if (!checkBasicPosix) {
          let full: string | BytePath = name.startsWith("/") ? name : `${context.cwd}/${name}`;
          if (bytes) {
            const prefix = new TextEncoder().encode(bytes[0] === 47 ? "" : `${context.cwd}/`);
            const absolute = new Uint8Array(prefix.length + bytes.length);
            absolute.set(prefix);
            absolute.set(bytes, prefix.length);
            full = new BytePath(absolute);
          }
          try {
            await statFusePath(context.fs, full, { signal: context.signal, followFinal: false });
          } catch (error) {
            context.signal.throwIfAborted();
            if (!isFsError(error)) throw error;
            if (error.code === "ENOENT") continue;
            const descriptions: Partial<Record<typeof error.code, string>> = {
              EACCES: "Permission denied", EPERM: "Operation not permitted",
              ELOOP: "Too many levels of symbolic links", EIO: "Input/output error",
              ENOTDIR: "Not a directory", ENAMETOOLONG: "File name too long",
            };
            await writeText(stderr, `pathchk: ${quoteShellOperand(name)}: ${descriptions[error.code] ?? error.message}\n`);
            exitCode = 1;
          }
        }
      }

      return { exitCode };
    },
  };
}

export function createPathchkCommands(options: PathchkCommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createPathchkCommand(options)]);
}

export function pathchkCommands(options: PathchkCommandsOptions = {}): VirtualShellPlugin {
  const commands = createPathchkCommands(options);
  return {
    name: "pathchk-commands",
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
