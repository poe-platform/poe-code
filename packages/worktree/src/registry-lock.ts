import { mkdirFusePath, statFusePath, rmdirFusePath } from "@poe-platform/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { dirname, posixPath } from "@poe-platform/safe-fs/contracts";
import { hasOwnErrorCode } from "./error-codes.js";


const LOCK_WAIT_MS = 30_000;
const LOCK_RETRY_MS = 10;

export async function withRegistryLock<Result>(
  registryFile: string,
  fs: FuseFileSystem,
  operation: () => Promise<Result>
): Promise<Result> {
  await assertPathHasNoSymbolicLinks(registryFile, fs);
  const lockPath = `${posixPath.resolve(registryFile)}.lock`;
  const ownerPath = `${lockPath}/${globalThis.crypto.randomUUID()}`;
  await mkdirFusePath(fs, dirname(lockPath), { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (true) {
    await assertPathHasNoSymbolicLinks(lockPath, fs);
    try {
      await mkdirFusePath(fs, lockPath);
      break;
    } catch (error) {
      if (!hasOwnErrorCode(error, "EEXIST")) throw error;
      if (Date.now() >= deadline) {
        throw new Error(
          `Timed out waiting for worktree registry lock: ${lockPath}. ` +
          "An abandoned lock must only be removed after confirming all worktree operations have stopped."
        );
      }
      await new Promise((done) => setTimeout(done, LOCK_RETRY_MS));
    }
  }

  let ownerCreated = false;
  let outcome: { result: Result } | { error: unknown };
  try {
    await assertPathHasNoSymbolicLinks(lockPath, fs);
    await mkdirFusePath(fs, ownerPath);
    ownerCreated = true;
    outcome = { result: await operation() };
  } catch (error) {
    outcome = { error };
  }
  try {
    await assertPathHasNoSymbolicLinks(lockPath, fs);
    if (ownerCreated) await rmdirFusePath(fs, ownerPath);
    await rmdirFusePath(fs, lockPath);
  } catch (error) {
    if ("error" in outcome) {
      throw new AggregateError([outcome.error, error], "Worktree operation and registry lock release failed");
    }
    throw error;
  }
  if ("error" in outcome) throw outcome.error;
  return outcome.result;
}

export async function assertPathHasNoSymbolicLinks(
  targetPath: string,
  fs: FuseFileSystem
): Promise<void> {
  const segments = targetPath.split("/").filter(Boolean);
  let currentPath = targetPath.startsWith("/") ? "" : ".";
  for (const segment of segments) {
    currentPath = `${currentPath}/${segment}`;
    try {
      if ((await statFusePath(fs, currentPath, { followFinal: false })).type === "symlink") {
        if (currentPath === "/var") continue;
        throw new Error(`Refusing worktree registry path containing symbolic link: ${currentPath}`);
      }
    } catch (error) {
      if (hasOwnErrorCode(error, "ENOENT")) return;
      throw error;
    }
  }
}
