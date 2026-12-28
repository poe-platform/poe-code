import { modeChange } from "safe-bash-io-engine/commands/mode-change";
export { modeChange } from "safe-bash-io-engine/commands/mode-change";
import { BytePath } from "@poe-code/safe-fs/core";
import { resolveFusePath, scopeFuseFileSystem, statFusePath, type FuseEntry, type FusePath } from "@poe-code/safe-fs/runtime-core";
import { quoteShellOperand } from "safe-bash-contracts/escaping";
import { creationUmask } from "safe-bash-contracts/runtime-control";
import { FsError, getCommandArguments, type CommandContext } from "safe-bash-contracts";
import { shellValueBytes, shellValueFromBytes, shellValueText, type ShellValue } from "safe-bash-contracts/value";
import { codeOf, concatenate, diagnostic, options, pathOf, requireOperands, syncCommandEvaluators, UsageError, value } from "safe-bash-io-engine/internal";
import { gnuInformationSync } from "safe-bash-io-engine/gnu-information";
import { metadataCommand, permissionString, settings, type MetadataCommandsOptions } from "safe-bash-metadata-engine";

const longOptions = {
  recursive: "R", verbose: "v", changes: "c", silent: "f", quiet: "f", reference: "reference:",
  "no-dereference": "h", dereference: false, "preserve-root": false, "no-preserve-root": false,
  help: false, version: false,
} as const;

function operandPath(context: CommandContext, operand: ShellValue): FusePath {
  const path = pathOf(context, shellValueText(operand));
  if (typeof operand === "string") return path;
  const bytes = shellValueBytes(operand);
  return new BytePath(bytes[0] === 47 ? bytes : concatenate([
    new TextEncoder().encode(context.cwd.endsWith("/") ? context.cwd : `${context.cwd}/`), bytes,
  ]));
}

function describeMode(quoted: string, oldMode: number, mode: number, type: FuseEntry["attr"]["type"], failed = false): string {
  oldMode &= 0o7777;
  mode &= 0o7777;
  const before = `${oldMode.toString(8).padStart(4, "0")} (${permissionString(oldMode, type).slice(1)})`;
  const after = `${mode.toString(8).padStart(4, "0")} (${permissionString(mode, type).slice(1)})`;
  if (failed) return `failed to change mode of ${quoted} from ${before} to ${after}\n`;
  return `mode of ${quoted} ${mode === oldMode ? "retained as" : `changed from ${before} to`} ${after}\n`;
}

