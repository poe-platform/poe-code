import { createRmCommand } from "./rm/index.js";
import { createMkdirCommand } from "./mkdir/index.js";
import { createLsCommand } from "./ls/index.js";
import { createMvCommand } from "./mv/index.js";
import { createCpCommand } from "./cp/index.js";
import { maybeStat, needCapability, childOperand } from "safe-bash-io-engine/commands/filesystem-operands";
import { createTouchCommand } from "./touch/index.js";
import { createReadlinkCommand } from "./readlink/index.js";
import { createRealpathCommand } from "./realpath/index.js";
import { BytePath } from "@poe-code/safe-fs/contracts";
import { resolveFusePath, statFusePath, realpathFusePath, removeFusePath, rmdirFusePath, linkFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import {
  basename, dirname, FsError, joinPath, relativePath,
  readBytes, writeBytes, type CommandContext, type CommandDefinition, type CommandHandler, type FuseStat,
} from "../contracts/index.js";
import { codeOf, define, diagnostic, lines, options, output, pathOf, requireOperands, UsageError, value } from "./internal.js";
import { getCommandArguments } from "../contracts/command.js";
import { concatShellValues, shellValueBytes, shellValueFromBytes, shellValueText, type ShellValue } from "../contracts/value.js";
import { streamPath } from "./stream-input.js";

import { escapeText } from "../escaping.js";
import { admitFilesystemModes, filesystemCommandRequirements } from "./filesystem-requirements.js";
import { createDirectoryReader, type DirectoryReader } from "./directory-admission.js";
import { PublicDiagnostic } from "../diagnostics.js";
import { canonicalizeReadlinkMissing } from "./readlink-missing.js";
import { matchBackupMode, normalizeBackupSuffix, prepareCopyBackup } from "safe-bash-io-engine/commands/copy-backup";

// Operand directories start at depth zero; files inside the last admitted
// directory do not consume another directory-recursion level.
const RMDIR_LONG_OPTIONS = Object.freeze({ parents: "p", verbose: "v", "ignore-fail-on-non-empty": false } as const);

async function admitEmptyDirectory(context: CommandContext, path: string | BytePath, _readDirectory: DirectoryReader): Promise<void> {
  const stat = await statFusePath(context.fs, path, { signal: context.signal, followFinal: false }).catch(error => {
    context.signal.throwIfAborted();
    if (codeOf(error) !== "ENOENT") throw error;
    return undefined;
  });
  if (stat && stat.type !== "directory") throw new FsError("ENOTDIR", { syscall: "rmdir", ...(typeof path === "string" ? { path } : {}) });
  await admitFilesystemModes(context, "rmdir", ["directory"]);
}

async function removeEmptyDirectory(context: CommandContext, path: string | BytePath, readDirectory: DirectoryReader): Promise<void> {
  await admitEmptyDirectory(context, path, readDirectory);
  await rmdirFusePath(context.fs, path, { signal: context.signal });
}

export const defaultMkdirExecutors = new WeakSet<CommandHandler>();
export const defaultRmExecutors = new WeakSet<CommandHandler>();

export function filesystemCommands(maxDirectoryEntries?: number, maxRecursiveDirectoryDepth = Infinity): CommandDefinition[] {
  if (maxRecursiveDirectoryDepth !== Infinity && (!Number.isSafeInteger(maxRecursiveDirectoryDepth) || maxRecursiveDirectoryDepth < 0)) {
    throw new RangeError("maxRecursiveDirectoryDepth must be a nonnegative safe integer or Infinity");
  }
  const readDirectory = createDirectoryReader(maxDirectoryEntries);
  const commands = [
    createMkdirCommand(),
    createTouchCommand(),
    createCpCommand({ limits: { ...(maxDirectoryEntries === undefined ? {} : { maxDirectoryEntries }), maxRecursiveDirectoryDepth } }),
    createMvCommand({ limits: { ...(maxDirectoryEntries === undefined ? {} : { maxDirectoryEntries }), maxRecursiveDirectoryDepth } }),
    createRmCommand({ limits: { ...(maxDirectoryEntries === undefined ? {} : { maxDirectoryEntries }), maxRecursiveDirectoryDepth } }),
    define("rmdir", async context => {
      const args = getCommandArguments(context);
      const operands: ShellValue[] = [];
      const parsed = options(args.args, "pv", RMDIR_LONG_OPTIONS, false, index => operands.push(args.values[index]!));
      requireOperands(parsed.operands);
      const remove = async (name: ShellValue, preflight: boolean): Promise<void> => {
        const operand = shellValueText(name);
        // Text tracks parent boundaries and display; filesystem calls retain bytes.
        let path = pathOf(context, operand);
        let target = streamPath(context, name);
        let displayPath = operand;
        const stop = operand.startsWith("/") ? "/" : dirname(pathOf(context, operand.split("/").find(part => part && part !== ".") ?? operand));
        do {
          if (!preflight && path === "/") throw new FsError("EBUSY", { path });
          try {
            if (preflight) await admitEmptyDirectory(context, target, readDirectory);
            else await removeEmptyDirectory(context, target, readDirectory);
          }
          catch (error) {
            context.signal.throwIfAborted();
            if (parsed.flags.has("ignore-fail-on-non-empty") && codeOf(error) === "ENOTEMPTY") return;
            throw error;
          }
          if (!preflight && parsed.flags.has("v")) await output(context, `rmdir: removing directory, '${escapeText(displayPath, "display")}'\n`);
          path = dirname(path);
          if (typeof target === "string") target = path;
          else {
            const bytes = target.bytes();
            let end = bytes.length;
            while (end > 0 && bytes[end - 1] === 47) end--;
            target = new BytePath(bytes.slice(0, Math.max(1, bytes.lastIndexOf(47, end - 1))));
          }
          displayPath = dirname(displayPath);
        } while (parsed.flags.has("p") && path !== "/" && path !== stop);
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
    }),
    define("ln", async context => {
      const commandArgs = getCommandArguments(context);
      const operands: ShellValue[] = [];
      let targetDirectory: ShellValue | undefined;
      let ended = false;
      let optionValue = false;
      let logical = false;
      let interactive = false;
      const args = commandArgs.args.map(argument => {
        if (optionValue) { optionValue = false; return argument; }
        if (argument === "--") ended = true;
        if (!ended) {
          if (argument === "--logical") logical = true;
          else if (argument === "--physical") logical = false;
          else if (argument === "--interactive") interactive = true;
          else if (argument === "--force") interactive = false;
          else if (argument === "--suffix" || argument === "--target-directory") optionValue = true;
          else if (argument.startsWith("-") && !argument.startsWith("--")) {
            for (let offset = 1; offset < argument.length; offset++) {
              const flag = argument[offset]!;
              if (flag === "L" || flag === "P") logical = flag === "L";
              if (flag === "i" || flag === "f") interactive = flag === "i";
              if (flag === "S" || flag === "t") {
                optionValue = offset === argument.length - 1;
                break;
              }
            }
          }
        }
        return !ended && argument === "--backup" ? `--backup=${context.env.VERSION_CONTROL || "existing"}` : argument;
      });
      const parsed = options(args, "srifnTvbLPS:t:", { symbolic: "s", relative: "r", interactive: "i", force: "f", "no-dereference": "n", "no-target-directory": "T", verbose: "v", logical: "L", physical: "P", backup: "backup:", suffix: "S", "target-directory": "t" }, false,
        index => operands.push(commandArgs.values[index]!),
        (key, index, offset) => {
          if (key !== "t") return;
          const argument = commandArgs.values[index]!;
          targetDirectory = offset === 0 ? argument : typeof argument === "string" ? argument.slice(offset)
            : shellValueFromBytes(shellValueBytes(argument).subarray(offset));
        });
      if ((parsed.values.get("t")?.length ?? 0) > 1) throw new PublicDiagnostic("multiple target directories specified");
      if (parsed.flags.has("r") && !parsed.flags.has("s")) throw new UsageError("cannot do --relative without --symbolic");
      if (targetDirectory !== undefined && parsed.flags.has("T")) throw new UsageError("cannot combine --target-directory and --no-target-directory");
      const control = value(parsed, "backup") ?? (parsed.flags.has("b") || parsed.flags.has("S") ? context.env.VERSION_CONTROL || "existing" : "none");
      const backupMode = matchBackupMode(control);
      const backupSuffix = normalizeBackupSuffix(value(parsed, "S") ?? context.env.SIMPLE_BACKUP_SUFFIX);
      requireOperands(parsed.operands);
      if (parsed.flags.has("T")) requireOperands(parsed.operands, 2, 2);
      if (targetDirectory !== undefined) operands.push(targetDirectory);
      else if (operands.length === 1) operands.push(".");
      const targetOperand = operands.pop()!;
      const target = streamPath(context, targetOperand);
      const targetText = pathOf(context, shellValueText(targetOperand));
      const stat = async (path: string | BytePath, follow = true): Promise<FuseStat | undefined> => {
        if (typeof path === "string") return maybeStat(context, path, follow);
        try { return await statFusePath(context.fs, path, { signal: context.signal, followFinal: follow }); }
        catch (error) {
          context.signal.throwIfAborted();
          const code = codeOf(error);
          if (code === "ENOENT" || (follow && (code === "ENOTDIR" || code === "ELOOP")
            && await statFusePath(context.fs, path, { signal: context.signal, followFinal: false }).then(entry => entry.type === "symlink", () => false))) return undefined;
          throw error;
        }
      };
      const directory = !parsed.flags.has("T") && (await stat(target, targetDirectory !== undefined || !parsed.flags.has("n")))?.type === "directory";
      if (targetDirectory !== undefined && !directory || operands.length > 1 && !directory) throw new FsError("ENOTDIR", { path: targetText });
      const symbolic = parsed.flags.has("s");
      needCapability(context, symbolic ? "symlink" : "link");
      const answers = lines(readBytes(context.stdin, context.signal));
      let declined = false;
      try {
        const link = async (name: ShellValue, preflight: boolean): Promise<void> => {
          const operand = shellValueText(name);
          let destination = target;
          const destinationText = directory ? joinPath(targetText, basename(operand)) : targetText;
          if (directory) {
            let leaf: ShellValue = basename(operand);
            if (typeof name !== "string") {
              const bytes = shellValueBytes(name);
              let end = bytes.length;
              while (end > 0 && bytes[end - 1] === 47) end--;
              leaf = shellValueFromBytes(bytes.subarray(bytes.lastIndexOf(47, end - 1) + 1, end));
            }
            destination = streamPath(context, concatShellValues([targetOperand, "/", leaf]));
          }
          const existing = await stat(destination, false);
          if (preflight) {
            const replacing = existing && (interactive || parsed.flags.has("f") || backupMode !== "none");
            await admitFilesystemModes(context, "ln", replacing && backupMode !== "none" ? [symbolic ? "backup-symlink" : "backup"]
              : [symbolic ? "symbolic" : "hard", ...replacing ? ["replace"] : []]);
            return;
          }
          let source = streamPath(context, name);
          if (!symbolic && logical) {
            const resolved = await resolveFusePath(context.fs, source, { signal: context.signal });
            try { source = resolved.canonicalPath; }
            finally { await resolved.forget(); }
          }
          const linkTarget = parsed.flags.has("r")
            ? relativePath(
              await canonicalizeReadlinkMissing(context, dirname(destinationText)),
              await canonicalizeReadlinkMissing(context, operand.startsWith("/") ? operand : `${context.cwd}/${operand}`),
            ) || "." : operand;
          if (!symbolic && source === destination) throw new FsError("EEXIST", { path: destinationText });
          let published = false;
          if (existing && (interactive || parsed.flags.has("f") || backupMode !== "none")) {
            if (existing.type === "directory") throw new FsError("EISDIR", { path: destinationText });
            if (!symbolic) {
              const from = await resolveFusePath(context.fs, source, { followFinal: false, signal: context.signal });
              try {
                if (from.attr.type === "directory") throw new FsError("EPERM", { path: pathOf(context, operand) });
                const to = await resolveFusePath(context.fs, destination, { followFinal: false, signal: context.signal });
                try {
                  const left = from.canonicalPath.bytes(), right = to.canonicalPath.bytes();
                  if (left.length === right.length && left.every((byte, index) => byte === right[index])) {
                    throw new FsError("EEXIST", { path: destinationText, message: "source and destination are the same file" });
                  }
                } finally { await to.forget(); }
              } finally { await from.forget(); }
            } else {
              const sourceEntry = joinPath(await canonicalizeReadlinkMissing(context, dirname(pathOf(context, operand))), basename(operand));
              const targetEntry = joinPath(await realpathFusePath(context.fs, dirname(destinationText), { signal: context.signal }), basename(destinationText));
              if (sourceEntry === targetEntry) throw new FsError("EEXIST", { path: destinationText, message: "source and destination are the same file" });
              if (backupMode === "none" && existing.type !== "symlink") {
                let referent: string | undefined;
                try { referent = await realpathFusePath(context.fs, source, { signal: context.signal }); }
                catch (error) {
                  context.signal.throwIfAborted();
                  if (!["ENOENT", "ENOTDIR", "ELOOP"].includes(codeOf(error) ?? "")) throw error;
                }
                if (referent === targetEntry) throw new FsError("EEXIST", { path: destinationText, message: "source and destination are the same file" });
              }
            }
            if (interactive) {
              const displayTarget = directory ? childOperand(shellValueText(targetOperand), basename(operand)) : shellValueText(targetOperand);
              await writeBytes(context.stderr, new TextEncoder().encode(`ln: replace '${escapeText(displayTarget, "display")}'? `), context.signal);
              const answer = await answers.next();
              const first = answer.done ? undefined : answer.value.bytes[0];
              if (first !== 0x79 && first !== 0x59) { declined = true; return; }
            }
            if (backupMode !== "none") {
              const current = await resolveFusePath(context.fs, destination, { followFinal: false, signal: context.signal });
              try {
                if (!existing.revision) throw new FsError("ENOTSUP", { path: destinationText });
                await context.fs.getattr(current.ino, undefined, { expected: existing.revision, signal: context.signal }).catch(error => {
                  context.signal.throwIfAborted();
                  if (error instanceof FsError && error.code === "EAGAIN") throw new FsError("EAGAIN", { path: destinationText });
                  throw error;
                });
                const from = symbolic ? undefined : await resolveFusePath(context.fs, source, { followFinal: false, signal: context.signal });
                try {
                  const plan = await prepareCopyBackup(context, destinationText, current, { mode: backupMode, suffix: backupSuffix }, readDirectory, from ? [from] : []);
                  if (plan.path === source || plan.path === destination) throw new FsError("EINVAL", { path: plan.path, message: "backup would overwrite source or destination" });
                  if (symbolic ? !context.fs.publishSymlink : !context.fs.link) throw new FsError("ENOTSUP", { path: destinationText });
                  const entry = symbolic
                    ? await context.fs.publishSymlink!(plan.parent, plan.name, new TextEncoder().encode(linkTarget), { ...plan.options, expected: existing.revision })
                    : await context.fs.link!(from!.ino, plan.parent, plan.name, { ...plan.options, expected: existing.revision });
                  await context.fs.forget(entry.ino, 1);
                  published = true;
                } finally { await from?.forget(); }
              } finally { await current.forget(); }
            } else await removeFusePath(context.fs, destination, { signal: context.signal });
          }
          if (!published) {
            if (symbolic) await symlinkFusePath(context.fs, linkTarget, destination, { signal: context.signal });
            else await linkFusePath(context.fs, source, destination, { signal: context.signal });
          }
          if (parsed.flags.has("v")) {
            const displayTarget = directory ? childOperand(shellValueText(targetOperand), basename(operand)) : shellValueText(targetOperand);
            await output(context, `'${escapeText(displayTarget, "display")}' ${symbolic ? "->" : "=>"} '${escapeText(linkTarget, "display")}'\n`);
          }
        };
        let exitCode = 0;
        for (const preflight of [true, false]) for (const operand of operands) {
          context.signal.throwIfAborted();
          try { await link(operand, preflight); }
          catch (error) {
            context.signal.throwIfAborted();
            if (preflight) continue;
            if (error instanceof FsError && error.code === "EPIPE") throw error;
            await diagnostic(context, error);
            exitCode = 1;
          }
        }
        return { exitCode: declined ? 1 : exitCode };
      } finally { await answers.return(undefined); }
    }),
    createReadlinkCommand(),
    createRealpathCommand(),
    createLsCommand({ limits: { ...(maxDirectoryEntries === undefined ? {} : { maxDirectoryEntries }), maxRecursiveDirectoryDepth } }),
  ].map(command => {
    const requirements = filesystemCommandRequirements[command.name as keyof typeof filesystemCommandRequirements];
    return requirements ? { ...command, filesystemRequirements: requirements } : command;
  });
  for (const command of commands) {
    if (command.name === "mkdir") defaultMkdirExecutors.add(command.execute);
    else if (command.name === "rm" && maxRecursiveDirectoryDepth === Infinity) defaultRmExecutors.add(command.execute);
  }
  return commands;
}
