import { inflateSync } from "node:zlib";
import * as compression from "@poe-code/compression";
import { expect, it, vi } from "vitest";
import { deflatePngPixels } from "./png-stream.js";

vi.mock("@poe-code/compression", async importOriginal => ({ ...await importOriginal<typeof compression>() }));

it.each(["rgb", "gray", "mono", "rgba"] as const)("reuses one PNG packing buffer after %s codec pushes drain", async mode => {
  const create = compression.createByteCodec;
  const buffers = new Set<ArrayBufferLike>();
  let pushes = 0;
  const codec = vi.spyOn(compression, "createByteCodec").mockImplementation(options => {
    const codec = create(options);
    return { ...codec, *push(bytes, final) {
      if (bytes.length) { buffers.add(bytes.buffer); pushes++; }
      const snapshot = bytes.slice();
      for (const chunk of codec.push(bytes, final)) {
        yield chunk;
        // Output backpressure must not overwrite input while the codec still owns it.
        expect(bytes).toEqual(snapshot);
      }
    } };
  });
  const width = 13, height = 9;
  const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 255 : i * 31 % 256);
  const expected: number[] = [];
  for (let y = 0; y < height; y++) {
    expected.push(0);
    let packed = 0;
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      if (mode === "rgba") expected.push(...data.subarray(at, at + 4));
      else if (mode === "rgb") expected.push(...data.subarray(at, at + 3));
      else if (mode === "gray") expected.push(data[at]!);
      else {
        packed |= (data[at]! >= 128 ? 1 : 0) << (7 - (x & 7));
        if ((x & 7) === 7 || x === width - 1) { expected.push(packed); packed = 0; }
      }
    }
  }
  async function* input() {
    const borrowed = new Uint8Array(7);
    for (let at = 0; at < data.length; at += borrowed.length) {
      const count = Math.min(borrowed.length, data.length - at);
      borrowed.set(data.subarray(at, at + count));
      yield borrowed.subarray(0, count);
      borrowed.fill(0);
    }
  }
  try {
    const chunks: Uint8Array[] = [];
    for await (const chunk of deflatePngPixels(width, height, input(), mode !== "rgba", 16, undefined, mode === "rgba" ? "rgb" : mode)) {
      chunks.push(chunk);
      await Promise.resolve();
    }
    expect(inflateSync(Buffer.concat(chunks))).toEqual(Buffer.from(expected));
    expect(pushes).toBeGreaterThan(1);
    expect(buffers.size).toBe(1);
  } finally { codec.mockRestore(); }
});
