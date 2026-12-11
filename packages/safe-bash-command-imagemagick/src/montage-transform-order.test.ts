import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

const colors: Record<string, number[]> = {
  R: [255, 0, 0], G: [0, 255, 0], B: [0, 0, 255], Y: [255, 255, 0],
  K: [0, 0, 0], W: [255, 255, 255], C: [0, 255, 255], M: [255, 0, 255]
};

// Native pixel grids in row order, with reversed-order controls and repeated rotation.

it.each([
  { options: ["-rotate", "90", "-flip"], grid: "YGMWBRCK" },
  { options: ["-flip", "-rotate", "90"], grid: "RBKCGYWM" },
  { options: ["-rotate", "90", "-flop"], grid: "RBKCGYWM" },
  { options: ["-flop", "-rotate", "90"], grid: "YGMWBRCK" },
  { options: ["-rotate", "90", "-transpose"], grid: "BYCMRGKW" },
  { options: ["-transpose", "-rotate", "90"], grid: "GRWKYBMC" },
  { options: ["-rotate", "90", "-flip", "-rotate", "90"], grid: "BYCMRGKW" }
])(`preserves montage transform order via sync: $options`, async ({ options, grid }) => {
  const files = new Map<string, Uint8Array>();

  for (const [name, pixels] of [["a.ppm", "RGBY"], ["b.ppm", "KWCM"]] as const) {
    const bytes = new Uint8Array([...new TextEncoder().encode("P6\n2 2\n255\n"), ...[...pixels].flatMap(pixel => colors[pixel]!)]);
    files.set(name, bytes);

  }
  const args = ["-geometry", "+0+0", "-tile", "2x1", ...files.keys(), ...options, "ppm:-"];
  let output: Uint8Array;
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = result.stdoutBytes!;
  }
  const actual = decodeImage(output);
  expect([actual.width, actual.height]).toEqual([4, 2]);
  expect(actual.data).toEqual(new Uint8Array([...grid].flatMap(pixel => [...colors[pixel]!, 255])));
});
