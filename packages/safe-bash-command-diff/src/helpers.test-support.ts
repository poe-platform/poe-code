import { mkdirFusePath, setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { mock } from "node:test";
import { Pattern } from "safe-bash-regex-engine/text/regex";
import { dirname } from "node:path";
import { toByteSource, type ByteSink, type ByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createDiffCommand, type DiffPatchOptions } from "./index.js";

export type Files = Readonly<Record<string, string | Uint8Array>>;

/** Keep the retained buffered implementation as an independent test oracle. */
export function createBufferedDiffCommand(options?: DiffPatchOptions): ReturnType<typeof createDiffCommand> {
  const command = createDiffCommand(options);
  return { ...command, async execute(context) {
    const bypass = mock.method(Pattern.prototype, "supportsStoredTest", async () => false);
    try { return await command.execute(context); }
    finally { bypass.mock.restore(); }
  } };
}

export async function filesystem(files: Files = {}): Promise<FuseFileSystem> {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  for (const [path, text] of Object.entries(files)) {
    assert(path && !path.startsWith("/") && !path.split("/").includes(".."));
    await mkdirFusePath(fs, `/work/${dirname(path)}`, { recursive: true });
    await writeFuseFile(fs, `/work/${path}`, typeof text === "string" ? Buffer.from(text) : text);
    await setattrFusePath(fs, `/work/${path}`, { mtimeNs: 0n });
  }
  return fs;
}

interface RunOptions {
  readonly env?: Readonly<Record<string, string>>;
  readonly buffered?: boolean;
  readonly fs?: FuseFileSystem;
  readonly files?: Files;
  readonly input?: string | Uint8Array | ByteSource;
  readonly options?: DiffPatchOptions;
  readonly signal?: AbortSignal;
  readonly stdout?: ByteSink;
}

export async function run(tool: "diff", args: readonly string[], options: RunOptions = {}) {
  const fs = options.fs ?? (await filesystem(options.files));
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const command = (options.buffered ? createBufferedDiffCommand : createDiffCommand)(options.options);
  const input = options.input ?? "";
  const result = await command.execute({
    command: tool, args, fs, cwd: "/work", env: options.env ?? {},
    signal: options.signal ?? new AbortController().signal,
    stdin: typeof input === "string" || input instanceof Uint8Array ? toByteSource(input) : input,
    stdout: options.stdout ?? { async write(chunk) { stdout.push(chunk.slice()); } },
    stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8"), fs };
}
