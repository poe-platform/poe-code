import { statFusePath, resolveFusePath, type ResolvedFusePath } from "@poe-code/safe-fs/runtime-core";
import { FsError, type CommandContext, type FuseStat } from "../contracts/index.js";
import { BytePath } from "@poe-code/safe-fs/contracts";
import { codeOf } from "./internal.js";
import { equalBytes } from "../byte-encoding.js";
import { shellValueBytes, shellValueText, type ShellValue } from "../contracts/value.js";
import { streamPath } from "./stream-input.js";
import { assertCommandRequirements } from "../contracts/command-requirements.js";
import { predicateRequirements } from "./portable-requirements.js";

export interface PredicateIdentity {
  readonly effectiveUid?: number;
  readonly effectiveGid?: number;
}

type FilePredicateContext = Pick<CommandContext, "fs" | "cwd" | "signal"> & { readonly command?: string; readonly statCwdChild?: (name: Uint8Array) => Promise<FuseStat>; readonly shellPredicates?: Pick<NonNullable<CommandContext["shellPredicates"]>, "descriptorStat" | "sameFile"> };

function fileDescriptorNumber(value: ShellValue): number | undefined {
  const path = shellValueText(value);
  const name = path.startsWith("/dev/fd/") ? path.slice(8) : "";
  return path === "/dev/stdin" ? 0 : path === "/dev/stdout" ? 1 : path === "/dev/stderr" ? 2
    : name.length > 0 && [...name].every(character => character >= "0" && character <= "9") ? Number(name) : undefined;
}

export interface FilePredicateMetadataScope {
  parent?: { path: Uint8Array; revision: object; entry: ResolvedFusePath };
}

export async function filePredicateMetadata(context: FilePredicateContext, path: ShellValue, link = false, scope?: FilePredicateMetadataScope): Promise<FuseStat | undefined> {
  const descriptorStat = context.shellPredicates?.descriptorStat;
  if (!link && descriptorStat) {
    const descriptor = fileDescriptorNumber(path);
    if (descriptor !== undefined) {
      const stat = await descriptorStat(descriptor);
      context.signal.throwIfAborted();
      return stat;
    }
  }
  const requirementsContext = { ...context, command: context.command ?? "[[" };
  assertCommandRequirements(requirementsContext, predicateRequirements, ["metadata"]);
  try {
    const absolute = streamPath(context, path);
    const bytes = typeof absolute === "string" ? new TextEncoder().encode(absolute) : absolute.bytes();
    const text = shellValueText(path);
    let stat: FuseStat | undefined;
    const revision = context.fs.metadataRevision;
    const slash = bytes.lastIndexOf(47);
    const parent = bytes.subarray(0, slash);
    const name = bytes.subarray(slash + 1);
    const leaf = text.slice(text.lastIndexOf("/") + 1);
    if (scope?.parent && (scope.parent.revision !== revision || !equalBytes(scope.parent.path, parent))) {
      const previous = scope.parent;
      delete scope.parent;
      await previous.entry.forget();
    }
    const reusable = (typeof absolute !== "string" || new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) === absolute)
      && bytes.length <= (context.fs.pathLimits?.maxPathBytes ?? Infinity)
      && bytes.reduce((count, byte, index) => count + Number(byte !== 47 && (index === 0 || bytes[index - 1] === 47)), 0)
        <= (context.fs.pathLimits?.maxPathComponents ?? Infinity);
    if (scope && revision !== undefined && text.startsWith("/") && !text.startsWith("/dev/")
      && leaf && leaf !== "." && leaf !== ".." && !bytes.includes(0)) {
      if (reusable) {
        if (scope.parent) {
          stat = await statFusePath(context.fs, new BytePath(name), {
            root: scope.parent.entry.ancestors.at(-1)!.parent, signal: context.signal, followFinal: false,
          });
        } else {
          // Retain the first operand's walk, including its parent. Resolving the
          // complete operand preserves per-path symlink follow authorization.
          const entry = await resolveFusePath(context.fs, absolute, { signal: context.signal, followFinal: !link });
          try {
            stat = entry.attr;
            if (revision === context.fs.metadataRevision && entry.ancestors.length
              && equalBytes(entry.canonicalPath.bytes(), bytes)) {
              scope.parent = { path: parent, revision, entry };
            }
          } finally { if (scope.parent?.entry !== entry) await entry.forget(); }
        }
      }
    }
    if (!stat && context.statCwdChild && text && text !== "." && text !== ".." && !text.includes("/") && !text.includes("\0")) {
      if (reusable) {
        stat = await context.statCwdChild(shellValueBytes(path));
      }
    }
    // Following from a borrowed cwd would change absolute and parent-relative
    // symlink targets. Keep the full resolver for those paths.
    if (!stat || !link && stat.type === "symlink") {
      stat = await statFusePath(context.fs, absolute, { signal: context.signal, followFinal: !link });
    }
    context.signal.throwIfAborted();
    return stat;
  } catch (error) {
    context.signal.throwIfAborted();
    if (["ENOENT", "ENOTDIR", "EACCES", "ELOOP"].includes(codeOf(error) ?? "")) return undefined;
    throw error;
  }
}

