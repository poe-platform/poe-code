import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

  for (const target of ["info:", "info:-", "info:/result.txt"]) {
    it.each([
      { format: "%w", expected: "32" },
      { format: "%w\\n", expected: "3\n2\n" },
      { format: "", expected: "" },
      { format: undefined, expected: "/tile.ppm[0] PPM 3x2 3x2+0+0 8-bit sRGB 67B 0.000u 0:00.000\n/solid.ppm[1] PPM 2x1 2x1+0+0 8-bit sRGB 32B 0.000u 0:00.000\n" }
    ])(`sync ${target} preserves INFO format bytes ($format)`, async ({ format, expected }) => {
      const files = new Map<string, Uint8Array>([
        ["/tile.ppm", new TextEncoder().encode("P3\n3 2\n255\n255 0 0  0 255 0  0 0 255\n0 0 0  255 255 255  128 64 32\n")],
        ["/solid.ppm", new TextEncoder().encode("P3\n2 1\n255\n64 96 128  64 96 128\n")]
      ]);

      const args = ["/tile.ppm", "/solid.ppm", ...(format === undefined ? [] : ["-format", format]), target];

      const result = runMagickCliSync(args, files);
      const fileOutput = target === "info:/result.txt";
      expect(result).toEqual({ exitCode: 0, stdout: fileOutput ? "" : expected, stderr: "" });
      if (fileOutput) expect(new TextDecoder().decode(files.get("/result.txt"))).toBe(expected);
    });
  }
