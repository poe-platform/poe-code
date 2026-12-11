import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

for (const extension of ["ppm", "rgb", "gif", "png"])
for (const switches of [["+adjoin"], ["-adjoin"], ["+adjoin", "-adjoin"], ["-adjoin", "+adjoin"], []])
for (const pattern of [false, true])
it(`writes montage ${extension} pages with ${switches.join(" ")} (pattern=${pattern}, sync)`, async () => {

  const files = new Map<string, Uint8Array>();
  const output = `/sheet${pattern ? "-%02d" : ""}.${extension}`;
  const args = ["-geometry", "1x1+0+0", "-tile", "1x1", "-depth", "8", "xc:red", "xc:blue", ...switches, output];
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  }
  const split = pattern || switches.at(-1) === "+adjoin" || extension === "png";
  const names = split ? [0, 1].map(i => `/sheet-${pattern ? "0" : ""}${i}.${extension}`) : [output];

  expect(([...files.keys()]).sort()).toEqual(names);
  const pixels: number[] = [];
  for (const name of names) {
    const bytes = files.get(name)!;
    if (extension === "rgb") pixels.push(...bytes);
    else if (extension === "ppm") {
      const header = new TextEncoder().encode("P6\n1 1\n255\n");
      for (let offset = 0; offset < bytes.length; offset += header.length + 3) {
        expect(bytes.slice(offset, offset + header.length)).toEqual(header);
        pixels.push(...bytes.slice(offset + header.length, offset + header.length + 3));
      }
    } else {
      const image = decodeImage(bytes, { animated: true });
      for (let i = 0; i < image.data.length; i += 4) pixels.push(...image.data.slice(i, i + 3));
    }
  }
  expect(pixels).toEqual([255, 0, 0, 0, 0, 255]);
});
