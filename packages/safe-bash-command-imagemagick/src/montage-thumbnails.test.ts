import { decodeImage } from "@poe-code/image-ast";

import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

it.each([
  { thumbnails: [], width: 2, pixels: "ff000000ff000000ffffff00" },
  { thumbnails: ["1x1"], width: 1, pixels: "808040" },
  { thumbnails: ["2x2"], width: 2, pixels: "ff000000ff000000ffffff00" },
  { thumbnails: ["1x1", "2x2"], width: 2, pixels: "808040808040808040808040" },
  { thumbnails: ["2x2", "1x1"], width: 1, pixels: "808040" },
  { thumbnails: ["1x1", "2x2", "2x2"], width: 2, pixels: "808040808040808040808040" }
])(`applies montage thumbnails in sequence via sync: $thumbnails`, async ({ thumbnails, width, pixels }) => {
  const bytes = Buffer.concat([Buffer.from("P6\n2 2\n255\n"), Buffer.from("ff000000ff000000ffffff00", "hex")]);
  const files = new Map([["tile.ppm", bytes]]);

  const args = ["-geometry", "+0+0", "-tile", "x1", "tile.ppm",
    ...thumbnails.flatMap(geometry => ["-thumbnail", geometry]), "-depth", "8", "ppm:-"];
  let output: Uint8Array;
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = result.stdoutBytes!;
  }
  const actual = decodeImage(output);
  expect([actual.width, actual.height]).toEqual([width, width]);
  const rgb = Buffer.from(pixels, "hex");
  expect(actual.data).toEqual(Uint8Array.from(Array.from({ length: width * width }, (_, index) =>
    [...rgb.subarray(index * 3, index * 3 + 3), 255]).flat()));
});

it.each([
  { inputs: ["(", "xc:red", "-thumbnail", "2x1!", ")", "xc:blue"], rows: ["RRBBB", "..BBB"] },
  { inputs: ["xc:red", "(", "xc:blue", "-thumbnail", "2x1!", ")"], rows: ["RRRBB", "RRR.."] },
  { inputs: ["xc:red", "xc:blue", "-thumbnail", "2x1!"], rows: ["RRBB"] }
])(`scopes montage thumbnails to the image group via sync: $inputs`, async ({ inputs, rows }) => {
  const files = new Map<string, Uint8Array>();

  const args = ["-size", "3x2", ...inputs, "-tile", "2x1", "-geometry", "+0+0", "-depth", "8", "ppm:-"];
  let output: Uint8Array;
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = result.stdoutBytes!;
  }
  const actual = decodeImage(output);
  expect([actual.width, actual.height]).toEqual([rows[0]!.length, rows.length]);
  const colors: Record<string, number[]> = { R: [255, 0, 0, 255], B: [0, 0, 255, 255], ".": [255, 255, 255, 255] };
  expect(Array.from(actual.data)).toEqual([...rows.join("")].flatMap(pixel => colors[pixel]!));
});
