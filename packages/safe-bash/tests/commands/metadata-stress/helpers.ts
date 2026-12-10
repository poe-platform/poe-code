import { readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { toByteSource } from "../../../src/contracts/index.js";

import { createMetadataCommands, type MetadataCommandsOptions } from "../../../src/commands/metadata/index.js";

export async function run(command: string, args: readonly string[], fs: FuseFileSystem, configuration: MetadataCommandsOptions = {}, extra: { signal?: AbortSignal; env?: Record<string, string>; write?: (chunk: Uint8Array) => Promise<void> } = {}) {
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const definition = createMetadataCommands(configuration).find(entry => entry.name === command);
  assert.ok(definition);
  const result = await definition.execute({ command, args, fs: fs, cwd: "/work", env: extra.env ?? {}, signal: extra.signal ?? new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write(chunk) { await extra.write?.(chunk); stdout.push(chunk.slice()); } }, stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

export async function snapshot(fs: FuseFileSystem, path = "/work"): Promise<unknown[]> {
  const stat = await statFusePath(fs, path, {followFinal:false});
  const entry = { path, type: stat.type, mode: stat.mode! & 0o7777,
    ...(stat.type === "file" ? { bytes: Buffer.from(await readFuseFile(fs, path)).toString("hex") } : {}),
    ...(stat.type === "symlink" ? { target: await readlinkFusePath(fs, path) } : {}),
  };
  const entries: unknown[] = [entry];
  if (stat.type === "directory") for (const child of (await readFuseDirectory(fs, path)).sort((left, right) => Buffer.from(left.name).toString().localeCompare(Buffer.from(right.name).toString()))) entries.push(...await snapshot(fs, `${path}/${Buffer.from(child.name).toString()}`));
  return entries;
}
