import "../tests/spill-storage.js";
import { afterEach, expect, it, vi } from "vitest";
import sharp from "./index.js";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import * as transforms from "./ops/transform.js";
import * as codecs from "./codecs/index.js";

afterEach(() => vi.restoreAllMocks());

it("interrupts a running pixel transform at its cooperative checkpoints", async () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const median = transforms.medianImageSteps;
  let completed = false, closed = false;
  vi.spyOn(transforms, "medianImageSteps").mockImplementation(function* (...args) {
    try {
      for (const step of median(...args)) { now += 500; yield step; }
      completed = true;
      throw new Error("median ran past the deadline");
    } finally { closed = true; }
  });
  await expect(sharp({ create: { width: 128, height: 128, channels: 3, background: "red" } })
    .median(9).timeout({ seconds: 1 }).raw().toBuffer()).rejects.toThrow(/timeout/i);
  expect(completed).toBe(false);
  expect(closed).toBe(true);
});

it("starts a fresh deadline for each execution and copies the setting to clones", async () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => { now += 250; return now; });
  const image = sharp({ create: { width: 128, height: 128, channels: 3, background: "red" } })
    .median(9).timeout({ seconds: 1 }).raw();
  await expect(image.toBuffer()).rejects.toThrow(/timeout/i);
  await expect(image.clone().toBuffer()).rejects.toThrow(/timeout/i);
  await expect(image.timeout({ seconds: 0 }).toBuffer()).resolves.toHaveLength(128 * 128 * 3);
  await expect(sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).raw().toBuffer()).resolves.toHaveLength(3);
});

it("excludes waiting for streamed input", async () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const image = sharp(undefined, { raw: { width: 1, height: 1, channels: 3 } }).timeout({ seconds: 1 }).raw();
  const result = image.toBuffer();
  now = 10_000;
  const writer = image.writable.getWriter();
  await writer.write(new Uint8Array([1, 2, 3]));
  await writer.close();
  await expect(result).resolves.toEqual(new Uint8Array([1, 2, 3]));
});

it("preserves the destination and releases backing when file processing times out", async () => {
  const fs = createMemoryFuseFileSystem();
  let now = 0, opened = 0, closed = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  await writeFuseFile(fs, "/output", new Uint8Array([42]));
  const guarded = new Proxy(fs, { get(target, key) {
    if (key === "createAnonymous") return async (...args: Parameters<typeof target.createAnonymous>) => {
      const result = await target.createAnonymous(...args); opened++; now = 1000; return result;
    };
    if (key === "release") return async (...args: Parameters<typeof target.release>) => { closed++; return target.release(...args); };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  try {
    await expect(sharp({ create: { width: 513, height: 513, channels: 3, background: "red" }, filesystem: guarded })
      .timeout({ seconds: 1 }).raw().toFile("/output")).rejects.toThrow(/timeout/i);
    expect(opened).toBeGreaterThan(0);
    expect(closed).toBeGreaterThanOrEqual(opened);
    expect(await readFuseFile(fs, "/output")).toEqual(new Uint8Array([42]));
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["output"]);
  } finally { await fs.destroy(); }
});

it("reports timeout through callbacks and synchronous output", async () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => { now += 500; return now; });
  const image = sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } })
    .timeout({ seconds: 1 }).raw();
  const callback = vi.fn();
  await expect(image.toBuffer(callback)).rejects.toThrow(/timeout/i);
  expect(callback).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: expect.stringContaining("timeout") }));
  expect(() => image.toBufferSync()).toThrow(/timeout/i);
});

it("includes encoding time and renews the deadline on the next execution", async () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const encode = codecs.encodeImage;
  vi.spyOn(codecs, "encodeImage").mockImplementationOnce((...args) => {
    const result = encode(...args);
    now = 1000;
    return result;
  });
  const image = sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } })
    .timeout({ seconds: 1 }).raw();
  await expect(image.toBuffer()).rejects.toThrow(/timeout/i);
  now = 10_000;
  await expect(image.toBuffer()).resolves.toEqual(new Uint8Array([255, 0, 0]));
});

it("cancels a retained output stream between chunks and releases its backing", async () => {
  const fs = createMemoryFuseFileSystem();
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const image = sharp({ create: { width: 513, height: 513, channels: 3, background: "red" }, filesystem: fs })
    .timeout({ seconds: 1 }).raw();
  const release = vi.spyOn(fs, "release");
  const reader = image.readable.getReader();
  try {
    expect((await reader.read()).value?.length).toBeGreaterThan(0);
    now = 1000;
    await expect(reader.read()).rejects.toThrow(/timeout/i);
    await image.dispose();
    expect(release).toHaveBeenCalled();
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally { reader.releaseLock(); await image.dispose(); await fs.destroy(); }
});

it.each([-1, 3601, 0.5, NaN, Infinity, undefined])("rejects invalid seconds %s", seconds => {
  expect(() => sharp().timeout({ seconds })).toThrow("Expected integer between 0 and 3600");
});
