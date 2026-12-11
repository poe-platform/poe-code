import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

const tile = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAF0lEQVR4nAXBAQEAAACCIJ433UAkQ5UOQsoIeL+oczoAAAAASUVORK5CYII=", "base64"));

for (const geometry of ["2x2+2+2", "+2+2"])
it.each([true, false])(`renders montage texture and foreground via sync, ${geometry}, texture %s`, async enabled => {
  const files = new Map([["tile.png", tile]]);

  const args = ["tile.png", "-geometry", geometry, "-tile", "1x1",
    ...(enabled ? ["-texture", "tile.png"] : []), "out.png"];
  let output: Uint8Array;
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = files.get("out.png")!;
  }

  const actual = decodeImage(output);
  expect([actual.width, actual.height]).toEqual([6, 6]);
  const source = decodeImage(tile);
  for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) {
    const foreground = x >= 2 && x < 4 && y >= 2 && y < 4;
    const pixel = Array.from(source.data.slice(((y % 2) * 2 + x % 2) * 4, ((y % 2) * 2 + x % 2 + 1) * 4));
    const expected = enabled ? pixel.slice(0, 3).map(c => Math.round(c * pixel[3]! / 255 + 255 - pixel[3]!)) : [255, 255, 255];
    if (foreground) for (let c = 0; c < 3; c++) expected[c] = Math.round(pixel[c]! * pixel[3]! / 255 + expected[c]! * (1 - pixel[3]! / 255));
    expect(Array.from(actual.data.slice((y * 6 + x) * 4, (y * 6 + x + 1) * 4))).toEqual([...expected, 255]);
  }
});

it("rejects a missing texture argument", () => {
  expect(runMontageCliSync(["-texture"], new Map())).toMatchObject({ exitCode: 1, stderr: "montage: missing argument for -texture\n" });
});

it.each(["missing.png", "bad.png"])(`preserves output on texture failure via sync: %s`, async texture => {
  const keep = new TextEncoder().encode("keep");
  const files = new Map([["tile.png", tile], ["bad.png", keep], ["out.png", keep]]);

  const args = ["tile.png", "-texture", texture, "out.png"];
  const result = runMontageCliSync(args, files);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(texture);
  expect(files.get("out.png")).toEqual(keep);
});
