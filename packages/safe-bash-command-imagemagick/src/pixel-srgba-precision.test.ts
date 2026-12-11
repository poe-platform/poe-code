import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7 Q16-HDRI uses significant digits for sRGBA alpha.

  it.each([
    { precision: [], color: "#d0502801", alpha: "0.00392157" },
    { precision: ["-precision", "8"], color: "#d0502801", alpha: "0.0039215686" },
    { precision: ["-precision", "8"], color: "#d0502880", alpha: "0.50196078" },
    { precision: [], color: "#d0502880", alpha: "0.501961" },
    { precision: ["-precision", "3"], color: "#d0502880", alpha: "0.502" },
    { precision: ["-precision", "8"], color: "#d05028ff", alpha: "1" }
  ])(`sync: formats sRGBA $color with $precision`, async ({ precision, color, alpha }) => {
    const args = [`xc:${color}`, ...precision, "-format", "%[pixel:p{0,0}]|%[fx:p{0,0}.a]", "info:"];

    let result;
    {
      result = runMagickCliSync(args, new Map());
    }
    expect(result).toEqual({ exitCode: 0, stdout: `srgba(208,80,40,${alpha})|${alpha}`, stderr: "" });
  });