export function createChmodCommand(configuration: MetadataCommandsOptions = {}) {
  const configured = settings(configuration);
  const configuredUmask = configuration.umask === undefined ? undefined : configured.umask;
  return metadataCommand("chmod", async (original, budget) => {
    const fs = scopeFuseFileSystem(original.fs, () => {}, original.signal);
    original.registerCleanup?.(() => fs.destroy());
    const context = { ...original, fs };
    try {
    const posix = context.env.POSIXLY_CORRECT !== undefined;
    const modeOptions: string[] = [];
    let ended = false, referenceValue = false;
    let preserveRoot = true;
    const args = getCommandArguments(context).values.filter(operand => {
      const argument = shellValueText(operand);
      if (referenceValue) { referenceValue = false; return true; }
      if (argument === "--" || posix && (argument === "-" || !argument.startsWith("-"))) ended = true;
      if (ended) return true;
      if (argument.startsWith("--ref") && "--reference".startsWith(argument)) referenceValue = true;
      if (argument.startsWith("-") && argument.length > 1 && "rwxXstugo01234567,+=".includes(argument[1]!)) {
        modeOptions.push(argument);
        return false;
      }
      return true;
    });
    const locale = (context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG || "C").toLowerCase();
    const utf8 = locale.endsWith(".utf-8") || locale.endsWith(".utf8");
    let verbosity: "v" | "c" | undefined;
    let traversal = "H";
    let dereference: boolean | undefined;
    const paths: ShellValue[] = [];
    let reference: ShellValue | undefined;
    const parsed = options(args.map(shellValueText), "RvcfHLPh", longOptions, posix,
      index => paths.push(args[index]!),
      (_key, index, offset) => { reference = offset ? shellValueFromBytes(shellValueBytes(args[index]!).slice(offset)) : args[index]!; },
      option => {
      if (option === "v" || option === "c") verbosity = option;
      if (option === "preserve-root" || option === "no-preserve-root") preserveRoot = option === "preserve-root";
      if (option === "H" || option === "L" || option === "P") traversal = option;
      if (option === "h" || option === "dereference") dereference = option === "dereference";
    });
    if (parsed.flags.has("R") && traversal === "P") {
      if (dereference) throw new UsageError("-R --dereference requires either -H or -L");
      dereference = false;
    }
    if (dereference === undefined && traversal === "L") dereference = true;
    if (reference !== undefined && modeOptions.length) throw new UsageError("cannot combine mode and --reference options");
    requireOperands(parsed.operands, reference === undefined && !modeOptions.length ? 2 : 1);
    const mode = modeOptions.length ? modeOptions.join(",") : reference === undefined ? shellValueText(paths.shift()!) : undefined;
    const mask: unknown = configuredUmask ?? Reflect.get(original.fs, creationUmask);
    const activeUmask = typeof mask === "number" ? mask : configured.umask;
    const change = mode === undefined ? undefined : modeChange(mode, activeUmask);
    const naiveChange = modeOptions.length ? modeChange(mode!, 0) : undefined;
    if (!fs.setattr) throw new FsError("ENOTSUP", { syscall: "chmod" });
    const referenceStat = reference === undefined ? undefined : await statFusePath(fs, operandPath(context, reference), { signal: context.signal });
    if (referenceStat && referenceStat.mode === undefined) throw new FsError("ENOTSUP", { syscall: "chmod", message: "reference mode unavailable" });
    const referenceMode = referenceStat?.mode === undefined ? undefined : referenceStat.mode & 0o7777;
    let exitCode = 0;
    const ancestors = new Set<FuseEntry["ino"]>();
    const visit = async (path: FusePath, display: string, depth: number, top: boolean, retained?: FuseEntry): Promise<void> => {
      if (!retained) await budget.step(depth);
      let resolved: Awaited<ReturnType<typeof resolveFusePath>> | undefined;
      let followed: Awaited<ReturnType<typeof resolveFusePath>> | undefined, failed = false, accessed = false;
      let directory: FuseEntry | undefined;
      const quoted = quoteShellOperand(display, utf8);
      try {
      resolved = retained ? undefined : await resolveFusePath(fs, path, { followFinal: false, signal: context.signal });
      const link = retained ?? resolved!;
      let entry = link;
      if (link.attr.type === "symlink") {
        const follow = dereference ?? top;
        const traverse = parsed.flags.has("R") && (traversal === "L" || traversal === "H" && top);
        if (!follow && dereference === undefined && !traverse) {
          accessed = true;
          if (verbosity === "v") await budget.output(`neither symbolic link ${quoted} nor referent has been changed\n`);
          return;
        }
        if (follow || traverse) {
          try { followed = await resolveFusePath(fs, path, { signal: context.signal }); }
          catch (error) { if (follow || codeOf(error) !== "ENOENT") throw error; }
        }
        if (follow) entry = followed!;
        if (traverse && followed?.attr.type === "directory") directory = followed;
      } else if (parsed.flags.has("R") && link.attr.type === "directory") directory = link;
      accessed = true;
      if (preserveRoot && parsed.flags.has("R") && [entry, directory].some(item => item && (item.ino === fs.root || item.boundary === item.ino))) throw new FsError("EBUSY", { syscall: "chmod", path: display, message: "refusing recursive mode changes at virtual root" });
      if (directory && ancestors.has(directory.ino)) {
        directory = undefined;
        throw new FsError("ELOOP", { syscall: "chmod", path: display, message: "circular directory structure" });
      }
      if (directory) ancestors.add(directory.ino);
      const stat = entry.attr;
      if (stat.mode === undefined) throw new FsError("ENOTSUP", { syscall: "chmod", path: display, message: "file mode unavailable" });
      const oldMode = stat.mode;
      const requestedMode = referenceMode ?? change!(stat);
      const apply = async () => {
        let mode: number;
        try {
          const receipt = await fs.setattr!(entry.ino, { mode: requestedMode }, undefined, { signal: context.signal });
          const effectiveMode = receipt.mode ?? (await fs.getattr(entry.ino, undefined, { signal: context.signal })).mode;
          if (effectiveMode === undefined) throw new FsError("ENOTSUP", { syscall: "chmod", path: display, message: "file mode unavailable after change" });
          mode = effectiveMode & 0o7777;
        }
        catch (error) {
          context.signal.throwIfAborted();
          if (codeOf(error) === "EFBIG") throw error;
          if (stat.type === "symlink" && codeOf(error) === "ENOTSUP") {
            if (verbosity === "v") await budget.output(`neither symbolic link ${quoted} nor referent has been changed\n`);
          } else {
            exitCode = 1;
            if (!parsed.flags.has("f")) await diagnostic(context, error);
            if (verbosity === "v") await budget.output(describeMode(quoted, oldMode, requestedMode, stat.type, true));
          }
          return;
        }
        if (verbosity === "v" || verbosity === "c" && mode !== (oldMode & 0o7777)) {
          await budget.output(describeMode(quoted, oldMode, mode, stat.type));
        }
        const expectedMode = naiveChange?.(stat);
        if (expectedMode !== undefined && (mode & ~expectedMode) !== 0) {
          exitCode = 1;
          await diagnostic(context, new UsageError(`'${display}': new permissions are ${permissionString(mode, stat.type).slice(1)}, not ${permissionString(expectedMode, stat.type).slice(1)}`));
        }
      };
      const deferred = stat.type === "directory" && directory !== undefined && (oldMode & 0o777 & ~requestedMode) !== 0;
      if (!deferred) await apply();
      if (directory) {
        const prefix = typeof path === "string" ? new TextEncoder().encode(path) : path.bytes();
        const separator = prefix.at(-1) === 47 ? prefix.length - 1 : prefix.length;
        const handle = await fs.opendir(directory.ino, { signal: context.signal });
        let traversalFailed = false;
        try {
          let offset = 0n;
          while (true) {
            const page = await fs.readdir(directory.ino, handle, offset, Math.min(128, budget.remainingEntries + 1), { signal: context.signal });
            if (page.entries.length > budget.remainingEntries) throw new FsError("EFBIG", { message: "metadata traversal limit exceeded" });
            for (const child of page.entries) {
              await budget.step(depth + 1);
              let name: string;
              try { name = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(child.name); }
              catch { name = Array.from(child.name, byte => `\\${byte.toString(8).padStart(3, "0")}`).join(""); }
              const childPath = new Uint8Array(separator + 1 + child.name.length);
              childPath.set(prefix.subarray(0, separator));
              childPath[separator] = 47;
              childPath.set(child.name, separator + 1);
              const childDisplay = `${display.endsWith("/") ? display.slice(0, -1) : display}/${name}`;
              let visited = false;
              try {
                const retained = await fs.lookup(directory.ino, child.name, { signal: context.signal });
                let failed = false;
                visited = true;
                try { await visit(new BytePath(childPath), childDisplay, depth + 1, false, retained); }
                catch (error) { failed = true; throw error; }
                finally { await fs.forget(retained.ino, 1).catch(error => { if (!failed) throw error; }); }
              } catch (error) {
                context.signal.throwIfAborted();
                if (codeOf(error) === "EFBIG" || codeOf(error) === "EPIPE") throw error;
                exitCode = 1;
                if (!parsed.flags.has("f")) await diagnostic(context, error);
                if (!visited && verbosity === "v") await budget.output(`${quoteShellOperand(childDisplay, utf8)} could not be accessed\n`);
              }
              offset = child.nextOffset;
            }
            if (page.eof) break;
          }
        } catch (error) { traversalFailed = true; throw error; }
        finally { await fs.releasedir(directory.ino, handle).catch(error => { if (!traversalFailed) throw error; }); }
      }
      if (deferred) await apply();
      } catch (error) {
        failed = true;
        context.signal.throwIfAborted();
        if (!accessed && verbosity === "v" && codeOf(error) !== "EFBIG" && codeOf(error) !== "EPIPE") {
          await budget.output(`${quoted} could not be accessed\n`);
        }
        throw error;
      }
      finally {
        if (directory) ancestors.delete(directory.ino);
        const retired = await Promise.allSettled([...(followed ? [followed.forget()] : []), ...(resolved ? [resolved.forget()] : [])]);
        const failure = retired.find(result => result.status === "rejected");
        if (!failed && failure?.status === "rejected") await Promise.reject(failure.reason);
      }
    };
    for (const operand of paths) {
      try { await visit(operandPath(context, operand), shellValueText(operand), 0, true); }
      catch (error) { context.signal.throwIfAborted(); if (codeOf(error) === "EPIPE") return { exitCode: 141 }; if (codeOf(error) === "EFBIG") throw error; exitCode = 1; if (!parsed.flags.has("f")) await diagnostic(context, error); }
    }
    return { exitCode };
    } finally { await fs.destroy(); }
  }, configured.limits);
}


