import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import {PagedStorage} from "@poe-code/safe-fs/storage";
import {decodeTiffImage} from "./codecs/netpbm.js";
import {decodeTiffToStorage} from "./codecs/tiff-input-storage.js";

function fixture(payload: Uint8Array, pixels: number): Uint8Array {
  const tags = [[256, 4, pixels], [257, 4, 1], [258, 3, 8], [259, 3, 32773], [262, 3, 1],
    [273, 4, 8 + 2 + 9 * 12 + 4], [277, 3, 1], [278, 4, 1], [279, 4, payload.length]];
  const offset = 8 + 2 + tags.length * 12 + 4;
  const bytes = Buffer.alloc(offset + payload.length + 19, 99).subarray(11, 11 + offset + payload.length);
  bytes.fill(0);
  bytes.set([73, 73, 42, 0, 8, 0, 0, 0]);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint16(8, tags.length, true);
  for (const [index, [tag, type, value]] of tags.entries()) {
    const at = 10 + index * 12;
    view.setUint16(at, tag!, true); view.setUint16(at + 2, type!, true);
    view.setUint32(at + 4, 1, true); view.setUint32(at + 8, value!, true);
  }
  bytes.set(payload, offset);
  return bytes;
}

for (const mode of ["buffered", "retained"] as const) {
  it.each([
    {input: [128, 1, 10, 20], expected: [10, 20]},
    {input: [2, 10, 20, 30], expected: [10, 20]},
    {input: [254, 10], expected: [10, 10]},
    {input: [1, 10, 20, 255], expected: [10, 20]},
    {input: [1, 10, 20, 127], expected: [10, 20]},
    {input: [2, 10, 20], error: "Truncated TIFF PackBits literal run"},
    {input: [0, 10, 255], error: "Truncated TIFF PackBits repeat run"},
    {input: [0, 10, 128], error: "Truncated TIFF PackBits pixels"}
  ])(`preserves PackBits clipping and truncation in ${mode} ($input)`, async item => {
    const bytes = fixture(Uint8Array.from(item.input), 2), original = Buffer.from(bytes);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const signal = new AbortController().signal;
    const storage = new PagedStorage({fs: fs, cwd: "/", env: {}, signal});
    const decode = async () => {
      if (mode === "buffered") return decodeTiffImage(bytes).data;
      const image = await decodeTiffToStorage({size: bytes.length, async read(at, length) {return bytes.subarray(at, at + length);}}, storage, signal);
      return storage.read(image.position, 8);
    };
    try {
      if (item.error) await expect(decode()).rejects.toThrow(item.error);
      else expect(Array.from(await decode())).toEqual(item.expected!.flatMap(value => [value, value, value, 255]));
      expect(bytes).toEqual(original);
    } finally {await storage.close();}
  });
}
