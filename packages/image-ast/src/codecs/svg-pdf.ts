import { SvgArtworkProbe, svgArtworkPixels } from "./svg-artwork.js";
import { pdfImageDimensions } from "./pdf-geometry.js";
import { compositePdfBackground } from "./pdf-background.js";
import { embedPdfImage } from "./pdf-pixels.js";
import {multiplySvgMatrices,applySvgTransform} from "./svg-transform.js";
import type {SvgMatrix} from "./svg-renderer.js";
import {svgPathSteps,svgPathTokens,type SvgPathPoint} from "./svg-path.js";
import {parseSvgNumber} from "./svg-number.js";
import {rasterSvgElement,svgInheritedFields,type SvgPixel} from "./svg-renderer.js";
export type {SvgPixel} from "./svg-renderer.js";
export {FONT_5X7} from "./font-5x7.js";
import { loadPdf } from "../pdf-runtime.js";
import { parseColor, type ImageMetadata, type RgbaImage, type SharpInputOptions } from "../ast.js";
import { decodePngImage } from "./png.js";




function unescapeSvgText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, String.fromCharCode(34))
    .replace(/&apos;|&#39;/g, String.fromCharCode(39))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

export function isPdfBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 5) return false;
  const limit = Math.min(bytes.length - 5, 1024);
  for (let i = 0; i <= limit; i++) {
    if (
      bytes[i] === 0x25 && // %
      bytes[i + 1] === 0x50 && // P
      bytes[i + 2] === 0x44 && // D
      bytes[i + 3] === 0x46 && // F
      bytes[i + 4] === 0x2d // -
    ) {
      return true;
    }
  }
  return false;
}

export function isSvgBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 5) return false;
  const head = new TextDecoder("utf-8", { fatal: false })
    .decode(bytes.subarray(0, Math.min(bytes.length, 512)))
    .trimStart();
  return head.startsWith("<svg") || /<(?:[\w.-]+:)?svg(?:\s|\/?>)/.test(head);
}

export function readPdfMetadata(
  bytes: Uint8Array,
  options?: Pick<SharpInputOptions, "page" | "density" | "densityY" | "useCropBox">
): ImageMetadata {
  const { PdfDocument, dictGet } = loadPdf();
  const doc = PdfDocument.load(bytes);
  const pageIdx = Math.max(0, Math.min(doc.pageCount - 1, options?.page ?? 0));
  const page = doc.getPage(pageIdx);
  const density = options?.density ?? 72;
  const unit = doc.cos.resolve(dictGet(page.pageDict, "UserUnit"));
  const userUnit = unit?.kind === "number" && Number.isFinite(unit.value) && unit.value > 0 ? unit.value : 1;
  const densityY = options?.densityY ?? density;
  const { width, height } = pdfImageDimensions({ mediaBox: page.getMediaBox(), cropBox: page.getCropBox(), rotation: page.getRotation(), userUnit }, options);

  return {
    format: "pdf",
    width,
    height,
    space: "srgb",
    channels: 4,
    depth: "uchar",
    density,
    ...(options?.densityY === undefined ? {} : { resolution: { x: density, y: densityY, unit: "inch" as const } }),
    hasAlpha: true,
    pages: doc.pageCount,
    pagePrimary: pageIdx,
    size: bytes.byteLength
  };
}

export function decodePdfImage(
  bytes: Uint8Array,
  options?: Pick<SharpInputOptions, "page" | "density" | "densityY" | "useCropBox" | "pdfBackground">
): RgbaImage {
  const { PdfDocument, renderPdfPageToPng } = loadPdf();
  const doc = PdfDocument.load(bytes);
  const pageIdx = Math.max(0, Math.min(doc.pageCount - 1, options?.page ?? 0));
  const density = options?.density ?? 72;
  const densityY = options?.densityY ?? density;
  const rotation = doc.getPage(pageIdx).getRotation(), quarter = rotation === 90 || rotation === 270;
  const background = parseColor(options?.pdfBackground ?? "white");
  const pngBytes = renderPdfPageToPng(bytes, pageIdx, { transparent: background.a < 255, background: { r: background.r / 255, g: background.g / 255, b: background.b / 255 }, useCropBox: options?.useCropBox, ...(densityY === density ? { scale: density / 72 }
    : { dpiX: quarter ? densityY : density, dpiY: quarter ? density : densityY }) });
  const { properties: ignoredProperties, ...decoded } = decodePngImage(pngBytes);
  compositePdfBackground(decoded.data, background);
  return {
    ...decoded,
    format: "pdf",
    density,
    ...(options?.densityY === undefined ? {} : { resolution: { x: density, y: densityY, unit: "inch" as const } }),
    pages: doc.pageCount
  };
}

