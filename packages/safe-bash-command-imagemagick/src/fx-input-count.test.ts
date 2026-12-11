import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

  for (const count of [1, 2, 3]) {
    it.each([false, true])(`sync: n counts ${count} input images, red only: %s`, async redOnly => {
      const input = encodeImage({ width: 2, height: 1, data: Uint8Array.from([16, 32, 48, 255, 64, 80, 96, 255]), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: false }, { format: "png", forceOpaque: true }).data;
      const files = new Map([["/input.png", input]]);

      const args = [...Array<string>(count).fill("/input.png"), ...(redOnly ? ["-channel", "R"] : []), "-fx", "n/4", "/out.png"];

      const result = runConvertCliSync(args, files);
      expect(result.exitCode).toBe(0);
      const output = files.get("/out.png")!;
      const value = Math.round(count / 4 * 255);
      expect(Array.from(decodeImage(output).data)).toEqual(redOnly
        ? [value, 32, 48, 255, value, 80, 96, 255]
        : [value, value, value, 255, value, value, value, 255]);
    });
  }
