import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

  for (const rle of [false, true]) {
    for (const write of [false, true]) {
      for (const compression of [undefined, "None", "RLE"]) {
        it(`preserves TGA compression and pixels (sync, rle=${rle}, override=${compression}, write=${write})`, async () => {
          // Independent 24-bit truecolor fixture: RGB (10,20,30), (90,110,130).
          const header = new Uint8Array(18);
          header[2] = rle ? 10 : 2; header[12] = 2; header[14] = 1; header[16] = 24;
          const bytes = Uint8Array.from([...header, ...(rle ? [1] : []), 30, 20, 10, 130, 110, 90]);
          const files = new Map([["/in.tga", bytes]]);

          const args = ["/in.tga", ...(compression ? ["-compress", compression] : []),
            ...(write ? ["-write", "/out.tga", "-format", "%C|%[compression]", "info:"] : ["/out.tga"])];

          const result = runConvertCliSync(args, files);
          expect(result.exitCode).toBe(0);
          const expected = compression ?? (rle ? "RLE" : "None");
          expect(result.stdout).toBe(write ? `${expected}|${expected}` : "");
          expect(result.stderr).toBe("");
          const output = files.get("/out.tga")!;
          expect(output[2]).toBe(expected === "RLE" ? 10 : 2);
          expect(decodeImage(output).data).toEqual(Uint8Array.from([10, 20, 30, 255, 90, 110, 130, 255]));
        });
      }
    }
  }
