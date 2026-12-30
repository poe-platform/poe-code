import { BytePath, type FusePath } from "@poe-code/safe-fs/contracts";
import { statFusePath, removeFusePath, rmdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { FsError, readBytes, writeBytes, commandRuntimeIdentity, type CommandContext, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { getCommandArguments } from "safe-bash-contracts/command";
import { concatShellValues, shellValueBytes, shellValueFromBytes, shellValueText, type ShellValue } from "safe-bash-contracts/value";
import { escapeText } from "safe-bash-contracts/escaping";
import { codeOf, concatenate, define, diagnostic, lines, options, output, pathOf, requireOperands, UsageError } from "safe-bash-io-engine/internal";
import { admitFilesystemModes, filesystemCommandRequirements } from "safe-bash-io-engine/commands/filesystem-requirements";
import { createByteDirectoryReader } from "safe-bash-io-engine/commands/directory-admission";

const RM_LONG_OPTIONS = Object.freeze({
  recursive: "r", force: "f", dir: "d", verbose: "v",
  // Accept GNU spellings without disabling virtual-root protection.
  "preserve-root": false, "no-preserve-root": false,
} as const);

export interface RmLimits {
  readonly maxDirectoryEntries: number;
  readonly maxRecursiveDirectoryDepth: number;
}
export interface RmCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: Partial<RmLimits>;
}

function streamPath(context: CommandContext, name: ShellValue): FusePath {
  const path = pathOf(context, shellValueText(name));
  if (typeof name === "string") return path;
  const bytes = shellValueBytes(name);
  const prefix = bytes[0] === 47 ? new Uint8Array() : new TextEncoder().encode(context.cwd.endsWith("/") ? context.cwd : `${context.cwd}/`);
  return new BytePath(concatenate([prefix, bytes]));
}

async function admitEmptyDirectory(context: CommandContext, path: FusePath): Promise<void> {
  const stat = await statFusePath(context.fs, path, { signal: context.signal, followFinal: false }).catch(error => {
    context.signal.throwIfAborted();
    if (codeOf(error) !== "ENOENT") throw error;
    return undefined;
  });
  if (stat && stat.type !== "directory") throw new FsError("ENOTDIR", { syscall: "rmdir", ...(typeof path === "string" ? { path } : {}) });
  await admitFilesystemModes(context, "rmdir", ["directory"]);
}

async function removeEmptyDirectory(context: CommandContext, path: FusePath): Promise<void> {
  await admitEmptyDirectory(context, path);
  await rmdirFusePath(context.fs, path, { signal: context.signal });
}

export function createRmCommand(configuration: RmCommandsOptions = {}): CommandDefinition {
  const maxRecursiveDirectoryDepth = configuration.limits?.maxRecursiveDirectoryDepth ?? Infinity;
  if (maxRecursiveDirectoryDepth !== Infinity && (!Number.isSafeInteger(maxRecursiveDirectoryDepth) || maxRecursiveDirectoryDepth < 0)) {
    throw new RangeError("maxRecursiveDirectoryDepth must be a nonnegative safe integer or Infinity");
  }
  const maxDirectoryEntries = configuration.limits?.maxDirectoryEntries ?? Infinity;
  const readByteDirectory = createByteDirectoryReader(maxDirectoryEntries);
  const definition = define("rm", async context => {
    let interactive: "never" | "once" | "always" = "never";
    let force = false;
    let ended = false;
    const args: ShellValue[] = [];
    for (const name of getCommandArguments(context).values) {
      const argument = shellValueText(name);
      if (ended) { args.push(name); continue; }
      if (argument === "--") { ended = true; args.push(name); continue; }
      if (argument === "--interactive" || argument.startsWith("--interactive=")) {
        const policy = argument === "--interactive" ? "always" : argument.slice("--interactive=".length);
        const policies = { never: "never", no: "never", none: "never", once: "once", always: "always", yes: "always" } as const;
        const matches = Object.keys(policies).filter(name => policy && name.startsWith(policy));
        const modes = new Set(matches.map(name => policies[name as keyof typeof policies]));
        if (modes.size !== 1) throw new UsageError(`${modes.size ? "ambiguous" : "invalid"} argument '${policy}' for 'interactive'`);
        interactive = [...modes][0]!;
        if (interactive !== "never") force = false;
        continue;
      }
      const flags = argument === "--force" ? "f" : argument.startsWith("-") && !argument.startsWith("--") ? argument.slice(1) : "";
      for (const flag of flags) {
        if (flag === "f") { force = true; interactive = "never"; }
        else if (flag === "i") { interactive = "always"; force = false; }
        else if (flag === "I") { interactive = "once"; force = false; }
      }
      args.push(name);
    }
    const operands: ShellValue[] = [];
    const parsed = options(args.map(shellValueText), "rRfdviI", RM_LONG_OPTIONS, false,
      index => operands.push(args[index]!));
    if (force) parsed.flags.add("f"); else parsed.flags.delete("f");
    if (!parsed.flags.has("f")) requireOperands(parsed.operands);
    const recursive = parsed.flags.has("r") || parsed.flags.has("R");
    const recursiveTraversal = recursive && (parsed.flags.has("v") || interactive === "always" || maxRecursiveDirectoryDepth !== Infinity || maxDirectoryEntries !== Infinity);
    let answers: AsyncGenerator<{ bytes: Uint8Array }> | undefined;
    const confirm = async (question: string): Promise<boolean> => {
      answers ??= lines(readBytes(context.stdin, context.signal));
      await writeBytes(context.stderr, new TextEncoder().encode(`rm: ${question}? `), context.signal);
      const answer = await answers.next();
      const first = answer.done ? undefined : answer.value.bytes[0];
      return first === 0x79 || first === 0x59;
    };
    try {
      if (interactive === "once" && (recursive || parsed.operands.length > 3)
        && !await confirm(`remove ${parsed.operands.length} argument${parsed.operands.length === 1 ? "" : "s"}${recursive ? " recursively" : ""}`)) return { exitCode: 0 };
      const remove = async (name: ShellValue, preflight: boolean, depth = 0): Promise<boolean> => {
        const operand = shellValueText(name);
        if (force && operand === "") return true;
        const path = pathOf(context, operand);
        if (!preflight && (path === "/" || [".", ".."].includes(operand.replace(/\/+$/u, "").split("/").at(-1)!))) throw new FsError("EBUSY", { path, message: "refusing to remove root, '.' or '..'" });
        const target = streamPath(context, name);
        const stat = await statFusePath(context.fs, target, { signal: context.signal, followFinal: false }).catch(error => {
          context.signal.throwIfAborted();
          if (codeOf(error) === "ENOENT" || force && codeOf(error) === "ENOTDIR") return undefined;
          throw error;
        });
        if (preflight) {
          if (!stat) return true;
          const mode = stat.type === "directory" ? recursive ? "recursive" : "directory" : "file";
          if (mode === "directory") await admitEmptyDirectory(context, target);
          else await admitFilesystemModes(context, "rm", [mode]);
          return true;
        }
        if (!stat) {
          if (parsed.flags.has("f")) return true;
          throw new FsError("ENOENT", { path });
        }
        if (stat.type === "directory" && !recursive && !parsed.flags.has("d")) throw new FsError("EISDIR", { path });
        if (interactive === "always" || recursiveTraversal) {
          const display = escapeText(operand, "display");
          if (stat.type === "directory" && recursive) {
            if (depth > maxRecursiveDirectoryDepth) throw new FsError("ELOOP", { path });
            using entries = await readByteDirectory(context, target, true);
            if (entries.length) {
              if (interactive === "always" && !await confirm(`descend into directory '${display}'`)) return false;
              let removed = true;
              for (const entry of entries) {
                const child = concatShellValues([name, operand.endsWith("/") ? "" : "/", shellValueFromBytes(entry.name)]);
                if (!await remove(child, false, depth + 1)) removed = false;
              }
              if (!removed) return false;
            }
          }
          const type = stat.type === "file" ? stat.size === 0n ? "regular empty file" : "regular file" : stat.type === "symlink" ? "symbolic link" : "directory";
          if (interactive === "always" && !await confirm(`remove ${type} '${display}'`)) return false;
        }
        if (stat.type === "directory" && (!recursive || recursiveTraversal)) {
          try { await removeEmptyDirectory(context, target); }
          catch (error) {
            context.signal.throwIfAborted();
            if (!parsed.flags.has("f") || codeOf(error) !== "ENOENT") throw error;
            return true;
          }
        } else {
          await removeFusePath(context.fs, target, { recursive: recursive && stat.type === "directory", force: parsed.flags.has("f"), signal: context.signal });
        }
        if (parsed.flags.has("v")) await output(context, `removed ${stat.type === "directory" ? "directory " : ""}'${escapeText(operand, "display")}'\n`);
        return true;
      };
      let exitCode = 0;
      for (const preflight of [true, false]) for (const operand of operands) {
        context.signal.throwIfAborted();
        try { await remove(operand, preflight); }
        catch (error) {
          context.signal.throwIfAborted();
          if (preflight) continue;
          if (error instanceof FsError && error.code === "EPIPE") throw error;
          await diagnostic(context, error);
          exitCode = 1;
        }
      }
      return { exitCode };
    } finally { if (answers) await answers.return(undefined); }
  });
  return { ...definition, runtimeIdentity: commandRuntimeIdentity, filesystemRequirements: filesystemCommandRequirements.rm };
}

export function createRmCommands(options: RmCommandsOptions = {}): readonly CommandDefinition[] {
  return [createRmCommand(options)];
}

export function rmCommands(options: RmCommandsOptions = {}): VirtualShellPlugin {
  const commands = createRmCommands(options);
  return { name: "rm-commands", setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
