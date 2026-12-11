import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, -depth 8 rgba:out.

  for (const operation of ["composite", "extent"] as const) {
    it.each([
      { amount: undefined, rgba: "328089e0" },
      { amount: "100x100", rgba: "328089e0" },
      { amount: "50", rgba: "32808970" },
      { amount: "25x75", rgba: "2a806768" },
    ])(`Blend sync ${operation} args=$amount matches native opacity`, async ({ amount, rgba }) => {
      const settings = ["-compose", "Blend", ...(amount === undefined ? [] : ["-define", `compose:args=${amount}`])];
      const args = [...(operation === "composite"
        ? ["xc:#20804060", "xc:#4080c080", ...settings, "-composite"]
        : ["-size", "4x3", "xc:#4080c080", "-background", "#20804060", ...settings,
          "-extent", "4x3", "+repage", "-crop", "1x1+0+0"]), "-depth", "8", "rgba:/out"];

      const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

      const result = runMagickCliSync(args, files);
      expect({ exitCode: result.exitCode, stderr: result.stderr })
        .toEqual({ exitCode: 0, stderr: "" });
      const output = files.get("/out")!;
      expect(Buffer.from(output).toString("hex")).toBe(rgba);
    });
  }
