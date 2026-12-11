import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

it.each([
  { inputs: ["xc:none"], hex: "ffffffff" },
  { inputs: ["+background", "xc:none"], hex: "ffffffff" },
  { inputs: ["-background", "blue", "xc:none"], hex: "0000ffff" },
  { inputs: ["-background", "blue", "+background", "xc:none"], hex: "0000ffff" },
  { inputs: ["-background", "blue", "xc:none", "+background"], hex: "0000ffff" },
  { inputs: ["-background", "blue", "+background", "+background", "xc:none"], hex: "0000ffff" },
  { inputs: ["+background", "-background", "red", "xc:none"], hex: "ff0000ff" },
])(`preserves the montage sheet background via sync: $inputs`, async ({ inputs, hex }) => {
  const args = ["-geometry", "1x1+0+0", "-tile", "x1", ...inputs, "png:-"];

  let output: Uint8Array;
  {
    const result = runMontageCliSync(args, new Map());
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = result.stdoutBytes!;
  }
  const image = decodeImage(output);
  expect([image.width, image.height]).toEqual([1, 1]);
  expect(Buffer.from(image.data).toString("hex")).toBe(hex);
});
