import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

  for (const [width, words, blackPixels] of [
    [13, "0x1001, 0x0100", [0, 12, 21]],
    [8, "0xff01, 0xff80", [0, 15]],
    [17, "0x8001, 0xffff, 0x0100, 0xfffe", [0, 15, 16, 25]]
  ] as const) {
    it(`reads word-padded X10 XBM scanlines (sync, width=${width})`, async () => {
      const input = new TextEncoder().encode(`#define cur_width ${width}\n#define cur_height 2\nstatic short cur_bits[] = { ${words} };`);
      const files = new Map([["/cur.xbm", input]]);

      const args = ["/cur.xbm", "-depth", "8", "gray:/out.raw"];
      {
        expect(runConvertCliSync(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      }
      const output = files.get("/out.raw")!;
      expect([...output]).toEqual(Array.from({ length: width * 2 }, (_, index) => (blackPixels as readonly number[]).includes(index) ? 0 : 255));
    });
  }
