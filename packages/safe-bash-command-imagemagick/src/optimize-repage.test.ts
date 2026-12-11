import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

  for (const operation of ["OptimizeFrame", "OptimizePlus"]) {
    it.each([{ page: [] }, { page: ["+repage"] }, { page: ["-repage", "2x1+0+0"] }])(`sync ${operation} restores the frame canvas ($page)`, async ({ page }) => {

      const args = ["-size", "2x1", "xc:red", "xc:blue", ...page, "-layers", operation, "-format", "%wx%h %g %D;", "info:"];

      const result = runConvertCliSync(args, new Map());
      expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "2x1 2x1+0+0 None;2x1 2x1+0+0 None;" });
    });
  }
