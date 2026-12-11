import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-31 Q16-HDRI, PNG24 inputs, -depth 8 rgba:-.

  it.each([
    { value: "0", expected: [25, 100, 220, 255] },
    { value: "65535", expected: [25, 100, 220, 255] },
    { value: "65536", expected: [25, 100, 220, 255] },
    { value: "131072", expected: [25, 100, 220, 255] },
    { value: "-65536", expected: [25, 100, 220, 255] },
    { value: "257", expected: [26, 101, 221, 255] },
    { value: "-257", expected: [24, 99, 219, 255] },
    { value: "100%", expected: [25, 100, 220, 255] },
    { value: "50%", expected: [153, 228, 92, 255] },
    { value: "-50%", expected: [153, 228, 92, 255] },
    { value: "65536.5", expected: [25, 100, 220, 255] },
  ])(`sync: AddModulus $value wraps in Q16 units`, async ({ value, expected }) => {
      const input = await sharp(new Uint8Array([25, 100, 220]), { raw: { width: 1, height: 1, channels: 3 } }).png().toBuffer();
      const files = new Map([["/in.png", input]]);

      const args = ["/in.png", "-evaluate", "AddModulus", value, "/out.png"];
      const result = runConvertCliSync(args, files);
      expect(result).toMatchObject({ exitCode: 0 });
      const output = decodeImage(files.get("/out.png")!);
      expect([...output.data]).toEqual(expected);
  });
