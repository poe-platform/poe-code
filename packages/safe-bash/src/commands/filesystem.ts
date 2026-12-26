import { createLsCommand } from "./ls/index.js";
import { createCpCommand } from "./cp/index.js";
import { preflightOperands, maybeStat, needCapability, destinations, childOperand } from "safe-bash-io-engine/commands/filesystem-operands";
import { createTouchCommand } from "./touch/index.js";
import { createReadlinkCommand } from "./readlink/index.js";
import { createRealpathCommand } from "./realpath/index.js";
import { BytePath } from "@poe-code/safe-fs/contracts";
import { resolveFusePath, statFusePath, realpathFusePath, mkdirFusePath, removeFusePath, rmdirFusePath, renameFusePath, linkFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import {
  basename, dirname, FsError, joinPath, normalizePath, relativePath,
  readBytes, writeBytes, type CommandContext, type CommandDefinition, type CommandHandler, type FuseStat,
} from "../contracts/index.js";
import { codeOf, define, diagnostic, eachOperand, lines, options, output, pathOf, requireOperands, UsageError, value } from "./internal.js";
import { getCommandArguments } from "../contracts/command.js";
import { concatShellValues, shellValueBytes, shellValueFromBytes, shellValueText, type ShellValue } from "../contracts/value.js";
import { streamPath } from "./stream-input.js";

import { escapeText, quoteShellOperand } from "../escaping.js";
import { compareObservedEntries } from "./copy-identity.js";
import { MoveBudget, moveAcrossDevices, symlinkAliasesMoveTarget } from "./move.js";
import { admitFilesystemModes, filesystemCommandRequirements } from "./filesystem-requirements.js";
import { createDirectoryReader, type DirectoryReader } from "./directory-admission.js";
import { PublicDiagnostic } from "../diagnostics.js";
import { canonicalizeReadlinkMissing } from "./readlink-missing.js";
import { modeChange } from "./metadata/chmod.js";
import { creationUmask } from "../fs/creation-mask.js";
import { matchBackupMode, normalizeBackupSuffix, prepareCopyBackup } from "safe-bash-io-engine/commands/copy-backup";

// Operand directories start at depth zero; files inside the last admitted
// directory do not consume another directory-recursion level.
const MKDIR_LONG_OPTIONS = Object.freeze({ parents: "p", mode: "m", verbose: "v" } as const);
const MV_LONG_OPTIONS = Object.freeze({
  force: "f", interactive: "i", "no-clobber": "n", update: "update::", verbose: "v", backup: "backup:", suffix: "S",
  "no-target-directory": "T", "target-directory": "t",
} as const);
const RM_LONG_OPTIONS = Object.freeze({
  recursive: "r", force: "f", dir: "d", verbose: "v",
  // Accept GNU spellings without disabling virtual-root protection.
  "preserve-root": false, "no-preserve-root": false,
} as const);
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
    define("mkdir", async context => {
      const parsed = options(context.args, "pm:v", MKDIR_LONG_OPTIONS);
      requireOperands(parsed.operands);
      const mode = value(parsed, "m");
      const mask: unknown = Reflect.get(context.fs, creationUmask);
      const umask = typeof mask === "number" ? mask : 0o022;
      const directoryMode = mode === undefined ? undefined : modeChange(mode, umask)({ type: "directory", mode: 0o777 & ~umask });
      const createDirectory = async (operand: string, preflight: boolean): Promise<void> => {
        const path = pathOf(context, operand);
        const recursive = parsed.flags.has("p");
        const stat = await maybeStat(context, path, recursive);
        if (stat) {
          if (!recursive || stat.type !== "directory") throw new FsError("EEXIST", { syscall: "mkdir", path });
          if (!stat.implicitDirectory) return;
        }
        await admitFilesystemModes(context, "mkdir", [recursive ? "parents" : "directory"]);
        if (!preflight) {
          const created: string[] = [];
          if (!stat && parsed.flags.has("v")) {
            if (recursive) {
              const seen = new Set<string>();
              for (let index = 1; index < operand.length; index++) {
                if (operand[index] !== "/" || operand[index - 1] === "/") continue;
                const parent = operand.slice(0, index);
                const parentPath = normalizePath(pathOf(context, parent));
                if (parentPath === normalizePath(path) || seen.has(parentPath)) continue;
                seen.add(parentPath);
                if (!await maybeStat(context, parentPath)) created.push(parent);
              }
            }
            created.push(operand);
          }
          if (recursive && !stat && (directoryMode !== undefined || (umask & 0o300) !== 0)) {
            await mkdirFusePath(context.fs, dirname(path), { recursive: true, mode: (0o777 & ~umask) | 0o300, signal: context.signal });
          }
          const effectiveMode = directoryMode ?? (0o777 & ~umask);
          await mkdirFusePath(context.fs, path, { recursive, ...(effectiveMode === undefined ? {} : { mode: effectiveMode }), signal: context.signal });
          for (const directory of created) await output(context, `mkdir: created directory '${escapeText(directory, "display")}'\n`);
        }
      };
      await preflightOperands(context, parsed.operands, operand => createDirectory(operand, true));
      return eachOperand(context, parsed.operands, operand => createDirectory(operand, false));
    }),
    createTouchCommand(),
    createCpCommand({ limits: { ...(maxDirectoryEntries === undefined ? {} : { maxDirectoryEntries }), maxRecursiveDirectoryDepth } }),
    define("mv", async context => {
      let ended = false;
      let optionValue = false;
      let overwrite: "f" | "i" | "n" | undefined;
      const args = context.args.map(argument => {
        if (optionValue) { optionValue = false; return argument; }
        if (argument === "--") ended = true;
        if (ended) return argument;
        if (argument === "--force") overwrite = "f";
        else if (argument === "--interactive") overwrite = "i";
        else if (argument === "--no-clobber") overwrite = "n";
        else if (argument.startsWith("-") && !argument.startsWith("--")) {
          for (let offset = 1; offset < argument.length; offset++) {
            const flag = argument[offset];
            if (flag === "S" || flag === "t") {
              optionValue = offset === argument.length - 1;
              break;
            }
            if (flag === "f" || flag === "i" || flag === "n") overwrite = flag;
          }
        }
        if (argument === "--suffix" || argument === "--target-directory") optionValue = true;
        return argument === "--backup" ? `--backup=${context.env.VERSION_CONTROL || "existing"}` : argument;
      });
      let update = "all";
      const parsed = options(args, "finuvbS:Tt:", MV_LONG_OPTIONS, false, undefined, undefined, (flag, argument) => {
        if (flag === "u") update = "older";
        else if (flag === "update") {
          if (argument !== undefined && argument !== "all" && argument !== "older" && argument !== "none" && argument !== "none-fail") {
            throw new UsageError(`invalid argument '${argument}' for 'update'`);
          }
          update = argument ?? "older";
        }
      });
      for (const flag of ["f", "i", "n"]) if (flag !== overwrite) parsed.flags.delete(flag);
      if (parsed.flags.has("n")) update = "none";
      const noClobber = update === "none" || update === "none-fail";
      const control = value(parsed, "backup") ?? (parsed.flags.has("b") || parsed.flags.has("S") ? context.env.VERSION_CONTROL || "existing" : "none");
      const backupMode = matchBackupMode(control);
      if (backupMode !== "none" && parsed.flags.has("n")) throw new UsageError("options --backup and --no-clobber are mutually exclusive");
      if (backupMode !== "none" && noClobber) throw new UsageError(`options --backup and --update=${update} are mutually exclusive`);
      const backupSuffix = normalizeBackupSuffix(value(parsed, "S") ?? context.env.SIMPLE_BACKUP_SUFFIX);
      if ((parsed.values.get("t")?.length ?? 0) > 1) throw new PublicDiagnostic("multiple target directories specified");
      const targetDirectory = value(parsed, "t");
      if (targetDirectory !== undefined && parsed.flags.has("T")) throw new UsageError("cannot combine --target-directory and --no-target-directory");
      let destination;
      if (targetDirectory !== undefined) {
        requireOperands(parsed.operands);
        const target = pathOf(context, targetDirectory);
        if ((await statFusePath(context.fs, target, { signal: context.signal })).type !== "directory") throw new FsError("ENOTDIR", { path: target });
        destination = { target, directory: true, sources: parsed.operands };
      } else if (parsed.flags.has("T")) {
        requireOperands(parsed.operands, 2, 2);
        destination = { target: pathOf(context, parsed.operands[1]!), directory: false, sources: parsed.operands.slice(0, 1) };
      } else destination = await destinations(context, parsed.operands);
      const budget = new MoveBudget(context.signal);
      const targetOperand = targetDirectory ?? parsed.operands.at(-1)!;
      const displayTargetFor = (source: string) => destination.directory ? childOperand(targetOperand, basename(source)) : targetOperand;
      const sameFile = (operand: string, source: string) => new PublicDiagnostic(`${quoteShellOperand(operand)} and ${quoteShellOperand(displayTargetFor(source))} are the same file`);
      const notReplacing = (source: string) => new PublicDiagnostic(`not replacing ${quoteShellOperand(displayTargetFor(source))}`);
      // Backups rename directory entries. An inode can have several names.
      const distinctEntries = async (source: string, target: string) => {
        const a = dirname(source), b = dirname(target);
        if (a !== b) {
          const opts = { signal: context.signal };
          if (await compareObservedEntries(context.fs, a, context.fs, b, opts) === "distinct") return true;
        }
        const srcName = basename(source), dstName = basename(target);
        if (srcName === dstName) return false;
        using names = await readDirectory(context, a);
        if (!names.some(entry => entry.name === srcName)) return false;
        using targetNames = a === b ? undefined : await readDirectory(context, b);
        return (targetNames ?? names).some(entry => entry.name === dstName);
      };
      const entryIdentity = (source: string, target: string, _from: FuseStat, _to: FuseStat) =>
        compareObservedEntries(context.fs, source, context.fs, target, { followFinal: false, signal: context.signal });
      const checkPair = async (source: string, target: string, from: FuseStat, to: FuseStat, operand: string) => {
        if (source === target) throw sameFile(operand, source);
        const identity = await entryIdentity(source, target, from, to);
        if (identity === "same" && (backupMode === "none" || from.type === "directory" || !await distinctEntries(source, target))) throw sameFile(operand, source);
        if (backupMode === "none" && await symlinkAliasesMoveTarget(context, source, target, from, to)) throw sameFile(operand, source);
        return identity;
      };
      const shouldSkip = async (source: string, target: string, operand: string): Promise<boolean> => {
        if (update === "all") return false;
        const targetStat = await maybeStat(context, target, false);
        if (!targetStat) return false;
        if (noClobber) {
          if (update === "none-fail") throw notReplacing(source);
          return true;
        }
        const sourceStat = await statFusePath(context.fs, source, { followFinal: false, signal: context.signal });
        if (sourceStat.type === "directory" || targetStat.type === "directory"
          || !(sourceStat.mtimeNs !== undefined && targetStat.mtimeNs !== undefined && sourceStat.mtimeNs <= targetStat.mtimeNs)) return false;
        await checkPair(source, target, sourceStat, targetStat, operand);
        return true;
      };
      await preflightOperands(context, destination.sources, async operand => {
        const source = pathOf(context, operand);
        const target = destination.directory ? joinPath(destination.target, basename(source)) : destination.target;
        if (await shouldSkip(source, target, operand)) return;
        await admitFilesystemModes(context, "mv", ["rename"]);
      });
      const answers = lines(readBytes(context.stdin, context.signal));
      let declined = false;
      try {
        const result = await eachOperand(context, destination.sources, async operand => {
          const source = pathOf(context, operand);
          const target = destination.directory ? joinPath(destination.target, basename(source)) : destination.target;
          if (await shouldSkip(source, target, operand)) return;
            const displayTarget = displayTargetFor(source);
          if (parsed.flags.has("i")) {
            const sourceStat = await statFusePath(context.fs, source, { followFinal: false, signal: context.signal });
            const targetStat = await maybeStat(context, target, false);
            if (targetStat) {
              await checkPair(source, target, sourceStat, targetStat, operand);
              await writeBytes(context.stderr, new TextEncoder().encode(`mv: overwrite ${quoteShellOperand(displayTarget)}? `), context.signal);
              const answer = await answers.next();
              const first = answer.done ? undefined : answer.value.bytes[0];
              if (first !== 0x79 && first !== 0x59) { declined = true; return; }
            }
          }
          let backup: string | undefined;
          if (backupMode !== "none") {
            const sourceStat = await statFusePath(context.fs, source, { followFinal: false, signal: context.signal });
            const targetStat = await maybeStat(context, target, false);
            if (targetStat) {
              const identity = await checkPair(source, target, sourceStat, targetStat, operand);
              if (identity === "unknown") throw new FsError("ENOTSUP", { path: source, dest: target, message: "backup rename lacks authoritative distinctness" });
              if ((sourceStat.type === "directory") !== (targetStat.type === "directory")) throw new FsError(sourceStat.type === "directory" ? "ENOTDIR" : "EISDIR", { path: target });
              const backupConflict = () => new PublicDiagnostic(`backing up ${quoteShellOperand(displayTarget)} might destroy source;  ${quoteShellOperand(operand)} not moved`);
              const simple = target + backupSuffix;
              if (backupMode !== "numbered" && basename(source) === basename(simple) && !await distinctEntries(source, simple)) throw backupConflict();
              let largest = 0n;
              if (backupMode !== "simple") {
                const prefix = `${basename(target)}.~`;
                using entries = await readDirectory(context, dirname(target));
                for (const entry of entries) {
                  if (!entry.name.startsWith(prefix) || !entry.name.endsWith("~")) continue;
                  const digits = entry.name.slice(prefix.length, -1);
                  if (!digits || digits[0] === "0" || !Array.from(digits).every(char => char >= "0" && char <= "9")) continue;
                  const number = BigInt(digits);
                  if (number > largest) largest = number;
                }
              }
              backup = backupMode === "numbered" || largest > 0n ? `${target}.~${largest + 1n}~` : simple;
              if (backup === source || backup === target) throw backupConflict();
              const backupStat = await maybeStat(context, backup, false);
              if (backupStat) {
                const relation = await entryIdentity(source, backup, sourceStat, backupStat);
                if (relation === "unknown" || relation === "same" && !await distinctEntries(source, backup)) throw backupConflict();
              }
              await admitFilesystemModes(context, "mv", ["rename"]);
              await renameFusePath(context.fs, target, backup, { signal: context.signal });
            }
          }
          try {
            try {
              const plain = !parsed.flags.has("i") && !noClobber && backupMode === "none";
              {
                if (plain) {
                  const to = await maybeStat(context, target, false);
                  if (to) await checkPair(source, target, await statFusePath(context.fs, source, { followFinal: false, signal: context.signal }), to, operand);
                }
                await renameFusePath(context.fs, source, target, { signal: context.signal, ...(noClobber ? { noReplace: true } : {}) });
              }
            }
            catch (error) {
              context.signal.throwIfAborted();
              if (noClobber) {
                if (codeOf(error) === "EEXIST") {
                  if (update === "none-fail") throw notReplacing(source);
                  return;
                }
                throw error;
              }
              if (codeOf(error) !== "EXDEV") throw error;
              const moved = await moveAcrossDevices(context, source, target, noClobber, budget, update === "older");
              if (moved === "skipped") return;
              if (!moved) {
                if (!parsed.flags.has("n")) throw sameFile(operand, source);
                return;
              }
            }
          } catch (error) {
            if (backup) await renameFusePath(context.fs, backup, target, { signal: context.signal });
            throw error;
          }
          if (parsed.flags.has("v")) {
            const suffix = backup ? ` (backup: ${quoteShellOperand(displayTarget + backup.slice(target.length))})` : "";
            await output(context, `renamed ${quoteShellOperand(operand)} -> ${quoteShellOperand(displayTarget)}${suffix}\n`);
          }
        });
        return { exitCode: declined ? 1 : result.exitCode };
      } finally { await answers.return(undefined); }
    }),
    define("rm", async context => {
      let interactive: "never" | "once" | "always" = "never";
      let force = false;
      let ended = false;
      const args: string[] = [];
      for (const argument of context.args) {
        if (ended) { args.push(argument); continue; }
        if (argument === "--") { ended = true; args.push(argument); continue; }
        if (argument === "--interactive" || argument.startsWith("--interactive=")) {
          const policy = argument === "--interactive" ? "always" : argument.slice("--interactive=".length);
          const policies = { never: "never", no: "never", none: "never", once: "once", always: "always", yes: "always" } as const;
          const matches = Object.keys(policies).filter(name => policy && name.startsWith(policy));
          const modes = new Set(matches.map(name => policies[name as keyof typeof policies]));
          if (modes.size !== 1) throw new UsageError(`${modes.size ? "ambiguous" : "invalid"} argument '${policy}' for 'interactive'`);
          interactive = [...modes][0]!;
          if (interactive === "always") force = false;
          continue;
        }
        const flags = argument === "--force" ? "f" : argument.startsWith("-") && !argument.startsWith("--") ? argument.slice(1) : "";
        for (const flag of flags) {
          if (flag === "f") { force = true; interactive = "never"; }
          else if (flag === "i") { interactive = "always"; force = false; }
          else if (flag === "I") interactive = "once";
        }
        args.push(argument);
      }
      const parsed = options(args, "rRfdviI", RM_LONG_OPTIONS);
      if (force) parsed.flags.add("f"); else parsed.flags.delete("f");
      if (!parsed.flags.has("f")) requireOperands(parsed.operands);
      const recursive = parsed.flags.has("r") || parsed.flags.has("R");
      const recursiveTraversal = recursive && (parsed.flags.has("v") || interactive === "always" || maxRecursiveDirectoryDepth !== Infinity);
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
        const operands = force ? parsed.operands.filter(operand => operand !== "") : parsed.operands;
        await preflightOperands(context, operands, async operand => {
          const path = pathOf(context, operand);
          const stat = await maybeStat(context, path, false, force);
          if (!stat) return;
          const mode = stat.type === "directory" ? parsed.flags.has("r") || parsed.flags.has("R") ? "recursive" : "directory" : "file";
          if (mode === "directory") await admitEmptyDirectory(context, path, readDirectory);
          else await admitFilesystemModes(context, "rm", [mode]);
        });
        const remove = async (operand: string, depth = 0): Promise<boolean> => {
          const path = pathOf(context, operand);
          if (path === "/" || [".", ".."].includes(operand.replace(/\/+$/u, "").split("/").at(-1)!)) throw new FsError("EBUSY", { path, message: "refusing to remove root, '.' or '..'" });

          const stat = await maybeStat(context, path, false, force);
          if (!stat) {
            if (parsed.flags.has("f")) return true;
            throw new FsError("ENOENT", { path });
          }
          if (stat.type === "directory" && !recursive && !parsed.flags.has("d")) throw new FsError("EISDIR", { path });
          if (interactive === "always" || recursiveTraversal) {
            const display = escapeText(operand, "display");
            if (stat.type === "directory" && recursive) {
              if (depth > maxRecursiveDirectoryDepth) throw new FsError("ELOOP", { path });
              using entries = await readDirectory(context, path, true);
              if (entries.length) {
                if (interactive === "always" && !await confirm(`descend into directory '${display}'`)) return false;
                let removed = true;
                for (const entry of entries) if (!await remove(childOperand(operand, entry.name), depth + 1)) removed = false;
                if (!removed) return false;
              }
            }
            const type = stat.type === "file" ? stat.size === 0n ? "regular empty file" : "regular file" : stat.type === "symlink" ? "symbolic link" : "directory";
            if (interactive === "always" && !await confirm(`remove ${type} '${display}'`)) return false;
          }
          if (stat.type === "directory" && (!recursive || recursiveTraversal)) {
            try { await removeEmptyDirectory(context, path, readDirectory); }
            catch (error) {
              context.signal.throwIfAborted();
              if (!parsed.flags.has("f") || codeOf(error) !== "ENOENT") throw error;
              return true;
            }
          } else {
            await removeFusePath(context.fs, path, { recursive: recursive && stat.type === "directory", force: parsed.flags.has("f"), signal: context.signal });
          }
          if (parsed.flags.has("v")) await output(context, `removed ${stat.type === "directory" ? "directory " : ""}'${escapeText(operand, "display")}'\n`);
          return true;
        };
        return await eachOperand(context, operands, async operand => { await remove(operand); });
      } finally { if (answers) await answers.return(undefined); }
    }),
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
