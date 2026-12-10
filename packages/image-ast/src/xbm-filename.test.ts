import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import sharp, { decodeImage, encodeImage, type RgbaImage } from "./index.js";
import { encodeStoredImage } from "./image-encode.js";

const image: RgbaImage = { width: 1, height: 1, data: Uint8Array.of(0, 0, 0, 255),
  format: "raw", channels: 4, hasAlpha: false, space: "srgb", depth: "uchar", density: 72 };

it.each([undefined, "/icons/app-icon.xbm"])("names both XBM encoders from %s", async outputFilename => {
  const options = { format: "xbm" as const, ...(outputFilename === undefined ? {} : { outputFilename }) };
  const expected = encodeImage(image, options).data, chunks: Uint8Array[] = [];
  for await (const chunk of encodeStoredImage({ ...image, position: 0 }, {
    allocate() { throw new Error("Unexpected allocation"); },
    async read(position, length) { return image.data.slice(position, position + length); },
    async write() { throw new Error("Unexpected write"); },
  }, new AbortController().signal, options)) chunks.push(chunk);
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(expected));
  const name = outputFilename ? "app_icon" : "image";
  expect(new TextDecoder().decode(expected)).toContain(`#define ${name}_width 1\n#define ${name}_height 1\nstatic char ${name}_bits[]`);
  expect(decodeImage(expected).data).toEqual(image.data);
});

it("uses the file name without leaking it into buffer output", async () => {
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  const output = sharp(encodeImage(image, { format: "xbm" }).data, {
    filesystem: filesystem
  });
  await output.toFile("/app-icon.xbm");
  expect(new TextDecoder().decode(await readFuseFile(filesystem, "/app-icon.xbm"))).toContain("static char app_icon_bits[]");
  expect(new TextDecoder().decode(await output.toBuffer())).toContain("static char image_bits[]");
});