export function encodePdfImage(img: RgbaImage): Uint8Array {
  const { PdfDocument } = loadPdf();
  const doc = PdfDocument.create();
  for (const image of img.pdfPages ?? [img]) {
    const embedded = embedPdfImage(doc, image);
    const { resolution, density } = image;
    const scale = resolution?.unit === "cm" ? 2.54 : resolution?.unit === "meter" ? 0.0254 : 1;
    const x = (resolution?.x ?? density) * scale, y = (resolution?.y ?? density) * scale;
    // ImageMagick defaults both PDF axes when either resolution axis is unset.
    const xDensity = x > 0 && y > 0 ? x : 72, yDensity = x > 0 && y > 0 ? y : 72;
    const canvas = image.virtualCanvas;
    const pageWidth = canvas?.width || image.width, pageHeight = canvas?.height || image.height;
    // Fit in pixel geometry first, then convert both page and image to points.
    const fit = Math.min(1, pageWidth / image.width, pageHeight / image.height);
    const width = Math.max(1, Math.round(image.width * fit)) * 72 / xDensity;
    const height = Math.max(1, Math.round(image.height * fit)) * 72 / yDensity;
    const page = doc.addPage([pageWidth * 72 / xDensity, pageHeight * 72 / yDensity]);
    page.drawImage(embedded, {
      x: canvas?.x ?? 0,
      y: canvas?.y ?? 0,
      width,
      height
    });
  }
  return doc.save();
}


function getAttr(tagText: string, attrName: string): string | undefined {
  const regex = new RegExp(`(?:^|[\\s"'])${attrName}\\s*=\\s*["']([^"']*)["']`, "i");
  const match = regex.exec(tagText);
  return match?.[1];
}

export function readSvgMetadata(
  bytes: Uint8Array,
  options?: { readonly density?: number }
): ImageMetadata {
  const text = new TextDecoder().decode(bytes);
  const svgTagMatch = /<(?:[\w.-]+:)?svg\b[^>]*>/i.exec(text);
  const svgTag = svgTagMatch?.[0] ?? "";
  const viewBoxRaw = getAttr(svgTag, "viewBox");
  let baseW = 300;
  let baseH = 150;
  if (viewBoxRaw) {
    const parts = viewBoxRaw
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (parts.length === 4 && parts[2]! > 0 && parts[3]! > 0) {
      baseW = parts[2]!;
      baseH = parts[3]!;
    }
  }
  baseW = parseSvgNumber(getAttr(svgTag, "width"), baseW);
  baseH = parseSvgNumber(getAttr(svgTag, "height"), baseH);

  const density = options?.density ?? 72;
  const scale = density / 72;
  const width = Math.max(1, Math.round(baseW * scale));
  const height = Math.max(1, Math.round(baseH * scale));

  return {
    format: "svg",
    width,
    height,
    space: "srgb",
    channels: 4,
    depth: "uchar",
    density,
    hasAlpha: true,
    size: bytes.byteLength
  };
}



/** Shared blend arithmetic for buffered and caller-backed raster surfaces. */
export function blendSvgPixel(data: Uint8Array, idx: number, r: number, g: number, b: number, a: number): void {
  const srcA = a / 255;
  const dstA = data[idx + 3]! / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) return;
  data[idx] = Math.round((r * srcA + data[idx]! * dstA * (1 - srcA)) / outA);
  data[idx + 1] = Math.round((g * srcA + data[idx + 1]! * dstA * (1 - srcA)) / outA);
  data[idx + 2] = Math.round((b * srcA + data[idx + 2]! * dstA * (1 - srcA)) / outA);
  data[idx + 3] = Math.round(outA * 255);
}

