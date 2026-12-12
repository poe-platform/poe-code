import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import {
  mkdirFusePath,
  rmdirFusePath,
  writeFuseFile,
  removeFusePath
} from "@poe-platform/safe-fs/runtime-core";
import { posixPath as path } from "@poe-platform/safe-fs";
import { UserError } from "toolcraft/user-error";
import { hasOwnErrorCode } from "../error-codes.js";

const STATUS_LOCK_TIMEOUT_MS = 5_000;
const STATUS_LOCK_RETRY_MS = 10;

export async function withDocumentStatusLock<T>(
  docPath: string,
  fs: FuseFileSystem,
  operation: () => Promise<T>
): Promise<T> {
  const lockPath = path.join(path.dirname(docPath), `.${path.basename(docPath)}.status.lock`);
  const directoryLock = fs.mkdir !== undefined && fs.rmdir !== undefined;
  if (!directoryLock && !fs.unlink) {
    throw new UserError("Superintendent status updates require filesystem lock cleanup support.");
  }
  const deadline = Date.now() + STATUS_LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      if (directoryLock) await mkdirFusePath(fs, lockPath);
      else await writeFuseFile(fs, lockPath, new Uint8Array(), { flag: "wx" });
      break;
    } catch (error) {
      if (!hasOwnErrorCode(error, "EEXIST") && !hasOwnErrorCode(error, "EISDIR")) throw error;
      if (Date.now() >= deadline) {
        throw new UserError(
          `Timed out waiting to update superintendent status: ${docPath}. If no loop or completion process is running, remove ${lockPath} and retry.`
        );
      }
      await new Promise<void>((resolve) => setTimeout(resolve, STATUS_LOCK_RETRY_MS));
    }
  }

  let outcome: { value: T } | { error: unknown };
  try {
    outcome = { value: await operation() };
  } catch (error) {
    outcome = { error };
  }
  try {
    if (directoryLock) await rmdirFusePath(fs, lockPath);
    else await removeFusePath(fs, lockPath);
  } catch (error) {
    if ("error" in outcome)
      throw new AggregateError(
        [outcome.error, error],
        "Superintendent status update and lock release failed"
      );
    throw error;
  }
  if ("error" in outcome) throw outcome.error;
  return outcome.value;
}
