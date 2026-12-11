import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

  it.each([
    ["xc:red", "XC"],
    ["canvas:red", "CANVAS"],
    ["gradient:red-blue", "GRADIENT"],
    ["radial-gradient:red-blue", "RADIAL-GRADIENT"],
    ["pattern:checkerboard", "PATTERN"],
    ["/red.ppm", "PPM"],
  ])(`sync: preserves %m and %[magick] for %s`, async (input, format) => {
    const files = new Map([["/red.ppm", new TextEncoder().encode("P3\n3 1\n255\n255 0 0 255 0 0 255 0 0\n")]]);

    const argv = ["-size", "3x2", input, "-format", "%m|%[magick]", "info:"];

    const result = runConvertCliSync(argv, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(`${format}|${format}`);
  });
