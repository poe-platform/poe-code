import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 rejects the const declaration with no output.

  it.each(["", "const "])(`matches native XBM declaration acceptance (sync, %s)`, async qualifier => {
    const input = new TextEncoder().encode(`#define tile_width 9\n#define tile_height 2\nstatic ${qualifier}unsigned char tile_bits[] = { 0x81, 0x01, 0x02, 0x00 };`);
    const files = new Map([["/tile.xbm", input]]);

    {
      const args = ["/tile.xbm", "-depth", "8", "gray:/out.raw"];
      const result = runConvertCliSync(args, files);
      expect(result.exitCode).toBe(qualifier ? 1 : 0);
      expect(result.stdout).toBe("");
      if (qualifier) {
        expect(result.stderr).toContain("improper image header");
        expect(files.has("/out.raw")).toBe(false);
      } else {
        expect(result.stderr).toBe("");
        const output = files.get("/out.raw")!;
        expect(Buffer.from(output).toString("hex")).toBe("00ffffffffffff0000ff00ffffffffffffff");
      }
    }
  });
