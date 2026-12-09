import { readFuseDirectory, renameFusePath, removeFusePath, statFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { isNotFound } from "@poe-code/config-mutations";
import { hasOwnErrorCode } from "./error-codes.js";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";

type TimestampProvider = () => string;

const DEFAULT_TIMESTAMP: TimestampProvider = () =>
  new Date().toISOString().replace(/[:.]/g, "-");

export async function createBackup(
  fs: FuseFileSystem,
  targetPath: string,
  timestamp: TimestampProvider = DEFAULT_TIMESTAMP
): Promise<string | null> {
  if (!(await exists(fs, targetPath))) {
    return null;
  }

  const backupPath = `${targetPath}.backup.${timestamp()}`;
  await copyExclusive(fs, targetPath, backupPath);
  return backupPath;
}

export async function restoreLatestBackup(
  fs: FuseFileSystem,
  targetPath: string
): Promise<boolean> {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);

  let entries: string[];
  try {
    entries = await readFuseDirectory(fs, dir).then(entries => entries.map(entry => new TextDecoder().decode(entry.name)));
  } catch (error) {
    if (isNotFound(error)) {
      return false;
    }
    throw error;
  }

  const backups = entries
    .filter((name) => isGeneratedBackupName(name, base))
    .sort()
    .reverse();

  if (backups.length === 0) {
    return false;
  }

  const latest = path.join(dir, backups[0]);
  const temporaryPath = `${targetPath}.restore-${randomUUID()}`;
  let temporaryCreated = false;
  try {
    await copyExclusive(fs, latest, temporaryPath);
    temporaryCreated = true;
    await renameFusePath(fs, temporaryPath, targetPath);
    temporaryCreated = false;
  } catch (error) {
    if (temporaryCreated) {
      await removeFusePath(fs, temporaryPath).catch(() => undefined);
    }
    throw error;
  }
  return true;
}

function isGeneratedBackupName(name: string, base: string): boolean {
  const prefix = `${base}.backup.`;
  if (!name.startsWith(prefix)) {
    return false;
  }

  const timestamp = name.slice(prefix.length);
  return timestamp.length > 0 && timestamp[0] >= "0" && timestamp[0] <= "9";
}

async function exists(fs: FuseFileSystem, targetPath: string): Promise<boolean> {
  try {
    await statFusePath(fs, targetPath);
    return true;
  } catch (error) {
    if (isNotFound(error)) {
      return false;
    }
    throw error;
  }
}

async function copyExclusive(
  fs: FuseFileSystem,
  from: string,
  to: string
): Promise<void> {
  const content = await readFuseFile(fs, from);
  try {
    await writeFuseFile(fs, to, content, { flag: "wx" });
  } catch (error) {
    if (!isAlreadyExists(error)) {
      await removeFusePath(fs, to).catch(() => undefined);
    }
    throw error;
  }
}

function isAlreadyExists(error: unknown): error is NodeJS.ErrnoException {
  return hasOwnErrorCode(error, "EEXIST");
}
