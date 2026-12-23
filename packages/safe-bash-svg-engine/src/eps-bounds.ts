import { parseXmlSteps } from "@poe-code/xml-ast";
import { renderDisplayListToBitmapSteps, renderDisplayListToSvgSteps, type PdfDisplayList } from "@poe-code/pdf-ast";
import { drainCooperativeSteps, yieldTurn } from "safe-bash-contracts/yield";
import { measureArtwork } from "./artwork.js";
import type { SvgRenderOptions } from "./layout.js";

/** EPS bounds are integer points in the unchanged PostScript coordinate system. */
export async function epsBounds(display: PdfDisplayList, native: boolean, options: SvgRenderOptions, signal: AbortSignal): Promise<number[]> {
  let bounds: number[];
  if (native) {
    // Measure the emitted vector geometry, including transformed strokes and
    // glyph outlines. Pixel coverage can lose or move subpixel artwork.
    const svg = await drainCooperativeSteps(renderDisplayListToSvgSteps(display, { dimensionUnit: "pt", transparent: true }), signal);
    options.onAllocation?.(svg.length * 256);
    const parser = parseXmlSteps(svg, { retainContent: true });
    let parsed = parser.next();
    while (!parsed.done) { await yieldTurn(signal); parsed = parser.next(); }
    const ink = await measureArtwork(parsed.value, 72, 72, signal, options.onAllocation);
    bounds = ink ? [
      Math.floor(Math.max(0, ink.x)),
      Math.floor(Math.max(0, display.height - ink.y - ink.height)),
      Math.ceil(Math.min(display.width, ink.x + ink.width)),
      Math.ceil(Math.min(display.height, display.height - ink.y))
    ] : [0, Math.ceil(display.height), 0, Math.ceil(display.height)];
  } else {
    // Raster fallback has already flattened SVG effects. Measure its alpha
    // before compositing on white, on the PostScript integer point grid.
    const width = Math.ceil(display.width), height = Math.ceil(display.height);
    if (width * height > (options.maxPixels ?? 16_000_000)) throw new RangeError("SVG pixel limit exceeded");
    options.onAllocation?.(width * height * 64 + 512 * 1024);
    const bitmap = await drainCooperativeSteps(renderDisplayListToBitmapSteps({ ...display, width, height }, { scale: 1, transparent: true }), signal);
    let left = width, top = height, right = 0, bottom = 0;
    for (let at = 3; at < bitmap.data.length; at += 4) {
      if (at % 16384 === 3) await yieldTurn(signal);
      if (!bitmap.data[at]) continue;
      const x = ((at - 3) / 4) % width, y = Math.floor((at - 3) / 4 / width);
      left = Math.min(left, x); top = Math.min(top, y);
      right = Math.max(right, x + 1); bottom = y + 1;
    }
    bounds = right > left ? [left, height - bottom, right, height - top] : [0, height, 0, height];
  }
  return bounds[2]! > bounds[0]! && bounds[3]! > bounds[1]! ? bounds : [0, Math.ceil(display.height), 0, Math.ceil(display.height)];
}
