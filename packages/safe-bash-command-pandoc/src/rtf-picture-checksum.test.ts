import {crc32 as nativeCrc32, deflateSync} from "node:zlib";
import {expect, it, vi} from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import {PagedStorage} from "safe-bash-io-engine/storage";
import {crc32} from "safe-bash-checksum-engine/crc32";
import {ExecutionContext} from "./execution.js";
import {inspectRtfPicture} from "./rtf-pictures.js";
import {inspectRetainedRtfPicture} from "./retained-rtf-pictures.js";

vi.mock("safe-bash-checksum-engine/crc32", async importOriginal => {
  const actual = await importOriginal<typeof import("safe-bash-checksum-engine/crc32")>();
  return {...actual, crc32: vi.fn(actual.crc32)};
});

function png(split: number): Uint8Array {
  const chunk = (type: string, data: Uint8Array): Buffer => {
    const bytes = Buffer.alloc(data.length + 12);
    bytes.writeUInt32BE(data.length);
    bytes.write(type, 4);
    bytes.set(data, 8);
    bytes.writeUInt32BE(nativeCrc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(257); header.writeUInt32BE(257, 4); header[8] = 8;
  const pixels = Uint8Array.from({length: 258 * 257}, (_, i) => i % 258 ? i * 37 + 11 : 0);
  const compressed = deflateSync(pixels, {level: 0});
  const chunks = [chunk("IHDR", header)];
  for (let offset = 0; offset < compressed.length; offset += split) chunks.push(chunk("IDAT", compressed.subarray(offset, offset + split)));
  chunks.push(chunk("IEND", new Uint8Array()));
  // Exercise offset views as well as the retained reader's reused backing bytes.
  return Buffer.concat([Buffer.alloc(3), Buffer.from([137,80,78,71,13,10,26,10]), ...chunks]).subarray(3);
}

for (const retained of [false, true]) {
  const inspect = async (bytes: Uint8Array, context: ExecutionContext) => {
    const fs = createMemoryFuseFileSystem();
    const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: context.signal ?? new AbortController().signal}, 1);
    const scratch = new Uint8Array(16384);
    try {
      return retained ? await inspectRetainedRtfPicture({size: bytes.length, async read(offset, length) {
        scratch.fill(0); scratch.set(bytes.subarray(offset, offset + length));
        return scratch.subarray(0, length);
      }}, storage, context) : await inspectRtfPicture(bytes, context);
    } finally {
      await storage.close(); await context.close();
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    }
  };

  it.each([16380, 65532, 100000])(`validates RTF PNG chunks through bounded Rust CRCs, retained=${retained}, split=%i`, async split => {
    vi.mocked(crc32).mockClear();
    const bytes = png(split);
    await expect(inspect(bytes, new ExecutionContext("convert", {}))).resolves.toEqual({width: 257, height: 257, encoding: "png"});
    const calls = vi.mocked(crc32).mock.calls;
    expect(calls.length).toBeGreaterThan(4);
    expect(calls.every(([part]) => part.length <= 16384)).toBe(true);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    let expectedBytes = 0;
    for (let offset = 8; offset < bytes.length;) {
      const length = view.getUint32(offset);
      expectedBytes += length + 4; offset += length + 12;
    }
    expect(calls.reduce((sum, [part]) => sum + part.length, 0)).toBe(expectedBytes);
  });

  it(`rejects corrupted PNG bytes before decompression, retained=${retained}`, async () => {
    const bytes = png(100000); bytes[bytes.length - 17]! ^= 1;
    await expect(inspect(bytes, new ExecutionContext("convert", {}))).rejects.toMatchObject({code: "E_RESOURCE", message: "PNG checksum mismatch"});
  });

  it(`admits checksum work before invoking Rust, retained=${retained}`, async () => {
    vi.mocked(crc32).mockClear();
    await expect(inspect(png(100000), new ExecutionContext("convert", {limits: {work: 16}}))).rejects.toMatchObject({code: "E_LIMIT"});
    expect(crc32).not.toHaveBeenCalled();
  });

  it(`observes cancellation within a large PNG chunk, retained=${retained}`, async () => {
    const controller = new AbortController();
    let work = 0;
    const context = new ExecutionContext("convert", {signal: controller.signal, limits: {work: 1000000}, yield: async () => {
      work = 1000000 - context.remaining("work"); controller.abort();
    }});
    await expect(inspect(png(100000), context)).rejects.toMatchObject({code: "E_CANCELLED"});
    expect(work).toBeGreaterThan(0);
    expect(work).toBeLessThan(16416);
  });
}
