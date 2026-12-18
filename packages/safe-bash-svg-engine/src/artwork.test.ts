import { expect, test } from "vitest";
import { decodePng, PdfDocument, renderDisplayListToPngSteps } from "@poe-code/pdf-ast";
import { drainCooperativeSteps } from "safe-bash-contracts/yield";
import { renderSvgDocument } from "./index.js";

// Interior samples follow SVG 1.1 geometry/compositing; avoid antialiased edges.
const cases = [
  ["elliptical arcs", '<path d="M2 8a6 6 0 1 0 12 0a6 6 0 1 0-12 0" fill="red"/>', [8, 8], [255, 0, 0, 255]],
  ["linear gradients", '<defs><linearGradient id="p"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs><rect width="16" height="16" fill="url(#p)"/>', [8, 8], [120, 0, 135, 255]],
  ["patterns", '<defs><pattern id="p" width="4" height="4" patternUnits="userSpaceOnUse"><rect width="2" height="4" fill="red"/></pattern></defs><rect width="16" height="16" fill="url(#p)"/>', [8, 8], [255, 0, 0, 255]],
  ["use", '<defs><rect id="p" width="8" height="8" fill="red"/></defs><use href="#p" x="4" y="4"/>', [8, 8], [255, 0, 0, 255]],
  ["masks", '<defs><mask id="p"><rect width="8" height="16" fill="white"/></mask></defs><rect width="16" height="16" fill="red" mask="url(#p)"/>', [12, 8], [0, 0, 0, 0]],
  ["clips", '<defs><clipPath id="p"><rect width="8" height="16"/></clipPath></defs><rect width="16" height="16" fill="red" clip-path="url(#p)"/>', [12, 8], [0, 0, 0, 0]],
  ["filters", '<defs><filter id="p" color-interpolation-filters="sRGB"><feFlood flood-color="red"/></filter></defs><rect width="16" height="16" filter="url(#p)"/>', [8, 8], [255, 0, 0, 255]],
  ["markers", '<defs><marker id="p" markerWidth="4" markerHeight="4" refX="2" refY="2" markerUnits="userSpaceOnUse"><rect width="4" height="4" fill="red"/></marker></defs><path d="M2 8H8" stroke="blue" marker-end="url(#p)"/>', [8, 8], [255, 0, 0, 255]],
  ["group opacity", '<g opacity="0.5"><rect width="12" height="16" fill="red"/><rect x="4" width="12" height="16" fill="red"/></g>', [8, 8], [255, 0, 0, 128]],
  ["nested viewports", '<svg x="4" y="4" width="8" height="8" viewBox="0 0 2 2"><rect width="2" height="2" fill="red"/></svg>', [8, 8], [255, 0, 0, 255]],
] as const;

test.each(["Καλημέρα", "Привет", "A\u0301"])("shapes Unicode text %s with the bundled font", async text => {
  const svg = (opacity: string) => `<svg width="160" height="32"><text x="4" y="24" font-size="20" ${opacity}>${text}</text></svg>`;
  // Opacity selects the existing full SVG renderer, even when fully opaque.
  const reference = decodePng(await renderSvgDocument(svg('opacity="1"'), "png"));
  const actual = decodePng(await renderSvgDocument(svg(""), "png"));
  expect(actual).toEqual(reference);
  expect(actual.data.some((value, offset) => offset % 4 === 3 && value > 0)).toBe(true);
  const page = PdfDocument.load(await renderSvgDocument(svg(""), "pdf")).getPage(0).evaluateDisplayList();
  expect(page.glyphs).toHaveLength(0);
  const pdf = decodePng(await drainCooperativeSteps(renderDisplayListToPngSteps(page, { scale: 96 / 72, transparent: true }), new AbortController().signal));
  expect(pdf.data).toEqual(reference.data);
});

test.each(cases)("renders %s in PNG and PDF", async (_name, body, position, expected) => {
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16">${body}</svg>`;
  for (const format of ["png", "pdf"] as const) {
    const bytes = await renderSvgDocument(source, format);
    const png = format === "png" ? bytes : await drainCooperativeSteps(renderDisplayListToPngSteps(
      PdfDocument.load(bytes).getPage(0).evaluateDisplayList(), { scale: 96 / 72, transparent: true }
    ), new AbortController().signal);
    const image = decodePng(png);
    expect([image.width, image.height]).toEqual([16, 16]);
    expect(image.data.some((value, offset) => offset % 4 === 3 && value > 0)).toBe(true);
    const offset = (position[1] * 16 + position[0]) * 4;
    for (let channel = 0; channel < 4; channel++) expect(Math.abs(image.data[offset + channel]! - expected[channel]!)).toBeLessThanOrEqual(1);
  }
});