export async function evaluateFilePredicate(context: FilePredicateContext, operator: string, left: ShellValue, right?: ShellValue, identity: PredicateIdentity = {}): Promise<boolean> {
  if (operator === "-ef" && right !== undefined && context.shellPredicates?.sameFile
    && (fileDescriptorNumber(left) !== undefined || fileDescriptorNumber(right) !== undefined)) {
    // Validate descriptor metadata once; sameFile owns pathname resolution and cleanup.
    // Check the right descriptor after resolving the left path so missing left operands short circuit.
    if (fileDescriptorNumber(left) !== undefined && !await filePredicateMetadata(context, left)) return false;
    if (fileDescriptorNumber(left) === undefined || fileDescriptorNumber(right) === undefined) {
      assertCommandRequirements({ ...context, command: context.command ?? "[[" }, predicateRequirements, ["metadata"]);
    }
    let same: boolean;
    try {
      same = await context.shellPredicates.sameFile(streamPath(context, left), streamPath(context, right));
      context.signal.throwIfAborted();
    } catch (error) {
      context.signal.throwIfAborted();
      if (["ENOENT", "ENOTDIR", "EACCES", "ELOOP"].includes(codeOf(error) ?? "")) return false;
      throw error;
    }
    if (fileDescriptorNumber(right) !== undefined && !await filePredicateMetadata(context, right)) return false;
    return same;
  }
  if (operator === "-ef" && right !== undefined && fileDescriptorNumber(left) === undefined && fileDescriptorNumber(right) === undefined) {
    assertCommandRequirements({ ...context, command: context.command ?? "[[" }, predicateRequirements, ["metadata"]);
    const resolve = async (path: ShellValue) => {
      try { return await resolveFusePath(context.fs, streamPath(context, path), { signal: context.signal }); }
      catch (error) {
        context.signal.throwIfAborted();
        if (["ENOENT", "ENOTDIR", "EACCES", "ELOOP"].includes(codeOf(error) ?? "")) return undefined;
        throw error;
      }
    };
    const a = await resolve(left);
    try {
      context.signal.throwIfAborted();
      if (a === undefined) return false;
      const b = await resolve(right);
      try {
        context.signal.throwIfAborted();
        return b !== undefined && a.ino === b.ino;
      } finally { await b?.forget(); }
    } finally { await a?.forget(); }
  }
  const first = await filePredicateMetadata(context, left);
  if (right !== undefined) {
    if (first === undefined && (operator === "-nt" || operator === "-ef")) return false;
    const second = await filePredicateMetadata(context, right);
    if (operator === "-nt") return first !== undefined && (!second || first.mtimeNs! > second.mtimeNs!);
    if (operator === "-ot") return second !== undefined && (!first || first.mtimeNs! < second.mtimeNs!);
    if (!first || !second) return false;
    const a = await resolveFusePath(context.fs, streamPath(context, left), { signal: context.signal });
    try {
      const b = await resolveFusePath(context.fs, streamPath(context, right), { signal: context.signal });
      try { return a.ino === b.ino; }
      finally { await b.forget(); }
    } finally { await a.forget(); }
  }
  if (!first) return false;
  if (["-b", "-u", "-g", "-k"].includes(operator) && first.mode === undefined) throw new FsError("ENOTSUP", { message: "file mode unavailable" });
  switch (operator) {
    case "-N": return first.mtimeNs! > first.atimeNs!;
    case "-b": return (first.mode! & 0o170000) === 0o060000;
    case "-p": return first.type === "fifo";
    case "-S": return first.type === "socket";
    case "-u": return (first.mode! & 0o4000) !== 0;
    case "-g": return (first.mode! & 0o2000) !== 0;
    case "-k": return (first.mode! & 0o1000) !== 0;
    case "-O": case "-G": {
      const caller = operator === "-O" ? identity.effectiveUid : identity.effectiveGid;
      const owner = operator === "-O" ? first.uid : first.gid;
      if (caller === undefined || owner === undefined) throw new FsError("ENOTSUP", { message: "ownership predicate requires caller and filesystem identity" });
      if (!Number.isSafeInteger(caller) || caller < 0) throw new TypeError("caller identity must be a nonnegative safe integer");
      return caller === owner;
    }
    default: throw new TypeError(`unknown file predicate: ${operator}`);
  }
}
