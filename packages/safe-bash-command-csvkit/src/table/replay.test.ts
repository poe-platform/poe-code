import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, test } from "vitest";
import { createMemoryFuseFileSystem, type FuseFileSystem, type FuseCreatedEntry } from "@poe-code/safe-fs";
import { createReplayFile } from "./storage.js";

test("replay storage uses anonymous caller files, bounded writes and reads, and cleans up", async () => {
  const memory = createMemoryFuseFileSystem();
  const core = memory;
  let largestWrite = 0, retained: FuseCreatedEntry | undefined;
  const adapter: FuseFileSystem = { ...core,
    async createAnonymous(...args) { return retained = await core.createAnonymous!(...args); },
    async write(ino, fh, position, bytes, options) {
      largestWrite = Math.max(largestWrite, bytes.length);
      return core.write!(ino, fh, position, bytes, options);
    }
  };
  const file = await createReplayFile(adapter, "/", new AbortController().signal, () => {});
  const chunk = new Uint8Array(70000).fill(42);
  await file.write(chunk);
  chunk.fill(0);
  await file.seal();
  expect(largestWrite).toBeLessThanOrEqual(16384);
  let length = 0;
  for await (const bytes of file.read()) { expect(bytes.length).toBeLessThanOrEqual(16384); expect(bytes.every(x => x === 42)).toBe(true); length += bytes.length; }
  expect(length).toBe(70000);
  expect(await readFuseDirectory(memory, "/")).toEqual([]);
  await file.close();
  await file.close();
  await expect(core.read(retained!.ino, retained!.fh, 0n, 1)).rejects.toMatchObject({ code: "EBADF" });
});

test("replay cancellation retains cleanup authority", async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const file = await createReplayFile(fs, "/", controller.signal, () => {});
  await file.write(new Uint8Array(70000));
  controller.abort(new Error("cancelled"));
  await expect(file.seal()).rejects.toThrow("cancelled");
  await file.close();
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

test("spill write failure keeps its identity and releases owned storage", async () => {
  const fs = createMemoryFuseFileSystem();
  const failure = new Error("external write failed");
  const core = fs;
  let releases = 0;
  const adapter: FuseFileSystem = { ...core,
    async write() { throw failure; },
    async release(...args) { releases++; await core.release(...args); }
  };
  const file = await createReplayFile(adapter, "/", new AbortController().signal, () => {});
  await expect(file.write(new Uint8Array(70000))).rejects.toBe(failure);
  await file.close();
  expect(releases).toBe(1);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

test("retained replay refuses content mutation and releases only its anonymous inode", async () => {
  const memory = createMemoryFuseFileSystem();
  const core = memory;
  let retained: FuseCreatedEntry | undefined;
  const adapter: FuseFileSystem = { ...core,
    async createAnonymous(...args) { return retained = await core.createAnonymous!(...args); }
  };
  const file = await createReplayFile(adapter, "/", new AbortController().signal, () => {});
  await file.write(new Uint8Array(70000));
  await file.seal();
  await core.write!(retained!.ino, retained!.fh, 0n, new Uint8Array([1, 2, 3]));
  await writeFuseFile(memory, "/rows", new Uint8Array([4, 5, 6]));
  await expect(file.read()[Symbol.asyncIterator]().next()).rejects.toThrow("replay storage changed");
  await file.close();
  expect(await readFuseFile(memory, "/rows")).toEqual(new Uint8Array([4, 5, 6]));
});
