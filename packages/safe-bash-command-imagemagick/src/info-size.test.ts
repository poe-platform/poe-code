import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const tile = new TextEncoder().encode("P3\n3 2\n255\n255 0 0  0 255 0  0 0 255\n0 0 0  255 255 255  128 64 32\n");
const format = "%[size]|%b|%B\n";

  it.each([
    { args: ["/tile.ppm", "-format", format, "info:"], expected: "0B|67B|67\n" },
    { args: ["/tile.ppm", "-resize", "1x1!", "-format", format, "info:"], expected: "0B|67B|67\n" },
    { args: ["/tile.ppm", "/tile.ppm", "-format", format, "info:/sizes.txt"], expected: "0B|67B|67\n0B|67B|67\n" },
    { args: ["identify", "-format", format, "/tile.ppm"], expected: "67B|67B|67\n" },
    { args: ["/tile.ppm", "-set", "label", format, "-format", "%l", "info:"], expected: "67B|67B|67\n" }
  ])(`sync: resolves size in its formatting context ($args)`, async ({ args, expected }) => {
    const files = new Map([["/tile.ppm", tile]]);

    const result = runMagickCliSync(args, files);
    const outputFile = args.at(-1) === "info:/sizes.txt";
    expect(result).toEqual({ exitCode: 0, stdout: outputFile ? "" : expected, stderr: "" });
    if (outputFile) {
      const bytes = files.get("/sizes.txt");
      expect(new TextDecoder().decode(bytes)).toBe(expected);
    }
  });
