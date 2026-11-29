import { expect, it } from "vitest";
import { decodeImage, encodeImage, readImageMetadata } from "@poe-code/image-ast";
import { runIdentifyCliSync, runMagickCliSync } from "./index.js";

it.each([
  { x: 1, y: 1, unit: "unknown", expected: "72 72 Undefined", density: 72 },
  { x: 2, y: 1, unit: "unknown", expected: "2 1 Undefined", density: 72 },
  { x: 150, y: 150, unit: "inch", expected: "150 150 PixelsPerInch", density: 150 },
  { x: 60, y: 60, unit: "cm", expected: "60 60 PixelsPerCentimeter", density: 152 },
] as const)("reads JPEG resolution $x/$y $unit", ({ x, y, unit, expected, density }) => {
  const input = encodeImage({
    width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255),
    format: "raw", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false,
    resolution: { x, y, unit },
  }, { format: "jpeg" }).data;
  const resolution = unit === "unknown" && x === 1 && y === 1 ? undefined : { x, y, unit };
  for (const image of [readImageMetadata(input), decodeImage(input)]) {
    expect(image.resolution).toEqual(resolution);
    expect(image.density).toBe(density);
  }
  const files = new Map([["/input.jpg", input]]);
  expect(runIdentifyCliSync(["-format", "%x %y %U", "/input.jpg"], files))
    .toMatchObject({ exitCode: 0, stdout: expected });
  if (resolution === undefined) {
    for (const format of ["png", "tif"]) {
      expect(runMagickCliSync(["/input.jpg", `/out.${format}`], files)).toMatchObject({ exitCode: 0 });
      expect(runIdentifyCliSync(["-format", "%x %y", `/out.${format}`], files))
        .toMatchObject({ exitCode: 0, stdout: "72 72" });
    }
  }
});
