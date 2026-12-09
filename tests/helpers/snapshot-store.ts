import { join } from "node:path";
import { isNotFound } from "@poe-code/config-mutations";
import type * as nodeFs from "node:fs/promises";
import type { LlmClient } from "../../src/services/llm-client.js";
import type { SnapshotEntry, SnapshotRequest } from "./snapshot-client.js";

export interface SnapshotSummary {
  key: string;
  model: string;
  prompt: string;
  recordedAt?: string;
  type?: string;
}

export async function listSnapshots(
  fs: typeof nodeFs,
  snapshotDir: string,
  options?: { model?: string }
): Promise<SnapshotSummary[]> {
  const entries = await readSnapshotEntries(fs, snapshotDir);
  const filtered = filterByModel(entries, options?.model);
  return filtered.map((entry) => ({
    key: entry.key,
    model: entry.request.model,
    prompt: extractPrompt(entry.request),
    recordedAt: entry.metadata?.recordedAt,
    type: entry.request.type
  }));
}

export async function deleteSnapshots(
  fs: typeof nodeFs,
  snapshotDir: string,
  options?: { key?: string; model?: string }
): Promise<number> {
  if (options?.key) {
    const deleted = await deleteSnapshotByKey(fs, snapshotDir, options.key);
    return deleted ? 1 : 0;
  }

  const entries = await readSnapshotEntries(fs, snapshotDir);
  const filtered = filterByModel(entries, options?.model);
  let deleted = 0;
  for (const entry of filtered) {
    const path = snapshotPath(snapshotDir, entry.key);
    await assertRegularSnapshotFile(fs, path);
    try {
      await fs.unlink(path);
      deleted += 1;
    } catch (error) {
      if (!isNotFound(error)) {
        throw error;
      }
    }
  }
  return deleted;
}

export async function refreshSnapshots(
  fs: typeof nodeFs,
  snapshotDir: string,
  options: { client: LlmClient; key?: string; model?: string; now?: () => Date }
): Promise<number> {
  const entries = await readSnapshotEntries(fs, snapshotDir);
  const filtered = options.key
    ? entries.filter((entry) => entry.key === options.key)
    : filterByModel(entries, options.model);

  let refreshed = 0;
  for (const entry of filtered) {
    const prompt = extractPrompt(entry.request);
    if (!prompt) {
      continue;
    }
    const type = entry.request.type ?? "text";
    const response =
      type === "text"
        ? await options.client.text({
            model: entry.request.model,
            prompt,
            params: entry.request.params
          })
        : await options.client.media(type, {
            model: entry.request.model,
            prompt,
            params: entry.request.params
          });

    const updated: SnapshotEntry = {
      ...entry,
      response,
      metadata: {
        ...entry.metadata,
        recordedAt: (options.now ?? (() => new Date()))().toISOString(),
        model: entry.request.model,
        type
      }
    };

    const path = snapshotPath(snapshotDir, entry.key);
    await assertRegularSnapshotFile(fs, path);
    await fs.writeFile(path, JSON.stringify(updated, null, 2));
    refreshed += 1;
  }

  return refreshed;
}

async function readSnapshotEntries(
  fs: typeof nodeFs,
  snapshotDir: string
): Promise<SnapshotEntry[]> {
  await assertSnapshotDirectorySafe(fs, snapshotDir);
  const files = await readSnapshotFiles(fs, snapshotDir);
  const entries: SnapshotEntry[] = [];
  for (const file of files) {
    const path = join(snapshotDir, file);
    try {
      await assertRegularSnapshotFile(fs, path);
      const raw = await fs.readFile(path, "utf8");
      const parsed = JSON.parse(raw) as SnapshotEntry;
      if (parsed && typeof parsed.key === "string" && parsed.request) {
        if (file !== snapshotFileName(parsed.key)) {
          throw new Error(`Invalid snapshot key: ${parsed.key}`);
        }
        entries.push(parsed);
      }
    } catch (error) {
      if (!isNotFound(error)) {
        throw error;
      }
    }
  }
  return entries;
}

async function readSnapshotFiles(
  fs: typeof nodeFs,
  snapshotDir: string
): Promise<string[]> {
  try {
    const files = await fs.readdir(snapshotDir);
    return files.filter((name) => name.endsWith(".json"));
  } catch (error) {
    if (isNotFound(error)) {
      return [];
    }
    throw error;
  }
}

function extractPrompt(request: SnapshotRequest): string {
  for (const message of request.messages) {
    if (message.role === "user") {
      return message.content;
    }
  }
  return "";
}

function filterByModel(
  entries: SnapshotEntry[],
  model?: string
): SnapshotEntry[] {
  if (!model) {
    return entries;
  }
  return entries.filter((entry) => entry.request.model === model);
}

async function deleteSnapshotByKey(
  fs: typeof nodeFs,
  snapshotDir: string,
  key: string
): Promise<boolean> {
  await assertSnapshotDirectorySafe(fs, snapshotDir);
  const path = snapshotPath(snapshotDir, key);
  try {
    await assertRegularSnapshotFile(fs, path);
    await fs.unlink(path);
    return true;
  } catch (error) {
    if (isNotFound(error)) {
      return false;
    }
    throw error;
  }
}

export async function findStaleSnapshots(
  fs: typeof nodeFs,
  snapshotDir: string,
  accessedKeys: Set<string>
): Promise<string[]> {
  const entries = await readSnapshotEntries(fs, snapshotDir);
  const stale: string[] = [];
  for (const entry of entries) {
    if (!accessedKeys.has(entry.key)) {
      stale.push(entry.key);
    }
  }
  return stale;
}

export async function pruneSnapshots(
  fs: typeof nodeFs,
  snapshotDir: string,
  accessedKeys: Set<string>
): Promise<string[]> {
  const stale = await findStaleSnapshots(fs, snapshotDir, accessedKeys);
  for (const key of stale) {
    const path = snapshotPath(snapshotDir, key);
    await assertRegularSnapshotFile(fs, path);
    try {
      await fs.unlink(path);
    } catch (error) {
      if (!isNotFound(error)) {
        throw error;
      }
    }
  }
  return stale;
}

function snapshotPath(snapshotDir: string, key: string): string {
  return join(snapshotDir, snapshotFileName(key));
}

function snapshotFileName(key: string): string {
  if (key.length === 0 || key === "." || key === ".." || key.includes("/") || key.includes("\\")) {
    throw new Error(`Invalid snapshot key: ${key}`);
  }
  return `${key}.json`;
}

async function assertSnapshotDirectorySafe(fs: typeof nodeFs, snapshotDir: string): Promise<void> {
  try {
    const stats = await fs.lstat(snapshotDir);
    if (stats.isSymbolicLink()) {
      throw new Error(`Snapshot directory must not be a symbolic link: ${snapshotDir}`);
    }
  } catch (error) {
    if (!isNotFound(error)) {
      throw error;
    }
  }
}

async function assertRegularSnapshotFile(fs: typeof nodeFs, path: string): Promise<void> {
  try {
    const stats = await fs.lstat(path);
    if (stats.isSymbolicLink()) {
      throw new Error(`Snapshot file must not be a symbolic link: ${path}`);
    }
  } catch (error) {
    if (!isNotFound(error)) {
      throw error;
    }
  }
}
