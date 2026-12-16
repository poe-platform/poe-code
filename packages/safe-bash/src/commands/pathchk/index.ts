import {
  createPathchkCommand as createRawPathchkCommand,
  createPathchkCommands as createRawPathchkCommands,
  type PathchkCommandsOptions,
} from "safe-bash-command-pathchk";
import type { CommandDefinition, VirtualShellPlugin } from "../../contracts/index.js";
import { registerDefaultExecutor, registerDefaultExecutors } from "../internal.js";
export * from "safe-bash-command-pathchk";

export function createPathchkCommand(options: PathchkCommandsOptions = {}): CommandDefinition {
  return registerDefaultExecutor(createRawPathchkCommand(options), options);
}

export function createPathchkCommands(options: PathchkCommandsOptions = {}): readonly CommandDefinition[] {
  return registerDefaultExecutors(createRawPathchkCommands(options), options);
}

export function pathchkCommands(options: PathchkCommandsOptions = {}): VirtualShellPlugin {
  const commands = createPathchkCommands(options);
  const replace = options.replace ?? false;
  return {
    name: "pathchk-commands",
    setup(host) {
      if (!replace) {
        for (const command of commands) {
          if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
        }
      }
      for (const command of commands) host.commands.register(command, { replace });
    },
  };
}
const PORTABLE_CHAR_RE = /^[A-Za-z0-9._-]+$/;
const sharedUtf8Encoder = new TextEncoder();

const PATHCHK_HELP_TEXT = `Usage: pathchk [OPTION]... NAME...
Diagnose invalid or unportable file names.

  -p                  check for most POSIX systems
  -P                  check for empty names and leading "-"
      --portability   check for all POSIX systems (equivalent to -p -P)
      --help          display this help and exit
      --version       output version information and exit
`;

const PATHCHK_VERSION_TEXT = `pathchk (Sandbox VFS-ish/GNU coreutils) 9.7
`;

export function evalSyncPathchk(
  opArgs: readonly string[],
  _cwd = "/",
  _statTypeSync?: (path: string) => "file" | "directory" | "symlink" | "missing" | undefined,
): string | undefined {
  let checkBasicPosix = false;
  let checkExtraPosix = false;
  const operands: string[] = [];
  let endOfOptions = false;

  for (let i = 0; i < opArgs.length; i++) {
    const arg = opArgs[i]!;
    if (!endOfOptions && arg === "--") {
      endOfOptions = true;
      continue;
    }
    if (!endOfOptions && arg.startsWith("--") && arg.length > 2) {
      if ("--help".startsWith(arg)) return PATHCHK_HELP_TEXT;
      if ("--version".startsWith(arg)) return PATHCHK_VERSION_TEXT;
      if ("--portability".startsWith(arg)) {
        checkBasicPosix = true;
        checkExtraPosix = true;
        continue;
      }
      return undefined;
    }
    if (!endOfOptions && arg.startsWith("-") && arg.length > 1) {
      for (let j = 1; j < arg.length; j++) {
        const ch = arg[j]!;
        if (ch === "p") checkBasicPosix = true;
        else if (ch === "P") checkExtraPosix = true;
        else return undefined;
      }
      continue;
    }
    endOfOptions = true;
    operands.push(arg);
  }

  // Filesystem checks need the provider and its limits, not cached metadata.
  if (operands.length === 0 || !checkBasicPosix) return undefined;

  for (const name of operands) {
    if (name.length === 0) return undefined;
    const bytes = sharedUtf8Encoder.encode(name);
    if (bytes.byteLength >= 256) return undefined;

    const components = name.split("/").filter(Boolean);
    let byteOffset = 0;
    for (const comp of components) {
      while (bytes[byteOffset] === 47) byteOffset++;
      const componentStart = byteOffset;
      while (byteOffset < bytes.length && bytes[byteOffset] !== 47) byteOffset++;
      const compBytes = byteOffset - componentStart;
      if (checkExtraPosix && comp.startsWith("-")) return undefined;
      if (checkBasicPosix && !PORTABLE_CHAR_RE.test(comp)) return undefined;
      if (compBytes > 14) return undefined;
    }
  }

  return "";
}

import { syncCommandEvaluators } from "../internal.js";
syncCommandEvaluators.evalSyncPathchk = evalSyncPathchk;
