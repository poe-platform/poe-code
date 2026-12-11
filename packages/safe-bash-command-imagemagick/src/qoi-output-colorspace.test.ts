import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

  for (const alpha of [false, true]) {
    for (const { name, options, linear } of [
      { name: "sRGB", options: [], linear: false },
      { name: "RGB", options: ["-colorspace", "RGB"], linear: true },
      { name: "scRGB", options: ["-colorspace", "scRGB"], linear: true },
      { name: "converted back to sRGB", options: ["-colorspace", "RGB", "-colorspace", "sRGB"], linear: false },
    ]) {
      it(`writes the native QOI colorspace and samples: ${name}, alpha=${alpha}, sync`, async () => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "1x1", alpha ? "xc:#80402080" : "xc:#804020", ...options, "/out.qoi"];
        let bytes: Uint8Array;
        {
          const result = runConvertCliSync(args, files);
          expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
          bytes = files.get("/out.qoi")!;
        }
        // Native ImageMagick Q16-HDRI output, compared without using the QOI reader.
        const expected = `716f69660000000100000001${alpha ? "04" : "03"}${linear ? "01" : "00"}${alpha ? "ff" : "fe"}${linear ? "370d04" : "804020"}${alpha ? "80" : ""}0000000000000001`;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
      });
    }
  }
