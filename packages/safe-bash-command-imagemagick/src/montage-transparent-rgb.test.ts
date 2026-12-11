import { expect, it } from "vitest";

import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

for (const format of ["png", "rgba"])
for (const geometry of ["1x1+0+0", "+0+0"])
it.each([
  { background: "#ff000000", tiles: ["xc:none"], hex: "00000000" },
  { background: "#0000ff00", tiles: ["xc:#ff000000"], hex: "00000000" },
  { background: "#0000ff01", tiles: ["xc:#ff000000"], hex: "0000ff01" },
  { background: "#0000ff00", tiles: ["xc:#ff000001"], hex: "ff000001" },
  { background: "#0000ff00", tiles: ["/tile.png"], hex: "00000000" },
  { background: "#01020300", tiles: ["null:"], hex: "01020300" },
  { background: "#01020300", tiles: ["null:", "xc:none", "null:"], hex: "010203000000000001020300" }
])(`matches transparent montage RGB via sync, ${format}, ${geometry}: $background, $tiles`, async ({ background, tiles, hex }) => {

  const files = new Map<string, Uint8Array>();
  if (tiles.includes("/tile.png")) {
    const { data } = encodeImage({ width: 1, height: 1, channels: 4, hasAlpha: true, format: "png", space: "srgb", depth: "uchar", density: 72, data: new Uint8Array([255, 0, 0, 0]) }, { format: "png" });
    files.set("/tile.png", data);

  }
  const args = ["-geometry", geometry, "-tile", "x1", "-background", background, ...tiles, ...(format === "rgba" ? ["-depth", "8"] : []), `${format}:/sheet`];
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  }
  const bytes = files.get("/sheet")!;
  const image = format === "png" ? decodeImage(bytes) : undefined;
  if (image) expect([image.width, image.height]).toEqual([tiles.length, 1]);
  // Native ImageMagick clears hidden RGB only where a real tile is composited.
  expect(Buffer.from(image?.data ?? bytes).toString("hex")).toBe(hex);
});
