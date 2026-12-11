import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

  for (const color of ["#ff000000", "#ff000080", "red"]) {
    for (const dither of [[], ["-dither", "FloydSteinberg"], ["+dither"]]) {
      it(`preserves visible GIF color with alpha off: sync, ${color}, ${dither}`, async () => {

        const files = new Map<string, Uint8Array>();
        const args = [
          `xc:${color}`, "-alpha", "off", ...dither,
          "-write", "/copy.gif", "-depth", "8", "-write", "/visible.rgba", "/out.gif"
        ];
        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        for (const path of ["/copy.gif", "/out.gif", "/visible.rgba"]) {
          const bytes = files.get(path)!;
          expect(Array.from(path.endsWith(".gif") ? decodeImage(bytes).data : bytes)).toEqual([
            255, 0, 0, 255
          ]);
        }
      });
    }
  }
