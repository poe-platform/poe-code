import {mkdirFusePath, type FuseFileSystem} from "@poe-platform/safe-fs/core";
import { withFileSystem } from "../filesystem.js";
import { writeSnapshotOnce } from "../snapshot/backend.js";
import { basename, dirname, join } from "../modules/paths.js";

import type { RunResult } from "../run.js";
import { dump } from "../snapshot/dump.js";

type SignalName = "SIGUSR1";

type SignalProcess = Pick<NodeJS.EventEmitter, "off" | "on">;

type CliStream = {
  write(chunk: string): void;
};

export function attachSignalDumpHandler(
  result: PromiseLike<RunResult>,
  options: {
    adapter?: FuseFileSystem;
    dumpPath?: string;
    dumpResult?: (result: PromiseLike<RunResult>) => Promise<string>;
    onError?: (error: unknown, signal: SignalName) => Promise<void> | void;
    onSnapshot?: (snapshot: string, signal: SignalName) => Promise<void> | void;
    process?: SignalProcess;
    stderr?: CliStream;
  } = {}
): () => void {
  const signalProcess = options.process ?? (typeof process === "undefined" ? undefined : process);
  if (signalProcess === undefined) throw new TypeError("A signal source is required on this host.");
  const stderr = options.stderr ?? (typeof process === "undefined" ? undefined : process.stderr);

  const onSigusr1 = () => {
    void writeDump("SIGUSR1");
  };
  const cleanup = () => {
    signalProcess.off("SIGUSR1", onSigusr1);
  };

  signalProcess.on("SIGUSR1", onSigusr1);
  Promise.resolve(result).then(cleanup, cleanup);

  return cleanup;

  async function writeDump(signal: SignalName): Promise<void> {
    try {
      const snapshot =
        options.dumpResult === undefined
          ? await dump(result, { mode: "replay" })
          : await options.dumpResult(result);
      if (options.dumpPath !== undefined) {
        const dumpPath = options.dumpPath;
        await withFileSystem(options.adapter, async fs => {
          const parentPath = dirname(dumpPath);
          const tempPath = join(parentPath, `.${basename(dumpPath)}.${globalThis.crypto.randomUUID()}.tmp`);
          await mkdirFusePath(fs, parentPath, { recursive: true });
          await writeSnapshotOnce(fs, tempPath, dumpPath, snapshot);
        });
      }
      await options.onSnapshot?.(snapshot, signal);
    } catch (error) {
      await options.onError?.(error, signal);
      const message = `Failed to write ${signal} dump to ${options.dumpPath ?? "<memory>"}: ${readErrorMessage(error)}`;
      if (stderr !== undefined) stderr.write(`${message}\n`);
      else console.error(message);
    }
  }
}

function readErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}
