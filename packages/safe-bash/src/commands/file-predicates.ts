import { statFusePath, resolveFusePath, type ResolvedFusePath } from "@poe-code/safe-fs/runtime-core";
import { FsError, type CommandContext, type FuseStat } from "../contracts/index.js";
import { codeOf, pathOf } from "./internal.js";
import { assertCommandRequirements } from "../contracts/command-requirements.js";
import { predicateRequirements } from "./portable-requirements.js";

export interface PredicateIdentity {
  readonly effectiveUid?: number;
  readonly effectiveGid?: number;
}

type FilePredicateContext = Pick<CommandContext, "fs" | "cwd" | "signal"> & { readonly command?: string; readonly statCwdChild?: (name: Uint8Array) => Promise<FuseStat>; readonly shellPredicates?: Pick<NonNullable<CommandContext["shellPredicates"]>, "descriptorStat" | "sameFile"> };

function fileDescriptorNumber(path: string): number | undefined {
  const name = path.startsWith("/dev/fd/") ? path.slice(8) : "";
  return path === "/dev/stdin" ? 0 : path === "/dev/stdout" ? 1 : path === "/dev/stderr" ? 2
    : name.length > 0 && [...name].every(character => character >= "0" && character <= "9") ? Number(name) : undefined;
}

export interface FilePredicateMetadataScope {
  parent?: { path: string; revision: object; entry: ResolvedFusePath };
}

export async function filePredicateMetadata(context: FilePredicateContext, path: string, link = false, scope?: FilePredicateMetadataScope): Promise<FuseStat | undefined> {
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
    const absolute = pathOf(context, path);
    let stat: FuseStat | undefined;
    const revision = context.fs.metadataRevision;
    const slash = absolute.lastIndexOf("/");
    const parent = absolute.slice(0, slash);
    const name = absolute.slice(slash + 1);
    if (scope?.parent && (scope.parent.revision !== revision || scope.parent.path !== parent)) {
      const previous = scope.parent;
      delete scope.parent;
      await previous.entry.forget();
    }
    if (scope && revision !== undefined && path.startsWith("/") && !path.startsWith("/dev/")
      && name && name !== "." && name !== ".." && !absolute.includes("\0")) {
      const bytes = new TextEncoder().encode(absolute);
      if (new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) === absolute
        && bytes.length <= (context.fs.pathLimits?.maxPathBytes ?? Infinity)
        && absolute.split("/").filter(Boolean).length <= (context.fs.pathLimits?.maxPathComponents ?? Infinity)) {
        if (scope.parent) {
          stat = await statFusePath(context.fs, name, {
            root: scope.parent.entry.ancestors.at(-1)!.parent, signal: context.signal, followFinal: false,
          });
        } else {
          // Retain the first operand's walk, including its parent. Resolving the
          // complete operand preserves per-path symlink follow authorization.
          const entry = await resolveFusePath(context.fs, absolute, { signal: context.signal, followFinal: !link });
          try {
            stat = entry.attr;
            if (revision === context.fs.metadataRevision && entry.ancestors.length
              && new TextDecoder("utf-8", { ignoreBOM: true }).decode(entry.canonicalPath.bytes()) === absolute) {
              scope.parent = { path: parent, revision, entry };
            }
          } finally { if (scope.parent?.entry !== entry) await entry.forget(); }
        }
      }
    }
    if (!stat && context.statCwdChild && path && path !== "." && path !== ".." && !path.includes("/") && !path.includes("\0")) {
      const bytes = new TextEncoder().encode(path);
      if (new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) === path
        && new TextEncoder().encode(absolute).length <= (context.fs.pathLimits?.maxPathBytes ?? Infinity)
        && absolute.split("/").filter(Boolean).length <= (context.fs.pathLimits?.maxPathComponents ?? Infinity)) {
        stat = await context.statCwdChild(bytes);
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

export async function evaluateFilePredicate(context: FilePredicateContext, operator: string, left: string, right?: string, identity: PredicateIdentity = {}): Promise<boolean> {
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
      same = await context.shellPredicates.sameFile(pathOf(context, left), pathOf(context, right));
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
    const resolve = async (path: string) => {
      try { return await resolveFusePath(context.fs, pathOf(context, path), { signal: context.signal }); }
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
    const a = await resolveFusePath(context.fs, pathOf(context, left), { signal: context.signal });
    try {
      const b = await resolveFusePath(context.fs, pathOf(context, right), { signal: context.signal });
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
