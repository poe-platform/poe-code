import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import * as pngStream from "./png-stream.js";
import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { anonymousFileSystem, trackAnonymousFiles } from "../../testing/fuse.js";
import type { FuseFileHandle } from "@poe-code/safe-fs/contracts";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { decodePng, encodePng, encodeRgbaToPng } from "./raster.js";
import { encodeRetainedPng } from "./retained-png.js";
import { framePngChunks } from "./png-stream.js";
import { crc32 } from "node:zlib";

it.each([0, 1, 2, 3])("checks alpha across an inspection-budget boundary with %i leading bytes", async leading => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  const data = new Uint8Array(262145 * 4).fill(255);
  data[data.length - 1] = 254;
  async function* input() {
    yield data.subarray(0, leading);
    yield data.subarray(leading);
  }
  try {
    await expect(async () => {
      for await (const bytes of encodeRetainedPng(262145, 1, input(), { fs, directory: "/scratch" }, { alpha: "opaque" })) void bytes;
    }).rejects.toThrow("transparency");
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } finally { await fs.destroy(); }
});

it("cancels at the inspection budget before reading the next alpha byte", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  const controller = new AbortController(), reason = new Error("stop alpha inspection");
  const data = new Uint8Array(262145 * 4).fill(255);
  data[data.length - 1] = 254;
  async function* input() {
    setTimeout(() => controller.abort(reason), 0);
    yield data;
  }
  try {
    await expect(async () => {
      for await (const bytes of encodeRetainedPng(262145, 1, input(), { fs, directory: "/scratch" }, { alpha: "opaque", signal: controller.signal })) void bytes;
    }).rejects.toBe(reason);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } finally { await fs.destroy(); }
});

it.each([[1, 31], [7, 131], [16384, 131073], [65536, 131073], [65536, 0]])(
  "frames PNG checksums like zlib with %i-byte output chunks and %i IDAT bytes", async (chunkBytes, length) => {
    const payload = Uint8Array.from({length}, (_, i) => i * 197 + 11);
    const parts: Uint8Array[] = [];
    async function* input() {
      for (let offset = 0; offset < payload.length; offset += 65537) yield payload.subarray(offset, offset + 65537);
    }
    for await (const part of framePngChunks(13, 9, true, payload.length, input(), chunkBytes, undefined, 72, 96)) {
      expect(part.length).toBeLessThanOrEqual(chunkBytes);
      parts.push(part);
    }
    const bytes = Buffer.concat(parts);
    const types: string[] = [];
    for (let offset = 8; offset < bytes.length;) {
      const end = offset + 12 + bytes.readUInt32BE(offset);
      const type = bytes.toString("ascii", offset + 4, offset + 8);
      expect(bytes.readUInt32BE(end - 4), type).toBe(crc32(bytes.subarray(offset + 4, end - 4)));
      if (type === "IDAT") expect(new Uint8Array(bytes.subarray(offset + 8, end - 4))).toEqual(payload);
      types.push(type);
      offset = end;
    }
    expect(types).toEqual(["IHDR", "pHYs", "IDAT", "IEND"]);
  });

