import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { openRealFuseFileSystem } from "@poe-platform/safe-fs/fs/real";
import os from "node:os";
import path from "node:path";
import { native } from "./native.js";
function safeId(value) {
  if (!native.agentSessionValid(value)) throw Error(native.agentSessionError(String(value)));
}
export function createAgentSessionStore(options = {}) {
  const paths = options.fs ? path.posix : path;
  const directory = paths.join(options.homeDir ?? (options.fs ? "/" : os.homedir()), ".poe-code", "sessions");
  const withFileSystem = async operation => {
    const fs = options.fs ?? await openRealFuseFileSystem("/");
    let failed = false;
    try { return await operation(fs); }
    catch (error) { failed = true; throw error; }
    finally { if (!options.fs) await fs.destroy().catch(error => { if (!failed) throw error; }); }
  };
  return {
    async load(id) {
      safeId(id);
      return withFileSystem(async fs => {
      const file = paths.join(directory, `${id}.json`);
      let source;
      try {
        source = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFuseFile(fs, file));
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
        throw error;
      }
      const outcome = native.agentSessionDecode(source);
      if (outcome.status === "ok") return outcome.value;
      if (outcome.status === "syntax") {
        let message = outcome.message;
        if (!outcome.bounded)
          try {
            JSON.parse(source);
          } catch (error) {
            message = error instanceof Error ? error.message : String(error);
          }
        throw Error(`Unable to parse poe-agent session at ${file}: ${message}`);
      }
      if (outcome.status === "version")
        throw Error(
          `Unsupported poe-agent session version ${String(outcome.hasVersion ? outcome.version : undefined)} at ${file}.`
        );
      throw Error(`Invalid poe-agent session at ${file}.`);
      });
    },
    async save(session) {
      safeId(session.threadId);
      await withFileSystem(async fs => {
      await mkdirFusePath(fs, directory, { recursive: true });
      const file = paths.join(directory, `${session.threadId}.json`);
      await writeFuseFile(fs, file, new TextEncoder().encode(JSON.stringify(session, null, 2) + "\n"));
      });
    }
  };
}
