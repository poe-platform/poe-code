import { scopeFuseFileSystem, readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath } from "../../../../src/runtime-core.js";
import { type FuseFileSystem } from "../../../../src/runtime-core.js";
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { FsError } from "../../../../src/contracts/index.js";
import type { ErrnoCode } from "../../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../../../../src/fs/readonly/index.js";
import { createOverlayFuseFileSystem } from "../../../../src/fs/overlay/index.js";

export const encode = (value: string): Uint8Array => new TextEncoder().encode(value);
export const decode = (value: Uint8Array): string => new TextDecoder().decode(value);
export const errno = (code: ErrnoCode) => (error: unknown): boolean => error instanceof FsError && error.code === code;

export function wrapped(backend: FuseFileSystem, overrides: Partial<FuseFileSystem>): FuseFileSystem {
  const view = scopeFuseFileSystem(backend, () => {}, new AbortController().signal);
  return Object.assign(view, overrides);
}

export function immutable(backend: FuseFileSystem): { lower: FuseFileSystem; mutations: string[] } {
  const mutations: string[] = [];
  const lower = createReadOnlyFuseFileSystem(backend);
  for (const method of ["create", "createAnonymous", "write", "append", "mkdir", "unlink", "rmdir", "removeTree", "removeRecursive",
    "rename", "symlink", "link", "setattr", "publish", "publishBatch", "publishSymlink", "trashPut", "trashRestore", "prepareTreeCleanup"] as const) {
    lower[method] = async () => { mutations.push(method); throw new FsError("EROFS"); };
  }
  return { lower, mutations };
}

export async function snapshot(backend: FuseFileSystem, path = "/"): Promise<unknown> {
  const { atimeNs: ignoredReadSideEffect, ...stat } = await statFusePath(backend, path, { followFinal: false });
  if (stat.type === "file") return { stat, bytes: [...await readFuseFile(backend, path)] };
  if (stat.type === "symlink") return { stat, target: await readlinkFusePath(backend, path) };
  const children: Record<string, unknown> = {};
  for (const entry of await readFuseDirectory(backend, path)) {
    const name = decode(entry.name);
    children[name] = await snapshot(backend, path === "/" ? "/" + name : path + "/" + name);
  }
  return { stat, children };
}

export async function fixture(context: TestContext, setup?: (lower: ReturnType<typeof createMemoryFuseFileSystem>, upper: ReturnType<typeof createMemoryFuseFileSystem>) => Promise<void>, maxBufferBytes?: number) {
  const backing = createMemoryFuseFileSystem();
  const upper = createMemoryFuseFileSystem();
  await setup?.(backing, upper);
  const before = await snapshot(backing);
  const { lower, mutations } = immutable(backing);
  const overlay = createOverlayFuseFileSystem({ upper, lower, ...(maxBufferBytes === undefined ? {} : { maxBufferBytes }) });
  context.after(async () => {
    assert.deepEqual(mutations, []);
    assert.deepEqual(await snapshot(backing), before);
  });
  return { overlay, upper, lower, backing };
}

export function deferred<Value>() {
  let resolve!: (value: Value | PromiseLike<Value>) => void;
  const promise = new Promise<Value>((complete) => { resolve = complete; });
  return { promise, resolve };
}
