import { modeChange } from "safe-bash-io-engine/commands/mode-change";
export { modeChange } from "safe-bash-io-engine/commands/mode-change";
import { BytePath } from "@poe-code/safe-fs/core";
import { resolveFusePath, scopeFuseFileSystem, statFusePath, type FuseEntry, type FusePath } from "@poe-code/safe-fs/runtime-core";
import { creationUmask } from "safe-bash-contracts/runtime-control";
import { FsError } from "safe-bash-contracts";
import { codeOf, diagnostic, options, pathOf, requireOperands, syncCommandEvaluators, UsageError, value } from "safe-bash-io-engine/internal";
import { gnuInformationSync } from "safe-bash-io-engine/gnu-information";
import { metadataCommand, permissionString, settings, type MetadataCommandsOptions } from "safe-bash-metadata-engine";

const longOptions = {
  recursive: "R", verbose: "v", changes: "c", silent: "f", quiet: "f", reference: "reference:",
  "no-dereference": "h", dereference: false, "preserve-root": false, "no-preserve-root": false,
} as const;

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
    const args = context.args.flatMap(argument => {
      if (referenceValue) { referenceValue = false; return [argument]; }
      if (argument === "--" || posix && (argument === "-" || !argument.startsWith("-"))) ended = true;
      if (ended) return [argument];
      if (argument.startsWith("--ref") && "--reference".startsWith(argument)) referenceValue = true;
      if (argument.startsWith("-") && argument.length > 1 && "rwxXstugo01234567,+=".includes(argument[1]!)) {
        modeOptions.push(argument);
        return [];
      }
      return [argument];
    });
    let traversal = "H";
    let dereference: boolean | undefined;
    const parsed = options(args, "RvcfHLPh", longOptions, posix, undefined, undefined, option => {
      if (option === "preserve-root" || option === "no-preserve-root") preserveRoot = option === "preserve-root";
      if (option === "H" || option === "L" || option === "P") traversal = option;
      if (option === "h" || option === "dereference") dereference = option === "dereference";
    });
    if (parsed.flags.has("R") && traversal === "P") {
      if (dereference) throw new UsageError("-R --dereference requires either -H or -L");
      dereference = false;
    }
    if (dereference === undefined && traversal === "L") dereference = true;
    const reference = value(parsed, "reference");
    if (reference !== undefined && modeOptions.length) throw new UsageError("cannot combine mode and --reference options");
    requireOperands(parsed.operands, reference === undefined && !modeOptions.length ? 2 : 1);
    const mode = modeOptions.length ? modeOptions.join(",") : reference === undefined ? parsed.operands.shift()! : undefined;
    const mask: unknown = configuredUmask ?? Reflect.get(original.fs, creationUmask);
    const activeUmask = typeof mask === "number" ? mask : configured.umask;
    const change = mode === undefined ? undefined : modeChange(mode, activeUmask);
    const naiveChange = modeOptions.length ? modeChange(mode!, 0) : undefined;
    const paths = parsed.operands;
    if (!fs.setattr) throw new FsError("ENOTSUP", { syscall: "chmod" });
    const referenceStat = reference === undefined ? undefined : await statFusePath(fs, pathOf(context, reference), { signal: context.signal });
    if (referenceStat && referenceStat.mode === undefined) throw new FsError("ENOTSUP", { syscall: "chmod", message: "reference mode unavailable" });
    const referenceMode = referenceStat?.mode === undefined ? undefined : referenceStat.mode & 0o7777;
    let exitCode = 0;
    const ancestors = new Set<FuseEntry["ino"]>();
    const visit = async (path: FusePath, display: string, depth: number, top: boolean, retained?: FuseEntry): Promise<void> => {
      if (!retained) await budget.step(depth);
      const resolved = retained ? undefined : await resolveFusePath(fs, path, { followFinal: false, signal: context.signal });
      const link = retained ?? resolved!;
      let followed: Awaited<ReturnType<typeof resolveFusePath>> | undefined, failed = false;
      let directory: FuseEntry | undefined;
      try {
      let entry = link;
      if (link.attr.type === "symlink") {
        const follow = dereference ?? top;
        const traverse = parsed.flags.has("R") && (traversal === "L" || traversal === "H" && top);
        if (!follow && dereference === undefined && !traverse) return;
        if (follow || traverse) {
          try { followed = await resolveFusePath(fs, path, { signal: context.signal }); }
          catch (error) { if (follow || codeOf(error) !== "ENOENT") throw error; }
        }
        if (follow) entry = followed!;
        if (traverse && followed?.attr.type === "directory") directory = followed;
      } else if (parsed.flags.has("R") && link.attr.type === "directory") directory = link;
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
            if (parsed.flags.has("v")) await budget.output(`neither symbolic link '${display}' nor referent has been changed\n`);
          } else {
            exitCode = 1;
            if (!parsed.flags.has("f")) await diagnostic(context, error);
          }
          return;
        }
        if (parsed.flags.has("v") || parsed.flags.has("c") && mode !== (oldMode & 0o7777)) {
          await budget.output(`mode of '${display}' ${mode === (oldMode & 0o7777) ? "retained as" : "changed from " + (oldMode & 0o7777).toString(8).padStart(4, "0") + " (" + permissionString(oldMode, stat.type).slice(1) + ") to"} ${mode.toString(8).padStart(4, "0")} (${permissionString(mode, stat.type).slice(1)})\n`);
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
              try {
                const retained = await fs.lookup(directory.ino, child.name, { signal: context.signal });
                let failed = false;
                try { await visit(new BytePath(childPath), `${display.endsWith("/") ? display.slice(0, -1) : display}/${name}`, depth + 1, false, retained); }
                catch (error) { failed = true; throw error; }
                finally { await fs.forget(retained.ino, 1).catch(error => { if (!failed) throw error; }); }
              } catch (error) { context.signal.throwIfAborted(); if (codeOf(error) === "EFBIG" || codeOf(error) === "EPIPE") throw error; exitCode = 1; if (!parsed.flags.has("f")) await diagnostic(context, error); }
              offset = child.nextOffset;
            }
            if (page.eof) break;
          }
        } finally { await fs.releasedir(directory.ino, handle); }
      }
      if (deferred) await apply();
      } catch (error) { failed = true; throw error; }
      finally {
        if (directory) ancestors.delete(directory.ino);
        const retired = await Promise.allSettled([...(followed ? [followed.forget()] : []), ...(resolved ? [resolved.forget()] : [])]);
        const failure = retired.find(result => result.status === "rejected");
        if (!failed && failure?.status === "rejected") await Promise.reject(failure.reason);
      }
    };
    for (const operand of paths) {
      try { await visit(pathOf(context, operand), operand, 0, true); }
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
    const parsed = options(args, "vcf", longOptions);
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
        if (parsed.flags.has("v") || (parsed.flags.has("c") && nextMode !== oldMode)) {
          line = `mode of '${op}' ${nextMode === oldMode ? "retained as" : "changed from " + oldMode.toString(8).padStart(4, "0") + " (" + permissionString(stat.mode, stat.type).slice(1) + ") to"} ${nextMode.toString(8).padStart(4, "0")} (${permissionString(nextMode, stat.type).slice(1)})\n`;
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
