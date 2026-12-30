import { BytePath, type FusePath } from "@poe-code/safe-fs/contracts";
import { mkdirFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { FsError, getCommandArguments, type CommandContext, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { escapeText } from "safe-bash-contracts/escaping";
import { dirname, normalizePath, pathOf } from "safe-bash-contracts/path";
import { creationUmask } from "safe-bash-contracts/runtime-control";
import { shellValueByteLength, shellValueBytes, shellValueFromBytes, shellValueText, type ShellValue } from "safe-bash-contracts/value";
import { codeOf, concatenate, define, diagnostic, options, output, requireOperands, UsageError, value } from "safe-bash-io-engine/internal";
import { admitFilesystemModes, filesystemCommandRequirements } from "safe-bash-io-engine/commands/filesystem-requirements";
import { modeChange } from "safe-bash-io-engine/commands/mode-change";

export interface MkdirLimits { readonly maxArgumentBytes: number; }
export interface MkdirCommandsOptions { readonly replace?: boolean; readonly limits?: Partial<MkdirLimits>; }

function operandPath(context: CommandContext, operand: ShellValue): FusePath {
  const path = pathOf(context, shellValueText(operand));
  if (typeof operand === "string") return path;
  const bytes = shellValueBytes(operand);
  return new BytePath(bytes[0] === 47 ? bytes : concatenate([
    new TextEncoder().encode(context.cwd.endsWith("/") ? context.cwd : `${context.cwd}/`), bytes,
  ]));
}

function parentPath(path: FusePath): FusePath {
  if (typeof path === "string") return dirname(path);
  const bytes = path.bytes();
  let end = bytes.length;
  while (end > 1 && bytes[end - 1] === 47) end--;
  return new BytePath(bytes.slice(0, Math.max(1, bytes.lastIndexOf(47, end - 1))));
}

async function maybeStat(context: CommandContext, path: FusePath, follow = true) {
  try { return await statFusePath(context.fs, path, { signal: context.signal, followFinal: follow }); }
  catch (error) {
    context.signal.throwIfAborted();
    const code = codeOf(error);
    if (code === "ENOENT" || follow && (code === "ENOTDIR" || code === "ELOOP")
      && await statFusePath(context.fs, path, { signal: context.signal, followFinal: false }).then(stat => stat.type === "symlink", () => false)) return undefined;
    throw error;
  }
}

export function createMkdirCommand(configuration: MkdirCommandsOptions = {}): CommandDefinition {
  const max = configuration.limits?.maxArgumentBytes ?? Infinity;
  if (max !== Infinity && (!Number.isSafeInteger(max) || max < 1)) throw new RangeError("maxArgumentBytes must be positive");
  const definition = define("mkdir", async context => {
    const args = getCommandArguments(context);
    if (max !== Infinity) {
      let bytes = 0;
      for (const argument of args.values) {
        bytes += shellValueByteLength(argument);
        if (bytes > max) throw new FsError("EFBIG", { message: "argument byte limit exceeded" });
      }
    }
    const operands: ShellValue[] = [];
    const parsed = options(args.args, "pm:v", { parents: "p", mode: "m", verbose: "v" }, false,
      index => operands.push(args.values[index]!));
    requireOperands(parsed.operands);
    const mode = value(parsed, "m");
    const mask: unknown = Reflect.get(context.fs, creationUmask);
    const umask = typeof mask === "number" ? mask : 0o022;
    let directoryMode: number | undefined;
    try {
      directoryMode = mode === undefined ? undefined : modeChange(mode, umask)({ type: "directory", mode: 0o777 });
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      await diagnostic(context, error);
      return { exitCode: 1 };
    }
    const recursive = parsed.flags.has("p");
    const createDirectory = async (operand: ShellValue, preflight: boolean): Promise<void> => {
      const path = operandPath(context, operand);
      const stat = await maybeStat(context, path, recursive);
      if (stat) {
        if (!recursive || stat.type !== "directory") throw new FsError("EEXIST", { syscall: "mkdir", path: pathOf(context, shellValueText(operand)) });
        if (!stat.implicitDirectory) return;
      }
      admitFilesystemModes(context, "mkdir", [recursive ? "parents" : "directory"]);
      if (preflight) return;
      const created: ShellValue[] = [];
      if (!stat && parsed.flags.has("v")) {
        if (recursive) {
          const bytes = shellValueBytes(operand);
          const seen = new Set<string>();
          for (let index = 1; index < bytes.length; index++) {
            if (bytes[index] !== 47 || bytes[index - 1] === 47) continue;
            const parent = shellValueFromBytes(bytes.slice(0, index));
            const displayPath = normalizePath(pathOf(context, shellValueText(parent)));
            if (displayPath === normalizePath(pathOf(context, shellValueText(operand))) || seen.has(displayPath)) continue;
            seen.add(displayPath);
            if (!await maybeStat(context, operandPath(context, parent))) created.push(parent);
          }
        }
        created.push(operand);
      }
      if (recursive && !stat && (directoryMode !== undefined || (umask & 0o300) !== 0)) {
        await mkdirFusePath(context.fs, parentPath(path), { recursive: true, mode: (0o777 & ~umask) | 0o300, signal: context.signal });
      }
      await mkdirFusePath(context.fs, path, { recursive, mode: directoryMode ?? (0o777 & ~umask), signal: context.signal });
      for (const directory of created) {
        const name = shellValueText(directory);
        // A missing child can hide an existing ancestor during the pre-creation stat.
        if (/(?:^|\/)\.\.\/*$/u.test(name)) continue;
        await output(context, `mkdir: created directory '${escapeText(name, "display")}'\n`);
      }
    };
    let exitCode = 0;
    for (const preflight of [true, false]) for (const operand of operands) {
      context.signal.throwIfAborted();
      try { await createDirectory(operand, preflight); }
      catch (error) {
        context.signal.throwIfAborted();
        if (preflight) continue;
        if (error instanceof FsError && error.code === "EPIPE") throw error;
        await diagnostic(context, error);
        exitCode = 1;
      }
    }
    return { exitCode };
  });
  return { ...definition, filesystemRequirements: filesystemCommandRequirements.mkdir };
}

export function createMkdirCommands(options: MkdirCommandsOptions = {}): readonly CommandDefinition[] {
  return [createMkdirCommand(options)];
}

export function mkdirCommands(options: MkdirCommandsOptions = {}): VirtualShellPlugin {
  const commands = createMkdirCommands(options);
  return { name: "mkdir-commands", setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