export function decodeSvgImage(bytes: Uint8Array, options?: Pick<SharpInputOptions, "density" | "checkBudget">): RgbaImage {
  options?.checkBudget?.();
  const meta = readSvgMetadata(bytes, options), {width, height, density} = meta;
  const data = new Uint8Array(new ArrayBuffer(width * height * 4 + height), 0, width * height * 4);
  for (const pixel of svgRasterSteps(bytes, options, meta)) {if (!pixel) continue; const [x, y, r, g, b, a] = pixel; blendSvgPixel(data, (y * width + x) * 4, r, g, b, a);}
  return {width, height, data, format: "svg", space: "srgb", channels: 4, depth: "uchar", density, hasAlpha: true};
}

export function* svgRasterSteps(
  bytes: Uint8Array,
  options?: Pick<SharpInputOptions, "density" | "checkBudget">,
  meta: ImageMetadata = readSvgMetadata(bytes, options)
): Generator<SvgPixel | undefined, void, unknown> {
  options?.checkBudget?.();
  const { width, height, density } = meta;
  const text = new TextDecoder().decode(bytes);
  if (new SvgArtworkProbe().write(text)) { yield* svgArtworkPixels(text, meta, options); return; }
  const svgTagMatch = /<(?:[\w.-]+:)?svg\b[^>]*>/i.exec(text);
  const svgTag = svgTagMatch?.[0] ?? "";
  const viewBoxRaw = getAttr(svgTag, "viewBox");
  let vbMinX = 0;
  let vbMinY = 0;
  let vbW = width / (density / 72);
  let vbH = height / (density / 72);
  if (viewBoxRaw) {
    const parts = viewBoxRaw
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (parts.length === 4 && parts[2]! > 0 && parts[3]! > 0) {
      vbMinX = parts[0]!;
      vbMinY = parts[1]!;
      vbW = parts[2]!;
      vbH = parts[3]!;
    }
  }
  const scaleX = width / Math.max(1e-6, vbW);
  const scaleY = height / Math.max(1e-6, vbH);
  type Mat2D = SvgMatrix;
  const parseTransformAttr = (raw: string | undefined): Mat2D => {
    let cur: Mat2D = [1, 0, 0, 1, 0, 0];
    if (!raw) return cur;
    const fnRe = /(matrix|translate|scale|rotate)\s*\(([^)]*)\)/gi;
    let m: RegExpExecArray | null;
    while ((m = fnRe.exec(raw)) !== null) {
      const kind = m[1]!.toLowerCase();
      const args = m[2]!
        .trim()
        .split(/[\s,]+/)
        .map(Number)
        .filter(Number.isFinite);
      cur = applySvgTransform(cur, kind, args);
    }
    return cur;
  };
  const rootCtm: Mat2D = [scaleX, 0, 0, scaleY, -vbMinX * scaleX, -vbMinY * scaleY];
  let activeCtm: Mat2D = rootCtm;
  const mapPt = (ux: number, uy: number): [number, number] => [
    activeCtm[0] * ux + activeCtm[2] * uy + activeCtm[4],
    activeCtm[1] * ux + activeCtm[3] * uy + activeCtm[5]
  ];

  const parsePointsList = (ptsRaw: string | undefined): Array<[number, number]> => {
    if (!ptsRaw) return [];
    const nums = ptsRaw
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter(Number.isFinite);
    const pts: Array<[number, number]> = [];
    for (let i = 0; i + 1 < nums.length; i += 2) {
      pts.push(mapPt(nums[i]!, nums[i + 1]!));
    }
    return pts;
  };

  const parsePathPoints = (dRaw: string | undefined, magickFill: boolean): { readonly pts: SvgPathPoint[]; readonly closed: boolean } => {
    const tokens = svgPathTokens(dRaw ?? ""), steps = svgPathSteps(magickFill), pts: SvgPathPoint[] = [];
    let next = steps.next();
    while (!next.done) {
      if (next.value === undefined) next = steps.next(tokens.next().value);
      else { pts.push([...mapPt(next.value[0],next.value[1]),next.value[2]??0]); next = steps.next(); }
    }
    return {pts, closed: next.value};
  };

  let syntaxWork = 0, pixelWork = 0;
  const ctmStack: Mat2D[] = [rootCtm];
  const styleStack: Array<Record<string,string|undefined>> = [Object.fromEntries(svgInheritedFields.map(name=>[name,getAttr(svgTag,name)]))];
  // Rasterize <rect>, <circle>, <ellipse>, <line>, <polygon>, and <polyline> elements in document order
  const elemRegex = /<text\b([^>]*)>([\s\S]*?)<\/text>|<(\/?)(g|rect|circle|ellipse|line|polygon|polyline|path)\b([^>]*)\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = elemRegex.exec(text)) !== null) {
    options?.checkBudget?.();
    if (++syntaxWork % 16384 === 0) yield undefined;
    const isTextTag = match[1] !== undefined && match[3] === undefined && match[4] === undefined;
    const isClose = !isTextTag && match[3] === "/";
    const tag = isTextTag ? "text" : match[4]!.toLowerCase();
    const attrs = isTextTag ? match[1]! : match[5]!;
    const textContent = isTextTag ? unescapeSvgText(match[2] ?? "") : "";
    const isSelfClose = !isTextTag && match[0]!.endsWith("/>");
    if (tag === "g") {
      if (isClose) {
        if (ctmStack.length > 1) { ctmStack.pop(); styleStack.pop(); }
        activeCtm = ctmStack[ctmStack.length - 1]!;
      } else if (!isSelfClose) {
        const nextCtm = multiplySvgMatrices(ctmStack[ctmStack.length - 1]!, parseTransformAttr(getAttr(attrs, "transform")));
        const nextStyle = {...styleStack[styleStack.length-1]};
        for (const name of svgInheritedFields) nextStyle[name] = getAttr(attrs,name) ?? nextStyle[name];
        styleStack.push(nextStyle);
        ctmStack.push(nextCtm);
        activeCtm = nextCtm;
      }
      continue;
    }
    if (isClose) continue;
    const elemTransform = getAttr(attrs, "transform");
    const prevCtm = ctmStack[ctmStack.length - 1]!;
    activeCtm = elemTransform ? multiplySvgMatrices(prevCtm, parseTransformAttr(elemTransform)) : prevCtm;
    const parsed = tag === "path" ? parsePathPoints(getAttr(attrs, "d"), getAttr(attrs, "data-magick-fill") === "1") : undefined;
    const points = parsed?.pts ?? (tag === "polygon" || tag === "polyline" ? parsePointsList(getAttr(attrs, "points")) : []);
    const fields: Record<string,string|undefined> = {};
    for (const name of ["data-magick-stroke", "data-magick-fill", "shape-rendering", "cx", "cy", "fill", "fill-rule", "fill-opacity", "font-size", "height", "opacity", "r", "rx", "ry", "stroke", "stroke-opacity", "stroke-width", "text-anchor", "xml:space", "width", "x", "x1", "x2", "y", "y1", "y2"]) fields[name] = getAttr(attrs, name) ?? styleStack[styleStack.length-1]![name];
    const steps = rasterSvgElement({tag,attrs:fields,matrix:activeCtm,pointCount:points.length,closed:parsed?.closed??false,textLength:textContent.length},{width,height,vbW,vbH});
    let next = steps.next();
    try { while (!next.done) {
      const event = next.value;
      if (!event || ++pixelWork % 1024 === 0) options?.checkBudget?.();
      if (event && "kind" in event) next = steps.next(event.kind === "point" ? points[event.index] : textContent.charCodeAt(event.index));
      else { yield event; next = steps.next(); }
    }} finally { steps.return(); }

  }

}
