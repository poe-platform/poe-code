import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: magick tile.xbm -depth 8 gray:-.

  it.each(["width-first", "height-first"])(`matches XBM dimension order acceptance (sync, %s)`, async order => {
    const header = order === "width-first" ? "#define tile_width 9\n#define tile_height 2" : "#define tile_height 2\n#define tile_width 9";
    const input = new TextEncoder().encode(`${header}\nstatic unsigned char tile_bits[] = { 0x81, 0x01, 0x02, 0x00 };`);
    const files = new Map([["/tile.xbm", input]]);

    const args = ["/tile.xbm", "-depth", "8", "gray:-"];

    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(order === "width-first" ? 0 : 1);
    expect(Buffer.from(result.stdoutBytes ?? result.stdout).toString("hex")).toBe(order === "width-first" ? "00ffffffffffff0000ff00ffffffffffffff" : "");
    if (order === "width-first") expect(result.stderr).toBe("");
    else expect(result.stderr).toContain("improper image header");
  });
