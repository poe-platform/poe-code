import { parseXmlSteps, type XmlElement } from "@poe-code/xml-ast";
import { decodePng, renderDisplayListToBitmapSteps, renderDisplayListToSvgSteps, type PdfDisplayList } from "@poe-code/pdf-ast";
import { drainCooperativeSteps, yieldTurn } from "safe-bash-contracts/yield";
import { measureArtwork, renderArtwork } from "./artwork.js";
import type { SvgRenderOptions, svgLayout } from "./layout.js";
import { attributes } from "./style.js";

/** Keep the top-level isolation surface before rasterization loses its extent. */
export async function epsCompositingBounds(root: XmlElement, layout: ReturnType<typeof svgLayout>, options: SvgRenderOptions, signal: AbortSignal, bounds?: { x: number; y: number; width: number; height: number }): Promise<number[] | undefined> {
  let compositing = false;
  const select = async (node: XmlElement): Promise<XmlElement | undefined> => {
    await yieldTurn(signal);
    // Definitions remain available to paint servers and uses, but do not paint.
    if (["defs", "symbol", "clipPath", "mask", "pattern", "marker", "linearGradient", "radialGradient"].includes(node.localName)) return node;
    const a = attributes(node);
    const opacity = a.opacity?.endsWith("%") ? Number(a.opacity.slice(0, -1)) / 100 : Number(a.opacity ?? 1);
    if (a.display === "none" || opacity <= 0) return;
    // A tighter clip has its own painted extent, not the top-level surface.
    if (node !== root && node.localName === "svg" || a["clip-path"] && a["clip-path"] !== "none" || a.mask && a.mask !== "none") return;
    if (opacity > 0 && opacity < 1) { compositing = true; return node; }
    const children: XmlElement[] = [];
    for (const child of node.children) {
      const selected = await select(child);
      if (selected) children.push(selected);
    }
    if (!children.length) return;
    return { ...node, children, content: children };
  };
  const selected = await select(root);
  if (!compositing || !selected) return;
  // Only painted isolation surfaces contribute. Geometry alone also includes
  // hidden/fill=none elements; unrelated opaque siblings must not activate one.
  options.onAllocation?.(Math.ceil(layout.width) * Math.ceil(layout.height) * 64 + 512 * 1024);
  const png = await renderArtwork(selected, layout.width / layout.scaleX, layout.height / layout.scaleY,
    { ...layout, pageWidth: layout.width, pageHeight: layout.height, left: 0, top: 0, backgroundColor: undefined },
    options.maxPixels ?? 16_000_000, signal, bounds, options.onAllocation);
  const bitmap = decodePng(png);
  let painted = false;
  for (let at = 3; at < bitmap.data.length; at += 4) {
    if (at % 16384 === 3) await yieldTurn(signal);
    if (bitmap.data[at]) { painted = true; break; }
  }
  if (!painted) return;
  const unitX = 72 / layout.dpiX, unitY = 72 / layout.dpiY;
  const pageWidth = layout.pageWidth * unitX, pageHeight = layout.pageHeight * unitY;
  const left = Math.floor(layout.left * unitX), top = Math.floor(layout.top * unitY);
  // librsvg allocates an integer-sized Cairo isolation surface. Cairo's
  // surface-pattern sampling includes its far edge; the page clips that edge.
  return [
    Math.max(0, left),
    Math.max(0, Math.floor(pageHeight - top - Math.ceil(layout.height * unitY) - 1)),
    Math.min(Math.ceil(pageWidth), left + Math.ceil(layout.width * unitX) + 1),
    Math.min(Math.ceil(pageHeight), Math.ceil(pageHeight - top))
  ];
}

/** EPS bounds are integer points in the unchanged PostScript coordinate system. */
export async function epsBounds(display: PdfDisplayList, native: boolean, options: SvgRenderOptions, signal: AbortSignal, composited?: number[]): Promise<number[]> {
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
  if (composited && composited[2]! > composited[0]! && composited[3]! > composited[1]!) {
    return bounds[2]! > bounds[0]! && bounds[3]! > bounds[1]!
      ? [Math.min(bounds[0]!, composited[0]!), Math.min(bounds[1]!, composited[1]!), Math.max(bounds[2]!, composited[2]!), Math.max(bounds[3]!, composited[3]!)]
      : composited;
  }
  return bounds[2]! > bounds[0]! && bounds[3]! > bounds[1]! ? bounds : [0, Math.ceil(display.height), 0, Math.ceil(display.height)];
}
