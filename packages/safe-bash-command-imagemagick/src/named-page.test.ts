import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

  for (const option of ["-page", "-set", "-repage"] as const) {
    it.each([
      ["A4-1+2", 595, 842, -1, 2],
      ["A4", 595, 842, 0, 0],
      ["Letter+3-1", 612, 792, 3, -1],
      ["a5+4+8", 420, 595, 4, 8],
      ["Legal", 612, 1008, 0, 0],
      ["lettersmall", 612, 792, 0, 0],
      ["A4small", 595, 842, 0, 0],
      ["595x842-1+2", 595, 842, -1, 2],
    ] as const)(`sync ${option} paper geometry %s`, async (geometry, width, height, x, y) => {
      const pixels = Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0, 0, 255, 255, 255, 0, 255]);
      const input = await sharp(pixels, { raw: { width: 3, height: 2, channels: 3 } }).png().toBuffer();
      const keep = new TextEncoder().encode("KEEP");
      const files = new Map([["/input.png", input], ["/out.png", keep]]);

      const options = [option, ...(option === "-set" ? ["page"] : []), geometry];
      const args = [...(option === "-page" ? [...options, "/input.png"] : ["/input.png", ...options]), "-write", "PNG32:/out.png", "-format", "%wx%h|%g", "info:"];

      const result = runConvertCliSync(args, files);
      const rejects = option === "-repage" && geometry !== "595x842-1+2";
      expect(result.exitCode).toBe(rejects ? 1 : 0);
      const output = files.get("/out.png")!;
      if (rejects) { expect(output).toEqual(keep); return; }
      expect(result.stdout).toBe(`3x2|${width}x${height}${x < 0 ? x : `+${x}`}${y < 0 ? y : `+${y}`}`);
      const decoded = decodeImage(output);
      expect([decoded.width, decoded.height]).toEqual([3, 2]);
      expect(decoded.virtualCanvas).toEqual({ width, height, x, y });
      expect(decoded.data).toEqual(decodeImage(input).data);
    });
  }
