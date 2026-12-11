import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7 Q16-HDRI uses significant digits for CMYK inks and alpha.

  it.each([
    { precision: [], color: "#abcdef", expected: "cmyk(72.5523,36.2762,0,16)" },
    { precision: ["-precision", "3"], color: "#abcdef", expected: "cmyk(72.6,36.3,0,16)" },
    { precision: ["-precision", "9"], color: "#abcdef", expected: "cmyk(72.5523012,36.2761506,0,16)" },
    { precision: [], color: "#abcdef80", expected: "cmyka(72.5523,36.2762,0,16,0.501961)" },
    { precision: ["-precision", "3"], color: "#abcdef80", expected: "cmyka(72.6,36.3,0,16,0.502)" },
    { precision: ["-precision", "9"], color: "#abcdef80", expected: "cmyka(72.5523012,36.2761506,0,16,0.501960784)" },
    { precision: ["-precision", "3"], color: "red", expected: "cmyk(0,255,255,0)" },
    { precision: ["-precision", "9"], color: "red", expected: "cmyk(0,255,255,0)" }
  ])(`sync: formats CMYK $color with $precision`, async ({ precision, color, expected }) => {
    const args = [`xc:${color}`, "-colorspace", "CMYK", ...precision, "-format", "%[pixel:p{0,0}]", "info:"];

    let result;
    {
      result = runMagickCliSync(args, new Map());
    }
    expect(result).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
  });
