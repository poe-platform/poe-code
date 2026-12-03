import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import sharp from "./index.js";
import { decodeWebpImage } from "./codecs/webp.js";

it("deblocks the smooth radial interior at quality 75", () => {
  const input = readFileSync(new URL("./fixtures/webp/radial-gradient.png", import.meta.url));
  const source = sharp(input).ensureAlpha().raw().toBufferSync();
  const encoded = sharp(input).webp({ quality: 75, lossless: false }).toBufferSync();
  const decoded = decodeWebpImage(encoded);
  expect([decoded.width, decoded.height]).toEqual([300, 400]);
  let error = 0, squaredError = 0, count = 0, boundaryError = 0, boundaries = 0;
  // Exclude the circle edge and its chroma-subsampling transition. Compare
  // pixel error AND gradient error across transform-block boundaries:
  // a uniform color shift cannot improve the latter.
  for (let y = 270; y < 330; y++) for (let x = 120; x < 180; x++) {
    const pixel = (y * 300 + x) * 4;
    expect(decoded.data[pixel + 3]).toBe(255);
    for (let c = 0; c < 3; c++) {
      const i = pixel + c, delta = decoded.data[i]! - source[i]!;
      error += Math.abs(delta);
      squaredError += delta * delta;
      count++;
      for (const offset of [x % 4 === 0 ? 4 : 0, y % 4 === 0 ? 1200 : 0]) {
        if (!offset) continue;
        boundaryError += Math.abs((decoded.data[i]! - decoded.data[i - offset]!) - (source[i]! - source[i - offset]!));
        boundaries++;
      }
    }
  }
  expect(error / count).toBeLessThan(1.4);
  expect(Math.sqrt(squaredError / count)).toBeLessThan(1.8);
  expect(boundaryError / boundaries).toBeLessThan(1.1);
});
