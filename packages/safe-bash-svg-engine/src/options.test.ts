import { expect, test } from "vitest";
import { PdfDocument, decodePng, dictGet } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

test.each([false, true])("selects language consistently in vector and artwork rendering (%s)", async artwork => {
  const source = `<svg width="4" height="4"><switch><rect systemLanguage="fr" width="4" height="4" fill="blue"/><rect width="4" height="4" fill="red"/></switch>${artwork ? '<path d="M0 0A1 1 0 0 0 0 0"/>' : ''}</svg>`;
  const options = { acceptLanguage: "fr-CA,en;q=0" };
  expect([...decodePng(await renderSvgDocument(source, "png", options)).data.slice(0, 4)]).toEqual([0, 0, 255, 255]);
});

test.each([false, true])("applies user CSS with important cascade in both renderers (%s)", async artwork => {
  const source = `<svg width="4" height="4"><style>rect { fill:red !important }</style><rect width="4" height="4"/>${artwork ? '<path d="M0 0A1 1 0 0 0 0 0"/>' : ''}</svg>`;
  for (const [stylesheet, color] of [["rect { fill:blue }", [255, 0, 0, 255]], ["rect { fill:blue !important }", [0, 0, 255, 255]]] as const) {
    const options = { stylesheet };
    expect([...decodePng(await renderSvgDocument(source, "png", options)).data.slice(0, 4)]).toEqual(color);
  }
});

test("exports transformed geometry while retaining sibling references and inherited styles", async () => {
  const source = '<svg width="20" height="20"><rect id="shape" width="4" height="2" fill="blue"/><g transform="translate(3 4)"><use id="chosen" href="#shape"/></g></svg>';
  const options = { exportId: "chosen" };
  const image = decodePng(await renderSvgDocument(source, "png", options));
  expect([image.width, image.height, ...image.data.slice(0, 4)]).toEqual([4, 2, 0, 0, 255, 255]);
});

test("sets PDF CreationDate for artwork too", async () => {
  const options = { sourceDateEpoch: "0" };
  const bytes = await renderSvgDocument('<svg width="4" height="4"><circle r="2" opacity="0.5"/></svg>', "pdf", options);
  expect(PdfDocument.load(bytes).cos.getInfoString("CreationDate")).toBe("D:19700101000000Z");
});

test("preserves embedded JPEG bytes by default and decodes with no-keep-image-data", async () => {
  const { encodeJpegChunks } = await import("@poe-code/pdf-ast");
  const chunks: Uint8Array[] = [];
  async function* pixels() { yield Uint8Array.of(255, 0, 0, 255); }
  for await (const chunk of encodeJpegChunks(1, 1, pixels())) chunks.push(chunk);
  const jpeg = Buffer.concat(chunks);
  const source = `<svg width="160" height="80"><text x="10" y="20">Invoice 42</text><image width="4" height="4" href="data:image/jpeg;base64,${jpeg.toString('base64')}"/></svg>`;
  const kept = await renderSvgDocument(source, "pdf");
  const decoded = await renderSvgDocument(source, "pdf", { keepImageData: false });
  expect(Buffer.from(kept).includes(jpeg)).toBe(true);
  expect(Buffer.from(decoded).includes(jpeg)).toBe(false);
  const decodedDocument = PdfDocument.load(decoded);
  const images = [...decodedDocument.cos.objects.values()].filter(object => object.value.kind === "stream" && dictGet(object.value.dict, "Subtype")?.kind === "name");
  expect(images.length).toBeGreaterThan(0);
  for (const object of images) if (object.value.kind === "stream") {
    expect(dictGet(object.value.dict, "Filter")).toBeUndefined();
    expect(dictGet(object.value.dict, "DecodeParms")).toBeUndefined();
    expect(dictGet(object.value.dict, "Width")).toMatchObject({ value: 1 });
    expect(dictGet(object.value.dict, "Height")).toMatchObject({ value: 1 });
    expect(object.value.rawBytes).toHaveLength(3);
  }
  for (const bytes of [kept, decoded]) {
    const doc = PdfDocument.load(bytes);
    expect(doc.getPage(0).extractPage().blocks.flatMap(block => block.lines).map(line => line.text).join(" ")).toBe("Invoice 42");
    const image = decodePng(doc.renderPageToPng(0));
    expect(image.data[0]).toBeGreaterThan(240);
    expect(image.data[1]).toBeLessThan(10);
  }
});

test("exports an object independently of its document viewport scaling", async () => {
  const image = decodePng(await renderSvgDocument('<svg width="100" height="100" viewBox="0 0 10 10"><rect id="chosen" x="2" y="3" width="4" height="2" fill="red"/></svg>', "png", { exportId: "chosen" }));
  expect([image.width, image.height, ...image.data.slice(0, 4)]).toEqual([4, 2, 255, 0, 0, 255]);
});

test.each(["", "-1", "1.5", "NaN", "999999999999999"])("rejects invalid SOURCE_DATE_EPOCH %j for PDF only", async sourceDateEpoch => {
  const source = '<svg width="1" height="1"/>';
  await expect(renderSvgDocument(source, "pdf", { sourceDateEpoch })).rejects.toThrow("SOURCE_DATE_EPOCH");
  expect(decodePng(await renderSvgDocument(source, "png", { sourceDateEpoch })).width).toBe(1);
});

test("user styles cannot load external resources or evade image limits", async () => {
  await expect(renderSvgDocument('<svg width="1" height="1"/>', "png", { stylesheet: '@import "https://example.com/theme.css";' })).rejects.toThrow("CSS rule");
  await expect(renderSvgDocument('<svg width="1" height="1"><image href="https://example.com/a.png"/></svg>', "pdf")).rejects.toThrow("External SVG resources");
});

test("retains subtree transforms, inherited paint and sibling references when extracting", async () => {
  const source = '<svg width="100" height="100" viewBox="0 0 10 10"><style>g > g { fill: red }</style><rect id="shape" width="2" height="1" fill="blue"/><g transform="scale(5 3)" opacity="0.5"><g id="chosen" transform="translate(2 3) scale(2)"><g transform="scale(1 2)"><rect width="2" height="1"/><use x="2" href="#shape"/></g></g></g></svg>';
  const image = decodePng(await renderSvgDocument(source, "png", { exportId: "chosen" }));
  expect([image.width, image.height]).toEqual([8, 4]);
  expect([...image.data]).toEqual(Array.from({ length: 32 }, (_, index) => index % 8 < 4 ? [255, 0, 0, 255] : [0, 0, 255, 255]).flat());
});
