import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it, onTestFinished } from "vitest";

import { decodeNetpbmImage, encodePpm } from "./netpbm.js";
import { decodeNetpbmToStorage, encodeNetpbmFromStorage } from "./netpbm-storage.js";

// ImageMagick 7.1.2-37 uses BLACKANDWHITE only when grayscale MAXVAL is one.
for (const retained of [false, true]) for (const alpha of [false, true]) {
  it.each([1, 2, 4, 8, 16])(`writes grayscale PAM tuples and samples at depth %i, alpha=${alpha}, retained=${retained}`, async depth => {
    const samples = [0, 255, 1, 0, 17, 1, 63, 85, 127, 127, 128, 128, 254, 170, 255, 254];
    const input = Buffer.concat([
      Buffer.from("P7\nWIDTH 4\nHEIGHT 2\nDEPTH 2\nMAXVAL 255\nTUPLTYPE GRAYSCALE_ALPHA\nENDHDR\n"),
      Buffer.from(samples)
    ]);
    const maximum = 2 ** depth - 1;
    const values = samples.filter((_, index) => alpha || index % 2 === 0);
    const raster = Buffer.alloc(values.length * (depth > 8 ? 2 : 1));
    values.forEach((value, index) => raster.writeUIntBE(Math.round(value * maximum / 255), index * (depth > 8 ? 2 : 1), depth > 8 ? 2 : 1));
    const expected = Buffer.concat([
      Buffer.from(`P7\nWIDTH 4\nHEIGHT 2\nDEPTH ${alpha ? 2 : 1}\nMAXVAL ${maximum}\nTUPLTYPE ${depth === 1 ? "BLACKANDWHITE" : "GRAYSCALE"}${alpha ? "_ALPHA" : ""}\nENDHDR\n`),
      raster
    ]);
    if (!retained) {
      expect(Buffer.from(encodePpm({ ...decodeNetpbmImage(input), hasAlpha: alpha }, depth, false, true))).toEqual(expected);
      return;
    }
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const signal = new AbortController().signal;
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal }, 1);
    try {
      const image = await decodeNetpbmToStorage({ size: input.length, read: async (position, length) => input.subarray(position, position + length) }, storage, signal);
      const chunks: Uint8Array[] = [];
      for await (const chunk of encodeNetpbmFromStorage({ ...image, hasAlpha: alpha }, storage, signal, "pam", depth)) chunks.push(chunk);
      expect(Buffer.concat(chunks)).toEqual(expected);
    } finally {
      await storage.close();
    }
  });
}
