import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35: display defaults do not become PNG pHYs metadata.

  for (const placement of ["before", "after"]) {
    it.each([
      { units: "PixelsPerCentimeter", density: "x50", display: "28.346456692913385/50", physical: undefined },
      { units: "PixelsPerCentimeter", density: "100x0", display: "100/28.346456692913385", physical: undefined },
      { units: "PixelsPerInch", density: "0x50", display: "72/50", physical: undefined },
      { units: "PixelsPerCentimeter", density: "100x50", display: "100/50", physical: [10000, 5000, 1] },
      { units: "Undefined", density: undefined, display: "72/72", physical: undefined },
    ])(`keeps $density display separate from PNG resolution (sync, ${placement} input)`, async ({ units, density, display, physical }) => {

      const files = new Map<string, Uint8Array>();
      const settings = ["-units", units, ...(density === undefined ? [] : ["-density", density])];
      const args = [...(placement === "before" ? settings : []), "xc:red",
        ...(placement === "after" ? settings : []), "-write", "PNG24:/out.png", "-format", "%x/%y/%U", "info:-"];

      const result = runConvertCliSync(args, files);
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      expect.soft(result.stdout).toBe(`${display}/${units}`);
      const output = files.get("/out.png")!;
      let resolution: number[] | undefined;
      for (let offset = 8; offset + 12 <= output.length;) {
        const view = new DataView(output.buffer, output.byteOffset + offset);
        const length = view.getUint32(0);
        if (new TextDecoder().decode(output.subarray(offset + 4, offset + 8)) === "pHYs") {
          resolution = [view.getUint32(8), view.getUint32(12), view.getUint8(16)];
        }
        offset += length + 12;
      }
      expect(resolution).toEqual(physical);
    });
  }
