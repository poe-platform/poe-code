import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, PNG24 inputs, -depth 8 rgba:-.

  it.each([
    { operation: "Threshold", expected: [0, 0, 255, 255] },
    { operation: "ThresholdBlack", expected: [0, 0, 220, 255] },
    { operation: "ThresholdWhite", expected: [25, 100, 255, 255] },
  ])(`sync: $operation handles samples below, equal to, and above the threshold`, async ({ operation, expected }) => {
      const input = await sharp(new Uint8Array([25, 100, 220]), { raw: { width: 1, height: 1, channels: 3 } }).png().toBuffer();
      const files = new Map([["/in.png", input]]);

      const args = ["/in.png", "-evaluate", operation, "25700", "/out.png"];
      const result = runConvertCliSync(args, files);
      expect(result).toMatchObject({ exitCode: 0 });
      const output = decodeImage(files.get("/out.png")!);
      expect([...output.data]).toEqual(expected);
  });
