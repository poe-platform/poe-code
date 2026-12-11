import { decodeImage } from "@poe-code/image-ast/portable";

import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

{

  async function run(options: string[], destination: string) {
    const files = new Map<string, Uint8Array>();

    const args = ["xc:red", "xc:blue", "-tile", "2x1", "-geometry", "+0+0", "-depth", "8", ...options, destination];

    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    return destination === "tiff:-" ? result.stdoutBytes!
      : files.get(destination)!;
  }

  for (const destination of ["tiff:-", "/result.tif"]) {
    it.each([
      { options: [], bits: [8, 8, 8], photometric: 2, pixels: "ff0000ff0000ffff" },
      { options: ["-type", "Grayscale"], bits: [8], photometric: 1, pixels: "363636ff121212ff" },
      { options: ["-colorspace", "Gray"], bits: [8], photometric: 1, pixels: "363636ff121212ff" }
    ])(`sync stores $options with matching TIFF tags and pixels in ${destination}`, async ({ options, bits, photometric, pixels }) => {
      const bytes = await run(options, destination);
      // Native ImageMagick 7.1.2-35: one 8-bit BlackIsZero sample for either gray option.
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const little = bytes[0] === 73, ifd = view.getUint32(4, little);
      const tags = new Map<number, number[]>();
      for (let index = 0; index < view.getUint16(ifd, little); index++) {
        const entry = ifd + 2 + index * 12, tag = view.getUint16(entry, little);
        if (![258, 262, 277].includes(tag)) continue;
        expect(view.getUint16(entry + 2, little)).toBe(3);
        const count = view.getUint32(entry + 4, little);
        const offset = count * 2 <= 4 ? entry + 8 : view.getUint32(entry + 8, little);
        tags.set(tag, Array.from({ length: count }, (_, sample) => view.getUint16(offset + sample * 2, little)));
      }
      expect(tags.get(258)).toEqual(bits);
      expect(tags.get(262)).toEqual([photometric]);
      expect(tags.get(277)).toEqual([bits.length]);
      const image = decodeImage(bytes);
      expect(image).toMatchObject({ width: 2, height: 1, channels: bits.length, hasAlpha: false });
      expect(Buffer.from(image.data).toString("hex")).toBe(pixels);
    });
  }

}
