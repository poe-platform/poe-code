import { expect, it } from "vitest";
import { encodeImage, decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

for (const prefix of ["", "png:"])
for (const gravity of [[], ["-gravity", "south"]])
it(`top-aligns offset-only montage inputs via sync, prefix "${prefix}", gravity ${gravity}`, async () => {

  const files = new Map<string, Uint8Array>();
  const red = [255, 0, 0, 255], lime = [0, 255, 0, 255], blue = [0, 0, 255, 255];
  for (const [name, width, height, data] of [
    ["/a.png", 2, 1, new Uint8Array([...red, ...lime])],
    ["/b.png", 1, 4, new Uint8Array([...blue, ...blue, ...blue, ...blue])]
  ] as const) {
    const { data: bytes } = encodeImage({ width, height, data, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png" });
    files.set(name, bytes);

  }
  const args = ["-geometry", "+0+0", ...gravity, `${prefix}/a.png`, `${prefix}/b.png`, "/sheet.png"];
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  }
  const image = decodeImage(files.get("/sheet.png")!);
  expect([image.width, image.height]).toEqual([3, 4]);
  const expected = new Uint8Array(3 * 4 * 4).fill(255);
  expected.set([...red, ...lime]);
  for (let y = 0; y < 4; y++) expected.set(blue, (y * 3 + 2) * 4);
  expect(Array.from(image.data)).toEqual(Array.from(expected));
});
