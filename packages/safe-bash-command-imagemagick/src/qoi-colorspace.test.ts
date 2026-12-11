import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2 Q16-HDRI: linear 128/64/32 becomes sRGB 188/137/99.

  for (const flag of [0, 1]) for (const convert of [false, true]) {
    it(`honors QOI colorspace ${flag}, convert=${convert}, sync`, async () => {
      const input = Buffer.from("716f696600000001000000010301fe8040200000000000000001", "hex");
      input[13] = flag;
      const files = new Map<string, Uint8Array>([["/in.qoi", input]]);

      const args = ["/in.qoi", "-format", "%[colorspace]", "-write", "info:",
        ...(convert ? ["-colorspace", "sRGB"] : []), "-depth", "8", "rgba:/out.rgba"];
      const expectedSpace = flag === 1 ? "RGB" : "sRGB";
      {
        const result = runMagickCliSync(args, files);
        expect(result).toEqual({ exitCode: 0, stdout: expectedSpace, stderr: "" });
      }
      const output = files.get("/out.rgba")!;
      expect(Buffer.from(output).toString("hex")).toBe(flag === 1 && convert ? "bc8963ff" : "804020ff");
    });
  }
