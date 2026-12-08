import assert from "node:assert/strict";
import { test } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import type { RemoveOptions } from "../src/contracts/filesystem.js";
import type { ConditionalMutationBinding } from "../src/fs/memory/index.js";
import { createMemoryFileSystem } from "../src/fs/memory/index.js";
import { createMountFileSystem } from "../src/fs/mount/index.js";

for (const race of ["none", "local ancestor", "outer ancestor", "entry"] as const) {
  test(`mounted conditional rm preserves identities: ${race}`, async () => {
    const root = createMemoryFileSystem();
    await root.mkdir("/outer");
    const writable = createMemoryFileSystem();
    await writable.mkdir("/parent");
    await writable.writeFile("/parent/file", new Uint8Array([1]));
    let calls = 0;
    const backend = new Proxy(writable, { get(target, key) {
      if (key === "rm") return async (...args: Parameters<typeof writable.rm>) => {
        calls++;
        if (race === "local ancestor") {
          await writable.rename("/parent", "/old");
          await writable.mkdir("/parent");
          await writable.writeFile("/parent/file", new Uint8Array([2]));
        }
        if (race === "outer ancestor") {
          await root.rename("/outer", "/old-outer");
          await root.mkdir("/outer");
        }
        if (race === "entry") {
          await writable.rm("/parent/file");
          await writable.writeFile("/parent/file", new Uint8Array([2]));
        }
        return writable.rm(...args);
      };
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const mounted = createMountFileSystem({ root, mounts: { "/outer/org": backend } });
    const path = "/outer/org/parent/file";
    const expected = await mounted.lstat(path);
    const ancestors = await Promise.all(["/", "/outer", "/outer/org", "/outer/org/parent"].map(async path => ({
      path, stat: await mounted.lstat(path),
    })));
    const parent = ancestors.at(-1)!.stat;
    const removed = mounted.rm(path, { expected, parent, ancestors });
    if (race === "none") {
      await removed;
      await assert.rejects(writable.lstat("/parent/file"), { code: "ENOENT" });
    } else {
      await assert.rejects(removed, { code: "EAGAIN" });
      assert.deepEqual(await writable.readFile(race === "local ancestor" ? "/old/file" : "/parent/file"),
        new Uint8Array([race === "entry" ? 2 : 1]));
      if (race === "local ancestor") assert.deepEqual(await writable.readFile("/parent/file"), new Uint8Array([2]));
    }
    assert.equal(calls, 1);
  });
}

for (const mounted of [false, true]) {
  for (const condition of ["commitGuard", "expected", "parent", "ancestors"] as const) {
    for (const stale of [false, true]) {
      test(`Memory rm enforces ${condition} alone, mounted=${mounted}, stale=${stale}`, async () => {
        const backend = createMemoryFileSystem();
        await backend.mkdir("/parent");
        await backend.mkdir("/other");
        await backend.writeFile("/parent/file", new Uint8Array([1]));
        const fs = mounted ? createMountFileSystem({ root: backend }) : backend;
        const expected = await fs.lstat("/parent/file");
        const parent = await fs.lstat(stale ? "/other" : "/parent");
        const ancestors = await Promise.all(["/", "/parent"].map(async path => ({ path, stat: await fs.lstat(path) })));
        let calls = 0;
        const options: RemoveOptions & Partial<ConditionalMutationBinding> = {
          ...(condition === "commitGuard" ? { commitGuard: (): true => { calls++; if (stale) throw new FsError("EAGAIN"); return true; } } : {}),
          ...(condition === "expected" ? { expected } : {}),
          ...(condition === "parent" ? { parent } : {}),
          ...(condition === "ancestors" ? { ancestors } : {}),
        };
        if (stale && condition === "expected") {
          await backend.rm("/parent/file");
          await backend.writeFile("/parent/file", new Uint8Array([1]));
        }
        if (stale && condition === "ancestors") {
          await backend.rename("/parent", "/old");
          await backend.mkdir("/parent");
          await backend.writeFile("/parent/file", new Uint8Array([1]));
        }
        const removed = fs.rm("/parent/file", options);
        if (stale) {
          await assert.rejects(removed, { code: "EAGAIN" });
          assert.deepEqual(await backend.readFile("/parent/file"), new Uint8Array([1]));
        } else {
          await removed;
          await assert.rejects(backend.lstat("/parent/file"), { code: "ENOENT" });
        }
        assert.equal(calls, condition === "commitGuard" ? 1 : 0);
      });
    }
  }
}

for (const recursive of [false, true]) {
  for (const unavailable of ["atomicEntryRemoval", "atomicTreeRemoval"] as const) {
    for (const advertised of [false, true]) {
      test(`mounted conditional rm checks exact capability and method: recursive=${recursive}, unavailable=${unavailable}, advertised=${advertised}`, async () => {
        const memory = createMemoryFileSystem();
        await memory.mkdir("/folder");
        await memory.writeFile("/folder/file", new Uint8Array([1]));
        let calls = 0;
        const backend = new Proxy(memory, { get(target, key) {
          if (key === "capabilitiesFor") return async () => ({ ...target.capabilities, [unavailable]: advertised });
          if (advertised && key === (unavailable === "atomicEntryRemoval" ? "removeEntryConditional" : "removeTreeConditional")) return undefined;
          if (key === "rm") return (...args: Parameters<typeof memory.rm>) => { calls++; return target.rm(...args); };
          const value: unknown = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        } });
        const fs = createMountFileSystem({ root: backend });
        const path = recursive ? "/folder" : "/folder/file";
        const removed = fs.rm(path, { recursive, expected: await fs.lstat(path) });
        if (unavailable === (recursive ? "atomicTreeRemoval" : "atomicEntryRemoval")) {
          await assert.rejects(removed, { code: "ENOTSUP" });
          assert.equal(calls, 0);
          assert.deepEqual(await memory.readFile("/folder/file"), new Uint8Array([1]));
        } else {
          await removed;
          assert.equal(calls, 1);
          await assert.rejects(memory.lstat(path), { code: "ENOENT" });
        }
      });
    }
  }
}
