import { decodeImage } from "@poe-code/image-ast";

import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

const colors: Record<string, number[]> = {
  R: [255, 0, 0], G: [0, 255, 0], B: [0, 0, 255], Y: [255, 255, 0],
  K: [0, 0, 0], W: [255, 255, 255], C: [0, 255, 255], M: [255, 0, 255]
};

// Complete pixel grids captured from ImageMagick 7.1.2-35 Q16-HDRI.

  it.each([
    { inputs: ["a.ppm", "-rotate", "90", "b.ppm"], grid: "YBCKGRMW" },
    { inputs: ["a.ppm", "-rotate", "180", "b.ppm"], grid: "RGMCBYWK" },
    { inputs: ["-rotate", "90", "a.ppm", "b.ppm"], grid: "BRCKYGMW" },
    { inputs: ["a.ppm", "b.ppm", "-rotate", "90"], grid: "BRCKYGMW" }
  ])(`matches montage rotation placement via sync: $inputs`, async ({ inputs, grid }) => {

    const files = new Map<string, Uint8Array>();
    for (const [name, pixels] of [["a.ppm", "RGBY"], ["b.ppm", "KWCM"]]) {
      const bytes = new Uint8Array([...new TextEncoder().encode("P6\n2 2\n255\n"),
        ...Array.from(pixels!, color => colors[color]!).flat()]);
      files.set(name!, bytes);

    }
    const args = ["-geometry", "+0+0", "-tile", "2x1", ...inputs, "-depth", "8", "ppm:-"];
    let output: Uint8Array;
    {
      const result = runMontageCliSync(args, files);
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      output = result.stdoutBytes!;
    }
    const actual = decodeImage(output);
    expect([actual.width, actual.height]).toEqual([4, 2]);
    expect(actual.data).toEqual(new Uint8Array(Array.from(grid, color => [...colors[color]!, 255]).flat()));
  });
