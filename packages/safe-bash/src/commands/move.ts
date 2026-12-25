import { compareCopyIdentity, compareObservedEntries } from "./copy-identity.js";
import { scopeFuseFileSystem, resolveFusePath, resolveFuseParent, readFuseDirectory, realpathFusePath } from "@poe-code/safe-fs/runtime-core";
import { PublicDiagnostic } from "../diagnostics.js";
import { yieldTurn } from "../contracts/yield.js";
import { basename, dirname, FsError, isPathWithin, joinPath, type CommandContext, type FuseEntry, type FuseInode, type FuseStat } from "../contracts/index.js";
import { codeOf, diagnostic } from "./internal.js";
import { prepareMoveStaging, stageMoveReplacement, type MoveStagingPlan } from "./move-staging.js";

interface MoveEntry {
  readonly source: string;
  readonly target: string;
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

export async function symlinkAliasesMoveTarget(context: CommandContext, source: string, target: string,
  from: FuseStat, to: FuseStat | undefined): Promise<boolean> {
  if (from.type !== "symlink" || !to || to.type === "symlink") return false;
  try {
    const options = { signal: context.signal };
    const referent = await realpathFusePath(context.fs, source, options);
    const destination = await realpathFusePath(context.fs, target, { ...options, followFinal: false });
    // Distinct hard-link names remain movable; only replacing the referent's
    // directory entry would make the source link point to itself.
    return referent === destination || basename(referent) === basename(destination)
      && await compareObservedEntries(context.fs, dirname(referent), context.fs, dirname(destination), options) === "same";
  } catch (error) {
    context.signal.throwIfAborted();
    // A dangling or looping link is still movable as a directory entry.
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(codeOf(error) ?? "")) return false;
    throw error;
  }
}

