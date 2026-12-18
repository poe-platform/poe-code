import { expect, test } from "vitest";
import { rasterizeSvg } from "./rasterizer.js";

const source = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><defs><linearGradient id="paint"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs><rect width="40" height="30" fill="url(#paint)"/></svg>';

test("exposes the sandboxed renderer without importing image or PDF codecs", () => {
  const image = rasterizeSvg(source);
  expect([image.width, image.height]).toEqual([40, 30]);
  expect([...image.data.slice(0, 4)]).toEqual([252, 0, 3, 255]);
  expect([...image.data.slice(39 * 4, 40 * 4)]).toEqual([3, 0, 252, 255]);
});

test("does not load external files and keeps renders independent", () => {
  const image = rasterizeSvg('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="8" height="8"><image xlink:href="file:///private/image.png" width="8" height="8"/></svg>');
  expect(image.data.every(value => value === 0)).toBe(true);
  expect(rasterizeSvg(source).data[3]).toBe(255);
});

test("honors DejaVu Sans bold counter styling without host fonts", () => {
  const text = (weight: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="50" height="24"><text x="2" y="20" font-family="DejaVu Sans" font-size="18" font-weight="${weight}">007</text></svg>`;
  const regular = rasterizeSvg(text("normal")), bold = rasterizeSvg(text("bold"));
  const ink = (image: typeof regular) => image.data.reduce((sum, value, index) => sum + (index % 4 === 3 ? value : 0), 0);
  expect(ink(bold)).toBeGreaterThan(ink(regular) * 1.3);
});
