import { readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { FsError } from "../../../src/contracts/index.js";
import type { ErrnoCode } from "../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../../../src/fs/overlay/index.js";

export const encode = (value: string): Uint8Array => new TextEncoder().encode(value);
export const decode = (value: Uint8Array): string => new TextDecoder().decode(value);
export const errno = (code: ErrnoCode) => (error: unknown): boolean => error instanceof FsError && error.code === code;

export function wrapped(backend: FuseFileSystem, overrides: Partial<FuseFileSystem>): FuseFileSystem {
  return new Proxy(backend, {
    get(target, property) {
      if (Object.hasOwn(overrides, property)) return Reflect.get(overrides, property);
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export function immutable(backend: FuseFileSystem): { lower: FuseFileSystem; mutations: string[] } {
  const mutations: string[] = [];
  const forbidden = new Set(["writeFile", "appendFile", "mkdir", "rm", "rmdir", "rename", "copyFile", "symlink", "link", "chmod", "utimes", "truncate", "writeStream"]);
  const lower = new Proxy(backend, {
    get(target, property) {
      if (property === "capabilities") return { ...target.capabilities, readOnly: true };
      if (typeof property === "string" && forbidden.has(property)) {
        return async () => { mutations.push(property); throw new Error(`lower mutation: ${property}`); };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { lower, mutations };
}

export async function snapshot(backend: FuseFileSystem, path = "/"): Promise<unknown> {
  const { atimeMs: ignoredReadSideEffect, ...stat } = await statFusePath(backend, path, { followFinal: false });
  if (stat.type === "file") return { stat, bytes: [...await readFuseFile(backend, path)] };
  if (stat.type === "symlink") return { stat, target: await readlinkFusePath(backend, path) };
  const children: Record<string, unknown> = {};
  for (const entry of await readFuseDirectory(backend, path)) children[entry.name] = await snapshot(backend, path === "/" ? `/${entry.name}` : `${path}/${entry.name}`);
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
