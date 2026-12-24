import { expect, it } from "vitest";
import sharp from "./index.js";

// Recorded with Sharp 0.34.5 / libvips 8.17.3, in RGB order for the cube below.
const expected = [
  205, 255, 234, 206, 255, 234, 206, 255, 234,
  206, 255, 235, 206, 255, 235, 206, 255, 235,
  206, 255, 236, 206, 255, 236, 206, 255, 236,
  206, 255, 234, 206, 255, 234, 206, 255, 234,
  206, 255, 235, 206, 255, 235, 207, 255, 235,
  207, 255, 236, 207, 255, 236, 207, 255, 236,
  207, 255, 234, 207, 255, 234, 207, 255, 234,
  207, 255, 235, 208, 255, 235, 208, 255, 235,
  208, 255, 236, 208, 255, 236, 208, 255, 236
];

it.each([3, 4] as const)("matches libvips LCh quantization around [176, 247, 62] with %i channels", async channels => {
  const input: number[] = [];
  const output: number[] = [];
  let pixel = 0;
  for (const r of [175, 176, 177]) {
    for (const g of [246, 247, 248]) {
      for (const b of [61, 62, 63]) {
        input.push(r, g, b);
        output.push(...expected.slice(pixel * 3, pixel * 3 + 3));
        if (channels === 4) {
          const alpha = [0, 1, 127, 254, 255][pixel % 5]!;
          input.push(alpha);
          output.push(alpha);
        }
        pixel++;
      }
    }
  }
  const actual = await sharp(Uint8Array.from(input), { raw: { width: 27, height: 1, channels } })
    .modulate({ brightness: 1.2, saturation: 0.5, hue: 30 })
    .raw().toBuffer();
  expect([...actual]).toEqual(output);
});

it.each([
  {
    options: { brightness: 1.2, saturation: 0.5, hue: 30 },
    expected: [0, 0, 0, 1, 1, 1, 23, 23, 23, 26, 26, 26, 156, 156, 156, 255, 255, 255, 207, 141, 65, 128, 255, 240, 163, 31, 136, 220, 255, 255, 255, 131, 183, 255, 255, 231, 206, 255, 235]
  },
  {
    options: { brightness: 0.2, saturation: 1.7, hue: 359, lightness: -2 },
    expected: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 25, 25, 25, 44, 44, 44, 166, 0, 0, 0, 65, 0, 0, 0, 255, 0, 60, 72, 143, 0, 189, 58, 50, 0, 0, 56, 0]
  },
  {
    options: { brightness: 1.1, saturation: 0.8, hue: -90, lightness: 10 },
    expected: [27, 27, 27, 28, 28, 28, 41, 41, 41, 45, 45, 45, 168, 168, 168, 255, 255, 255, 200, 134, 255, 255, 215, 140, 0, 141, 214, 255, 255, 208, 0, 219, 255, 255, 239, 255, 255, 230, 209]
  },
  {
    options: { brightness: 1, saturation: 0, hue: 720 },
    expected: [0, 0, 0, 1, 1, 1, 20, 20, 20, 23, 23, 23, 128, 128, 128, 255, 255, 255, 127, 127, 127, 220, 220, 220, 76, 76, 76, 230, 230, 230, 146, 146, 146, 247, 247, 247, 226, 226, 226]
  }
])("matches recorded libvips modulation for neutrals and hue quadrants: $options", async ({ options, expected }) => {
  const input = Uint8Array.of(
    0, 0, 0, 1, 1, 1, 20, 20, 20, 23, 23, 23, 128, 128, 128, 255, 255, 255,
    255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 255, 255, 255, 0, 255, 255, 255, 0,
    176, 247, 62
  );
  const actual = await sharp(input, { raw: { width: 13, height: 1, channels: 3 } })
    .modulate(options).raw().toBuffer();
  expect([...actual]).toEqual(expected);
});
