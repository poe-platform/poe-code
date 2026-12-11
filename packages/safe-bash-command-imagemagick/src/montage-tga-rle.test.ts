import { decodeImage } from "@poe-code/image-ast/portable";

import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

{

  async function run(options: string[], destination: string) {
    const files = new Map<string, Uint8Array>();

    const args = ["xc:red", "xc:lime", "xc:blue", "xc:white", "-tile", "2x2", "-geometry", "+0+0", ...options, destination];

    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    return destination === "tga:-" ? result.stdoutBytes!
      : files.get(destination)!;
  }

  for (const destination of ["tga:-", "/result.tga"]) {
    it.each([
      { options: ["-compress", "RLE"], type: 10, depth: 24, payload: "010000ff00ff0001ff0000ffffff", pixels: "ff0000ff00ff00ff0000ffffffffffff" },
      { options: ["-type", "Grayscale", "-compress", "rLe"], type: 11, depth: 8, payload: "0136b60112ff", pixels: "363636ffb6b6b6ff121212ffffffffff" },
      { options: [], type: 2, depth: 24, payload: "0000ff00ff00ff0000ffffff", pixels: "ff0000ff00ff00ff0000ffffffffffff" },
      { options: ["-compress", "RLE", "-compress", "None"], type: 2, depth: 24, payload: "0000ff00ff00ff0000ffffff", pixels: "ff0000ff00ff00ff0000ffffffffffff" },
      { options: ["-compress", "RLE", "+compress"], type: 2, depth: 24, payload: "0000ff00ff00ff0000ffffff", pixels: "ff0000ff00ff00ff0000ffffffffffff" }
    ])(`sync stores $options with native TGA headers and pixels in ${destination}`, async ({ options, type, depth, payload, pixels }) => {
      const bytes = await run(options, destination);
      // Native ImageMagick 7.1.2-35: top-left origin, one 8-bit sample for gray sheets.
      expect(Array.from(bytes.subarray(0, 18))).toEqual([
        0, 0, type, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 2, 0, depth, 0x20
      ]);
      expect(Buffer.from(bytes.subarray(18)).toString("hex")).toBe(payload);
      const image = decodeImage(bytes);
      expect(image).toMatchObject({ width: 2, height: 2, channels: depth / 8, hasAlpha: false });
      expect(Buffer.from(image.data).toString("hex")).toBe(pixels);
    });
  }

}
