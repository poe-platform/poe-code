import { describe, expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { decodePng, renderDisplayListToSvg, renderDisplayListToSvgSteps, type RenderToPngOptions } from "./raster.js";

const cases: { name: string; options: RenderToPngOptions; fill?: string; pixel: number[] }[] = [
  { name: "default white", options: {}, fill: "rgb(255,255,255)", pixel: [255, 255, 255, 255] },
  { name: "blue", options: { background: { r: 0, g: 0, b: 1 } }, fill: "rgb(0,0,255)", pixel: [0, 0, 255, 255] },
  { name: "fractional RGB", options: { background: { r: 0.25, g: 0.5, b: 0.75 } }, fill: "rgb(64,128,191)", pixel: [64, 128, 191, 255] },
  { name: "transparent", options: { transparent: true }, pixel: [0, 0, 0, 0] },
  { name: "transparent with blue requested", options: { transparent: true, background: { r: 0, g: 0, b: 1 } }, pixel: [0, 0, 0, 0] },
];

describe("SVG page background", () => {
  it.each(cases)("matches PNG for $name", ({ options, fill, pixel }) => {
    const doc = PdfDocument.create();
    doc.addPage([40, 24]).drawRect({ x: 15, y: 8, width: 10, height: 8, fill: { r: 1, g: 0, b: 0 } });
    const page = PdfDocument.load(doc.save()).getPage(0);
    const rendering = { dpi: 72, ...options };
    const svg = renderDisplayListToSvg(page.getDisplayList(), rendering);
    expect(svg).toContain('width="40" height="24" viewBox="0 0 40 24"');
    if (fill) expect(svg).toContain(`<rect x="0" y="0" width="40" height="24" fill="${fill}"/>`);
    else expect(svg).not.toContain("<rect");
    expect(svg).toContain('fill="rgb(255,0,0)"');
    const png = decodePng(page.renderToPng(rendering));
    expect([png.width, png.height]).toEqual([40, 24]);
    expect([...png.data.slice((40 + 1) * 4, (40 + 1) * 4 + 4)]).toEqual(pixel);
    expect([...png.data.slice((12 * 40 + 20) * 4, (12 * 40 + 20) * 4 + 4)]).toEqual([255, 0, 0, 255]);
  });

  it("uses the same requested background in the generator entrypoint", () => {
    const doc = PdfDocument.create();
    const display = doc.addPage([40, 24]).getDisplayList();
    const options = { dpi: 72, background: { r: 0, g: 0, b: 1 } };
    const steps = renderDisplayListToSvgSteps(display, options);
    let step = steps.next();
    while (!step.done) step = steps.next();
    expect(step.value).toContain('fill="rgb(0,0,255)"');
    expect(step.value).toBe(renderDisplayListToSvg(display, options));
  });
});
