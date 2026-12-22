import { expect, test } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

// The first fixture is recorded with librsvg 2.58.0 render_document through Cairo;
// the remaining cases exercise the same empty-fill geometry.
test.each([
  "M0 4 H24",
  "M0 4 H24 Z",
  "M12 0 V8",
  "M0 4 C8 4 16 4 24 4",
  "M0 4 H24 M12 0 V8",
  "M0 0 L24 8"
])("keeps zero-area path fills transparent: %s", async d => {
  const image = decodePng(await renderSvgDocument(`<svg width="24" height="8"><path d="${d}"/></svg>`, "png"));
  expect([image.width, image.height]).toEqual([24, 8]);
  expect(image.data).toEqual(new Uint8Array(24 * 8 * 4));
});

test.each([
  ["M2 2 H10 V6 H2", "M0 1 H24 M2 2 H10 V6 H2 M0 7 H24"],
  ["M2 2 H10 V6 H2 Z M4 3 V5 H8 V3 Z", "M0 1 H24 M2 2 H10 V6 H2 Z M4 3 V5 H8 V3 Z M0 7 H24"],
  ["M2 2 L10 6 L2 6 L10 2 Z", "M0 1 H24 M2 2 L10 6 L2 6 L10 2 Z"],
  ["M2 2 C10 2 10 6 2 2 Z", "M0 1 H24 M2 2 C10 2 10 6 2 2 Z"],
  ["M2 2 V6 H10 Z", "M2 2 H10 Z V6 H10 Z"]
])("preserves filled contours alongside empty subpaths: %s", async (ordinary, mixed) => {
  for (const rule of ["nonzero", "evenodd"]) {
    const render = async (d: string) => decodePng(await renderSvgDocument(`<svg width="24" height="8"><path fill-rule="${rule}" d="${d}"/></svg>`, "png"));
    const expected = await render(ordinary);
    expect(expected.data.some(value => value !== 0)).toBe(true);
    expect(await render(mixed)).toEqual(expected);
  }
});

// Native pixels: three 4x2 red dashes on rows 3/4 and a 24x2 red line on rows 11/12.
test.each(["", 'fill="none"'])("keeps dash gaps transparent with %s", async fill => {
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="16"><g ${fill} stroke="red" stroke-width="2" stroke-dasharray="4 4"><path d="M0 4 H24"/><path d="M0 12 H24" stroke-dasharray="none"/></g></svg>`;
  const image = decodePng(await renderSvgDocument(source, "png"));
  const expected = new Uint8Array(24 * 16 * 4);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 24; x++) {
    if ((y === 3 || y === 4) && x % 8 < 4 || y === 11 || y === 12) {
      expected.set([255, 0, 0, 255], (y * 24 + x) * 4);
    }
  }
  expect([image.width, image.height]).toEqual([24, 16]);
  expect(image.data).toEqual(expected);
});
