import { readFuseFile, linkFusePath, removeFusePath, createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { makeChunk } from "./codecs/png-chunks.js";
import { onTestFinished, expect, it, vi } from "vitest";

import type {FuseFileSystem, FuseRevision} from "@poe-code/safe-fs/contracts";
import {openFuseFile} from "@poe-code/safe-fs/runtime-core";
import {withImageSource} from "./image-source.js";
import sharp from "./index.js";

const original = Uint8Array.of(111, 108, 100);
async function fixture() {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const bytes = await sharp({create: {width: 7, height: 3, channels: 4, background: "red"}}).png().toBuffer();
  await writeFuseFile(fs, "/input.png", bytes);
  await writeFuseFile(fs, "/output.png", original);
  return {fs, bytes};
}
function injected(fs: FuseFileSystem, overrides: Partial<FuseFileSystem> = {}): FuseFileSystem {
  return new Proxy(fs, {get(target, key) {
    if (Object.hasOwn(overrides, key)) return Reflect.get(overrides, key);
    const value: unknown = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
}

it("preserves the destination until native publication consumes the complete image", async () => {
  const {fs} = await fixture();
  let publications = 0;
  const filesystem = injected(fs, { async publish(parent, name, source, options) {
    async function* verified() {
      for await (const bytes of source) {
        expect(await readFuseFile(fs, "/output.png")).toEqual(original);
        yield bytes;
      }
    }
    publications++;
    return fs.publish!(parent, name, verified(), options);
  } });
  const info = await sharp("/input.png", {filesystem}).png().toFile("/output.png");
  expect(publications).toBe(1);
  const output = await readFuseFile(fs, "/output.png");
  expect(info).toMatchObject({format: "png", width: 7, height: 3, size: output.length});
  expect([...await sharp(output).raw().toBuffer()]).toEqual(Array.from({length: 21}, () => [255, 0, 0, 255]).flat());
});

it.each([0, 4])("rejects publisher return after only %i output chunks", async consumed => {
  const {fs} = await fixture();
  const filesystem = injected(fs, {async publish(parent, name, source) {
    const iterator = source[Symbol.asyncIterator]();
    for (let index = 0; index < consumed; index++) expect((await iterator.next()).done).toBe(false);
    return fs.lookup(parent, name);
  }});
  await expect(sharp("/input.png", {filesystem}).png().toFile("/output.png")).rejects.toMatchObject({code: "EIO"});
  expect(await readFuseFile(fs, "/output.png")).toEqual(original);
});

it("preserves a concurrent destination replacement when native publication loses its comparison", async () => {
  const {fs} = await fixture(), raced = Uint8Array.of(114, 97, 99, 101);
  const filesystem = injected(fs, {async publish(parent, name, source, options) {
    await writeFuseFile(fs, "/output.png", raced);
    return fs.publish!(parent, name, source, options);
  }});
  await expect(sharp("/input.png", {filesystem}).png().toFile("/output.png")).rejects.toMatchObject({code: "EAGAIN"});
  expect(await readFuseFile(fs, "/output.png")).toEqual(raced);
});

it("accepts short native reads and releases the source handle", async () => {
  const {fs} = await fixture();
  const close = vi.fn(fs.release);
  const filesystem = injected(fs, { release: close, read: (ino, fh, position, maximum, options) => fs.read(ino, fh, position, Math.min(3, maximum), options) });
  expect(await sharp("/input.png", {filesystem}).png().toFile("/output.png")).toMatchObject({width: 7, height: 3});
  expect(close).toHaveBeenCalledOnce();
});

it("preserves the destination on malformed PNG input and releases its source handle", async () => {
  const {fs, bytes} = await fixture();
  await writeFuseFile(fs, "/input.png", bytes.subarray(0, 34));
  const close = vi.fn(fs.release);
  await expect(sharp("/input.png", {filesystem: injected(fs, {release: close})}).png().toFile("/output.png")).rejects.toThrow();
  expect(close).toHaveBeenCalledOnce();
  expect(await readFuseFile(fs, "/output.png")).toEqual(original);
});

it.each([false, true])("validates image contents with fresh revision receipts: changed=%s", async changed => {
  const {fs, bytes} = await fixture(), receipts = new WeakMap<FuseRevision, FuseRevision>();
  let stats = 0;
  const filesystem = injected(fs, { async getattr(ino, fh, options) {
    if (fh && ++stats === 3 && changed) await writeFuseFile(fs, "/input.png", new Uint8Array(bytes.length).fill(42));
    const expected = options?.expected;
    const stat = await fs.getattr(ino, fh, expected === undefined ? options : {...options, expected: receipts.get(expected) ?? expected});
    if (stat.revision === undefined) return stat;
    const receipt = {} as FuseRevision; receipts.set(receipt, stat.revision);
    return {...stat, revision: receipt};
  } });
  const result = sharp("/input.png", {filesystem}).png().toFile("/output.png");
  if (changed) {
    await expect(result).rejects.toMatchObject({code: "EAGAIN"});
    expect(await readFuseFile(fs, "/output.png")).toEqual(original);
  } else expect(await result).toMatchObject({width: 7, height: 3});
});

it.each([false, true])("validates an unlinked retained image handle after decoding: changed=%s", async changed => {
  const {fs, bytes} = await fixture();
  const handle = await openFuseFile(fs, "/input.png", {flag: "r"});
  const writer = await fs.open(handle.ino, {access: "readwrite"});
  await removeFusePath(fs, "/input.png");
  try {
    const result = withImageSource(handle, fs, new AbortController().signal, async source => {
      const data = await source.read(0, bytes.length);
      if (changed) await fs.write!(handle.ino, writer, 0n, Uint8Array.of(bytes[0]! ^ 1));
      return data;
    });
    if (changed) await expect(result).rejects.toMatchObject({code: "EAGAIN"});
    else expect(await result).toEqual(bytes);
  } finally { await fs.release(handle.ino, writer); }
});

it("preserves cancellation after native acquisition and releases the acquired handle", async () => {
  const {fs} = await fixture(), controller = new AbortController(), reason = {cancel: "source acquired"};
  const close = vi.fn(fs.release);
  const filesystem = injected(fs, {release: close, async open(...args) {
    const handle = await fs.open(...args); controller.abort(reason); return handle;
  }});
  await expect(sharp("/input.png", {filesystem, signal: controller.signal}).png().toFile("/output.png")).rejects.toBe(reason);
  expect(close).toHaveBeenCalledOnce();
  expect(await readFuseFile(fs, "/output.png")).toEqual(original);
});

it("rejects input/output hardlink aliases before publication", async () => {
  const {fs, bytes} = await fixture();
  await removeFusePath(fs, "/output.png"); await linkFusePath(fs, "/input.png", "/output.png");
  await expect(sharp("/input.png", {filesystem: fs}).png().toFile("/output.png")).rejects.toThrow("same file");
  expect(await readFuseFile(fs, "/input.png")).toEqual(bytes);
});

it.each([false, true])("rejects oversized or duplicate PNG headers before allocating backing (duplicate=%s)", async duplicate => {
  const {fs, bytes} = await fixture(), small = bytes.slice(16,29), view = new DataView(small.buffer);
  view.setUint32(0,1); view.setUint32(4,1);
  if (duplicate) await writeFuseFile(fs, "/input.png", Buffer.concat([bytes.subarray(0,8),makeChunk("IHDR", small),bytes.subarray(8)]));
  const scratch = vi.fn(fs.createAnonymous!);
  await expect(sharp("/input.png", {filesystem: injected(fs,{createAnonymous:scratch}),limitInputPixels:1}).png().toFile("/output.png")).rejects.toThrow(duplicate ? "Invalid PNG IHDR" : "pixel limit");
  expect(scratch).not.toHaveBeenCalled();
  expect(await readFuseFile(fs, "/output.png")).toEqual(original);
});
