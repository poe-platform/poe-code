import { expect, test } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";
import fixtures from "./fixtures/root-viewport.json" with { type: "json" };

// Recorded PNGs from librsvg rsvg-convert 2.58.0; no native renderer at test time.
test.each(fixtures)("uses the output page as the root clipping boundary: $name", async ({ svg, options, png }) => {
  const actual = decodePng(await renderSvgDocument(svg, "png", options));
  const expected = decodePng(Buffer.from(png, "base64"));
  expect(actual).toEqual(expected);
});

test.each([
  ['style="overflow:hidden"', ""],
  ["", '<style>svg { overflow:hidden !important }</style>'],
])("preserves root paint with CSS overflow: %s %s", async (attributes, style) => {
  const source = `<svg width="8" height="4" ${attributes}>${style}<rect width="9" height="5" fill="red" opacity="1"/></svg>`;
  const fixture = fixtures.find(fixture => fixture.name === "art/9/default")!;
  expect(decodePng(await renderSvgDocument(source, "png", fixture.options))).toEqual(decodePng(Buffer.from(fixture.png, "base64")));
});

test.each([
  '<defs><clipPath id="clip"><rect x="1" y="1" width="2" height="2"/></clipPath></defs><rect width="9" height="5" fill="red" clip-path="url(#clip)"/>',
  '<svg x="1" y="1" width="2" height="2"><rect width="9" height="5" fill="red"/></svg>',
])("preserves intentional child clipping: %s", async body => {
  const image = decodePng(await renderSvgDocument(`<svg width="8" height="4">${body}</svg>`, "png", {
    pageWidth: "12", pageHeight: "8", left: "1", top: "1"
  }));
  expect([image.width, image.height]).toEqual([12, 8]);
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const offset = (y * image.width + x) * 4;
    expect([...image.data.slice(offset, offset + 4)], `pixel (${x},${y})`).toEqual(
      x >= 2 && x < 4 && y >= 2 && y < 4 ? [255, 0, 0, 255] : [0, 0, 0, 0]
    );
  }
});
