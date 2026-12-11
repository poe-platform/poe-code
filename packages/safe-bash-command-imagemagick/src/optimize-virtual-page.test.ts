import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

  for (const operation of ["OptimizeFrame", "OptimizePlus"]) {
    it.each([
      { page: "4x2+0+0", size: "2x1", error: "" },
      { page: "1x1+0+0", size: "2x1", error: "" },
      { page: "2x1+0+0", size: "2x1", error: "" },
      { page: "4x2+1+0", size: "2x1", error: "image pages are not coalesced" },
      { page: "1x1+0+1", size: "2x1", error: "image pages are not coalesced" },
      { page: "4x2+0+0", size: "1x1", error: operation === "OptimizePlus" ? "images are not the same size" : "image pages are not coalesced" },
    ])(`sync ${operation} validates raster sizes and offsets on $page ($size)`, async ({ page, size, error }) => {
      const args = ["-size", "2x1", "xc:red", "-size", size, "xc:blue", "-repage", page,
        "-layers", operation, "-format", "%wx%h %g %D;", "info:"];

      const result = runConvertCliSync(args, new Map());
      expect(result.exitCode).toBe(error ? 1 : 0);
      expect(result.stderr).toEqual(error ? expect.stringContaining(error) : "");
      expect(result.stdout).toBe(error ? "" : `2x1 ${page} None;2x1 ${page} None;`);
    });
  }
