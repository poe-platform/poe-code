import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

it.each(["0.75", "1.5", "1.8x1", "1", "2", "2x2", "2x1"])(`sync: accepts montage border %s`, async (border) => {
  const bytes = await sharp({ create: { width: 2, height: 1, channels: 3, background: "red" } }).png().toBuffer();
  const files = new Map([["a.png", bytes]]);

  const options = ["-geometry", "+0+0", "-bordercolor", "blue", "-border", border];
  const args = [...options, "a.png", "png:-"];
  let output: Uint8Array;
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = result.stdoutBytes!;
  }
  const actual = decodeImage(output);
  // Native truncates the geometry width and uses it for all four sides.
  const pixels = border === "0.75" ? 0 : ["1.5", "1.8x1", "1"].includes(border) ? 1 : 2;
  const width = 2 + pixels * 2, height = 1 + pixels * 2;
  expect([actual.width, actual.height]).toEqual([width, height]);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const interior = y === pixels && (x === pixels || x === pixels + 1);
    expect(Array.from(actual.data.subarray((y * width + x) * 4, (y * width + x + 1) * 4)))
      .toEqual(interior ? [255, 0, 0, 255] : [0, 0, 255, 255]);
  }

});
