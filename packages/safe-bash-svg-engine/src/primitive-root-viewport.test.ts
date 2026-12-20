import { expect, test } from "vitest";
import { decodePng, PdfDocument, renderDisplayListToPngSteps } from "@poe-code/pdf-ast";
import { drainCooperativeSteps } from "safe-bash-contracts/yield";
import { renderSvgDocument } from "./index.js";
import cases from "./fixtures/primitive-root-viewport.json" with { type: "json" };

// Recorded with librsvg rsvg-convert 2.58.0. Compare decoded pixels, not PNG encoding.
test.each(cases)("clips primitives to the output page: $name", async ({ svg, options, png }) => {
  const expected = decodePng(Buffer.from(png, "base64"));
  const actual = decodePng(await renderSvgDocument(svg, "png", options));
  expect(actual).toEqual(expected);
});

test("retains overflowing primitives as vectors on the PDF page", async () => {
  const sample = cases.find(item => item.name === "overflow/simple/9/default")!;
  const document = PdfDocument.load(await renderSvgDocument(sample.svg, "pdf", sample.options));
  const display = document.getPage(0).evaluateDisplayList();
  expect(display.paths).toHaveLength(1);
  const png = await drainCooperativeSteps(renderDisplayListToPngSteps(display, {
    scale: 96 / 72, transparent: true
  }), new AbortController().signal);
  expect(decodePng(png).data).toEqual(decodePng(Buffer.from(sample.png, "base64")).data);
});

test.each([
  '<defs><clipPath id="clip"><rect width="2" height="2"/></clipPath></defs><rect width="9" height="5" fill="red" clip-path="url(#clip)"/>',
  '<svg width="2" height="2" overflow="hidden"><rect width="9" height="5" fill="red"/></svg>'
])("preserves child clipping on a larger page: %s", async body => {
  const image = decodePng(await renderSvgDocument(`<svg width="8" height="4">${body}</svg>`, "png", {
    pageWidth: "12", pageHeight: "8", left: "1", top: "1"
  }));
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const offset = (y * image.width + x) * 4;
    expect([...image.data.slice(offset, offset + 4)]).toEqual(
      x >= 1 && x < 3 && y >= 1 && y < 3 ? [255, 0, 0, 255] : [0, 0, 0, 0]
    );
  }
});
