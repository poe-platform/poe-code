import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const methods = ["TrimBounds", "Coalesce", "Dispose", "CompareAny", "CompareOverlay", "CompareClear", "OptimizeTransparency", "RemoveDups", "RemoveZero", "OptimizePlus", "OptimizeFrame", "Optimize"];

  for (const ordering of ["empty", "deleted", "valid"] as const) {
    it.each(methods)(`sync handles ${ordering} image list for -layers %s`, async method => {
      const before = ordering === "deleted" ? ["xc:blue", "-delete", "0"] : ordering === "valid" ? ["xc:red"] : [];
      const args = [...before, "-layers", method, ...(ordering === "valid" ? [] : ["xc:red"]), "-depth", "8", "rgba:out"];
      const keep = new TextEncoder().encode("KEEP");
      const files = new Map([["out", keep]]);

      const result = runMagickCliSync(args, files);
      expect(result.exitCode).toBe(ordering === "valid" ? 0 : 1);
      if (ordering !== "valid") expect(result.stderr).toContain("no images found for operation '-layers'");
      const output = files.get("out");
      expect(output).toEqual(ordering === "valid" ? new Uint8Array([255, 0, 0, 255]) : keep);
    });
  }