test("renders embedded PNG image pixels without loading external resources", async () => {
  const red = await renderSvgDocument('<svg width="2" height="2"><rect width="2" height="2" fill="red"/></svg>', "png");
  const source = `<svg width="8" height="8"><image width="8" height="8" href="data:image/png;base64,${Buffer.from(red).toString("base64")}"/></svg>`;
  const image = decodePng(await renderSvgDocument(source, "png"));
  expect([...image.data.slice(4 * (4 * 8 + 4), 4 * (4 * 8 + 4) + 4)]).toEqual([255, 0, 0, 255]);
});

test.each(["https://example.com/picture.png", "file:///etc/passwd", "../picture.png", "data:image/svg+xml;base64,PHN2Zy8+"])("rejects ungranted resource %s", async href => {
  await expect(renderSvgDocument(`<svg width="8" height="8"><image width="8" height="8" href="${href}"/></svg>`, "png")).rejects.toThrow("External SVG resources");
});

test("retains text in artwork and keeps per-render instances independent", async () => {
  const source = '<svg width="32" height="16"><g opacity="0.5"><text x="1" y="12">Text</text></g></svg>';
  const [first, second] = await Promise.all([renderSvgDocument(source, "png"), renderSvgDocument(source, "png")]);
  expect(first).toEqual(second);
  expect(decodePng(first).data.some((value, offset) => offset % 4 === 3 && value > 0)).toBe(true);
});

test("bounds advanced artwork before rendering and preserves cancellation identity", async () => {
  const source = '<svg width="16" height="16"><g opacity="0.5"><rect width="16" height="16"/></g></svg>';
  await expect(renderSvgDocument(source, "png", { maxPixels: 255 })).rejects.toThrow("pixel limit");
  await expect(renderSvgDocument(source, "png", { maxNodes: 1 })).rejects.toThrow();
  const reason = new Error("cancel artwork");
  await expect(renderSvgDocument(source, "png", { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
});

test("meters WASM execution and recovers with an independent instance", async () => {
  const { createRenderer } = await import("../dist/renderer.js");
  const { loadWasm } = await import("#svg-wasm");
  const renderer = await createRenderer(await loadWasm());
  renderer.budget(1);
  expect(() => new renderer.Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16"/></svg>')).toThrow(WebAssembly.RuntimeError);
  const png = decodePng(await renderSvgDocument('<svg width="2" height="2"><rect width="2" height="2" fill="red" opacity="0.5"/></svg>', "png"));
  expect([...png.data.slice(0, 4)]).toEqual([255, 0, 0, 128]);
});

test("applies fill opacity to text spans and paint servers selected by CSS", async () => {
  const text = decodePng(await renderSvgDocument('<svg width="32" height="16"><text x="1" y="12"><tspan fill-opacity="0.5">Text</tspan></text></svg>', "png"));
  let alpha = 0;
  for (let offset = 3; offset < text.data.length; offset += 4) alpha = Math.max(alpha, text.data[offset]!);
  expect(alpha).toBe(128);
  const source = '<svg width="16" height="16"><style>.paint { fill:url(#p) }</style><defs><radialGradient id="p"><stop stop-color="red"/><stop offset="0.5" stop-color="red"/><stop offset="1" stop-color="blue"/></radialGradient></defs><rect class="paint" width="16" height="16"/></svg>';
  const image = decodePng(await renderSvgDocument(source, "png"));
  expect([...image.data.slice((8 * 16 + 8) * 4, (8 * 16 + 8) * 4 + 4)]).toEqual([255, 0, 0, 255]);
});

test("charges embedded image pixels even when the image is scaled down", async () => {
  const png = await renderSvgDocument('<svg width="4" height="4"><rect width="4" height="4"/></svg>', "png");
  const source = `<svg width="1" height="1"><image width="1" height="1" href="data:image/png;base64,${Buffer.from(png).toString("base64")}"/></svg>`;
  await expect(renderSvgDocument(source, "png", { maxPixels: 1 })).rejects.toThrow("pixel limit");
});
