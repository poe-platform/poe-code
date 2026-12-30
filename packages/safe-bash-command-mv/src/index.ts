import { BytePath, type FusePath } from "@poe-code/safe-fs/contracts";
import { statFusePath, renameFusePath } from "@poe-code/safe-fs/runtime-core";
import { FsError, readBytes, writeBytes, commandRuntimeIdentity, type CommandDefinition, type FuseStat, type VirtualShellPlugin } from "safe-bash-contracts";
import { getCommandArguments } from "safe-bash-contracts/command";
import { shellValueBytes, shellValueFromBytes, shellValueText, type ShellValue } from "safe-bash-contracts/value";
import { codeOf, define, diagnostic, lines, options, output, requireOperands, UsageError, value } from "safe-bash-io-engine/internal";
import { quoteShellOperand } from "safe-bash-contracts/escaping";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { admitFilesystemModes, filesystemCommandRequirements } from "safe-bash-io-engine/commands/filesystem-requirements";
import { createByteDirectoryReader } from "safe-bash-io-engine/commands/directory-admission";
import { childOperand } from "safe-bash-io-engine/commands/filesystem-operands";
import { matchBackupMode, normalizeBackupSuffix } from "safe-bash-io-engine/commands/copy-backup";
import { MoveBudget, moveAcrossDevices, symlinkAliasesMoveTarget } from "./move.js";
import { pathOf, basename, dirname, joinPath, appendPath, equalPaths, equalBytes, pathBytes, displayPath, maybeStat, compareObservedEntries } from "./path.js";

const MV_LONG_OPTIONS = Object.freeze({
  force: "f", interactive: "i", "no-clobber": "n", update: "update::", verbose: "v", backup: "backup:", suffix: "S",
  "no-target-directory": "T", "target-directory": "t", "strip-trailing-slashes": false,
} as const);

