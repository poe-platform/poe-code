import { openRealFuseFileSystem, hostProcess } from "#agent-platform";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { nativePath as path } from "#agent-platform";
import { isSessionEntry, type SessionEntry } from "./entry-types.js";
import { assertSafeSessionId } from "./session-id.js";

export interface SessionStore {
  readonly sessionId: string;
  append(entry: SessionEntry): Promise<void>;
  list(): Promise<SessionEntry[]>;
  dispose(): Promise<void>;
}

export function createMemorySessionStore(sessionId: string): SessionStore {
  assertSafeSessionId(sessionId);
  const entries: SessionEntry[] = [];

  return {
    sessionId,

    async append(entry: SessionEntry): Promise<void> {
      entries.push(cloneEntry(entry));
    },

    async list(): Promise<SessionEntry[]> {
      return entries.map(cloneEntry);
    },

    async dispose(): Promise<void> {
      entries.length = 0;
    }
  };
}

export async function createJsonlSessionStore(
  sessionId: string,
  directory: string,
  options: { fs?: FuseFileSystem } = {}
): Promise<SessionStore> {
  assertSafeSessionId(sessionId);
  const fs = options.fs ?? await openRealFuseFileSystem("/");
  const paths = options.fs ? path.posix : path;
  directory = paths.resolve(options.fs ? "/" : hostProcess.cwd(), directory);
  const filePath = paths.join(directory, `${sessionId}.jsonl`);
  let writeQueue = Promise.resolve();
  const reads = new Set<Promise<SessionEntry[]>>();

  let disposal: Promise<void> | undefined;
  try { await mkdirFusePath(fs, directory, { recursive: true }); }
  catch (error) { if (!options.fs) await fs.destroy().catch(() => undefined); throw error; }

  return {
    sessionId,

    async append(entry: SessionEntry): Promise<void> {
      if (disposal) throw new Error("Session store is disposed.");
      writeQueue = writeQueue.then(() =>
        writeFuseFile(fs, filePath, new TextEncoder().encode(`${JSON.stringify(entry)}\n`), { flag: "a" })
      );
      await writeQueue;
    },

    async list(): Promise<SessionEntry[]> {
      if (disposal) throw new Error("Session store is disposed.");
      const pending = (async () => {
      await writeQueue;
      let serialized: string;
      try {
        serialized = new TextDecoder().decode(await readFuseFile(fs, filePath));
      } catch (error) {
        if (isMissingFileError(error)) {
          return [];
        }
        throw error;
      }

      const entries: SessionEntry[] = [];
      const lines = serialized.split("\n");
      for (const [index, line] of lines.entries()) {
        const trimmed = line.trim();
        if (trimmed.length === 0) {
          continue;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          const isTrailingPartialLine = index === lines.length - 1 && !serialized.endsWith("\n");
          if (isTrailingPartialLine) {
            break;
          }

          throw new Error(
            `Unable to parse poe-agent session entry at ${filePath}:${index + 1}.`
          );
        }

        if (!isSessionEntry(parsed)) {
          throw new Error(`Invalid poe-agent session entry in ${filePath}.`);
        }
        entries.push(parsed);
      }

      return entries;
      })();
      reads.add(pending);
      try { return await pending; }
      finally { reads.delete(pending); }
    },

    dispose(): Promise<void> {
      return disposal ??= (async () => {
        let failed = false;
        try {
          await Promise.allSettled(reads);
          await writeQueue;
        }
        catch (error) { failed = true; throw error; }
        finally { if (!options.fs) await fs.destroy().catch(error => { if (!failed) throw error; }); }
      })();
    }
  };
}

function cloneEntry(entry: SessionEntry): SessionEntry {
  return JSON.parse(JSON.stringify(entry)) as SessionEntry;
}

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