export function evalSyncChmod(
  opArgs: readonly string[],
  umask: number,
  chmodNodeSync?: (filePath: string, change: (stat: { type: "file" | "directory" | "symlink"; mode: number }) => number) => boolean,
): string | undefined {
  const gnuInfo = gnuInformationSync("chmod", opArgs);
  if (gnuInfo !== undefined) return gnuInfo;
  if (!chmodNodeSync) return undefined;
  try {
    const modeOptions: string[] = [];
    let ended = false;
    let referenceValue = false;
    const args: string[] = [];
    for (const argument of opArgs) {
      if (referenceValue) { referenceValue = false; args.push(argument); continue; }
      if (argument === "--") { ended = true; args.push(argument); continue; }
      if (!ended && argument.startsWith("--ref") && "--reference".startsWith(argument)) { referenceValue = true; args.push(argument); continue; }
      if (!ended && argument.startsWith("-") && argument.length > 1 && "rwxXstugo01234567,+=".includes(argument[1]!)) {
        modeOptions.push(argument);
        continue;
      }
      args.push(argument);
    }
    let verbosity: "v" | "c" | undefined;
    const parsed = options(args, "vcf", longOptions, false, undefined, undefined, option => {
      if (option === "v" || option === "c") verbosity = option;
    });
    if (parsed.flags.has("dereference")) return undefined;
    const reference = value(parsed, "reference");
    if (reference !== undefined && modeOptions.length) return undefined;
    const minOps = reference !== undefined || modeOptions.length ? 1 : 2;
    if (parsed.operands.length < minOps) return undefined;
    let referenceMode: number | undefined;
    if (reference !== undefined) {
      if (/(?:^|\/)((?!\.\.?(?:\/|$))[^/]+)\/\.\.(?:\/|$)/u.test(reference)) return undefined;
      let refType = "";
      if (!chmodNodeSync(reference, stat => { refType = stat.type; referenceMode = stat.mode & 0o7777; return stat.mode; }) || referenceMode === undefined || ((reference.endsWith("/") || reference.endsWith("/.") || reference.includes("/./")) && refType !== "directory")) {
        return undefined;
      }
    }
    const mode = modeOptions.length ? modeOptions.join(",") : reference === undefined ? parsed.operands.shift()! : undefined;
    const change = mode === undefined ? undefined : modeChange(mode, umask);
    const naiveChange = modeOptions.length ? modeChange(mode!, 0) : undefined;
    for (const op of parsed.operands) {
      if (/(?:^|\/)((?!\.\.?(?:\/|$))[^/]+)\/\.\.(?:\/|$)/u.test(op)) return undefined;
      let opType = "", surprise = false;
      if (!chmodNodeSync(op, stat => {
        opType = stat.type;
        surprise = naiveChange !== undefined && (change!(stat) & ~naiveChange(stat)) !== 0;
        return stat.mode;
      }) || surprise || ((op.endsWith("/") || op.endsWith("/.") || op.includes("/./")) && opType !== "directory")) return undefined;
    }
    let out = "";
    for (const op of parsed.operands) {
      let line = "";
      const ok = chmodNodeSync(op, stat => {
        const oldMode = stat.mode & 0o7777;
        const nextMode = (referenceMode ?? change!(stat)) & 0o7777;
        if (verbosity === "v" || verbosity === "c" && nextMode !== oldMode) {
          line = describeMode(quoteShellOperand(op), oldMode, nextMode, stat.type);
        }
        return nextMode;
      });
      if (!ok) return undefined;
      out += line;
    }
    return out;
  } catch {
    return undefined;
  }
}

syncCommandEvaluators.evalSyncChmod = evalSyncChmod;