export interface MvLimits {
  readonly maxDirectoryEntries: number;
  readonly maxRecursiveDirectoryDepth: number;
}
export interface MvCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: Partial<MvLimits>;
}
export function createMvCommand(configuration: MvCommandsOptions = {}): CommandDefinition {
  const maxRecursiveDirectoryDepth = configuration.limits?.maxRecursiveDirectoryDepth ?? Infinity;
  if (maxRecursiveDirectoryDepth !== Infinity && (!Number.isSafeInteger(maxRecursiveDirectoryDepth) || maxRecursiveDirectoryDepth < 0)) {
    throw new RangeError("maxRecursiveDirectoryDepth must be a nonnegative safe integer or Infinity");
  }
  const readDirectory = createByteDirectoryReader(configuration.limits?.maxDirectoryEntries);
  const definition = define("mv", async context => {
    let ended = false;
    let optionValue = false;
    let overwrite: "f" | "i" | "n" | undefined;
    const commandArgs = getCommandArguments(context);
    let operands: ShellValue[] = [];
    let targetDirectory: ShellValue | undefined;
    let suffixValue: ShellValue | undefined;
    const args = commandArgs.args.map(argument => {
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
    const parsed = options(args, "finuvbS:Tt:", MV_LONG_OPTIONS, false,
      index => operands.push(commandArgs.values[index]!),
      (key, index, offset) => {
        if (key !== "t" && key !== "S") return;
        const original = commandArgs.values[index]!;
        const argument = offset === 0 ? original : typeof original === "string" ? original.slice(offset)
          : shellValueFromBytes(shellValueBytes(original).subarray(offset));
        if (key === "t") targetDirectory = argument;
        else suffixValue = argument;
      }, (flag, argument) => {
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
    const backupRequested = parsed.flags.has("backup") || parsed.flags.has("b") || parsed.flags.has("S");
    const control = value(parsed, "backup") ?? (parsed.flags.has("b") || parsed.flags.has("S") ? context.env.VERSION_CONTROL || "existing" : "none");
    const backupMode = matchBackupMode(control);
    if (backupRequested && parsed.flags.has("n")) throw new PublicDiagnostic("options --backup and --no-clobber are mutually exclusive");
    if (backupRequested && noClobber) throw new PublicDiagnostic(`options --backup and --update=${update} are mutually exclusive`);
    let backupSuffix = suffixValue === undefined ? new TextEncoder().encode(normalizeBackupSuffix(context.env.SIMPLE_BACKUP_SUFFIX)) : shellValueBytes(suffixValue);
    if (!backupSuffix.length || backupSuffix.includes(47)) backupSuffix = Uint8Array.of(126);
    if ((parsed.values.get("t")?.length ?? 0) > 1) throw new PublicDiagnostic("multiple target directories specified");
    if (targetDirectory !== undefined && parsed.flags.has("T")) throw new UsageError("cannot combine --target-directory and --no-target-directory");
    requireOperands(parsed.operands, targetDirectory === undefined ? 2 : 1, parsed.flags.has("T") ? 2 : Infinity);
    const targetOperand = targetDirectory ?? operands.pop()!;
    if (parsed.flags.has("strip-trailing-slashes")) {
      operands = operands.map(operand => {
        const bytes = shellValueBytes(operand);
        let end = bytes.length;
        while (end > 1 && bytes[end - 1] === 47) end--;
        return end === bytes.length ? operand : typeof operand === "string"
          ? operand.slice(0, operand.length - (bytes.length - end))
          : shellValueFromBytes(bytes.subarray(0, end));
      });
    }
    const destination = pathOf(context, targetOperand);
    let directory = false;
    if (!parsed.flags.has("T")) {
      let stat: FuseStat | undefined;
      try { stat = await maybeStat(context, destination); }
      catch (error) {
        context.signal.throwIfAborted();
        if (codeOf(error) !== "ELOOP" && codeOf(error) !== "ENOTDIR") throw error;
        stat = await statFusePath(context.fs, destination, { signal: context.signal, followFinal: false });
        if (stat?.type !== "symlink") throw error;
      }
      directory = stat?.type === "directory";
      if (targetDirectory !== undefined && !directory) throw new FsError(stat ? "ENOTDIR" : "ENOENT", { path: displayPath(destination) });
      if (operands.length > 1 && !directory) throw new FsError("ENOTDIR", { path: displayPath(destination) });
    }
    const budget = new MoveBudget(context.signal);
    const displayTargetFor = (source: FusePath) => directory ? childOperand(shellValueText(targetOperand), new TextDecoder().decode(basename(source))) : shellValueText(targetOperand);
    const sameFile = (operand: ShellValue, source: FusePath) => new PublicDiagnostic(`${quoteShellOperand(shellValueText(operand))} and ${quoteShellOperand(displayTargetFor(source))} are the same file`);
    const notReplacing = (source: FusePath) => new PublicDiagnostic(`not replacing ${quoteShellOperand(displayTargetFor(source))}`);
    // Backups rename directory entries. An inode can have several names.
    const distinctEntries = async (source: FusePath, target: FusePath) => {
      const a = dirname(source), b = dirname(target);
      if (!equalPaths(a, b)) {
        const opts = { signal: context.signal };
        if (await compareObservedEntries(context.fs, a, context.fs, b, opts) === "distinct") return true;
      }
      const srcName = basename(source), dstName = basename(target);
      if (equalBytes(srcName, dstName)) return false;
      using names = await readDirectory(context, a);
      if (!names.some(entry => equalBytes(entry.name, srcName))) return false;
      using targetNames = equalPaths(a, b) ? undefined : await readDirectory(context, b);
      return (targetNames ?? names).some(entry => equalBytes(entry.name, dstName));
    };
    const entryIdentity = (source: FusePath, target: FusePath, _from: FuseStat, _to: FuseStat) =>
      compareObservedEntries(context.fs, source, context.fs, target, { followFinal: false, signal: context.signal });
    const checkPair = async (source: FusePath, target: FusePath, from: FuseStat, to: FuseStat, operand: ShellValue) => {
      if (equalPaths(source, target)) throw sameFile(operand, source);
      const identity = await entryIdentity(source, target, from, to);
      if (identity === "same" && (backupMode === "none" || from.type === "directory" || !await distinctEntries(source, target))) throw sameFile(operand, source);
      if (backupMode === "none" && await symlinkAliasesMoveTarget(context, source, target, from, to)) throw sameFile(operand, source);
      return identity;
    };
    const shouldSkip = async (source: FusePath, target: FusePath, operand: ShellValue): Promise<boolean> => {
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
    for (const operand of operands) {
      try {
        const source = pathOf(context, operand);
        const target = directory ? joinPath(destination, basename(source)) : destination;
        if (!await shouldSkip(source, target, operand)) await admitFilesystemModes(context, "mv", ["rename"]);
      } catch { context.signal.throwIfAborted(); }
    }
    const answers = lines(readBytes(context.stdin, context.signal));
    let declined = false;
    try {
      const move = async (operand: ShellValue) => {
        const source = pathOf(context, operand);
        const target = directory ? joinPath(destination, basename(source)) : destination;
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
        let backup: FusePath | undefined;
        if (backupMode !== "none") {
          const sourceStat = await statFusePath(context.fs, source, { followFinal: false, signal: context.signal });
          const targetStat = await maybeStat(context, target, false);
          if (targetStat) {
            const identity = await checkPair(source, target, sourceStat, targetStat, operand);
            if (identity === "unknown") throw new FsError("ENOTSUP", { path: displayPath(source), dest: displayPath(target), message: "backup rename lacks authoritative distinctness" });
            if ((sourceStat.type === "directory") !== (targetStat.type === "directory")) throw new FsError(sourceStat.type === "directory" ? "ENOTDIR" : "EISDIR", { path: displayPath(target) });
            const backupConflict = () => new PublicDiagnostic(`backing up ${quoteShellOperand(displayTarget)} might destroy source;  ${quoteShellOperand(shellValueText(operand))} not moved`);
            const simple = appendPath(target, backupSuffix);
            if (backupMode !== "numbered" && equalBytes(basename(source), basename(simple)) && !await distinctEntries(source, simple)) throw backupConflict();
            let largest = 0n;
            if (backupMode !== "simple") {
              const prefix = pathBytes(appendPath(new BytePath(basename(target)), new TextEncoder().encode(".~")));
              using entries = await readDirectory(context, dirname(target));
              for (const entry of entries) {
                if (!prefix.every((byte, index) => entry.name[index] === byte) || entry.name.at(-1) !== 126) continue;
                const digits = entry.name.slice(prefix.length, -1);
                if (!digits.length || digits[0] === 48 || !digits.every(byte => byte >= 48 && byte <= 57)) continue;
                const number = BigInt(new TextDecoder().decode(digits));
                if (number > largest) largest = number;
              }
            }
            backup = backupMode === "numbered" || largest > 0n ? appendPath(target, new TextEncoder().encode(`.~${largest + 1n}~`)) : simple;
            if (equalPaths(backup, source) || equalPaths(backup, target)) throw backupConflict();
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
            const moved = await moveAcrossDevices(context, source, target, noClobber, budget, update === "older", readDirectory, maxRecursiveDirectoryDepth);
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
          const suffix = backup ? ` (backup: ${quoteShellOperand(displayTarget + new TextDecoder().decode(pathBytes(backup).subarray(pathBytes(target).length)))})` : "";
          await output(context, `renamed ${quoteShellOperand(shellValueText(operand))} -> ${quoteShellOperand(displayTarget)}${suffix}\n`);
        }
      };
      let exitCode = 0;
      for (const operand of operands) {
        context.signal.throwIfAborted();
        try { await move(operand); }
        catch (error) {
          context.signal.throwIfAborted();
          if (codeOf(error) === "EPIPE") throw error;
          await diagnostic(context, error);
          exitCode = 1;
        }
      }
      return { exitCode: declined ? 1 : exitCode };
    } finally { await answers.return(undefined); }
  });
  return { ...definition, runtimeIdentity: commandRuntimeIdentity, filesystemRequirements: filesystemCommandRequirements.mv };
}
export function createMvCommands(options: MvCommandsOptions = {}): readonly CommandDefinition[] {
  return [createMvCommand(options)];
}
export function mvCommands(options: MvCommandsOptions = {}): VirtualShellPlugin {
  const commands = createMvCommands(options);
  return { name: "mv-commands", setup(host) {
    if (!options.replace && host.commands.has("mv")) throw new Error("Command already registered: mv");
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
