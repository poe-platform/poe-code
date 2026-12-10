import assert from "node:assert/strict";
import { createMemoryFuseFileSystem, mkdirFusePath, toByteSource } from "@poe-platform/safe-bash";

import { createNodeCommands } from "@poe-platform/safe-bash/commands/node";

import { run, Budget, makeFsModule, declareHostOperation } from "@poe-platform/safe-js";
export { run, Budget, makeFsModule, declareHostOperation };
export const runtime = { run, createBudget: options => new Budget(options), makeFsModule, declareHostOperation };
export const quote = source => `'${source.replaceAll("'", "'\\''")}'`;

export async function memory() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  return fs;
}

export async function command(source, { fs, signal, env, stdin, stdout, stderr, runtime: supplied, limits } = {}) {
  const output = [];
  const errors = [];
  const context = {
    command: "node", args: ["-e", source], fs: fs ?? await memory(), cwd: "/work",
    env: env ?? {}, stdin: stdin ?? toByteSource(""), signal: signal ?? new AbortController().signal,
    stdout: stdout ?? { async write(bytes) { output.push(bytes.slice()); } },
    stderr: stderr ?? { async write(bytes) { errors.push(bytes.slice()); } },
  };
  const [definition] = createNodeCommands({ runtime: supplied ?? runtime, ...(limits ? { limits } : {}) });
  const result = await definition.execute(context);
  return { ...result, stdout: Buffer.concat(output), stderr: Buffer.concat(errors).toString(), context };
}

export async function rejected(promise) {
  try { await promise; } catch (error) { return error; }
  assert.fail("Expected rejection");
}
