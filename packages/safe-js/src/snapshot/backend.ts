import { openHostSourceFileSystem } from "#safe-js-platform";
import { BytePath, openFuseFile, readFuseFile, resolveFuseParent, statFusePath, type FuseFileSystem } from "@poe-platform/safe-fs/core";
import { withFileSystem } from "../filesystem.js";
import { dirname } from "../modules/paths.js";

import { getOwnErrorCode, hasOwnErrorCode } from "../error-codes.js";
import type { SafeJSSnapshot } from "../restore.js";
import { serializeSafeJSSnapshot } from "./dump-format.js";

export type Snapshot = SafeJSSnapshot;

export interface SnapshotBackend {
  read(): Promise<Snapshot | undefined>;
  write(snapshot: Snapshot): Promise<void>;
  remove(): Promise<void>;
}

export type FileSnapshotBackendOptions = {
  adapter?: FuseFileSystem;
  writeMaxAttempts?: number;
  writeRetryDelayMs?: number;
};

const DEFAULT_WRITE_MAX_ATTEMPTS = 3;
const DEFAULT_WRITE_RETRY_DELAY_MS = 100;
const LOCKED_FILE_ERROR_CODES = new Set(["EACCES", "EBUSY", "EPERM"]);
const adapterOperations = new WeakMap<object, Map<string, Promise<void>>>();

export class FileSnapshotBackend implements SnapshotBackend {
  readonly #adapter: FuseFileSystem | undefined;
  readonly #pendingOperations: Map<string, Promise<void>>;
  readonly #writeMaxAttempts: number;
  readonly #writeRetryDelayMs: number;

  constructor(
    readonly path: string,
    options: FileSnapshotBackendOptions = {}
  ) {
    const adapter = options.adapter ?? openHostSourceFileSystem;
    let pending = adapterOperations.get(adapter);
    if (pending === undefined) {
      pending = new Map();
      adapterOperations.set(adapter, pending);
    }
    this.#pendingOperations = pending;
    this.#adapter = options.adapter;
    this.#writeMaxAttempts = options.writeMaxAttempts ?? DEFAULT_WRITE_MAX_ATTEMPTS;
    this.#writeRetryDelayMs = options.writeRetryDelayMs ?? DEFAULT_WRITE_RETRY_DELAY_MS;
  }

  async read(): Promise<Snapshot | undefined> {
    try {
      return JSON.parse(await withFileSystem(this.#adapter, async fs => new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFuseFile(fs, this.path)))) as Snapshot;
    } catch (error) {
      if (hasErrorCode(error, "ENOENT")) {
        return undefined;
      }

      if (error instanceof SyntaxError) {
        throw new Error(`Failed to parse snapshot at ${this.path}: ${error.message}`);
      }

      throw error;
    }
  }

  async write(snapshot: Snapshot): Promise<void> {
    await enqueueOperation(this.#pendingOperations, this.path, () =>
      withFileSystem(this.#adapter, fs => writeSnapshotAtomically(fs, this.path, snapshot, {
        maxAttempts: this.#writeMaxAttempts,
        retryDelayMs: this.#writeRetryDelayMs
      }))
    );
  }

  async remove(): Promise<void> {
    await enqueueOperation(this.#pendingOperations, this.path, async () => {
      try {
        await withFileSystem(this.#adapter, async fs => {
          const parent = await resolveFuseParent(fs, this.path);
          try {
            if (!fs.unlink) throw new TypeError("Snapshot storage does not support unlink.");
            await fs.unlink(parent.ino, parent.name);
          } finally { await parent.forget(); }
        });
      } catch (error) {
        if (!hasErrorCode(error, "ENOENT")) {
          throw error;
        }
      }
    });
  }
}

