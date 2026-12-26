import { expect, test } from "vitest";
import { PdfDocument, decodePng, dictGet } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAYAAAB/qH1jAAAAFElEQVR4nGP4z8DwH4Sh1H8GdAEABykP8fcOk50AAAAASUVORK5CYII=";
const image = `<image x="10" y="40" width="60" height="30" href="data:image/png;base64,${png}"/>`;
const source = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="80"><text x="10" y="20" font-size="16">Invoice 42</text><rect x="100" y="40" width="20" height="20" fill="blue"/>${body}</svg>`;
const modes = [{}, { keepImageData: true }, { keepImageData: false }];

// Recorded librsvg 2.58 / Poppler reference: all three modes retain Invoice 42
// and a 120 x 60 pt page. The embedded PNG is 4 x 2, regardless of display size.
test.each(modes)("retains PDF text, vectors and original image dimensions with %j", async options => {
  for (const body of [image, ""]) {
    const doc = PdfDocument.load(await renderSvgDocument(source(body), "pdf", options));
    const page = doc.getPage(0);
    expect(page.getSize()).toEqual({ width: 120, height: 60 });
    expect(page.extractPage().blocks.flatMap(block => block.lines).map(line => line.text).join(" ")).toBe("Invoice 42");
    expect(page.evaluateDisplayList().paths).toHaveLength(1);
    const images = [...doc.cos.objects.values()].map(object => object.value).filter(value => {
      if (value.kind !== "stream") return false;
      const subtype = dictGet(value.dict, "Subtype");
      return subtype?.kind === "name" && subtype.decoded === "Image";
    });
    expect(images.length).toBe(body ? 1 : 0);
    for (const stream of images) {
      if (stream.kind !== "stream") throw new Error("Expected image stream");
      expect(dictGet(stream.dict, "Width")).toMatchObject({ value: 4 });
      expect(dictGet(stream.dict, "Height")).toMatchObject({ value: 2 });
      if (options.keepImageData === false) {
        expect(dictGet(stream.dict, "Filter")).toBeUndefined();
        expect(dictGet(stream.dict, "DecodeParms")).toBeUndefined();
        expect(dictGet(stream.dict, "ColorSpace")).toMatchObject({ decoded: "DeviceRGB" });
        const rgba = decodePng(Buffer.from(png, "base64")).data;
        expect(stream.rawBytes).toEqual(rgba.filter((_value, index) => index % 4 !== 3));
      }
    }
  }
});

test.each(modes)("preserves PNG pixels and advanced PDF artwork with %j", async options => {
  const expected = decodePng(await renderSvgDocument(source(image), "png"));
  const actual = decodePng(await renderSvgDocument(source(image), "png", options));
  expect(actual).toEqual(expected);
  expect([actual.width, actual.height]).toEqual([160, 80]);
  expect([...actual.data.slice((50 * 160 + 20) * 4, (50 * 160 + 20) * 4 + 4)]).toEqual([255, 0, 0, 255]);
  const artwork = source(`<g opacity="0.5">${image}</g>`);
  const doc = PdfDocument.load(await renderSvgDocument(artwork, "pdf", options));
  expect(doc.getPage(0).evaluateDisplayList().glyphs).toHaveLength(0);
  expect(decodePng(doc.renderPageToPng(0))).toEqual(decodePng(PdfDocument.load(await renderSvgDocument(artwork, "pdf")).renderPageToPng(0)));
});

test("decoded images retain pixel and allocation limits", async () => {
  const tiny = `<svg width="1" height="1">${image}</svg>`;
  await expect(renderSvgDocument(tiny, "pdf", { keepImageData: false, maxPixels: 7 })).rejects.toThrow("embedded image pixel limit");
  const reason = new Error("image allocation refused");
  await expect(renderSvgDocument(tiny, "pdf", { keepImageData: false, onAllocation(bytes) {
    if (bytes === 4 * 2 * 64 + 512 * 1024) throw reason;
  } })).rejects.toBe(reason);
});
