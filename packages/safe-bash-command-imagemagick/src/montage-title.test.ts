import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMontageCli, runMontageCliSync } from "./index.js";

// Bundled Z003 metrics: 13px at 12pt, 19px at 18pt (72dpi).
it.each([
  { title: "HELLO", geometry: "40x20+2+2", pointsize: 12, width: 44, height: 54 },
  { title: "HELLO\nWORLD", geometry: "160x20+2+2", pointsize: 18, width: 164, height: 104 },
  { title: "HELLO", geometry: "+0+0", pointsize: 12, width: 20, height: 36 },
  { title: "", geometry: "40x20+2+2", pointsize: 12, width: 44, height: 54 },
])(`renders montage title via sync: $title $geometry`, async ({ title, geometry, pointsize, width, height }) => {
  const bytes = await sharp({ create: { width: 20, height: 10, channels: 3, background: "red" } }).png().toBuffer();
  const files = new Map([["input.png", bytes]]);

  const options = ["-tile", "1x1", "-geometry", geometry, "-pointsize", String(pointsize), "-fill", "blue", "-title", title];
  const args = [...options, "input.png", "png:-"];
  const result = runMontageCliSync(args, files);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const image = decodeImage(result.stdoutBytes!);
  expect([image.width, image.height]).toEqual([width, height]);
  const titleHeight = height - (geometry === "+0+0" ? 10 : 24);
  const ink = (im: typeof image) => {
    let count = 0;
    for (let y = 0; y < titleHeight; y++) for (let x = 0; x < im.width; x++) {
      const offset = (y * im.width + x) * 4;
      if (im.data[offset]! < 200 && im.data[offset + 1]! < 200 && im.data[offset + 2]! > 200) count++;
    }
    return count;
  };
  if (title) expect(ink(image)).toBeGreaterThan(10);

});

it("clears a previous title with +title", async () => {
  const files = new Map<string, Uint8Array>();
  const options = ["-size", "20x10", "xc:red", "-tile", "1x1", "-geometry", "40x20+2+2"];
  const plain = await runMontageCli([...options, "png:-"], files);
  const cleared = await runMontageCli([...options, "-title", "HELLO", "+title", "png:-"], files);
  expect(cleared).toEqual(plain);
});
