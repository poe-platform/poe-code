import {
  readFuseFile,
  writeFuseFile,
  renameFusePath,
  removeFusePath,
  mkdirFusePath
} from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { assertPathHasNoSymbolicLinks, withStateFileSystem, isNotFoundError } from "./fs.js";
import { hasOwnErrorCode } from "../errors.js";

export type TemplateBackend = "docker";

export interface TemplateEntry {
  hash: string;
  template_id?: string;
  image?: string;
  runtime_type: string;
  dockerfile_path: string;
  built_at: string;
}

type TemplateState = Record<TemplateBackend, Record<string, TemplateEntry>>;

export interface TemplateRegistry {
  get(backend: TemplateBackend, hash: string): Promise<TemplateEntry | null>;
  put(backend: TemplateBackend, entry: TemplateEntry): Promise<void>;
  remove(backend: TemplateBackend, hash: string): Promise<void>;
  list(backend?: TemplateBackend): Promise<TemplateEntry[]>;
}

export function createTemplateRegistry(
  homeDir: string,
  injectedFs?: FuseFileSystem
): TemplateRegistry {
  const filePath = path.join(homeDir, ".poe-code", "state", "templates.json");
  let pendingUpdate: Promise<void> = Promise.resolve();

  async function readState(fs: FuseFileSystem): Promise<TemplateState> {
    await assertSafeStateFile(fs);
    try {
      const raw = await readFuseFile(fs, filePath).then((bytes) =>
        new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
      );
      return normalizeTemplateState(JSON.parse(raw));
    } catch (error) {
      if (isNotFoundError(error)) {
        return createEmptyState();
      }

      throw error;
    }
  }

  async function writeState(fs: FuseFileSystem, state: TemplateState): Promise<void> {
    await assertSafeStateFile(fs);
    const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
    let tempCreated = false;

    try {
      await assertSafeStatePath(fs, tempPath);
      await writeFuseFile(
        fs,
        tempPath,
        new TextEncoder().encode(`${JSON.stringify(state, null, 2)}\n`),
        { flag: "wx" }
      );
      tempCreated = true;
      await assertSafeStateFile(fs);
      await renameFusePath(fs, tempPath, filePath);
    } catch (error) {
      if (tempCreated || !isAlreadyExistsError(error)) {
        await removeFusePath(fs, tempPath).catch(() => undefined);
      }
      throw error;
    }
  }

  async function updateState(
    fs: FuseFileSystem,
    mutator: (state: TemplateState) => void
  ): Promise<void> {
    const update = pendingUpdate.then(async () => {
      await assertSafeStateFile(fs);
      await mkdirFusePath(fs, path.dirname(filePath), { recursive: true });
      await assertSafeStateFile(fs);
      const state = await readState(fs);
      mutator(state);
      await writeState(fs, state);
    });
    pendingUpdate = update.catch(() => undefined);
    await update;
  }

  async function assertSafeStateFile(fs: FuseFileSystem): Promise<void> {
    await assertSafeStatePath(fs, filePath);
  }

  async function assertSafeStatePath(fs: FuseFileSystem, statePath: string): Promise<void> {
    await assertPathHasNoSymbolicLinks(
      fs,
      statePath,
      "Refusing template state access through symbolic link"
    );
  }

  async function get(backend: TemplateBackend, hash: string): Promise<TemplateEntry | null> {
    return withStateFileSystem(injectedFs, async (fs) => {
      const state = await readState(fs);
      return state[backend][hash] ?? null;
    });
  }

  async function put(backend: TemplateBackend, entry: TemplateEntry): Promise<void> {
    return withStateFileSystem(injectedFs, async (fs) => {
      await updateState(fs, (state) => {
        state[backend][entry.hash] = entry;
      });
    });
  }

  async function remove(backend: TemplateBackend, hash: string): Promise<void> {
    return withStateFileSystem(injectedFs, async (fs) => {
      await updateState(fs, (state) => {
        delete state[backend][hash];
      });
    });
  }

  async function list(backend?: TemplateBackend): Promise<TemplateEntry[]> {
    return withStateFileSystem(injectedFs, async (fs) => {
      const state = await readState(fs);
      const entries = Object.values(state[backend ?? "docker"]);

      return entries.sort((left, right) => left.hash.localeCompare(right.hash));
    });
  }

  return {
    get,
    put,
    remove,
    list
  };
}

function createEmptyState(): TemplateState {
  return {
    docker: Object.create(null) as Record<string, TemplateEntry>
  };
}

function normalizeTemplateState(value: unknown): TemplateState {
  if (!isRecord(value)) {
    return createEmptyState();
  }

  return {
    docker: normalizeTemplateEntries(value.docker)
  };
}

function normalizeTemplateEntries(value: unknown): Record<string, TemplateEntry> {
  if (!isRecord(value)) {
    return Object.create(null) as Record<string, TemplateEntry>;
  }

  const entries = Object.create(null) as Record<string, TemplateEntry>;
  for (const [hash, entry] of Object.entries(value)) {
    if (isTemplateEntry(entry) && entry.hash === hash) {
      entries[hash] = entry;
    }
  }
  return entries;
}

function isTemplateEntry(value: unknown): value is TemplateEntry {
  return (
    isRecord(value) &&
    typeof value.hash === "string" &&
    typeof value.runtime_type === "string" &&
    typeof value.dockerfile_path === "string" &&
    typeof value.built_at === "string" &&
    (value.template_id === undefined || typeof value.template_id === "string") &&
    (value.image === undefined || typeof value.image === "string")
  );
}

function isAlreadyExistsError(error: unknown): boolean {
  return hasOwnErrorCode(error, "EEXIST");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
