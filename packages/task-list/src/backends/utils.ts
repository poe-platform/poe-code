import type { FuseFileSystem, FuseStat } from "@poe-platform/safe-fs/contracts";
import {
  mkdirFusePath,
  removeFusePath,
  renameFusePath,
  rmdirFusePath,
  statFusePath,
  writeFuseFile
} from "@poe-platform/safe-fs/runtime-core";
import { path } from "../paths.js";
import type { ListFilter, Task } from "../types.js";

const LOCK_WAIT_MS = 30_000;
const LOCK_RETRY_MS = 10;

export interface OrderedEntry {
  task: Task;
  raw: Record<string, unknown>;
}

export function compareCreated(left: OrderedEntry, right: OrderedEntry): number {
  const leftCreated = typeof left.raw.created === "string" ? left.raw.created : "";
  const rightCreated = typeof right.raw.created === "string" ? right.raw.created : "";

  if (leftCreated === "" && rightCreated === "") {
    return left.task.qualifiedId.localeCompare(right.task.qualifiedId);
  }
  if (leftCreated === "") return 1;
  if (rightCreated === "") return -1;

  const leftTimestamp = Date.parse(leftCreated);
  const rightTimestamp = Date.parse(rightCreated);
  if (Number.isNaN(leftTimestamp)) {
    return Number.isNaN(rightTimestamp) ? leftCreated.localeCompare(rightCreated) : 1;
  }
  if (Number.isNaN(rightTimestamp)) return -1;
  return leftTimestamp - rightTimestamp;
}

export function applyOrder(entries: OrderedEntry[], order: ListFilter["order"]): Task[] {
  if (order === "alphabetical") {
    return sortTasks(entries.map((entry) => entry.task));
  }
  if (order === "created") {
    return [...entries].sort(compareCreated).map((entry) => entry.task);
  }
  return entries.map((entry) => entry.task);
}

export function hasErrorCode(error: unknown, code: string): boolean {
  return (
    !!error &&
    typeof error === "object" &&
    Object.prototype.hasOwnProperty.call(error, "code") &&
    (error as { code?: unknown }).code === code
  );
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function sortStrings(values: string[]): string[] {
  return [...values].sort((left, right) => left.localeCompare(right));
}

export function sortTasks(tasks: Task[]): Task[] {
  return [...tasks].sort((left, right) => left.qualifiedId.localeCompare(right.qualifiedId));
}

export function isTrimmedPrintableIdentifier(value: string): boolean {
  if (value.length === 0 || value !== value.trim()) {
    return false;
  }

  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) {
      return false;
    }
  }

  return true;
}

export function validateTaskId(id: string): string {
  if (
    !isTrimmedPrintableIdentifier(id) ||
    id.startsWith(".") ||
    id.includes("/") ||
    id.includes("\\") ||
    id.includes("..")
  ) {
    throw new Error(`Invalid task id "${id}".`);
  }

  return id;
}

export function validateTaskName(name: string): string {
  if (name.trim().length === 0) {
    throw new Error("Task name must not be empty.");
  }

  return name;
}

export async function statIfExists(
  fs: FuseFileSystem,
  filePath: string
): Promise<FuseStat | undefined> {
  try {
    return await statFusePath(fs, filePath);
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) {
      return undefined;
    }

    throw error;
  }
}

export async function rejectSymbolicLinkComponents(
  fs: FuseFileSystem,
  filePath: string
): Promise<void> {
  const resolvedPath = path.resolve(filePath);
  const components = resolvedPath.slice(1).split("/").filter(Boolean);
  let currentPath = "/";

  for (const component of components) {
    currentPath = path.join(currentPath, component);

    try {
      if ((await statFusePath(fs, currentPath, { followFinal: false })).type === "symlink") {
        if (currentPath === "/tmp") {
          continue;
        }
        throw new Error(`Path "${filePath}" contains a symbolic link.`);
      }
    } catch (error) {
      if (hasErrorCode(error, "ENOENT")) {
        return;
      }

      throw error;
    }
  }
}

export async function writeAtomically(
  fs: FuseFileSystem,
  filePath: string,
  content: string
): Promise<void> {
  const tempPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  let tempCreated = false;

  await mkdirFusePath(fs, path.dirname(filePath), { recursive: true });

  try {
    await writeFuseFile(fs, tempPath, new TextEncoder().encode(content), { flag: "wx" });
    tempCreated = true;
    await renameFusePath(fs, tempPath, filePath);
    tempCreated = false;
  } catch (error) {
    if (tempCreated || !hasErrorCode(error, "EEXIST")) {
      try {
        await removeFusePath(fs, tempPath);
      } catch (unlinkError) {
        if (!hasErrorCode(unlinkError, "ENOENT")) {
          throw unlinkError;
        }
      }
    }

    throw error;
  }
}

export async function withFileLock<T>(
  fs: FuseFileSystem,
  lockPath: string,
  operation: () => Promise<T>
): Promise<T> {
  await rejectSymbolicLinkComponents(fs, lockPath);
  await mkdirFusePath(fs, path.dirname(lockPath), { recursive: true });
  const ownerPath = path.join(lockPath, crypto.randomUUID());
  const deadline = Date.now() + LOCK_WAIT_MS;

  for (;;) {
    await rejectSymbolicLinkComponents(fs, lockPath);
    try {
      await mkdirFusePath(fs, lockPath);
      break;
    } catch (error) {
      if (!hasErrorCode(error, "EEXIST")) {
        throw error;
      }

      if (Date.now() >= deadline) {
        throw new Error(
          `Timed out waiting for task-list lock: ${lockPath}. ` +
            "An abandoned or legacy lock must only be removed after confirming all task-list operations have stopped."
        );
      }

      await new Promise((done) => setTimeout(done, LOCK_RETRY_MS));
    }
  }

  await rejectSymbolicLinkComponents(fs, ownerPath);
  await mkdirFusePath(fs, ownerPath);

  let outcome: { result: T } | { error: unknown };
  try {
    outcome = { result: await operation() };
  } catch (error) {
    outcome = { error };
  }

  try {
    await rejectSymbolicLinkComponents(fs, ownerPath);
    await rmdirFusePath(fs, ownerPath);
    await rmdirFusePath(fs, lockPath);
  } catch (error) {
    if ("error" in outcome) {
      throw new AggregateError(
        [outcome.error, error],
        "Task-list operation and lock release failed"
      );
    }
    throw error;
  }

  if ("error" in outcome) throw outcome.error;
  return outcome.result;
}
