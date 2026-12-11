import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

for (const width of [11, 259]) {
  const raster = width === 11 ? Buffer.from("a52058e0f040".repeat(4), "hex")
    : Buffer.from(Array.from({ length: 33 * 12 }, (_, i) => i % 33 < 32 ? ((i % 33) * 13 + Math.floor(i / 33) * 29 + 5) % 256 : 160));
  const input = Buffer.concat([Buffer.from(`P4\n${width} 12\n`), raster]);
  // Full native ImageMagick OTB output: header followed by MSB-first, byte-padded rows.
  const expected = Buffer.concat([Buffer.from(width === 11 ? "000b0c01" : "100103000c01", "hex"), raster]);

    for (const output of ["/out.otb", "OTB:/out.bin"]) {
      it(`writes native OTB bytes (${width}px, sync, ${output})`, async () => {
        const files = new Map<string, Uint8Array>([["/in.pbm", input]]);

        const args = ["/in.pbm", "-write", output, "/control.pbm"];
        {
          expect(runConvertCliSync(args, files))
            .toEqual({ exitCode: 0, stdout: "", stderr: "" });
        }
        const path = output.startsWith("OTB:") ? output.slice(4) : output;
        const bytes = files.get(path)!;
        expect(Buffer.from(bytes)).toEqual(expected);
        const control = files.get("/control.pbm")!;
        expect(Buffer.from(control).subarray(-raster.length)).toEqual(raster);
      });
    }
    it(`selects OTB for the final output (${width}px, sync)`, async () => {
      const files = new Map<string, Uint8Array>([["/in.pbm", input]]);

      const args = ["/in.pbm", "/out.otb"];
      const result = runConvertCliSync(args, files);
      expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect(Buffer.from(files.get("/out.otb")!)).toEqual(expected);
    });

}
