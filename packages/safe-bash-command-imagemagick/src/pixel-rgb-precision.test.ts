import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7 Q16-HDRI prints fractional RGB channels as percentages.

  it.each([
    { color: "#123456", options: ["-evaluate", "Multiply", "3"], format: "%[pixel:u]|%[fx:u.b]", expected: "srgb(21.1765%,61.1765%,101.176%)|1.01176" },
    { color: "#123456", options: [], format: "%[pixel:u]", expected: "srgb(18,52,86)" },
    { color: "#561234", options: ["-evaluate", "Multiply", "3"], format: "%[pixel:u]", expected: "srgb(101.176%,21.1765%,61.1765%)" },
    { color: "#345612", options: ["-evaluate", "Multiply", "3", "-alpha", "on"], format: "%[pixel:u]", expected: "srgba(61.1765%,101.176%,21.1765%,1)" },
    { color: "#123455", options: ["-evaluate", "Multiply", "3"], format: "%[pixel:u]", expected: "srgb(54,156,255)" },
    { options: [], format: "%[pixel:p{0,0}]", expected: "srgb(21.2656%,71.5158%,7.2186%)" },
    { options: ["-depth", "16"], format: "%[pixel:p{0,0}]", expected: "srgb(21.2656%,71.5158%,7.2186%)" },
    { options: ["-precision", "4"], format: "%[pixel:p{0,0}]", expected: "srgb(21.27%,71.52%,7.219%)" },
    { options: ["-alpha", "on"], format: "%[pixel:p{0,0}]", expected: "srgba(21.2656%,71.5158%,7.2186%,1)" },
    { options: [], format: "%[hex:p{0,0}]", expected: "3670B714127B" },
    { options: [], format: "%[fx:u.r],%[fx:u.g],%[fx:u.b]", expected: "0.212656,0.715158,0.072186" },
    { options: [], format: "%[pixel:1]", expected: "srgb(255,255,255)" }
  ])(`sync: preserves RGB precision with $options $format`, async ({ color, options, format, expected }) => {
    const args = ["-size", "1x1", ...(color ? [`xc:${color}`] : ["xc:red", "xc:lime", "xc:blue", "-combine"]), ...options, "-format", format, "info:"];

    let result;
    {
      result = runMagickCliSync(args, new Map());
    }
    expect(result).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
  });
