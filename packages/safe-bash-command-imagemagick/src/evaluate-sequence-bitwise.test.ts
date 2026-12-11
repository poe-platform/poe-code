import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, PNG24 inputs, -depth 8 rgba:-.

  for (const { operation, combined } of [
    { operation: "And", combined: [0, 0, 32, 255] },
    { operation: "Or", combined: [244, 124, 172, 255] },
    { operation: "Xor", combined: [212, 20, 164, 255] },
  ]) {
    it.each([
      { count: 1, expected: [36, 104, 172, 255] },
      { count: 3, expected: combined },
    ])(`sync: ${operation} with $count inputs matches native`, async ({ count, expected }) => {
      const files = new Map<string, Uint8Array>();

      const paths: string[] = [];
      for (const pixel of [[36, 104, 172], [176, 76, 40], [64, 48, 32]].slice(0, count)) {
        const path = `/input${paths.length}.png`;
        const bytes = await sharp(new Uint8Array(pixel), { raw: { width: 1, height: 1, channels: 3 } }).png().toBuffer();
        files.set(path, bytes);

        paths.push(path);
      }
      const args = [...paths, "-evaluate-sequence", operation, "/out.png"];
      const result = runConvertCliSync(args, files);
      expect(result).toMatchObject({ exitCode: 0 });
      const output = decodeImage(files.get("/out.png")!);
      expect([...output.data]).toEqual(expected);
    });
  }
