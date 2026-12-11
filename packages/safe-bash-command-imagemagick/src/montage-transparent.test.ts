import { expect, it } from "vitest";

import { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

for (const geometry of ["1x1+0+0", "+0+0"])
it.each([
  { inputs: ["xc:red", "xc:lime", "-transparent", "red"], hex: "0000ffff00ff00ff" },
  { inputs: ["-transparent", "red", "xc:red"], hex: "0000ffff" },
  { inputs: ["-transparent", "red", "xc:lime"], hex: "00ff00ff" },
  { inputs: ["xc:red", "xc:lime"], hex: "ff0000ff00ff00ff" },
])(`makes matching montage tile colors transparent via sync, ${geometry}: $inputs`, async ({ inputs, hex }) => {

  const files = new Map<string, Uint8Array>();
  const args = ["-geometry", geometry, "-tile", "x1", "-background", "blue", ...inputs, "/sheet.png"];
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  }
  const bytes = files.get("/sheet.png")!;
  const image = decodeImage(bytes);
  expect([image.width, image.height]).toEqual([hex.length / 8, 1]);
  // Native ImageMagick 7.1.2 RGBA8 output, including the unchanged control.
  expect(Buffer.from(image.data).toString("hex")).toBe(hex);
});

it("rejects a missing montage transparency color without writing output", () => {
  const files = new Map<string, Uint8Array>();
  expect(runMontageCliSync(["xc:red", "-transparent"], files)).toMatchObject({
    exitCode: 1, stderr: "montage: missing argument for -transparent\n"
  });
  expect(files.size).toBe(0);
});
