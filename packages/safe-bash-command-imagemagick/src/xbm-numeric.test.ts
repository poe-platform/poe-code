import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: magick tile.xbm -depth 8 gray:-.

  it.each([
    ["0x81, 0x01, 0x02, 0x00", "00ffffffffffff0000ff00ffffffffffffff"],
    ["129, 1, 2, 0", "00ffff00ff00ffff00ff00ffffffffffffff"],
    ["0201, 01, 02, 00", "00ffffffffffffff00ff00ffffffffffffff"]
  ])(`reads XBM numeric tokens as hexadecimal (sync, %s)`, async (values, expected) => {
    const input = new TextEncoder().encode(`#define tile_width 9\n#define tile_height 2\nstatic unsigned char tile_bits[] = { ${values} };`);
    const files = new Map([["/tile.xbm", input]]);

    const args = ["/tile.xbm", "-depth", "8", "gray:/out.raw"];
    {
      expect(runConvertCliSync(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      const output = files.get("/out.raw")!;
      expect(Buffer.from(output).toString("hex")).toBe(expected);
    }
  });
