import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { describe, expect, it, vi } from "vitest";
import { PdfFileSource } from "./source.js";

describe("PDF stream staging", () => {
  it.each([64, 65536])("coalesces reused tiny chunks into bounded %i-byte writes", async chunkBytes => {
    const fs = createMemoryFuseFileSystem(), write = vi.spyOn(fs, "write");
    const expected: number[] = [];
    async function* chunks() {
      const reused = new Uint8Array(10);
      for (let i = 0; i < 100; i++) {
        const bytes = reused.subarray(0, 9 + i % 2);
        bytes.fill(i); expected.push(...bytes); yield bytes;
      }
      reused.fill(255);
    }
    const source = await PdfFileSource.fromStream(fs, "/", chunks(), { chunkBytes });
    try {
      expect(source.size).toBe(950);
      expect(write).toHaveBeenCalledTimes(Math.ceil(950 / chunkBytes));
      expect(write.mock.calls.every(([, , , bytes]) => bytes.length <= chunkBytes)).toBe(true);
      const actual: number[] = [];
      for await (const bytes of source.stream()) actual.push(...bytes);
      expect(actual).toEqual(expected);
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally { await source.close(); await fs.destroy(); }
  });

  it("finishes short backend writes across input and output chunk boundaries", async () => {
    const fs = createMemoryFuseFileSystem(), original = fs.write!.bind(fs);
    const write = vi.spyOn(fs, "write").mockImplementation((ino, fh, offset, bytes, options) =>
      original(ino, fh, offset, bytes.subarray(0, 7), options));
    const input = Uint8Array.from({ length: 150 }, (_, i) => i);
    const source = await PdfFileSource.fromStream(fs, "/", [input.subarray(0, 9), input.subarray(9, 19), input.subarray(19)], { chunkBytes: 64 });
    try {
      expect(write.mock.calls.map(([, , offset]) => Number(offset))).toEqual([
        0, 7, 14, 21, 28, 35, 42, 49, 56, 63, 64, 71, 78, 85, 92, 99, 106, 113, 120, 127, 128, 135, 142, 149,
      ]);
      const actual: number[] = [];
      for await (const bytes of source.stream()) actual.push(...bytes);
      expect(actual).toEqual(Array.from(input));
    } finally { await source.close(); await fs.destroy(); }
  });

  it.each(["cancel", "limit", "source"])("retires buffered staging after %s failure and closes its iterator", async reason => {
    const fs = createMemoryFuseFileSystem(), release = vi.spyOn(fs, "release"), write = vi.spyOn(fs, "write");
    const controller = new AbortController(), failure = new Error(reason);
    let ended = false;
    async function* chunks() {
      try {
        yield new Uint8Array(9);
        if (reason === "cancel") controller.abort(failure);
        if (reason === "source") throw failure;
        yield new Uint8Array(10);
      } finally { ended = true; }
    }
    try {
      const pending = PdfFileSource.fromStream(fs, "/", chunks(), { signal: controller.signal, maxInputBytes: 18 });
      if (reason === "limit") await expect(pending).rejects.toMatchObject({ code: "E_LIMIT" });
      else await expect(pending).rejects.toBe(failure);
      expect(ended).toBe(true);
      expect(write).not.toHaveBeenCalled();
      expect(release).toHaveBeenCalledTimes(1);
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally { await fs.destroy(); }
  });

  it("stops after cancellation during a partial write and releases its anonymous handle", async () => {
    const fs = createMemoryFuseFileSystem(), original = fs.write!.bind(fs), release = vi.spyOn(fs, "release");
    const controller = new AbortController(), failure = new Error("cancelled write");
    const write = vi.spyOn(fs, "write").mockImplementation(async (ino, fh, offset, bytes, options) => {
      const count = await original(ino, fh, offset, bytes.subarray(0, 3), options);
      controller.abort(failure); return count;
    });
    try {
      await expect(PdfFileSource.fromStream(fs, "/", [new Uint8Array(100)], { chunkBytes: 64, signal: controller.signal })).rejects.toBe(failure);
      expect(write).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledTimes(1);
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally { await fs.destroy(); }
  });

  it.each([0, -1, NaN, 65])("rejects invalid write progress %s and releases staging", async count => {
    const fs = createMemoryFuseFileSystem(), release = vi.spyOn(fs, "release");
    vi.spyOn(fs, "write").mockResolvedValue(count);
    try {
      await expect(PdfFileSource.fromStream(fs, "/", [new Uint8Array(64)], { chunkBytes: 64 })).rejects.toBeInstanceOf(Error);
      expect(release).toHaveBeenCalledTimes(1);
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally { await fs.destroy(); }
  });
});

it.each([0, 16, 64, 65, 160])("retains decoded streams within one window and spills %i bytes without losing ownership", async length => {
  const fs = createMemoryFuseFileSystem(), create = vi.spyOn(fs, "createAnonymous");
  const bytes = Uint8Array.from({ length }, (_, i) => i);
  async function* chunks() {
    const buffer = new Uint8Array(7);
    for (let at = 0; at < length; at += 7) { const part = bytes.subarray(at, at + 7); buffer.set(part); yield buffer.subarray(0, part.length); }
    buffer.fill(255);
  }
  const source = await PdfFileSource.fromDecodedStream(fs, "/", chunks(), { chunkBytes: 64 });
  try {
    const parts = []; for await (const part of source.stream()) parts.push(part);
    expect(Buffer.concat(parts)).toEqual(Buffer.from(bytes));
    expect(create).toHaveBeenCalledTimes(length <= 64 ? 0 : 1);
    const first = await source.read(0, 64); first.fill(255);
    await source.releaseCache();
    expect(await source.read(0, 64)).toEqual(bytes.slice(0, 64));
  } finally { await source.close(); }
  await expect(source.read(0, 1)).rejects.toThrow("closed");
});

it.each(["cancel", "limit", "source"])("closes a short decoded producer after %s failure", async reason => {
  const fs = createMemoryFuseFileSystem(), create = vi.spyOn(fs, "createAnonymous");
  const controller = new AbortController(), failure = new Error(reason); let ended = false;
  async function* chunks() {
    try {
      yield new Uint8Array(9);
      if (reason === "cancel") controller.abort(failure);
      if (reason === "source") throw failure;
      yield new Uint8Array(10);
    } finally { ended = true; }
  }
  const pending = PdfFileSource.fromDecodedStream(fs, "/", chunks(), { signal: controller.signal, maxInputBytes: 18 });
  if (reason === "limit") await expect(pending).rejects.toMatchObject({ code: "E_LIMIT" });
  else await expect(pending).rejects.toBe(failure);
  expect(ended).toBe(true); expect(create).not.toHaveBeenCalled();
});
