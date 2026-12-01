import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { readHeifMetadata } from "./codecs/heif.js";
import { readHeifMetadataFromSource } from "./codecs/heif-storage.js";

// Native ImageMagick: magick -size 64x64 gradient:#204060-#80a0c0 -depth N depthN.heic
for (const depth of [8, 10, 12]) {
  it(`preserves ${depth}-bit HEIC precision independently of storage depth`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/heif/depth${depth}.heic`, import.meta.url));
    const buffered = readHeifMetadata(bytes);
    const retained = await readHeifMetadataFromSource({
      size: bytes.length,
      async read(position, length) { return bytes.slice(position, position + length); }
    }, new AbortController().signal);
    for (const metadata of [buffered, retained]) {
      expect(metadata).toMatchObject({
        width: 64, height: 64, channels: 3, hasAlpha: false,
        bitsPerSample: depth, depth: depth > 8 ? "ushort" : "uchar"
      });
    }
    expect(retained).toEqual(buffered);
  });
}
