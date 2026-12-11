import { expect, it } from "vitest";
import { encodeImage, decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

for (const inputs of [["a.png", "absent.png"], ["a.png", "absent.png", "b.png"], ["absent.png", "a.png"], ["absent.png"]])
it(`preserves readable montage tiles and missing-input errors via sync: ${inputs.join(" ")}`, async () => {

  const files = new Map<string, Uint8Array>();
  const red = [255, 0, 0, 255], lime = [0, 255, 0, 255], blue = [0, 0, 255, 255];
  for (const [name, width, height, pixels] of [
    ["a.png", 2, 1, [...red, ...lime]],
    ["b.png", 1, 4, Array.from({ length: 4 }, () => blue).flat()]
  ] as const) {
    const { data } = encodeImage({ width, height, data: new Uint8Array(pixels), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png" });
    files.set(name, data);

  }
  const args = ["-geometry", "+0+0", ...inputs, "png:-"];
  let bytes: Uint8Array | undefined, stderr = "", exitCode: number;
  {
    const result = runMontageCliSync(args, files);
    ({ exitCode, stderr, stdoutBytes: bytes } = result);
  }
  expect(exitCode).toBe(1);
  expect(stderr).toContain("unable to open image 'absent.png'");
  if (inputs.length === 1) {
    expect(bytes?.length ?? 0).toBe(0);
    return;
  }
  expect(bytes?.length).toBeGreaterThan(0);
  const image = decodeImage(bytes!);
  const hasBlue = inputs.includes("b.png"), width = hasBlue ? 3 : 2, height = hasBlue ? 4 : 1;
  expect([image.width, image.height]).toEqual([width, height]);
  const expected = new Uint8Array(width * height * 4).fill(255);
  expected.set([...red, ...lime]);
  if (hasBlue) for (let y = 0; y < height; y++) expected.set(blue, (y * width + 2) * 4);
  expect(Array.from(image.data)).toEqual(Array.from(expected));
});
