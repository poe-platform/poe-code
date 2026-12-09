import { statFusePath, mkdirFusePath, renameFusePath, symlinkFusePath, removeFusePath, readlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { dirname } from "node:path";
import { isNotFound } from "@poe-code/config-mutations";
import { hasOwnErrorCode } from "../../utils/error-codes.js";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";

export async function tryLstat(fs: FuseFileSystem, path: string) {
  try {
    return await statFusePath(fs, path, { followFinal: false });
  } catch (error) {
    if (isNotFound(error)) {
      return null;
    }
    throw error;
  }
}

export function formatLoggedPath(
  message: string,
  env: { cwd: string; homeDir: string }
): string {
  return message
    .replaceAll(`${env.cwd}/`, "")
    .replaceAll(`${env.homeDir}/`, "~/");
}

export function isPermissionError(error: unknown): error is NodeJS.ErrnoException {
  return hasOwnErrorCode(error, "EACCES") || hasOwnErrorCode(error, "EPERM");
}

export type SymlinkOp =
  | { kind: "rename"; from: string; to: string }
  | { kind: "symlink"; target: string; path: string }
  | { kind: "noop"; reason: string }
  | { kind: "conflict"; message: string };

export async function applySymlinkOps(
  fs: FuseFileSystem,
  ops: SymlinkOp[],
  opts: { dryRun: boolean; log: (msg: string) => void }
): Promise<{ conflicts: number }> {
  let conflicts = 0;
  const appliedOps: Array<Extract<SymlinkOp, { kind: "rename" | "symlink" }>> = [];

  try {
    for (const op of ops) {
      switch (op.kind) {
        case "rename": {
          opts.log(`rename ${op.from} -> ${op.to}`);
          if (!opts.dryRun) {
            await mkdirFusePath(fs, dirname(op.to), { recursive: true });
            await renameFusePath(fs, op.from, op.to);
            appliedOps.push(op);
          }
          break;
        }
        case "symlink": {
          opts.log(`symlink ${op.path} -> ${op.target}`);
          if (!opts.dryRun) {
            await mkdirFusePath(fs, dirname(op.path), { recursive: true });
            await symlinkFusePath(fs, op.target, op.path);
            appliedOps.push(op);
          }
          break;
        }
        case "noop": {
          opts.log(op.reason);
          break;
        }
        case "conflict": {
          conflicts += 1;
          opts.log(op.message);
          break;
        }
        default: {
          const neverOp: never = op;
          throw new Error(`Unsupported symlink op: ${(neverOp as { kind: string }).kind}`);
        }
      }
    }
  } catch (error) {
    try {
      await rollbackSymlinkOps(fs, appliedOps);
    } catch (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        [
          `Symlink operation failed: ${formatUnknownError(error)}`,
          `Rollback failed: ${formatUnknownError(rollbackError)}`
        ].join(" ")
      );
    }
    throw error;
  }

  return { conflicts };
}

async function rollbackSymlinkOps(
  fs: FuseFileSystem,
  appliedOps: Array<Extract<SymlinkOp, { kind: "rename" | "symlink" }>>
): Promise<void> {
  for (const op of appliedOps.reverse()) {
    if (op.kind === "symlink") {
      await removeFusePath(fs, op.path);
      continue;
    }

    await renameFusePath(fs, op.to, op.from);
  }
}

function formatUnknownError(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }

  return String(error);
}

export async function isSymlinkPointingTo(
  fs: FuseFileSystem,
  path: string,
  expectedTarget: string
): Promise<boolean> {
  try {
    const stats = await statFusePath(fs, path, { followFinal: false });
    if (!(stats.type === "symlink")) {
      return false;
    }

    return (await readlinkFusePath(fs, path)) === expectedTarget;
  } catch (error) {
    if (isNotFound(error)) {
      return false;
    }
    throw error;
  }
}
