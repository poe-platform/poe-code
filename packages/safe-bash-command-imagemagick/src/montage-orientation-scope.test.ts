import { decodeImage } from "@poe-code/image-ast";

import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

const colors: Record<string, number[]> = {
  R: [255, 0, 0], G: [0, 255, 0], B: [0, 0, 255], Y: [255, 255, 0],
  K: [0, 0, 0], W: [255, 255, 255], C: [0, 255, 255], M: [255, 0, 255]
};

// ImageMagick 7.1.2-35 Q16-HDRI reference pixels, in row order.

  it.each([
    { inputs: ["a.ppm", "-flip", "b.ppm"], pixels: "RGCMBYKW" },
    { inputs: ["a.ppm", "-flop", "b.ppm"], pixels: "RGWKBYMC" },
    { inputs: ["a.ppm", "-transpose", "b.ppm"], pixels: "RGKCBYWM" },
    { inputs: ["a.ppm", "b.ppm", "-flip"], pixels: "BYCMRGKW" },
    { inputs: ["a.ppm", "b.ppm", "-flop"], pixels: "GRWKYBMC" },
    { inputs: ["a.ppm", "b.ppm", "-transpose"], pixels: "RBKCGYWM" },
    { inputs: ["-flip", "a.ppm", "b.ppm"], pixels: "BYCMRGKW" },
    { inputs: ["-flop", "a.ppm", "b.ppm"], pixels: "GRWKYBMC" },
    { inputs: ["-transpose", "a.ppm", "b.ppm"], pixels: "RBKCGYWM" },
    { inputs: ["a.ppm", "-flip", "b.ppm", "a.ppm"], pixels: "RGCMBYBYKWRG" },
    { inputs: ["a.ppm", "-flip", "b.ppm", "-flop", "a.ppm"], pixels: "BYKWYBRGCMGR" },
    { inputs: ["a.ppm", "-flip", "b.ppm", "-geometry", "+0+0", "a.ppm"], pixels: "BYKWBYRGCMRG" },
    { inputs: ["a.ppm", "-flip", "b.ppm", "-flip"], pixels: "BYKWRGCM" },
    { inputs: ["a.ppm", "-flip", "b.ppm", "-reverse"], pixels: "CMRGKWBY" },
    { inputs: ["a.ppm", "-flip", "b.ppm", "-swap", "0,1"], pixels: "CMRGKWBY" },
    { inputs: ["a.ppm", "-flip", "b.ppm", "-insert", "0"], pixels: "CMRGKWBY" },
    { inputs: ["a.ppm", "-flip", "b.ppm", "-delete", "0"], pixels: "CMKW" },
    { inputs: ["a.ppm", "-flip", "b.ppm", "-duplicate", "1,0"], pixels: "RGCMRGBYKWBY" },
    { inputs: ["a.ppm", "-flip", "b.ppm", "+clone"], pixels: "RGCMKWBYKWCM" },
    { inputs: ["a.ppm", "(", "b.ppm", "-flip", ")"], pixels: "RGCMBYKW" },
    { inputs: ["a.ppm", "-flip", "(", "b.ppm", ")"], pixels: "BYKWRGCM" },
    { inputs: ["-flip", "(", "a.ppm", ")", "b.ppm"], pixels: "BYKWRGCM" }
  ])(`scopes montage orientations via sync: $inputs`, async ({ inputs, pixels }) => {
    const files = new Map<string, Uint8Array>();

    for (const [name, values] of [["a.ppm", "RGBY"], ["b.ppm", "KWCM"]] as const) {
      const bytes = new Uint8Array([...new TextEncoder().encode("P6\n2 2\n255\n"), ...Array.from(values, color => colors[color]!).flat()]);
      files.set(name, bytes);

    }
    const args = ["-geometry", "+0+0", "-tile", "x1", ...inputs, "-depth", "8", "ppm:-"];
    let output: Uint8Array;
    {
      const result = runMontageCliSync(args, files);
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      output = result.stdoutBytes!;
    }
    const image = decodeImage(output);
    expect([image.width, image.height]).toEqual([pixels.length / 2, 2]);
    expect(Array.from(image.data)).toEqual(Array.from(pixels, color => [...colors[color]!, 255]).flat());
  });
