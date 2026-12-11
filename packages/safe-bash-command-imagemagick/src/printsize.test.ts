import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runIdentifyCliSync, runMagickCliSync } from "./index.js";

const tile = new TextEncoder().encode("P3\n3 2\n255\n255 0 0  0 255 0  0 0 255\n0 0 0  255 255 255  128 64 32\n");
const placed = encodeImage({ ...decodeImage(tile), resolution: { x: 3937, y: 7874, unit: "meter" },
  virtualCanvas: { width: 9, height: 7, x: 2, y: 1 } }, { format: "png" }).data;

  for (const prefix of ["", "fx:"]) {
    it.each([
      { filename: "/tile.ppm", input: tile, expected: "3e+12|2e+12" },
      { filename: "/placed.png", input: placed, expected: "0.0762002|0.0254001" }
    ])(`sync: ${prefix}printsize uses raster dimensions and each resolution axis ($filename)`, async ({ filename, input, expected }) => {
      // Expected values verified against ImageMagick 7.1.2-35 Q16-HDRI.
      const files = new Map([[filename, input]]);

      const args = ["-format", `%[${prefix}printsize.x]|%[${prefix}printsize.y]`, filename];

      const result = runIdentifyCliSync(args, files);
      expect(result).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
    });
  }

  it.each([
    { density: "100x200", expected: "0.03|0.01|0.03|0.01" },
    { density: "0x200", expected: "3e+12|0.01|3e+12|0.01" },
    { density: "100x0", expected: "0.03|2e+12|0.03|2e+12" }
  ])(`sync: printsize follows density edits before info output ($density)`, async ({ density, expected }) => {
    const files = new Map([["/tile.ppm", tile]]);

    const args = ["/tile.ppm", "-units", "PixelsPerInch", "-density", density, "-repage", "9x7+2+1",
      "-format", "%[printsize.x]|%[printsize.y]|%[fx:printsize.x]|%[fx:printsize.y]", "info:"];

    const result = runMagickCliSync(args, files);
    expect(result).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
  });

  it(`sync: pixel FX can calculate the ratio of physical dimensions`, async () => {
    const files = new Map([["/placed.png", placed]]);

    const args = ["/placed.png", "-fx", "printsize.y/printsize.x", "/out.png"];
    const result = runMagickCliSync(args, files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const output = decodeImage(files.get("/out.png")!);
    expect([...output.data]).toEqual(Array.from({ length: 6 }, () => [85, 85, 85, 255]).flat());
  });
