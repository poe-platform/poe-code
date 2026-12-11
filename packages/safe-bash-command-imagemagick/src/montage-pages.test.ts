import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

for (const geometry of ["+0+0", "2x1+1+1"])
it.each([
  { count: 3, columns: 2, output: "/sheet.png", names: ["/sheet-0.png", "/sheet-1.png"] },
  { count: 3, columns: 1, output: "/sheet.png", names: ["/sheet-0.png", "/sheet-1.png", "/sheet-2.png"] },
  { count: 2, columns: 2, output: "/sheet.png", names: ["/sheet.png"] },
  { count: 3, columns: 2, output: "/sheet-%02d.png", names: ["/sheet-00.png", "/sheet-01.png"] },
])(`preserves montage pages via sync, ${geometry}: $count tiles, $columns columns, $output`, async ({ count, columns, output, names }) => {

  const files = new Map<string, Uint8Array>();
  const colors = ["red", "blue", "lime"];
  const pixels = [[255, 0, 0, 255], [0, 0, 255, 255], [0, 255, 0, 255]];
  for (let i = 0; i < count; i++) {
    const bytes = await sharp({ create: { width: 2, height: 1, channels: 3, background: colors[i]! } }).png().toBuffer();
    files.set(`/in${i}.png`, bytes);

  }
  const args = ["-geometry", geometry, "-tile", `${columns}x1`, ...files.keys(), output];
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  }

  const actualNames = [...files.keys()];
  expect(actualNames.filter(name => name.startsWith("/sheet")).sort()).toEqual(names);
  const padding = geometry === "+0+0" ? 0 : 1;
  const width = columns * (2 + padding * 2), height = 1 + padding * 2;
  for (let page = 0; page < names.length; page++) {
    const image = decodeImage(files.get(names[page]!)!);
    expect([image.width, image.height]).toEqual([width, height]);
    const expected = new Uint8Array(width * height * 4).fill(255);
    for (let col = 0; col < columns; col++) {
      const pixel = pixels[page * columns + col];
      if (page * columns + col >= count || !pixel) continue;
      for (let x = 0; x < 2; x++) expected.set(pixel, (padding * width + col * (2 + padding * 2) + padding + x) * 4);
    }
    expect(Array.from(image.data)).toEqual(Array.from(expected));
  }
});

it(`lays out unequal tiles across rows and pads the final page via sync`, async () => {

  const files = new Map<string, Uint8Array>();
  for (const [index, [width, height, background]] of ([
    [2, 1, "red"], [4, 3, "blue"], [1, 2, "lime"], [3, 1, "yellow"], [2, 2, "black"]
  ] as const).entries()) {
    const bytes = await sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
    files.set(`/in${index}.png`, bytes);

  }
  const args = ["-geometry", "+0+0", "-tile", "2x2", ...files.keys(), "/sheet.png"];
  const result = runMontageCliSync(args, files);
  expect(result.exitCode).toBe(0);
  // Native ImageMagick 7: variable row sizes, with the last tile's width padding its row.
  for (const [page, [width, height]] of ([[6, 5], [4, 2]] as const).entries()) {
    const name = `/sheet-${page}.png`;
    const image = decodeImage(files.get(name)!);
    expect([image.width, image.height]).toEqual([width, height]);
    if (page === 1) expect(Array.from(image.data)).toEqual([
      0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255,
      0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255
    ]);
  }
});
