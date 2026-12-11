import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

import { decodeImage, readImageMetadata } from "@poe-code/image-ast/portable";
import { runMagickCliSync } from "./index.js";

const input = readFileSync(new URL("./fixtures/image-ast/tiff/16bit.MM.cropped.tif", import.meta.url));
// Native ImageMagick identifies DocumentName and retains it as PNG text.
const document = "12bit.MM.cropped.tif";
const format = "%[tiff:document]|%w|%h|%z|%[tiff:endian]|%[tiff:rows-per-strip]";

it("reads DocumentName in TIFF metadata and decoded pixels", () => {
  expect(readImageMetadata(input).properties?.["tiff:document"]).toBe(document);
  const image = decodeImage(input);
  expect(image.properties?.["tiff:document"]).toBe(document);
  expect(image).toMatchObject({ width: 64, height: 64, depth: "ushort", resolution: { x: 72, y: 72, unit: "inch" } });
  // This uncompressed big-endian fixture stores one 16-bit gray sample per pixel.
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const rgba = Uint16Array.from({ length: 64 * 64 * 4 }, (_, i) => i % 4 === 3 ? 65535 : view.getUint16(8 + Math.floor(i / 4) * 2));
  expect(image.data16).toEqual(rgba);
});

  it(`identifies TIFF DocumentName and retains it through PNG conversion (sync)`, async () => {
    const files = new Map<string, Uint8Array>([["/input.tif", input]]);

    const run = async (args: string[]) => {
      return runMagickCliSync(args, files);
    };
    for (const ping of [false, true]) {
      expect(await run(["identify", ...(ping ? ["-ping"] : []), "-format", format, "/input.tif"]))
        .toMatchObject({ exitCode: 0, stdout: `${document}|64|64|16|msb|64`, stderr: "" });
    }
    const original = decodeImage(input);
    for (const strip of [false, true]) {
      expect(await run(["/input.tif", ...(strip ? ["-strip"] : []), "/output.png"]))
        .toMatchObject({ exitCode: 0, stderr: "" });
      const output = files.get("/output.png")!;
      const metadata = readImageMetadata(output);
      expect(metadata.properties?.["tiff:document"]).toBe(strip ? undefined : document);
      if (!strip) {
        expect(metadata.resolution).toEqual({ x: 2834, y: 2834, unit: "meter" });
        expect(await run(["identify", "-format", "%[tiff:document]", "/output.png"]))
          .toMatchObject({ exitCode: 0, stdout: document, stderr: "" });
      }
      expect(decodeImage(output).data16).toEqual(original.data16);
    }
  });
