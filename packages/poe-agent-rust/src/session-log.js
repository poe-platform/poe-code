import { openRealFuseFileSystem } from "@poe-platform/safe-fs/fs/real";
import hostProcess from "node:process";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import path from "node:path";
import { native } from "./native.js";
function safeId(id) {
  if (!native.agentSessionValid(id)) throw Error(native.agentSessionError(String(id)));
}
export function createMemorySessionStore(sessionId) {
  safeId(sessionId);
  const state = new native.NativeAgentMemoryStore();
  return {
    sessionId,
    async append(entry) {
      const source = JSON.stringify(entry);
      if (source === undefined) JSON.parse(source);
      state.append(source);
    },
    async list() {
      return state.list();
    },
    async dispose() {
      state.clear();
    }
  };
}
export async function createJsonlSessionStore(sessionId, directory, options = {}) {
    safeId(sessionId);
    const fs = options.fs ?? await openRealFuseFileSystem("/");
    const paths = options.fs ? path.posix : path;
    directory = paths.resolve(options.fs ? "/" : hostProcess.cwd(), directory);
    const filePath = paths.join(directory, `${sessionId}.jsonl`);
    let writeQueue = Promise.resolve();
    const reads = new Set();
    let disposal;
    try {
        await mkdirFusePath(fs, directory, { recursive: true });
    }
    catch (error) {
        if (!options.fs)
            await fs.destroy().catch(() => undefined);
        throw error;
    }
    return {
        sessionId,
        async append(entry) {
            if (disposal)
                throw new Error("Session store is disposed.");
            writeQueue = writeQueue.then(() => writeFuseFile(fs, filePath, new TextEncoder().encode(`${JSON.stringify(entry)}\n`), { flag: "a" }));
            await writeQueue;
        },
        async list() {
            if (disposal)
                throw new Error("Session store is disposed.");
            const pending = (async () => {
                await writeQueue;
                let serialized;
                try {
                    serialized = new TextDecoder().decode(await readFuseFile(fs, filePath));
                }
                catch (error) {
                    if (isMissingFileError(error)) {
                        return [];
                    }
                    throw error;
                }
                const result = native.agentSessionLogDecode(serialized);
                if (result.status === "ok") return result.entries;
                if (result.status === "syntax") throw Error(`Unable to parse poe-agent session entry at ${filePath}:${result.line}.`);
                if (result.status === "limit") throw Error(`Rust session parser limit exceeded at ${filePath}:${result.line}.`);
                throw Error(`Invalid poe-agent session entry in ${filePath}.`);
            })();
            reads.add(pending);
            try {
                return await pending;
            }
            finally {
                reads.delete(pending);
            }
        },
        dispose() {
            return disposal ??= (async () => {
                let failed = false;
                try {
                    await Promise.allSettled(reads);
                    await writeQueue;
                }
                catch (error) {
                    failed = true;
                    throw error;
                }
                finally {
                    if (!options.fs)
                        await fs.destroy().catch(error => { if (!failed)
                            throw error; });
                }
            })();
        }
    };
}

function isMissingFileError(error) {
    return error instanceof Error && "code" in error && error.code === "ENOENT";
}
