import type { ResolvedFusePath } from "@poe-code/safe-fs";
import { resolveFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "safe-bash-contracts";
import { codeOf, diagnostic } from "safe-bash-io-engine/internal";
import { findType } from "./find-mode.js";
import { findPath } from "./find-path.js";
import type { FindFormatBudget, FindFormatEntry } from "./find-format.js";

export async function writeFindLink(entry: FindFormatEntry, budget: FindFormatBudget, width: number, precision: number | undefined, left: boolean): Promise<void> {
  if ((entry.type ?? entry.stat?.type) !== "symlink") { await budget.pad(width); return; }
  const { context } = budget;
  let link: ResolvedFusePath | undefined;
  let release: (() => void) | undefined;
  try {
    link = await resolveFusePath(context.fs, findPath(context, entry.display), { signal: context.signal, followFinal: false });
    context.signal.throwIfAborted();
    context.checkBudget?.();
    const bytes = 128 + Number(link.attr.size);
    if (!Number.isSafeInteger(bytes) || link.attr.size < 0n) throw new RangeError("find link target allocation is too large");
    release = context.memoryBudget?.reserve(bytes);
    const target = await context.fs.readlink(link.ino, { signal: context.signal });
    context.signal.throwIfAborted();
    context.checkBudget?.();
    if (BigInt(target.length) > link.attr.size) throw new FsError("EIO", { syscall: "readlink", message: "link target exceeds reported size" });
    const length = Math.min(target.length, precision ?? Infinity);
    const padding = Math.max(0, width - length);
    if (!left) await budget.pad(padding);
    await budget.write(target.subarray(0, length));
    if (left) await budget.pad(padding);
  } catch (error) {
    context.signal.throwIfAborted();
    context.checkBudget?.();
    if (error instanceof FsError && error.code !== "EPIPE") throw new FsError(error.code, {
      ...(typeof entry.display === "string" ? { path: entry.display } : {}), syscall: "readlink",
    });
    throw error;
  } finally {
    release?.();
    await link?.forget();
  }
}

export async function findTargetType(entry: FindFormatEntry, budget: FindFormatBudget): Promise<string> {
  let type = entry.type ?? entry.stat!.type;
  let mode = entry.stat?.mode;
  if (type === "symlink") {
    const { context } = budget;
    try {
      const target = await statFusePath(context.fs, findPath(context, entry.display), { signal: context.signal });
      type = target.type;
      mode = target.mode;
      context.signal.throwIfAborted();
      context.checkBudget?.();
    } catch (error) {
      context.signal.throwIfAborted();
      context.checkBudget?.();
      const code = codeOf(error);
      if (code === "ENOENT" || code === "ENOTDIR") return "N";
      if (code === "ELOOP") return "L";
      await diagnostic(context, new FsError(error instanceof FsError ? error.code : "EIO", {
        ...(typeof entry.display === "string" ? { path: entry.display } : {}), syscall: "stat",
      }));
      budget.exitCode = 1;
      return "?";
    }
  }
  return findType(type, mode);
}
