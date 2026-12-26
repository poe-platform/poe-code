import { createByteDirectoryReader, type ByteDirectoryReader } from "safe-bash-io-engine/commands/directory-admission";
import { type FusePath } from "@poe-code/safe-fs/contracts";
import { basename, dirname, joinPath, equalPaths, equalBytes, displayPath, pathBytes, compareObservedEntries } from "./path.js";
import { compareCopyIdentity } from "safe-bash-contracts/filesystem-identity";
import { scopeFuseFileSystem, resolveFusePath, resolveFuseParent, type ResolvedFusePath } from "@poe-code/safe-fs/runtime-core";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { yieldTurn } from "safe-bash-contracts/yield";
import { FsError, type CommandContext, type FuseEntry, type FuseInode, type FuseStat } from "safe-bash-contracts";
import { codeOf, diagnostic } from "safe-bash-io-engine/internal";
import { prepareMoveStaging, stageMoveReplacement, type MoveStagingPlan } from "./move-staging.js";

interface MoveEntry {
  readonly source: FusePath;
  readonly target: FusePath;
  readonly entry: FuseEntry;
  readonly parent: Awaited<ReturnType<typeof resolveFuseParent>>;
  readonly targetEntry: FuseEntry | undefined;
  readonly link: Uint8Array | undefined;
  readonly staging: MoveStagingPlan | undefined;
  published?: FuseEntry;
}

export class MoveBudget {
  private steps = 0;
  constructor(readonly signal: AbortSignal) {}
  async step(): Promise<void> {
    this.signal.throwIfAborted();
    if (++this.steps % 128 === 0) await yieldTurn();
    this.signal.throwIfAborted();
  }
}

function unchanged(before: FuseStat, after: FuseStat, content: boolean): boolean {
  return before.type === after.type && (!content || before.size === after.size
    && before.mtimeNs === after.mtimeNs && before.mode === after.mode && before.uid === after.uid && before.gid === after.gid);
}

export async function symlinkAliasesMoveTarget(context: CommandContext, source: FusePath, target: FusePath,
  from: FuseStat, to: FuseStat | undefined): Promise<boolean> {
  if (from.type !== "symlink" || !to || to.type === "symlink") return false;
  try {
    const options = { signal: context.signal };
    const referent = await resolveFusePath(context.fs, source, options);
    try {
      const destination = await resolveFusePath(context.fs, target, { ...options, followFinal: false });
      try {
        return equalPaths(referent.canonicalPath, destination.canonicalPath)
          || equalBytes(basename(referent.canonicalPath), basename(destination.canonicalPath))
          && await compareObservedEntries(context.fs, dirname(referent.canonicalPath), context.fs, dirname(destination.canonicalPath), options) === "same";
      } finally { await destination.forget(); }
    } finally { await referent.forget(); }
  } catch (error) {
    context.signal.throwIfAborted();
    // A dangling or looping link is still movable as a directory entry.
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(codeOf(error) ?? "")) return false;
    throw error;
  }
}

