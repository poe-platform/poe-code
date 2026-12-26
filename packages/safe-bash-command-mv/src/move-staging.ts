import { type FusePath } from "@poe-code/safe-fs/contracts";
import { dirname, equalPaths, displayPath } from "./path.js";
import { resolveFuseParent } from "@poe-code/safe-fs/runtime-core";
import { FsError, type CommandContext, type FuseEntry, type FuseStat } from "safe-bash-contracts";
import type { MoveBudget } from "./move.js";

export interface MoveStagingPlan {
  readonly parent: Awaited<ReturnType<typeof resolveFuseParent>> | undefined;
  readonly destination: FuseEntry | undefined;
  readonly sourceParent: Awaited<ReturnType<typeof resolveFuseParent>>;
}

export async function prepareMoveStaging(context: CommandContext, source: FusePath, sourceEntry: FuseEntry,
  target: FusePath, expected: FuseEntry | undefined, sourceParent: Awaited<ReturnType<typeof resolveFuseParent>>, budget: MoveBudget): Promise<MoveStagingPlan> {
  await budget.step();
  if (!(sourceEntry.attr.type === "symlink" ? context.fs.publishSymlink : context.fs.publish)
    || sourceEntry.attr.revision === undefined || expected && expected.attr.revision === undefined) {
    throw new FsError("ENOTSUP", { path: displayPath(target), message: "cross-device move requires conditional publication and source removal" });
  }
  let parent;
  let ancestor = target;
  while (true) {
    let existingParent;
    try { existingParent = await resolveFuseParent(context.fs, ancestor, { signal: context.signal }); }
    catch (error) {
      context.signal.throwIfAborted();
      if (!(error instanceof FsError) || error.code !== "ENOENT" || expected) throw error;
      ancestor = dirname(ancestor);
      continue;
    }
    if (existingParent.attr.atomicPublication !== true) throw new FsError("ENOTSUP", { path: displayPath(target),
      message: "cross-device move requires conditional publication" });
    if (equalPaths(ancestor, target)) parent = existingParent;
    else await existingParent.forget();
    break;
  }
  if (parent?.trailingSlash) throw new FsError("ENOTDIR", { path: displayPath(target) });
  if (sourceEntry.attr.type !== "file" && sourceEntry.attr.type !== "symlink") throw new FsError("ENOTSUP", { path: displayPath(source) });
  return { parent, destination: expected, sourceParent };
}

function checkSource(expected: FuseStat, current: FuseStat, source: FusePath): void {
  if (expected.revision === undefined || current.type !== "file"
    || expected.size !== current.size || expected.mode !== current.mode || expected.nlink !== current.nlink
    || expected.mtimeNs !== current.mtimeNs || expected.ctimeNs !== current.ctimeNs) {
    throw new FsError("EBUSY", { path: displayPath(source), message: "move source changed during retained read" });
  }
}

export async function stageMoveReplacement(context: CommandContext, source: FusePath, target: FusePath,
  expected: FuseEntry, plan: MoveStagingPlan, budget: MoveBudget): Promise<FuseEntry> {
  const fs = context.fs;
  const reader = await fs.open(expected.ino, { access: "read", signal: context.signal });
  let failed = false;
  try {
    checkSource(expected.attr, await fs.getattr(expected.ino, reader, { expected: expected.attr.revision!, signal: context.signal }).catch(error => {
      context.signal.throwIfAborted();
      if (error instanceof FsError && error.code === "EAGAIN") throw new FsError("EBUSY", { path: displayPath(source), message: "move source changed during retained read" });
      throw error;
    }), source);
    const size = expected.attr.size;
    const maximum = context.inputBudget?.maxBytes ?? Infinity;
    if (maximum !== Infinity && size > BigInt(maximum)) {
      context.inputBudget!.check(Number(size));
      throw new FsError("EFBIG", { path: displayPath(source) });
    }
    async function* chunks(): AsyncGenerator<Uint8Array> {
      let position = 0n;
      while (true) {
        await budget.step();
        const chunk = await fs.read(expected.ino, reader, position, 65536, { signal: context.signal });
        if (!(chunk instanceof Uint8Array) || chunk.byteLength > 65536) throw new FsError("EIO", { path: displayPath(source) });
        if (!chunk.byteLength) break;
        position += BigInt(chunk.byteLength);
        if (position > size) throw new FsError("EBUSY", { path: displayPath(source), message: "move source size changed" });
        context.inputBudget?.check(Number(position));
        yield chunk;
      }
      if (position !== size) throw new FsError("EBUSY", { path: displayPath(source), message: "move source size changed" });
      checkSource(expected.attr, await fs.getattr(expected.ino, reader, { expected: expected.attr.revision!, signal: context.signal }).catch(error => {
        context.signal.throwIfAborted();
        if (error instanceof FsError && error.code === "EAGAIN") throw new FsError("EBUSY", { path: displayPath(source), message: "move source changed during retained read" });
        throw error;
      }), source);
      for (const binding of plan.sourceParent.ancestors) {
        const current = await fs.lookup(binding.parent, binding.name, { signal: context.signal });
        try { if (current.ino !== binding.ino) throw new FsError("EBUSY", { path: displayPath(source), message: "move source ancestor changed during read" }); }
        finally { await fs.forget(current.ino, 1); }
      }
    }
    const parent = plan.parent ?? await resolveFuseParent(fs, target, { signal: context.signal });
    return await fs.publish!(parent.ino, parent.name, chunks(), {
      expected: plan.destination?.attr.revision ?? null, ancestors: parent.ancestors,
      ...(parent.attr.permissions !== true || expected.attr.mode === undefined ? {} : { mode: expected.attr.mode & 0o7777 }),
      ...(maximum === Infinity ? {} : { maxBytes: maximum }), signal: context.signal,
    });
  } catch (error) { failed = true; throw error; }
  finally { await fs.release(expected.ino, reader).catch(error => { if (!failed) throw error; }); }
}