export async function moveAcrossDevices(original: CommandContext, source: string, target: string, noClobber: boolean,
  budget: MoveBudget, update = false): Promise<boolean | "skipped"> {
  const fs = scopeFuseFileSystem(original.fs, () => {}, original.signal);
  original.registerCleanup?.(() => fs.destroy());
  const context = { ...original, fs };
  const options = { signal: context.signal, followFinal: false };
  const plan: MoveEntry[] = [];
  const optional = async (path: string): Promise<FuseEntry | undefined> => {
    try { return await resolveFusePath(fs, path, options); }
    catch (error) { context.signal.throwIfAborted(); if (codeOf(error) === "ENOENT") return undefined; throw error; }
  };
  const recheck = async (item: MoveEntry, content = true): Promise<FuseStat> => {
    const current = await fs.lookup(item.parent.ino, item.parent.name, options);
    try {
      if (current.ino !== item.entry.ino || !unchanged(item.entry.attr, current.attr, content)) {
        throw new FsError("EBUSY", { path: item.source, message: "move source changed before removal" });
      }
      return current.attr;
    } finally { await fs.forget(current.ino, 1); }
  };
  try {
    const sourceEntry = await resolveFusePath(fs, source, options);
    const targetEntry = await optional(target);
    if (noClobber && targetEntry || source === target || await compareCopyIdentity(fs, sourceEntry, targetEntry, options) === "same") return false;
    if (await symlinkAliasesMoveTarget(context, source, target, sourceEntry.attr, targetEntry?.attr)) return false;
    if (update && targetEntry && sourceEntry.attr.type !== "directory" && targetEntry.attr.type !== "directory"
      && sourceEntry.attr.mtimeNs !== undefined && targetEntry.attr.mtimeNs !== undefined
      && sourceEntry.attr.mtimeNs <= targetEntry.attr.mtimeNs) return "skipped";
    if (source === "/") throw new FsError("EBUSY", { path: source });
    if (sourceEntry.attr.type === "directory") {
      const canonicalSource = await realpathFusePath(fs, source, options);
      let ancestor = dirname(target);
      while (true) {
        const current = await optional(ancestor);
        if (current) {
          const canonical = await realpathFusePath(fs, ancestor, { signal: context.signal });
          const identity = await compareCopyIdentity(fs, current, sourceEntry, options);
          if (isPathWithin(canonicalSource, canonical) || identity === "same") throw new FsError("EINVAL", { path: target, message: "cannot move a directory into itself" });
          if (identity === "unknown") throw new FsError("ENOTSUP", { path: target, message: "move destination ancestry lacks native identity authority" });
        }
        if (ancestor === "/") break;
        ancestor = dirname(ancestor);
      }
    }
    const visit = async (origin: string, destination: string, entry: FuseEntry, existing: FuseEntry | undefined): Promise<void> => {
      await budget.step();
      if (entry.attr.revision === undefined) throw new FsError("ENOTSUP", { path: origin, message: "move source lacks a conditional removal receipt" });
      if (existing) {
        const identity = await compareCopyIdentity(fs, entry, existing, options);
        if (identity !== "distinct") throw new FsError(identity === "same" ? "EINVAL" : "ENOTSUP", { path: origin, dest: destination });
        if ((entry.attr.type === "directory") !== (existing.attr.type === "directory")) throw new FsError(existing.attr.type === "directory" ? "EISDIR" : "ENOTDIR", { path: destination });
        if (entry.attr.type === "directory" && (await readFuseDirectory(fs, destination, options)).length) throw new FsError("ENOTEMPTY", { path: destination });
      }
      if (entry.attr.type === "directory" ? !fs.rmdir : !fs.unlink) throw new FsError("ENOTSUP", { path: origin });
      const parent = await resolveFuseParent(fs, origin, options);
      if (parent.attr.conditionalRemoval !== true) throw new FsError("ENOTSUP", { path: origin, message: "conditional source removal unavailable" });
      const link = entry.attr.type === "symlink" ? await fs.readlink(entry.ino, options) : undefined;
      if (entry.attr.type === "directory" && !fs.mkdir) throw new FsError("ENOTSUP", { path: destination });
      if (entry.attr.type !== "directory" && entry.attr.type !== "symlink" && entry.attr.type !== "file") throw new FsError("ENOTSUP", { path: origin });
      const staging = entry.attr.type !== "directory" ? await prepareMoveStaging(context, origin, entry, destination, existing, parent, budget) : undefined;
      plan.push({ source: origin, target: destination, entry, parent, targetEntry: existing, link, staging });
      if (entry.attr.type === "directory") {
        for (const child of await readFuseDirectory(fs, origin, options)) {
          let name;
          try { name = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(child.name); }
          catch { throw new FsError("ENOTSUP", { path: origin, message: "move child name cannot be represented as UTF-8" }); }
          const childSource = joinPath(origin, name), childTarget = joinPath(destination, name);
          await visit(childSource, childTarget, await resolveFusePath(fs, childSource, options), await optional(childTarget));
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
          if (codeOf(error) === "EAGAIN") throw new FsError("EBUSY", { path: item.source });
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
          await diagnostic(context, new PublicDiagnostic(`cannot preserve timestamps for '${item.target}': operation not supported; retaining copied data`));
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
      if (!remove || expected.revision === undefined) throw new FsError("ENOTSUP", { path: item.source });
      const receipt = await remove(item.parent.ino, item.parent.name, { expected: expected.revision, ancestors: item.parent.ancestors, signal: context.signal,
        ...(returnReceipt ? { returnReceipt: true } : {}) });
      if (group) {
        if (returnReceipt) {
          if (!receipt || !unchanged(expected, receipt.entry, true) || receipt.entry.revision === undefined
            || expected.nlink === undefined || receipt.entry.nlink !== expected.nlink - 1n
            || receipt.entry.ctimeNs !== undefined && typeof receipt.entry.ctimeNs !== "bigint") throw new FsError("EIO", { path: item.source, message: "conditional removal omitted a valid inode receipt" });
          await fs.getattr(item.entry.ino, undefined, { expected: receipt.entry.revision, signal: context.signal });
          group.expected = receipt.entry;
        }
        group.remaining--;
      }
    }
    return true;
  } finally { await fs.destroy(); }
}
