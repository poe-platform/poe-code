import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError } from "@poe-code/safe-fs/contracts";
import { expect, it, vi } from "vitest";
import { anonymousFileSystem, trackAnonymousFiles } from "../../testing/fuse.js";
import { stageDeflatedPdf } from "./deflate-staging.js";
import { encodeFlate } from "./filters.js";

function noise(length: number): Uint8Array {
  let state = 12345;
  return Uint8Array.from({ length }, () => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return state & 255;
  });
}

async function* chunks(bytes: Uint8Array) {
  const buffer = new Uint8Array(8192);
  for (let at = 0; at < bytes.length; at += buffer.length) {
    const part = bytes.subarray(at, at + buffer.length);
    buffer.set(part); yield buffer.subarray(0, part.length);
  }
  buffer.fill(255);
}

it.each([0, 32, 65500, 65536, 262144])("stages %i incompressible bytes with exact encoding and bounded spill writes", async length => {
  const fs = createMemoryFuseFileSystem(), live = trackAnonymousFiles(fs);
  const created = vi.spyOn(fs, "createAnonymous"), writes = vi.spyOn(fs, "write"), reads = vi.spyOn(fs, "read");
  const bytes = noise(length), expected = encodeFlate(bytes);
  const source = await stageDeflatedPdf(chunks(bytes), { fs, directory: "/" }, new AbortController().signal);
  try {
    expect(source.size).toBe(expected.length);
    expect(created).toHaveBeenCalledTimes(expected.length <= 65536 ? 0 : 1);
    const output = [];
    for await (const part of source.stream()) {
      expect(part.buffer.byteLength).toBeLessThanOrEqual(65536); output.push(part);
    }
    expect(Buffer.concat(output)).toEqual(Buffer.from(expected));
    expect(writes.mock.calls.every(([, , , part]) => part.buffer.byteLength <= 65536)).toBe(true);
    expect(reads.mock.calls.every(([, , , size]) => size <= 65536)).toBe(true);
    if (expected.length <= 65536) { expect(writes).not.toHaveBeenCalled(); expect(reads).not.toHaveBeenCalled(); }
  } finally { await source.close(); await fs.destroy(); }
  expect(live.size).toBe(0);
  await expect(source.read(0, 1)).rejects.toThrow("closed");
});

it.each([32, 262144])("enforces encoded byte admission for %i input bytes", async length => {
  const fs = createMemoryFuseFileSystem(), live = trackAnonymousFiles(fs);
  const bytes = noise(length), size = encodeFlate(bytes).length;
  try {
    await expect(stageDeflatedPdf(chunks(bytes), { fs, directory: "/" }, new AbortController().signal, size - 1))
      .rejects.toMatchObject({ code: "E_LIMIT" });
    expect(live.size).toBe(0);
    const source = await stageDeflatedPdf(chunks(bytes), { fs, directory: "/" }, new AbortController().signal, size);
    expect(source.size).toBe(size); await source.close();
    expect(live.size).toBe(0);
  } finally { await fs.destroy(); }
});

it.each([32, 131072].flatMap(length => ["cancel", "source"].map(reason => ({ length, reason }))))
  ("closes the producer after $reason failure following $length bytes", async ({ length, reason }) => {
    const fs = createMemoryFuseFileSystem(), live = trackAnonymousFiles(fs);
    const created = vi.spyOn(fs, "createAnonymous"), controller = new AbortController(), failure = new Error(reason);
    let ended = false;
    async function* input() {
      try {
        yield* chunks(noise(length));
        if (reason === "cancel") controller.abort(failure);
        else throw failure;
        yield new Uint8Array(1);
      } finally { ended = true; }
    }
    try {
      await expect(stageDeflatedPdf(input(), { fs, directory: "/" }, controller.signal)).rejects.toBe(failure);
      expect(ended).toBe(true); expect(live.size).toBe(0);
      expect(created).toHaveBeenCalledTimes(length <= 65536 ? 0 : 1);
    } finally { await fs.destroy(); }
  });

it.each(["quota", "write", "cancel"])("releases a spilled stream after %s rejects a write", async reason => {
  const fs = createMemoryFuseFileSystem(), live = trackAnonymousFiles(fs);
  const controller = new AbortController(), failure = reason === "quota" ? new FsError("ENOSPC") : new Error(reason);
  const write = fs.write!.bind(fs); let ended = false;
  vi.spyOn(fs, "write").mockImplementation(async (...args) => {
    if (args[2] > 0n) {
      if (reason === "cancel") controller.abort(failure);
      throw failure;
    }
    return write(...args);
  });
  async function* input() { try { yield* chunks(noise(262144)); } finally { ended = true; } }
  try {
    await expect(stageDeflatedPdf(input(), { fs, directory: "/" }, controller.signal)).rejects.toBe(failure);
    expect(ended).toBe(true); expect(live.size).toBe(0);
  } finally { await fs.destroy(); }
});

it.each(["read", "revision", "cancel"])("retains spill checks and cleanup after %s failure", async reason => {
  const fs = createMemoryFuseFileSystem(), live = trackAnonymousFiles(fs), controller = new AbortController();
  const source = await stageDeflatedPdf(chunks(noise(131072)), { fs, directory: "/" }, controller.signal);
  const failure = new Error(reason);
  try {
    if (reason === "cancel") controller.abort(failure);
    else if (reason === "read") vi.spyOn(fs, "read").mockRejectedValue(failure);
    else vi.spyOn(fs, "getattr").mockRejectedValue(new FsError("EAGAIN"));
    if (reason === "revision") await expect(source.read(0, 1)).rejects.toMatchObject({ code: "E_CAPABILITY" });
    else await expect(source.read(0, 1)).rejects.toBe(failure);
  } finally { await source.close(); await fs.destroy(); }
  expect(live.size).toBe(0);
});

// External backing stores only its size here, so allocation checks measure the
// codec and staging window rather than an in-memory filesystem's payload copy.
it.each([131072, 262144])("bounds resident allocations while spilling %i incompressible bytes", async length => {
  const bytes = noise(length), expected = encodeFlate(bytes);
  let size = 0, opened = 0, closed = 0, peak = 0;
  const fs = anonymousFileSystem({
    create() { opened++; return null; }, size: () => size,
    async write(_state, at, part) { expect(part).toEqual(expected.subarray(at, at + part.length)); size = Math.max(size, at + part.length); },
    async read(_state, at, count) { return expected.slice(at, at + count); },
    async release() { closed++; },
  });
  const Native = Uint8Array;
  vi.stubGlobal("Uint8Array", new Proxy(Native, { construct(target, args) {
    const value = Reflect.construct(target, args) as Uint8Array;
    peak = Math.max(peak, value.byteLength); return value;
  } }));
  try {
    const source = await stageDeflatedPdf(chunks(bytes), { fs, directory: "/" }, new AbortController().signal);
    try {
      let read = 0;
      for await (const part of source.stream()) { expect(part).toEqual(expected.subarray(read, read + part.length)); read += part.length; }
      expect(read).toBe(expected.length);
    } finally { await source.close(); }
    expect(opened).toBe(1); expect(closed).toBe(1);
    expect(peak).toBeLessThanOrEqual(65536);
  } finally { vi.unstubAllGlobals(); }
});