it.each([1, 2, 3, 4, 7, 32, 65536].flatMap(chunkBytes => [true, false].map(opaque => ({ chunkBytes, opaque }))))("preserves PNG bytes with opaque=$opaque, chunkBytes=$chunkBytes and reusable small input chunks", async ({ opaque, chunkBytes }) => {
  const width = 13, height = 9; const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? opaque ? 255 : i % 256 : i * 31 % 256);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const expected = encodePng({ width, height, data: data.slice() });
  async function* input() { const bytes = new Uint8Array(7); for (let at = 0; at < data.length; at += bytes.length) { bytes.set(data.subarray(at, at + bytes.length)); yield bytes.subarray(0, Math.min(bytes.length, data.length - at)); } }
  const actual = [];
  for await (const chunk of encodeRetainedPng(width, height, input(), { fs: fs, directory: "/scratch" }, { chunkBytes })) { expect(chunk.buffer.byteLength).toBeLessThanOrEqual(chunkBytes); actual.push(...chunk); }
  expect(new Uint8Array(actual)).toEqual(expected); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("can preserve RGBA encoding and pads truncated pixels like the buffered encoder", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const data = new Uint8Array([1, 2, 3, 255, 5]);
  async function* input() { yield data; }
  const actual = []; for await (const bytes of encodeRetainedPng(2, 2, input(), { fs: fs, directory: "/scratch" }, { alpha: "rgba" })) actual.push(...bytes);
  expect(new Uint8Array(actual)).toEqual(encodeRgbaToPng(2, 2, data)); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("cleans pixel and compressed staging after consumer return", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const live = trackAnonymousFiles(fs);
  async function* input() { yield new Uint8Array(400); }
  const output = encodeRetainedPng(10, 10, input(), { fs: fs, directory: "/scratch" });
  expect((await output.next()).done).toBe(false); expect(live.size).toBeGreaterThan(0);
  await output.return(); expect(live.size).toBe(0); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("admits impossible output budgets before reading pixels", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const read = vi.fn();
  async function* input() { read(); yield new Uint8Array(4); }
  await expect(async () => { for await (const ignored of encodeRetainedPng(1, 1, input(), { fs: fs, directory: "/scratch" }, { maxOutputBytes: 56 })) { /* drain */ } }).rejects.toThrow("limit");
  expect(read).not.toHaveBeenCalled(); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("cleans staging on late producer failure and stalled-producer cancellation", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const storage = { fs: fs, directory: "/scratch" };
  async function* failure() { yield new Uint8Array(32); throw new Error("pixel failure"); }
  await expect(async () => { for await (const ignored of encodeRetainedPng(4, 4, failure(), storage)) { /* drain */ } }).rejects.toThrow("pixel failure");
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  const controller = new AbortController(); const reason = new Error("cancel pixel read");
  const returned = vi.fn(async () => ({ done: true as const, value: undefined }));
  const input = { [Symbol.asyncIterator]() { return { next() { controller.abort(reason); return new Promise<IteratorResult<Uint8Array>>(() => {}); }, return: returned }; } };
  await expect(async () => { for await (const ignored of encodeRetainedPng(4, 4, input, storage, { signal: controller.signal })) { /* drain */ } }).rejects.toBe(reason);
  expect(returned).toHaveBeenCalledOnce(); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("charges simultaneous pixel and compressed staging and output limits before writes", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const maximum = 410; let live = 0; const native = fs, write = native.write!.bind(native), release = native.release.bind(native);
  const sizes = new Map<FuseFileHandle,number>();
  vi.spyOn(native,"write").mockImplementation(async (...args) => {
    const before = sizes.get(args[1]) ?? 0, after = Math.max(before,Number(args[2])+args[3].length);
    expect(live + after - before).toBeLessThanOrEqual(maximum); const count = await write(...args);
    sizes.set(args[1],after); live += after-before; return count;
  });
  vi.spyOn(native,"release").mockImplementation(async (...args) => { await release(...args); live -= sizes.get(args[1]) ?? 0; sizes.delete(args[1]); });
  async function* input() { yield new Uint8Array(400); }
  await expect(async () => { for await (const ignored of encodeRetainedPng(10, 10, input(), { fs: fs, directory: "/scratch" }, { maxStagingBytes: maximum })) { /* drain */ } }).rejects.toThrow("limit");
  expect(live).toBe(0); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("preserves automatic alpha decisions with truncated and trailing input", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  for (const length of [0, 2, 7, 8, 9, 12]) {
    const data = new Uint8Array(length); for (let i = 3; i < length; i += 4) data[i] = 255;
    async function* input() { yield data; }
    const actual = []; for await (const bytes of encodeRetainedPng(1, 2, input(), { fs: fs, directory: "/scratch" })) actual.push(...bytes);
    expect(new Uint8Array(actual)).toEqual(encodePng({ width: 1, height: 2, data: data.slice() }));
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  }
});

it.each([16, 1024])("encodes %i generated rows using external storage with no retained payload", async height => {
  const { createByteCodec } = await import("@poe-code/compression");
  const width = 64, chunkBytes = 1024; let created = 0; let pending = 0; let peak = 0;
  type Run = { pixels: boolean; size: number; identity: string };
  const live = new Map<string, Run>();
  function* compressed() {
    const codec = createByteCodec({ direction: "encode", format: "zlib", chunkSize: chunkBytes }); const zero = new Uint8Array(chunkBytes);
    try {
      for (let left = height * (width * 3 + 1); left > 0; left -= chunkBytes) yield* codec.push(zero.subarray(0, Math.min(left, chunkBytes)));
      yield* codec.push(new Uint8Array(), true);
    } finally { codec.close(); }
  }
  const expected = (pixels: boolean, position: number, length: number) => {
    const result = new Uint8Array(length);
    if (pixels) { for (let i = 0; i < length; i++) if ((position + i) % 4 === 3) result[i] = 255; }
    else {
      let at = 0;
      for (const bytes of compressed()) {
        const start = Math.max(position, at), end = Math.min(position + length, at + bytes.length);
        if (start < end) result.set(bytes.subarray(start - at, end - at), start - position);
        at += bytes.length; if (at >= position + length) break;
      }
    }
    return result;
  };
  const fs = anonymousFileSystem({
    create() { const run = {pixels:created++ === 0,size:0,identity:String(created)}; live.set(run.identity,run); return run; }, size: run => run.size,
    async write(run,position,bytes) {
      expect(position).toBe(run.size); pending += bytes.length; peak = Math.max(peak,pending);
      expect(bytes.buffer.byteLength).toBeLessThanOrEqual(chunkBytes); expect(bytes).toEqual(expected(run.pixels,position,bytes.length));
      await Promise.resolve(); run.size += bytes.length; pending -= bytes.length;
    },
    async read(run,position,length) { expect(length).toBeLessThanOrEqual(chunkBytes); return expected(run.pixels,position,Math.min(length,run.size-position)); },
    async release(run) { live.delete(run.identity); }
  });
  async function* input() {
    const bytes = expected(true, 0, chunkBytes);
    for (let at = 0; at < width * height * 4; at += bytes.length) { expect(pending).toBe(0); yield bytes; }
  }
  let size = 0;
  for await (const bytes of encodeRetainedPng(width, height, input(), { fs, directory: "/external" }, { chunkBytes })) { expect(bytes.buffer.byteLength).toBeLessThanOrEqual(chunkBytes); size += bytes.length; }
  let encoded = 0; for (const bytes of compressed()) encoded += bytes.length;
  expect(size).toBe(encoded + 57); expect(peak).toBeLessThanOrEqual(chunkBytes); expect(live.size).toBe(0);
});

it("cancels between output chunks and removes sealed staging", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const controller = new AbortController();
  async function* input() { yield new Uint8Array([1, 2, 3, 255]); }
  const output = encodeRetainedPng(1, 1, input(), { fs: fs, directory: "/scratch" }, { chunkBytes: 1, signal: controller.signal });
  expect((await output.next()).value).toEqual(new Uint8Array([137]));
  const reason = new Error("cancel PNG output"); controller.abort(reason);
  await expect(output.next()).rejects.toBe(reason); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("includes resolution framing in the output budget", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const data = new Uint8Array([1, 2, 3, 255]);
  const expected = encodePng({ width: 1, height: 1, data: data.slice() }, 24, 48);
  async function* input() { yield data; }
  for (const limit of [expected.length - 1, expected.length]) {
    const collect = async () => {
      const result: number[] = [];
      for await (const chunk of encodeRetainedPng(1, 1, input(), { fs: fs, directory: "/scratch" }, { dpi: 24, dpiY: 48, chunkBytes: 7, maxOutputBytes: limit })) {
        expect(chunk.length).toBeLessThanOrEqual(7);
        result.push(...chunk);
      }
      return new Uint8Array(result);
    };
    if (limit < expected.length) await expect(collect()).rejects.toThrow("limit");
    else expect(await collect()).toEqual(expected);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  }
});

for (const colorMode of ["gray", "mono"] as const) {
  it.each([1, 7, 32])(`packs ${colorMode} rows across input and output chunks of %s bytes`, async chunkBytes => {
    const width = 13, height = 3;
    const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 255 : Math.floor(i / 4) % 3 === 0 ? 255 : 0);
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    async function* input() { for (let at = 0; at < data.length; at += 7) yield data.subarray(at, at + 7); }
    const actual: number[] = [];
    for await (const chunk of encodeRetainedPng(width, height, input(), { fs: fs, directory: "/scratch" }, { colorMode, chunkBytes })) {
      expect(chunk.length).toBeLessThanOrEqual(chunkBytes);
      actual.push(...chunk);
    }
    const output = new Uint8Array(actual);
    expect(output[24]).toBe(colorMode === "mono" ? 1 : 8);
    expect(output[25]).toBe(0);
    expect(decodePng(output)).toEqual({ width, height, data });
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
}

it("does not schedule an alpha-scan timer for each small input chunk", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const timer = vi.spyOn(globalThis, "setTimeout");
  try {
    async function* input() { for (let i = 0; i < 32; i++) yield Uint8Array.of(0, 0, 0, 255); }
    const chunks = [];
    for await (const bytes of encodeRetainedPng(8, 4, input(), { fs, directory: "/scratch" })) chunks.push(bytes);
    expect(decodePng(Buffer.concat(chunks)).data).toEqual(Uint8Array.from({ length: 128 }, (_, i) => i % 4 === 3 ? 255 : 0));
    expect(timer).not.toHaveBeenCalled();
  } finally { timer.mockRestore(); await fs.destroy(); }
});

it("streams declared opaque pixels with only compressed staging and identical PNG bytes", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const write = vi.spyOn(fs, "write"), create = vi.spyOn(fs, "createAnonymous"), live = trackAnonymousFiles(fs);
  const data = new Uint8Array(128 * 128 * 4).fill(255);
  async function* input() { for (let at = 0; at < data.length; at += 997) yield data.subarray(at, at + 997); }
  const parts = [];
  for await (const bytes of encodeRetainedPng(128, 128, input(), { fs, directory: "/scratch" }, { alpha: "opaque" })) parts.push(bytes);
  expect(Buffer.concat(parts)).toEqual(Buffer.from(encodePng({ width: 128, height: 128, data })));
  expect(write.mock.calls.reduce((sum, call) => sum + call[3].length, 0)).toBeLessThan(1000);
  expect(create).not.toHaveBeenCalled();
  expect(live.size).toBe(0);
});

it.each(["transparent", "truncated", "late error"])("rejects %s opaque input and cleans compressed staging", async kind => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const live = trackAnonymousFiles(fs);
  async function* input() {
    yield kind === "transparent" ? Uint8Array.of(1, 2, 3, 0) : kind === "truncated" ? Uint8Array.of(1, 2, 3) : Uint8Array.of(1, 2, 3, 255);
    if (kind === "late error") throw new Error("late error");
  }
  await expect(async () => {
    for await (const bytes of encodeRetainedPng(1, 1, input(), { fs, directory: "/scratch" }, { alpha: "opaque" })) void bytes;
  }).rejects.toThrow(kind === "late error" ? "late error" : "opaque");
  expect(live.size).toBe(0);
});


it.each(["success", "quota", "cancel", "backing"])("spills compressed opaque output through caller storage with %s cleanup", async mode => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const live = trackAnonymousFiles(fs), create = vi.spyOn(fs, "createAnonymous");
  const controller = new AbortController(), failure = new Error(mode);
  const write = fs.write!.bind(fs);
  vi.spyOn(fs, "write").mockImplementation(async (...args) => {
    expect(args[3].length).toBeLessThanOrEqual(16384);
    if (mode === "backing") throw failure;
    if (mode === "cancel") controller.abort(failure);
    return write(...args);
  });
  const length = defaultStorageCacheBytes + 65536;
  const codec = vi.spyOn(pngStream, "deflatePngPixels").mockImplementation(async function* (_width, _height, input) {
    for await (const bytes of input) expect(bytes).toEqual(Uint8Array.of(1, 2, 3, 255));
    const chunk = new Uint8Array(65536);
    for (let at = 0; at < length; at += chunk.length) yield chunk;
  });
  async function* pixels() { yield Uint8Array.of(1, 2, 3, 255); }
  const run = async () => {
    let size = 0;
    for await (const bytes of encodeRetainedPng(1, 1, pixels(), { fs, directory: "/scratch" }, {
      alpha: "opaque", signal: controller.signal, maxStagingBytes: mode === "quota" ? length - 1 : length
    })) { expect(bytes.length).toBeLessThanOrEqual(65536); size += bytes.length; }
    return size;
  };
  try {
    if (mode === "success") expect(await run()).toBe(length + 57);
    else if (mode === "quota") await expect(run()).rejects.toMatchObject({ code: "E_LIMIT" });
    else await expect(run()).rejects.toBe(failure);
    expect(create).toHaveBeenCalledOnce(); expect(live.size).toBe(0);
  } finally { codec.mockRestore(); }
});
