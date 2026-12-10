import { createMemoryFuseFileSystem, writeFuseFile, statFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it, vi } from "vitest";

import { openFuseFile } from "@poe-code/safe-fs/runtime-core";
import sharp from "./index.js";
import { withImageSource } from "./image-source.js";

it("publishes image output through native publication and preserves destination mode", async () => {
  const memory = createMemoryFuseFileSystem();
  onTestFinished(() => memory.destroy());
  const input = sharp(Uint8Array.of(255, 0, 0), { raw: { width: 1, height: 1, channels: 3 } }).png().toBufferSync();
  await writeFuseFile(memory, "/in", input);
  await writeFuseFile(memory, "/out", Uint8Array.of(1), { mode: 0o640 });
  const native = memory;
  const publish = vi.spyOn(native, "publish");
  await sharp("/in", { filesystem: native }).resize(2, 2).png().toFile("/out");
  expect(publish).toHaveBeenCalledOnce();
  expect((await statFusePath(memory, "/out")).mode! & 0o777).toBe(0o640);
  expect(sharp(await readFuseFile(memory, "/out")).metadataSync()).toMatchObject({ width: 2, height: 2 });
});

it("rejects same-size source mutations and releases the native handle", async () => {
  const memory = createMemoryFuseFileSystem();
  onTestFinished(() => memory.destroy());
  await writeFuseFile(memory, "/input", Uint8Array.of(1, 2));
  const native = memory;
  const mutation = await openFuseFile(native, "/input", { flag: "r", access: "write", writeOperation: "write" });
  onTestFinished(() => mutation.release());
  const release = vi.spyOn(native, "release");
  await expect(withImageSource("/input", native, new AbortController().signal, async source => {
    const bytes = await source.read(0, 2);
    await native.write!(mutation.ino, mutation.fh, 0n, Uint8Array.of(3, 4));
    return bytes;
  })).rejects.toMatchObject({ code: "EAGAIN" });
  expect(release).toHaveBeenCalledOnce();
});

it("rejects sources without a native revision before decoding", async () => {
  const memory = createMemoryFuseFileSystem();
  onTestFinished(() => memory.destroy());
  await writeFuseFile(memory, "/input", Uint8Array.of(1));
  const native = memory;
  const fs = new Proxy(native, { get(target, key) {
    if (key === "getattr") return async (...args: Parameters<typeof native.getattr>) => {
      const { revision: ignoredRevision, ...attr } = await native.getattr(...args);
      return attr;
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const decode = vi.fn(async () => 1);
  await expect(withImageSource("/input", fs, new AbortController().signal, decode)).rejects.toMatchObject({ code: "ENOTSUP" });
  expect(decode).not.toHaveBeenCalled();
});

it("reads and releases an already acquired native image handle without reopening", async () => {
  const memory = createMemoryFuseFileSystem();
  onTestFinished(() => memory.destroy());
  await writeFuseFile(memory, "/input", Uint8Array.of(1, 2));
  const native = memory, handle = await openFuseFile(native, "/input", { flag: "r" });
  const open = vi.spyOn(native, "open"), release = vi.spyOn(native, "release");
  await expect(withImageSource(handle, native, new AbortController().signal, source => source.read(0, 2))).resolves.toEqual(Uint8Array.of(1, 2));
  expect(open).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
});

it("releases an acquired image handle when cancellation precedes decoding", async () => {
  const memory = createMemoryFuseFileSystem();
  onTestFinished(() => memory.destroy());
  await writeFuseFile(memory, "/input", Uint8Array.of(1));
  const native = memory, handle = await openFuseFile(native, "/input", { flag: "r" });
  const release = vi.spyOn(native, "release"), controller = new AbortController(), reason = new Error("cancelled");
  controller.abort(reason);
  await expect(withImageSource(handle, native, controller.signal, async () => 1)).rejects.toBe(reason);
  expect(release).toHaveBeenCalledOnce();
});
