import { expect, it } from "vitest";

import { runMontageCliSync } from "./index.js";

const unchanged = "000000 000000 000000 0000ff 0000ff 0000ff";
const point = "000000 ff0000 000000 0000ff ff0000 0000ff";
const rectangle = "ff0000 ff0000 000000 ff0000 ff0000 0000ff";

it.each([
  { inputs: ["(", "xc:black", "-fill", "red", "-draw", "point 1,1", ")", "xc:blue"], rows: [unchanged, "000000 ff0000 000000 0000ff 0000ff 0000ff", unchanged] },
  { inputs: ["xc:black", "xc:blue"], rows: [unchanged, unchanged, unchanged] },
  { inputs: ["xc:black", "xc:blue", "-fill", "red", "-draw", "point 1,1"], rows: [unchanged, point, unchanged] },
  { inputs: ["xc:black", "-fill", "red", "-draw", "point 1,1", "xc:blue"], rows: [unchanged, point, unchanged] },
  { inputs: ["xc:black", "xc:blue", "-fill", "red", "-draw", "rectangle 0,0 1,1"], rows: [rectangle, rectangle, unchanged] },
  { inputs: ["xc:black", "-fill", "red", "-draw", "rectangle 0,0 1,1", "xc:blue"], rows: [rectangle, rectangle, unchanged] }
])(`draws native montage primitives in tile coordinates via sync: $inputs`, async ({ inputs, rows }) => {
  const args = ["-size", "3x3", ...inputs, "-tile", "2x1", "-geometry", "+0+0", "-depth", "8", "ppm:-"];

  let output: Uint8Array;
  {
    const files = new Map<string, Uint8Array>();
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = result.stdoutBytes!;
  }
  expect(Buffer.from(output)).toEqual(Buffer.concat([
    Buffer.from("P6\n6 3\n255\n"), Buffer.from(rows.join("").split(" ").join(""), "hex")
  ]));
});

it.each([
  { drawing: ["-draw"], error: "missing argument for -draw" },
  { drawing: ["-draw", "rectangle 1,1"], error: "improper image header" }
])(`rejects invalid montage drawing without overwriting output via sync: $drawing`, async ({ drawing, error }) => {
  const args = ["-size", "3x3", "xc:black", ...drawing, ...(drawing.length === 1 ? [] : ["out.ppm"])];
  const original = new TextEncoder().encode("keep");

  const files = new Map([["out.ppm", original]]);
  const result = runMontageCliSync(args, files);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(result.stdoutBytes?.byteLength ?? 0).toBe(0);
  expect(files.get("out.ppm")).toEqual(original);
});