async function writeSnapshotAtomically(
  fs: FuseFileSystem,
  snapshotPath: string,
  snapshot: Snapshot,
  options: {
    maxAttempts: number;
    retryDelayMs: number;
  }
): Promise<void> {
  const parentPath = dirname(snapshotPath);
  const contents = serializeSafeJSSnapshot(snapshot);

  await assertParentDirectoryExists(fs, snapshotPath, parentPath);

  for (let attempt = 1; attempt <= options.maxAttempts; attempt += 1) {
    try {
      const temporaryPath = `${snapshotPath}.${globalThis.crypto.randomUUID()}.tmp`;
      await writeSnapshotOnce(fs, temporaryPath, snapshotPath, contents);
      return;
    } catch (error) {
      if (hasErrorCode(error, "EEXIST")) {
        if (attempt === options.maxAttempts) {
          throw new Error(
            `Failed to write snapshot at ${snapshotPath} after ${options.maxAttempts} attempts: temporary path already exists`,
            {
              cause: error
            }
          );
        }

        continue;
      }

      if (!isLockedFileError(error)) {
        throw error;
      }

      if (attempt === options.maxAttempts) {
        throw new Error(
          `Failed to write snapshot at ${snapshotPath} after ${options.maxAttempts} attempts: file is locked (${getOwnErrorCode(error)})`,
          {
            cause: error
          }
        );
      }

      await delay(options.retryDelayMs);
    }
  }
}

async function assertParentDirectoryExists(
  fs: FuseFileSystem,
  snapshotPath: string,
  parentPath: string
): Promise<void> {
  try {
    const parent = await statFusePath(fs, parentPath);
    if (parent.type !== "directory") {
      throw new Error(
        `Cannot write snapshot at ${snapshotPath}: parent path ${parentPath} is not a directory`
      );
    }
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) {
      throw new Error(
        `Cannot write snapshot at ${snapshotPath}: parent directory ${parentPath} does not exist`,
        {
          cause: error
        }
      );
    }

    throw error;
  }
}

export async function writeSnapshotOnce(
  fs: FuseFileSystem,
  temporaryPath: string,
  snapshotPath: string,
  contents: string
): Promise<void> {
  const parent = await resolveFuseParent(fs, snapshotPath);
  const temporaryName = new TextEncoder().encode(temporaryPath.slice(temporaryPath.lastIndexOf("/") + 1));
  let file: Awaited<ReturnType<typeof openFuseFile>> | undefined;
  let failure: { reason: unknown } | undefined;
  try {
    if (!fs.write || !fs.rename) throw new TypeError("Snapshot storage requires writes and rename.");
    file = await openFuseFile(fs, new BytePath(temporaryName), { root: parent.ino, flag: "wx", ...((await fs.getattr(parent.ino)).treeCleanup === true ? { ownCleanup: true } : {}) });
    const bytes = new TextEncoder().encode(contents);
    for (let offset = 0; offset < bytes.length;) {
      const chunk = bytes.subarray(offset, offset + 65536);
      const written = await fs.write(file.ino, file.fh, BigInt(offset), chunk);
      if (!Number.isSafeInteger(written) || written <= 0 || written > chunk.length)
        throw new Error("Snapshot storage returned an invalid write count.");
      offset += written;
    }
    await fs.flush?.(file.ino, file.fh);
    await file.release();
    await fs.rename(parent.ino, temporaryName, parent.ino, parent.name);
  } catch (reason) {
    failure = { reason };
    await file?.cleanup?.remove().catch(() => undefined);
  }
  {
    const cleanup = await Promise.allSettled([
      file?.release(), file?.cleanup?.close(), parent.forget()
    ]);
    const rejected = cleanup.find(result => result.status === "rejected");
    if (rejected?.status === "rejected") failure ??= { reason: rejected.reason };
  }
  if (failure) throw failure.reason;
}

async function enqueueOperation(pendingOperations: Map<string, Promise<void>>, path: string, operation: () => Promise<void>): Promise<void> {
  const previous = pendingOperations.get(path) ?? Promise.resolve();
  const pending = previous.catch(() => undefined).then(operation);
  const queued = pending.catch(() => undefined);
  pendingOperations.set(path, queued);
  try {
    await pending;
  } finally {
    if (pendingOperations.get(path) === queued) {
      pendingOperations.delete(path);
    }
  }
}

async function delay(ms: number): Promise<void> {
  if (ms === 0) {
    return;
  }

  await new Promise((resolve) => setTimeout(resolve, ms));
}

function hasErrorCode(error: unknown, code: string): boolean {
  return hasOwnErrorCode(error, code);
}

function isLockedFileError(error: unknown): boolean {
  const code = getOwnErrorCode(error);
  return code !== undefined && LOCKED_FILE_ERROR_CODES.has(code);
}