export async function moveAcrossDevices(original: CommandContext, source: FusePath, target: FusePath, noClobber: boolean,
  budget: MoveBudget, update = false, readDirectory: ByteDirectoryReader = createByteDirectoryReader(), maxRecursiveDirectoryDepth = Infinity): Promise<boolean | "skipped"> {
  const fs = scopeFuseFileSystem(original.fs, () => {}, original.signal);
  original.registerCleanup?.(() => fs.destroy());
  const context = { ...original, fs };
  const options = { signal: context.signal, followFinal: false };
  const plan: MoveEntry[] = [];
  const optional = async (path: FusePath): Promise<ResolvedFusePath | undefined> => {
    try { return await resolveFusePath(fs, path, options); }
    catch (error) { context.signal.throwIfAborted(); if (codeOf(error) === "ENOENT") return undefined; throw error; }
  };
  const recheck = async (item: MoveEntry, content = true): Promise<FuseStat> => {
    const current = await fs.lookup(item.parent.ino, item.parent.name, options);
    try {
      if (current.ino !== item.entry.ino || !unchanged(item.entry.attr, current.attr, content)) {
        throw new FsError("EBUSY", { path: displayPath(item.source), message: "move source changed before removal" });
      }
      return current.attr;
    } finally { await fs.forget(current.ino, 1); }
  };
  try {
    const sourceEntry = await resolveFusePath(fs, source, options);
    const targetEntry = await optional(target);
    if (noClobber && targetEntry || equalPaths(source, target) || await compareCopyIdentity(fs, sourceEntry, targetEntry, options) === "same") return false;
    if (await symlinkAliasesMoveTarget(context, source, target, sourceEntry.attr, targetEntry?.attr)) return false;
    if (update && targetEntry && sourceEntry.attr.type !== "directory" && targetEntry.attr.type !== "directory"
      && sourceEntry.attr.mtimeNs !== undefined && targetEntry.attr.mtimeNs !== undefined
      && sourceEntry.attr.mtimeNs <= targetEntry.attr.mtimeNs) return "skipped";
    if (equalPaths(source, "/")) throw new FsError("EBUSY", { path: displayPath(source) });
    if (sourceEntry.attr.type === "directory") {
      const canonicalSource = pathBytes(sourceEntry.canonicalPath);
      let ancestor = dirname(target);
      while (true) {
        const current = await optional(ancestor);
        if (current) {
          const resolved = await resolveFusePath(fs, ancestor, { signal: context.signal });
          const canonical = pathBytes(resolved.canonicalPath);
          await resolved.forget();
          const identity = await compareCopyIdentity(fs, current, sourceEntry, options);
          if ((canonicalSource.every((byte, index) => canonical[index] === byte) && (canonical.length === canonicalSource.length || canonical[canonicalSource.length] === 47)) || identity === "same") throw new FsError("EINVAL", { path: displayPath(target), message: "cannot move a directory into itself" });
          if (identity === "unknown") throw new FsError("ENOTSUP", { path: displayPath(target), message: "move destination ancestry lacks native identity authority" });
        }
        if (equalPaths(ancestor, "/")) break;
        ancestor = dirname(ancestor);
      }
    }
    const visit = async (origin: FusePath, destination: FusePath, entry: FuseEntry, existing: FuseEntry | undefined, depth = 0): Promise<void> => {
      await budget.step();
      if (entry.attr.revision === undefined) throw new FsError("ENOTSUP", { path: displayPath(origin), message: "move source lacks a conditional removal receipt" });
      if (existing) {
        const identity = await compareCopyIdentity(fs, entry, existing, options);
        if (identity !== "distinct") throw new FsError(identity === "same" ? "EINVAL" : "ENOTSUP", { path: displayPath(origin), dest: displayPath(destination) });
        if ((entry.attr.type === "directory") !== (existing.attr.type === "directory")) throw new FsError(existing.attr.type === "directory" ? "EISDIR" : "ENOTDIR", { path: displayPath(destination) });
        if (entry.attr.type === "directory") {
          using entries = await readDirectory(context, destination);
          if (entries.length) throw new FsError("ENOTEMPTY", { path: displayPath(destination) });
        }
      }
      if (entry.attr.type === "directory" ? !fs.rmdir : !fs.unlink) throw new FsError("ENOTSUP", { path: displayPath(origin) });
      const parent = await resolveFuseParent(fs, origin, options);
      if (parent.attr.conditionalRemoval !== true) throw new FsError("ENOTSUP", { path: displayPath(origin), message: "conditional source removal unavailable" });
      const link = entry.attr.type === "symlink" ? await fs.readlink(entry.ino, options) : undefined;
      if (entry.attr.type === "directory" && !fs.mkdir) throw new FsError("ENOTSUP", { path: displayPath(destination) });
      if (entry.attr.type !== "directory" && entry.attr.type !== "symlink" && entry.attr.type !== "file") throw new FsError("ENOTSUP", { path: displayPath(origin) });
      const staging = entry.attr.type !== "directory" ? await prepareMoveStaging(context, origin, entry, destination, existing, parent, budget) : undefined;
      plan.push({ source: origin, target: destination, entry, parent, targetEntry: existing, link, staging });
      if (entry.attr.type === "directory") {
        if (depth > maxRecursiveDirectoryDepth) throw new FsError("EFBIG", { path: displayPath(origin), message: "directory depth limit exceeded" });
        using children = await readDirectory(context, origin);
        for (const child of children) {
          const childSource = joinPath(origin, child.name), childTarget = joinPath(destination, child.name);
          await visit(childSource, childTarget, await resolveFusePath(fs, childSource, options), await optional(childTarget), depth + 1);
        }
      }
    };
    await visit(source, target, sourceEntry, targetEntry);
    const groups = new Map<FuseInode, { expected: FuseStat; remaining: number }>();
    for (const item of plan) if (item.entry.attr.type !== "directory") {
      const group = groups.get(item.entry.ino);
      if (group) {
        await fs.getattr(item.entry.ino, undefined, { expected: group.expected.revision!, signal: context.signal }).catch(error => {
          context.signal.throwIfAborted();
          if (codeOf(error) === "EAGAIN") throw new FsError("EBUSY", { path: displayPath(item.source) });
          throw error;
        });
        group.remaining++;
      } else groups.set(item.entry.ino, { expected: item.entry.attr, remaining: 1 });
    }
    for (const item of plan) {
      await recheck(item);
      if (item.entry.attr.type === "directory") {
        if (item.targetEntry) item.published = item.targetEntry;
        else {
          const parent = await resolveFuseParent(fs, item.target, options);
          item.published = await fs.mkdir!(parent.ino, parent.name, parent.attr.permissions === true ? 0o700 : 0o755, options);
        }
      } else if (item.entry.attr.type === "symlink") {
        const parent = item.staging!.parent ?? await resolveFuseParent(fs, item.target, options);
        item.published = await fs.publishSymlink!(parent.ino, parent.name, item.link!, {
          expected: item.targetEntry?.attr.revision ?? null, ancestors: parent.ancestors, signal: context.signal,
        });
      } else item.published = await stageMoveReplacement(context, item.source, item.target, item.entry, item.staging!, budget);
    }
    for (const item of [...plan].reverse()) {
      if (item.entry.attr.type === "symlink") continue;
      if (item.published!.attr.permissions === true && item.entry.attr.mode !== undefined) await fs.setattr!(item.published!.ino, { mode: item.entry.attr.mode & 0o7777 }, undefined, options);
      if (item.entry.attr.atimeNs !== undefined && item.entry.attr.mtimeNs !== undefined) {
        try { await fs.setattr!(item.published!.ino, { atimeNs: item.entry.attr.atimeNs, mtimeNs: item.entry.attr.mtimeNs }, undefined, options); }
        catch (error) {
          context.signal.throwIfAborted();
          if (codeOf(error) !== "ENOTSUP") throw error;
          await diagnostic(context, new PublicDiagnostic(`cannot preserve timestamps for '${displayPath(item.target)}': operation not supported; retaining copied data`));
        }
      }
    }
    for (const item of plan) await recheck(item);
    for (const item of [...plan].reverse()) {
      const current = await recheck(item, item.entry.attr.type !== "directory");
      const group = groups.get(item.entry.ino);
      const expected = item.entry.attr.type === "directory" ? current : group!.expected;
      const returnReceipt = group !== undefined && group.remaining > 1;
      const remove = item.entry.attr.type === "directory" ? fs.rmdir : fs.unlink;
      if (!remove || expected.revision === undefined) throw new FsError("ENOTSUP", { path: displayPath(item.source) });
      const receipt = await remove(item.parent.ino, item.parent.name, { expected: expected.revision, ancestors: item.parent.ancestors, signal: context.signal,
        ...(returnReceipt ? { returnReceipt: true } : {}) });
      if (group) {
        if (returnReceipt) {
          if (!receipt || !unchanged(expected, receipt.entry, true) || receipt.entry.revision === undefined
            || expected.nlink === undefined || receipt.entry.nlink !== expected.nlink - 1n
            || receipt.entry.ctimeNs !== undefined && typeof receipt.entry.ctimeNs !== "bigint") throw new FsError("EIO", { path: displayPath(item.source), message: "conditional removal omitted a valid inode receipt" });
          await fs.getattr(item.entry.ino, undefined, { expected: receipt.entry.revision, signal: context.signal });
          group.expected = receipt.entry;
        }
        group.remaining--;
      }
    }
    return true;
  } finally { await fs.destroy(); }
}
