import { readJpxHeader } from "./jpx-header.js";
import { createIccColorTransform } from "../content/icc-color.js";
import type { PdfResourceRequest } from "../content/stored-dictionary.js";
import { applyImageMaskPixel } from "./mask-pixel.js";
import { pdfImageCodec } from "../cos/filter-stream.js";
import { assertDecodedByteBudget } from "../cos/limits.js";
import { Jbig2Image, JpegImage, JpxImage } from "../vendor/pdfjs-image-decoders.mjs";
import { DeviceCmykCS } from "../vendor/pdfjs-fonts.mjs";
import { cmykToRgb } from "./cmyk.js";
import { createCalibratedColorSpace, type CalibratedColorSpace } from "../content/calibrated-color.js";
import { PdfError } from "../errors.js";
import {
  dictGet,
  type PdfContentNode,
  type PdfCosArray,
  type PdfCosDict,
  type PdfCosNode,
  type PdfCosStream,
} from "../ast.js";
import { multiplyMatrices } from "../content/evaluator.js";
import { parseContentStream } from "../content/parser.js";
import { evalShadingFunctionToComponents, evalShadingFunctionSteps, type PdfFunctionSource } from "../content/evaluator.js";
import { decodePdfFilter, extractDecodeParms } from "../cos/filters.js";
import { lzwImageSize } from "./lzw-image-size.js";
import { ParsedCosDocument } from "../cos/parser.js";
import type { RgbaBitmap } from "../render/raster.js";
const cmykColorSpace = new DeviceCmykCS();

export interface PdfExtractedImage {
  readonly pageNumber: number;
  readonly imageIndex: number;
  readonly type: "image" | "stencil" | "smask" | "mask";
  readonly objectId?: { readonly objNum: number; readonly genNum: number } | undefined;
  readonly inline: boolean;
  /** Current image unit-square transform in PDF page coordinates. */
  readonly matrix: Readonly<Matrix6>;
  readonly width: number;
  readonly height: number;
  readonly colorSpace: "rgb" | "gray" | "cmyk" | "index";
  readonly colorSpaceLabel?:
    | "rgb"
    | "gray"
    | "cmyk"
    | "index"
    | "icc"
    | "lab"
    | "sep"
    | "devn"
    | "cal-gray"
    | "cal-rgb"
    | "-"
    | undefined;
  readonly components: number;
  readonly bitsPerComponent: number;
  readonly encoding: "image" | "jpeg" | "ccitt" | "jbig2" | "jpx";
  readonly interpolate: boolean;
  readonly xPpi: number;
  readonly yPpi: number;
  readonly byteLength: number;
  readonly bitmap: RgbaBitmap;
  readonly rawJpegBytes?: Uint8Array | undefined;
  readonly rawEncodedBytes?: Uint8Array | undefined;
  readonly jbig2GlobalsBytes?: Uint8Array | undefined;
  readonly ccittParams?: {
    readonly k: number;
    readonly blackIs1: boolean;
    readonly byteAlign: boolean;
    readonly columns?: number;
    readonly endOfLine?: boolean;
  } | undefined;
}

type Matrix6 = [number, number, number, number, number, number];

interface PageLeaf {
  readonly pageDict: PdfCosDict;
  readonly inheritedResources?: PdfCosDict | undefined;
}

function *collectPageLeavesSteps(
  doc: ParsedCosDocument,
  node: PdfCosNode | undefined,
  inheritedResources: PdfCosDict | undefined,
  out: PageLeaf[] = [],
  visited = new Set<number>()
): Generator<void, PageLeaf[], void> {
  let work = 0;
  if (!node) return out;
  if (node.kind === "ref") {
    if (visited.has(node.objectNumber)) return out;
    visited.add(node.objectNumber);
  }
  const dict = doc.resolveDict(node);
  if (!dict) return out;
  const ownRes = doc.resolveDict(dictGet(dict, "Resources")) ?? inheritedResources;
  const kids = doc.resolveArray(dictGet(dict, "Kids"));
  if (kids) {
    for (const k of kids.items) {
    if (++work % 16384 === 0) yield;
      (yield* collectPageLeavesSteps(doc, k, ownRes, out, visited));
    }
  } else {
    out.push({ pageDict: dict, inheritedResources: ownRes });
  }
  return out;
}

function *decodeContentBytesSteps(doc: ParsedCosDocument, contentsNode: PdfCosNode | undefined): Generator<void, Uint8Array, void> {
  let work = 0;
  if (!contentsNode) return new Uint8Array(0);
  const resolved = doc.resolve(contentsNode);
  if (!resolved) return new Uint8Array(0);
  if (resolved.kind === "stream") {
    return doc.decodeStream(resolved);
  }
  if (resolved.kind === "array") {
    const parts: Uint8Array[] = [];
    let total = 0;
    for (const item of resolved.items) {
    if (++work % 16384 === 0) yield;
      const st = doc.resolve(item);
      if (st?.kind === "stream") {
        const dec = doc.decodeStream(st);
        parts.push(dec);
        total += dec.byteLength + 1;
      }
    }
    const merged = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
    if (++work % 16384 === 0) yield;
      merged.set(p, off);
      off += p.byteLength;
      merged[off++] = 10;
    }
    return merged;
  }
  return new Uint8Array(0);
}

export interface ResolvedColorSpace {
  readonly colorSpace: "rgb" | "gray" | "cmyk" | "index";
  readonly colorSpaceLabel?:
    | "rgb"
    | "gray"
    | "cmyk"
    | "index"
    | "icc"
    | "lab"
    | "sep"
    | "devn"
    | "cal-gray"
    | "cal-rgb"
    | "-"
    | undefined;
  readonly components: number;
  readonly palette?: Uint8Array | undefined;
  readonly baseComponents?: number | undefined;
  readonly isSeparation?: boolean | undefined;
  readonly isDeviceN?: boolean | undefined;
  readonly separationAltSpace?: "rgb" | "gray" | "cmyk" | undefined;
  readonly tintFunctionDoc?: ParsedCosDocument | undefined;
  readonly tintFunctionNode?: PdfCosNode | undefined;
  readonly tintFunctionSources?: WeakMap<PdfCosStream, PdfFunctionSource> | undefined;
  readonly icc?: ReturnType<typeof createIccColorTransform>;
  readonly calibrated?: CalibratedColorSpace | undefined;
  readonly alternateCalibrated?: CalibratedColorSpace | undefined;
}

export type PdfImageColorRequest = PdfResourceRequest
  | { kind: "resolve"; node: PdfCosNode | undefined }
  | { kind: "palette"; node: PdfCosStream | Extract<PdfCosNode, { kind: "string" }>; maxBytes: number }
  | { kind: "icc"; profile: PdfCosStream }
  | { kind: "calibrated"; family: "CalGray" | "CalRGB" | "Lab"; parameters: PdfCosNode | undefined }
  | { kind: "tint"; node: PdfCosNode | undefined }
  | { kind: "admit"; bytes: number }
  | { kind: "samples"; samples: Uint8Array; width: number; color: ResolvedColorSpace };

function *resolveColorSpaceInfoSteps(doc: ParsedCosDocument, node: PdfCosNode | undefined,
  resources: PdfCosDict | undefined): Generator<void, ResolvedColorSpace, void> {
  const work = imageColorSpaceProgram(node, resources);
  try {
    let step = work.next();
    while (!step.done) {
      yield;
      const request = step.value;
      let result: unknown;
      switch (request?.kind) {
        case "resolve": result = doc.resolve(request.node); break;
        case "resource": { const map=doc.resolveDict(dictGet(request.resources,request.category)); result=map?dictGet(map,request.name):undefined; break; }
        case "palette": result = request.node.kind === "stream" ? doc.decodeStream(request.node) : request.node.bytes; break;
        case "icc":
          try { result = createIccColorTransform(doc.decodeStream(request.profile)); }
          catch (error) {
            if (!(error instanceof PdfError) || (error.code !== "E_PARSE" && error.code !== "E_CAPABILITY")) throw error;
          }
          break;
        case "calibrated": result = createCalibratedColorSpace(doc, request.family, request.parameters); break;
        case "tint": result = { doc, node: request.node }; break;
        case "samples": result = yield* decodeSamplesToRgbaSteps(request.samples, request.width, 1, 8, request.color); break;
      }
      step = work.next(result);
    }
    return step.value;
  } finally { work.return(undefined as never); }
}

export function *imageColorSpaceProgram(
  csNode: PdfCosNode | undefined,
  resourcesDict: PdfCosDict | undefined,
  maxDepth = Infinity, depth = 0, activeNames = new Set<string>()
): Generator<PdfImageColorRequest | undefined, ResolvedColorSpace, unknown> {
  if (depth > maxDepth) throw new PdfError("E_LIMIT", "PDF image color depth limit exceeded");
  let work = 0;
  if (!csNode) return { colorSpace: "rgb", colorSpaceLabel: "rgb", components: 3 };
  const resolved = (yield { kind: "resolve", node: csNode }) as PdfCosNode | undefined;
  if (!resolved) return { colorSpace: "rgb", colorSpaceLabel: "rgb", components: 3 };

  if (resolved.kind === "name") {
    const name = resolved.decoded;
    if (name === "DeviceGray" || name === "G" || name === "CalGray") {
      return { colorSpace: "gray", colorSpaceLabel: name === "CalGray" ? "cal-gray" : "gray", components: 1 };
    }
    if (name === "DeviceCMYK" || name === "CMYK") {
      return { colorSpace: "cmyk", colorSpaceLabel: "cmyk", components: 4 };
    }
    if (name === "Indexed" || name === "I") {
      return { colorSpace: "index", colorSpaceLabel: "index", components: 1 };
    }
    if (name === "DeviceRGB" || name === "RGB" || name === "CalRGB") {
      return { colorSpace: "rgb", colorSpaceLabel: name === "CalRGB" ? "cal-rgb" : "rgb", components: 3 };
    }
    const mapped = resourcesDict ? (yield {kind:"resource",resources:resourcesDict,category:"ColorSpace",name}) as PdfCosNode | undefined : undefined;
    if (mapped) {
      if (activeNames.has(name)) throw new PdfError("E_PARSE", "Cyclic image color space");
      activeNames.add(name);
      try { return (yield* imageColorSpaceProgram(mapped, resourcesDict, maxDepth, depth + 1, activeNames)); }
      finally { activeNames.delete(name); }
    }
    throw new PdfError("E_CAPABILITY", `Unsupported image color space: ${name}`);
  }

  if (resolved.kind === "array" && resolved.items.length > 0) {
    const first = (yield { kind: "resolve", node: resolved.items[0] }) as PdfCosNode | undefined;
    const kindName = first?.kind === "name" ? first.decoded : "";
    if (kindName === "Indexed" || kindName === "I") {
      if (resolved.items.length !== 4) throw new PdfError("E_PARSE", "Invalid Indexed color space");
      const baseInfo = (yield* imageColorSpaceProgram(resolved.items[1], resourcesDict, maxDepth, depth + 1, activeNames));
      if (baseInfo.colorSpace === "index") throw new PdfError("E_PARSE", "Indexed base cannot be Indexed");
      const hivalNode = (yield { kind: "resolve", node: resolved.items[2] }) as PdfCosNode | undefined;
      if (hivalNode?.kind !== "number" || !Number.isInteger(hivalNode.value) || hivalNode.value < 0 || hivalNode.value > 255) throw new PdfError("E_PARSE", "Invalid Indexed hival");
      const hival = hivalNode.value;
      const lookupNode = (yield { kind: "resolve", node: resolved.items[3] }) as PdfCosNode | undefined;
      let palette: Uint8Array | undefined;
      if (lookupNode?.kind === "stream" || lookupNode?.kind === "string") {
        palette = (yield { kind: "palette", node: lookupNode, maxBytes: 256 * Math.max(1, baseInfo.components) }) as Uint8Array;
      }
      const paletteBytes = (hival + 1) * baseInfo.components;
      if (!palette || palette.length < paletteBytes) throw new PdfError("E_PARSE", "Missing or truncated Indexed palette");
      palette = palette.subarray(0, paletteBytes);
      let resolvedBaseComp = baseInfo.components;
      if (
        palette &&
        (baseInfo.isSeparation ||
          baseInfo.isDeviceN ||
          baseInfo.calibrated !== undefined || baseInfo.icc !== undefined)
      ) {
        const numEntries = Math.max(1, Math.min(hival + 1, Math.floor(palette.length / Math.max(1, baseInfo.components))));
        yield { kind: "admit", bytes: numEntries * 7 + (baseInfo.icc || baseInfo.isSeparation || baseInfo.isDeviceN ? baseInfo.components * 8 : 0) };
        const rgbaPal = (yield {kind:"samples",samples:palette,width:numEntries,color:baseInfo}) as Uint8Array;
        const rgbPal = new Uint8Array(numEntries * 3);
        for (let idx = 0; idx < numEntries; idx++) {
    if (++work % 16384 === 0) yield;
          rgbPal[idx * 3] = rgbaPal[idx * 4]!;
          rgbPal[idx * 3 + 1] = rgbaPal[idx * 4 + 1]!;
          rgbPal[idx * 3 + 2] = rgbaPal[idx * 4 + 2]!;
        }
        palette = rgbPal;
        resolvedBaseComp = 3;
      }
      return {
        colorSpace: "index",
        colorSpaceLabel: "index",
        components: 1,
        palette,
        baseComponents: resolvedBaseComp,
      };
    }
    if (kindName === "ICCBased") {
      const profileStream = (yield { kind: "resolve", node: resolved.items[1] }) as PdfCosNode | undefined;
      if (profileStream?.kind === "stream") {
        const nNode = (yield { kind: "resolve", node: dictGet(profileStream.dict, "N") }) as PdfCosNode | undefined;
        const n = nNode?.kind === "number" ? nNode.value : 3;
        const icc = (yield { kind: "icc", profile: profileStream }) as ReturnType<typeof createIccColorTransform>;
        return { colorSpace: n === 1 ? "gray" : n === 4 ? "cmyk" : "rgb", colorSpaceLabel: "icc", components: n === 1 ? 1 : n === 4 ? 4 : 3, icc };
      }
      return { colorSpace: "rgb", colorSpaceLabel: "icc", components: 3 };
    }
    if (kindName === "CalGray" || kindName === "CalRGB" || kindName === "Lab") {
      const calibrated = (yield { kind: "calibrated", family: kindName, parameters: resolved.items[1] }) as CalibratedColorSpace;
      return {
        colorSpace: kindName === "CalGray" ? "gray" : "rgb",
        colorSpaceLabel: kindName === "CalGray" ? "cal-gray" : kindName === "CalRGB" ? "cal-rgb" : "lab",
        components: kindName === "CalGray" ? 1 : 3,
        calibrated,
      };
    }
    if (kindName === "Separation" || kindName === "DeviceN") {
      const isDevN = kindName === "DeviceN";
      const namesNode = isDevN ? (yield { kind: "resolve", node: resolved.items[1] }) as PdfCosNode | undefined : undefined;
      const namesArr = namesNode?.kind === "array" ? namesNode : undefined;
      const devNComponents = isDevN && namesArr ? Math.max(1, namesArr.items.length) : 1;
      const altInfo = (yield* imageColorSpaceProgram(resolved.items[2], resourcesDict, maxDepth, depth + 1));
      const altSpace: "rgb" | "gray" | "cmyk" =
        altInfo.colorSpace === "cmyk" ? "cmyk" : altInfo.colorSpace === "gray" ? "gray" : "rgb";
      const tint = (yield { kind: "tint", node: resolved.items[3] }) as { doc: ParsedCosDocument; node: PdfCosNode | undefined; sources?: WeakMap<PdfCosStream,PdfFunctionSource> };
      return {
        colorSpace: altSpace,
        colorSpaceLabel: isDevN ? "devn" : "sep",
        components: devNComponents,
        isSeparation: !isDevN,
        isDeviceN: isDevN,
        separationAltSpace: altSpace,
        alternateCalibrated: altInfo.calibrated,
        tintFunctionDoc: tint.doc,
        tintFunctionNode: tint.node,
        tintFunctionSources: tint.sources,
      };
    }
  }

  return { colorSpace: "rgb", colorSpaceLabel: "rgb", components: 3 };
}

function *extractStreamFilterListSteps(doc: ParsedCosDocument, dict: PdfCosDict): Generator<void, string[], void> {
  let work = 0;
  const fNode = doc.resolve(dictGet(dict, "Filter") ?? dictGet(dict, "F"));
  if (!fNode) return [];
  if (fNode.kind === "name") return [fNode.decoded];
  if (fNode.kind === "array") {
    const out: string[] = [];
    for (const item of (fNode as PdfCosArray).items) {
    if (++work % 16384 === 0) yield;
      const r = doc.resolve(item);
      if (r?.kind === "name") out.push(r.decoded);
    }
    return out;
  }
  return [];
}

function *resolveEncodingKindSteps(filters: readonly string[]): Generator<void, "image" | "jpeg" | "ccitt" | "jbig2" | "jpx", void> {
  let work = 0;
  for (const f of filters) {
    if (++work % 16384 === 0) yield;
    const codec = pdfImageCodec(f);
    if (codec) return codec;
  }
  return "image";
}

function *extractRawJpegFromStreamSteps(doc: ParsedCosDocument, stream: PdfCosStream, filters: readonly string[]): Generator<void, Uint8Array, void> {
  let work = 0;
  let bytes = stream.rawBytes;
  for (const f of filters) {
    if (++work % 16384 === 0) yield;
    if (pdfImageCodec(f)) return bytes;
    try {
      bytes = decodePdfFilter(f, bytes, undefined, doc.maxDecompressedBytes);
    } catch (error) {
      if (error instanceof PdfError && error.code === "E_LIMIT") throw error;
      return bytes;
    }
  }
  return bytes;
}

export interface JpegDecodeOptions {
  /** Map decoded JPEG components through the declared PDF tint color space. */
  readonly color?: ResolvedColorSpace;
  /** Return CMYK samples instead of RGBA for four-component images. */
  readonly preserveCmyk?: boolean;
  readonly colorTransform?: number | undefined;
  readonly decode?: ReadonlyArray<readonly [number, number]> | undefined;
  readonly isSourcePdf?: boolean | undefined;
}

export function *decodeJpegToRgbaSteps(
  jpegBytes: Uint8Array,
  fallbackWidth = 1,
  fallbackHeight = 1,
  maxDecodedBytes = Infinity,
  options: JpegDecodeOptions = {}
): Generator<void, { width: number; height: number; components: number; data: Uint8Array }, void> {
  let work = 0;
  assertDecodedByteBudget(fallbackWidth * fallbackHeight * 4, maxDecodedBytes);
  // Tint spaces keep JPEG components intact; the sample mapper applies /Decode
  // before the tint function. Device spaces retain PDF.js JPEG conversion.
  const decodeTransform = options.decode && !options.color
    ? Int32Array.from(options.decode.flatMap(([low, high]) => [(high - low) * 256, low * 255]))
    : undefined;
  const decoder = new JpegImage({
    colorTransform: options.colorTransform,
    decodeTransform,
    onImageDimensions: (width, height) => assertDecodedByteBudget(width * height * 4, maxDecodedBytes),
  });
  // PDF.js tolerates padding before SOI, notably in inline images.
  let start = 0;
  while (start + 1 < jpegBytes.length && !(jpegBytes[start] === 0xff && jpegBytes[start + 1] === 0xd8)) { if (++work % 16384 === 0) yield; start++; }
  decoder.parse(jpegBytes.subarray(start));
  const { width, height, numComponents: components } = decoder;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new PdfError("E_PARSE", "Invalid JPEG image dimensions");
  }
  if (![1, 3, 4].includes(components)) throw new PdfError("E_CAPABILITY", "Unsupported JPEG component count");
  assertDecodedByteBudget(width * height * 4, maxDecodedBytes);
  const rgb = decoder.getData({ width, height, forceRGB: !options.color && components !== 4, isSourcePDF: options.isSourcePdf ?? false });
  const channels = options.color ? components : components === 4 ? 4 : 3;
  if (rgb.length !== width * height * channels) throw new PdfError("E_PARSE", "Invalid decoded JPEG sample count");
  if (options.color) {
    if (options.color.components !== components) throw new PdfError("E_PARSE", "JPEG color component mismatch");
    const samples = new Uint8Array(rgb.buffer, rgb.byteOffset, rgb.byteLength);
    const data = yield* decodeSamplesToRgbaSteps(samples, width, height, 8, options.color, undefined, options.decode);
    return { width, height, components, data };
  }
  if (components === 4 && options.preserveCmyk) return { width, height, components, data: new Uint8Array(rgb.buffer, rgb.byteOffset, rgb.byteLength) };
  const rgba = new Uint8Array(width * height * 4);
  for (let p = 0; p < width * height; p++) {
    if (++work % 16384 === 0) yield;
    if (components === 4) {
      cmykToRgb(rgb[p * 4]! / 255, rgb[p * 4 + 1]! / 255, rgb[p * 4 + 2]! / 255, rgb[p * 4 + 3]! / 255, rgba, p * 4);
    } else {
      rgba[p * 4] = rgb[p * 3]!;
      rgba[p * 4 + 1] = rgb[p * 3 + 1]!;
      rgba[p * 4 + 2] = rgb[p * 3 + 2]!;
    }
    rgba[p * 4 + 3] = 255;
  }
  return { width, height, components, data: rgba };
}

export function *decodeJbig2ToRgbaSteps(
  jbig2Bytes: Uint8Array,
  fallbackWidth = 1,
  fallbackHeight = 1,
  globals?: Uint8Array,
  maxDecodedBytes = Infinity
): Generator<void, Uint8Array, void> {
  let work = 0;
  if (jbig2Bytes.length < 11) throw new PdfError("E_PARSE", "Invalid JBIG2 stream");
  assertDecodedByteBudget(fallbackWidth * fallbackHeight * 4, maxDecodedBytes);
  const decoder = new Jbig2Image((width, height) => assertDecodedByteBudget(width * height * 4, maxDecodedBytes));
  const signature = [0x97, 0x4a, 0x42, 0x32, 0x0d, 0x0a, 0x1a, 0x0a];
  const standalone = signature.every((byte, i) => jbig2Bytes[i] === byte);
  let width = fallbackWidth, height = fallbackHeight;
  let pixels: Uint8Array | Uint8ClampedArray;
  if (standalone) {
    pixels = decoder.parse(jbig2Bytes);
    width = decoder.width;
    height = decoder.height;
  } else {
    const chunks = globals ? [{ data: globals, start: 0, end: globals.length }] : [];
    chunks.push({ data: jbig2Bytes, start: 0, end: jbig2Bytes.length });
    const decoded = decoder.parseChunks(chunks);
    if (!decoded) throw new PdfError("E_PARSE", "JBIG2 stream has no page bitmap");
    pixels = decoded;
  }
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 ||
      pixels.length !== (standalone ? width * height : Math.ceil(width / 8) * height)) {
    throw new PdfError("E_PARSE", "JBIG2 bitmap dimensions do not match decoded data");
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    if (++work % 16384 === 0) yield;
    for (let x = 0; x < width; x++) {
    if (++work % 16384 === 0) yield;
      const lum = standalone ? pixels[y * width + x]!
        : (pixels[y * Math.ceil(width / 8) + (x >> 3)]! >> (7 - (x & 7))) & 1 ? 0 : 255;
      const offset = (y * width + x) * 4;
      rgba.set([lum, lum, lum, 255], offset);
    }
  }
  return rgba;
}

function *decodeJpxSamplesSteps(bytes: Uint8Array, maxDecodedBytes = Infinity): Generator<void, { width: number; height: number; components: number; samples: Uint8Array }, void> {
  let work = 0;
  const decoder = new JpxImage((width, height) => assertDecodedByteBudget(width * height * 4, maxDecodedBytes));
  decoder.failOnCorruptedImage = true;
  decoder.parse(bytes);
  const { width, height, componentsCount: components, tiles } = decoder;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 ||
      !Number.isSafeInteger(components) || components <= 0 || !tiles?.length) {
    throw new PdfError("E_PARSE", "JPEG 2000 stream has no valid image");
  }
  const samples = new Uint8Array(width * height * components);
  for (const tile of tiles) {
    if (++work % 16384 === 0) yield;
    if (tile.left < 0 || tile.top < 0 || tile.left + tile.width > width || tile.top + tile.height > height ||
        tile.items.length !== tile.width * tile.height * components) {
      throw new PdfError("E_PARSE", "Invalid JPEG 2000 tile bounds");
    }
    for (let row = 0; row < tile.height; row++) {
    if (++work % 16384 === 0) yield;
      const start = row * tile.width * components;
      samples.set(tile.items.subarray(start, start + tile.width * components), ((tile.top + row) * width + tile.left) * components);
    }
  }
  return { width, height, components, samples };
}

export function *decodeJpxToRgbaSteps(
  jpxBytes: Uint8Array,
  _fallbackWidth = 1,
  _fallbackHeight = 1,
  maxDecodedBytes = Infinity
): Generator<void, Uint8Array, void> {
  const image = (yield* decodeJpxSamplesSteps(jpxBytes, maxDecodedBytes));
  if (![1, 3, 4].includes(image.components)) throw new PdfError("E_CAPABILITY", "Unsupported JPEG 2000 component count");
  return (yield* decodeSamplesToRgbaSteps(image.samples, image.width, image.height, 8, {
    colorSpace: image.components === 1 ? "gray" : image.components === 4 ? "cmyk" : "rgb",
    components: image.components,
  }));
}

function *parseDecodePairsSteps(
  doc: ParsedCosDocument | undefined,
  dict: PdfCosDict
): Generator<void, ReadonlyArray<readonly [number, number]> | undefined, void> {
  let work = 0;
  const rawDecode = dictGet(dict, "Decode") ?? dictGet(dict, "D");
  if (rawDecode === undefined) return undefined;
  const decodeArr = doc ? doc.resolve(rawDecode) : rawDecode;
  if (decodeArr?.kind === "null") return undefined;
  if (decodeArr?.kind !== "array" || decodeArr.items.length < 2 || decodeArr.items.length % 2 !== 0) throw new PdfError("E_PARSE", "Invalid image Decode");
  const pairs: Array<readonly [number, number]> = [];
  for (let i = 0; i + 1 < decodeArr.items.length; i += 2) {
    if (++work % 16384 === 0) yield;
    const n0 = doc ? doc.resolve(decodeArr.items[i]) : decodeArr.items[i];
    const n1 = doc ? doc.resolve(decodeArr.items[i + 1]) : decodeArr.items[i + 1];
    if (n0?.kind !== "number" || n1?.kind !== "number" || !Number.isFinite(n0.value) || !Number.isFinite(n1.value)) throw new PdfError("E_PARSE", "Invalid image Decode");
    pairs.push([n0.value, n1.value]);
  }
  return pairs;
}

function remapUnitSampleWithDecode(
  unitVal: number,
  channelIdx: number,
  decodePairs: ReadonlyArray<readonly [number, number]> | undefined
): number {
  if (!decodePairs || decodePairs.length === 0) return unitVal;
  const pair = decodePairs[channelIdx] ?? decodePairs[0];
  if (!pair) return unitVal;
  const [dMin, dMax] = pair;
  if (dMin === 0 && dMax === 1) return unitVal;
  return Math.max(0, Math.min(1, dMin + unitVal * (dMax - dMin)));
}

/** Synchronous convenience driver; retained resources require the async driver. */
export function* decodeSamplesToRgbaSteps(...args: Parameters<typeof decodeSamplesToRgbaProgram>): Generator<void,Uint8Array,void> {
  const work=decodeSamplesToRgbaProgram(...args),color=args[4];
  try {
    let step=work.next();
    while(!step.done){
      if(step.value){
        if(color.tintFunctionSources)throw new PdfError("E_CAPABILITY","Retained tint functions require asynchronous sample conversion");
        step=work.next(evalShadingFunctionToComponents(color.tintFunctionDoc!,color.tintFunctionNode,step.value));
      }else {yield;step=work.next();}
    }
    return step.value;
  }finally{work.return(new Uint8Array());}
}

/** Convert one owned row while resolving tint samples through explicit sources. */
export async function decodeSamplesToRgbaAsync(args: Parameters<typeof decodeSamplesToRgbaProgram>, signal?: AbortSignal): Promise<Uint8Array> {
  const work=decodeSamplesToRgbaProgram(...args),color=args[4];let turns=0;
  try {
    let step=work.next();
    while(!step.done){
      signal?.throwIfAborted();
      if(++turns%(step.value?16384:64)===0){await new Promise<void>(resolve=>setTimeout(resolve,0));signal?.throwIfAborted();}
      let result:number[]|undefined;
      if(step.value){
        const tint=evalShadingFunctionSteps(color.tintFunctionDoc!,color.tintFunctionNode,step.value,color.tintFunctionSources);
        try {let next=tint.next();while(!next.done){signal?.throwIfAborted();if(++turns%4096===0){await new Promise<void>(resolve=>setTimeout(resolve,0));signal?.throwIfAborted();}next=tint.next(await next.value.source.read(next.value.position,next.value.length,signal));}result=next.value;}
        finally{tint.return([]);}
      }
      step=work.next(result);
    }
    signal?.throwIfAborted();return step.value;
  }finally{work.return(new Uint8Array());}
}

function *decodeSamplesToRgbaProgram(
  rawSamples: Uint8Array,
  width: number,
  height: number,
  bpc: number,
  csInfo: ResolvedColorSpace,
  alphaSamples?: Uint8Array,
  decodePairs?: ReadonlyArray<readonly [number, number]>,
  preserveCmyk = false
): Generator<number[]|undefined, Uint8Array, number[]|undefined> {
  let work = 0;
  const rgba = new Uint8Array(width * height * 4);
  const pixelCount = width * height;

  if (csInfo.icc && !(preserveCmyk && csInfo.colorSpace === "cmyk")) {
    const components = csInfo.components;
    const rowBits = Math.ceil(width * components * bpc / 8) * 8;
    const maximum = 2 ** bpc - 1;
    const values = new Array<number>(components);
    for (let p = 0; p < pixelCount; p++) {
      if (++work % 16384 === 0) yield;
      for (let channel = 0; channel < components; channel++) {
        const bit = Math.floor(p / width) * rowBits + ((p % width) * components + channel) * bpc;
        const byte = rawSamples[bit >>> 3] ?? 0;
        const sample = bpc === 16 ? byte * 256 + (rawSamples[(bit >>> 3) + 1] ?? 0) : (byte >>> (8 - bpc - (bit & 7))) & maximum;
        values[channel] = remapUnitSampleWithDecode(sample / maximum, channel, decodePairs);
      }
      const rgb = csInfo.icc(values);
      for (let channel = 0; channel < 3; channel++) rgba[p * 4 + channel] = Math.round(rgb[channel]! * 255);
      rgba[p * 4 + 3] = 255;
    }
  } else if (csInfo.isSeparation || csInfo.isDeviceN) {
    const alt = csInfo.separationAltSpace ?? "rgb";
    const numCh = Math.max(1, csInfo.components);
    const step = bpc === 16 ? 2 : 1;
    for (let p = 0; p < pixelCount; p++) {
    if (++work % 16384 === 0) yield;
      const chVals: number[] = [];
      for (let ch = 0; ch < numCh; ch++) {
    if (++work % 16384 === 0) yield;
        const sRaw = (rawSamples[(p * numCh + ch) * step] ?? 0) / 255;
        chVals.push(remapUnitSampleWithDecode(sRaw, ch, decodePairs));
      }
      const outComps = (yield chVals)!;
      if (csInfo.alternateCalibrated) {
        rgba.set(csInfo.alternateCalibrated.getRgb(outComps, 0), p * 4);
      } else if (alt === "cmyk") {
        rgba.set(cmykColorSpace.getRgb([outComps[0] ?? 0, outComps[1] ?? 0, outComps[2] ?? 0, outComps[3] ?? 0], 0), p * 4);
      } else if (alt === "gray") {
        const gByte = Math.round(Math.max(0, Math.min(1, outComps[0] ?? 0)) * 255);
        rgba[p * 4] = gByte;
        rgba[p * 4 + 1] = gByte;
        rgba[p * 4 + 2] = gByte;
      } else {
        rgba[p * 4] = Math.round(Math.max(0, Math.min(1, outComps[0] ?? 0)) * 255);
        rgba[p * 4 + 1] = Math.round(Math.max(0, Math.min(1, outComps[1] ?? 0)) * 255);
        rgba[p * 4 + 2] = Math.round(Math.max(0, Math.min(1, outComps[2] ?? 0)) * 255);
      }
      rgba[p * 4 + 3] = 255;
    }
  } else if (csInfo.calibrated?.name === "Lab") {
    const { amin, amax, bmin, bmax } = csInfo.calibrated;
    const step = bpc === 16 ? 2 : 1;
    for (let p = 0; p < pixelCount; p++) {
    if (++work % 16384 === 0) yield;
      const L = (rawSamples[p * 3 * step] ?? 0) / 255 * 100;
      const a = amin + (rawSamples[(p * 3 + 1) * step] ?? 128) / 255 * (amax - amin);
      const b = bmin + (rawSamples[(p * 3 + 2) * step] ?? 128) / 255 * (bmax - bmin);
      rgba.set(csInfo.calibrated.getRgb([L, a, b], 0), p * 4);
      rgba[p * 4 + 3] = 255;
    }
  } else if (csInfo.colorSpace === "rgb") {
    const writeRgbPixel = (p: number, rByte: number, gByte: number, bByte: number) => {
      const rU = remapUnitSampleWithDecode(rByte / 255, 0, decodePairs);
      const gU = remapUnitSampleWithDecode(gByte / 255, 1, decodePairs);
      const bU = remapUnitSampleWithDecode(bByte / 255, 2, decodePairs);
      if (csInfo.calibrated) {
        rgba.set(csInfo.calibrated.getRgb([rU, gU, bU], 0), p * 4);
        rgba[p * 4 + 3] = 255;
        return;
      }
      rgba[p * 4] = Math.round(rU * 255);
      rgba[p * 4 + 1] = Math.round(gU * 255);
      rgba[p * 4 + 2] = Math.round(bU * 255);
      rgba[p * 4 + 3] = 255;
    };
    if (bpc === 1 || bpc === 2 || bpc === 4) {
      const rowBytes = Math.ceil(width * 3 * bpc / 8);
      const maximum = (1 << bpc) - 1;
      const complete = rawSamples.length >= rowBytes * height;
      for (let p = 0; p < pixelCount; p++) {
        if (++work % 16384 === 0) yield;
        // Preserve whole-image black fallback for incomplete RGB sample planes.
        if (!complete) { rgba[p * 4 + 3] = 255; continue; }
        const row = Math.floor(p / width) * rowBytes;
        const rBit = (p % width) * 3 * bpc, gBit = rBit + bpc, bBit = gBit + bpc;
        const r = (rawSamples[row + (rBit >>> 3)]! >>> (8 - bpc - (rBit & 7))) & maximum;
        const g = (rawSamples[row + (gBit >>> 3)]! >>> (8 - bpc - (gBit & 7))) & maximum;
        const b = (rawSamples[row + (bBit >>> 3)]! >>> (8 - bpc - (bBit & 7))) & maximum;
        writeRgbPixel(p, r * 255 / maximum, g * 255 / maximum, b * 255 / maximum);
      }
    } else if (bpc === 16 && rawSamples.length >= pixelCount * 6) {
      for (let p = 0; p < pixelCount; p++) {
    if (++work % 16384 === 0) yield;
        writeRgbPixel(p, rawSamples[p * 6]!, rawSamples[p * 6 + 2]!, rawSamples[p * 6 + 4]!);
      }
    } else if (rawSamples.length >= pixelCount * 3) {
      for (let p = 0; p < pixelCount; p++) {
    if (++work % 16384 === 0) yield;
        writeRgbPixel(p, rawSamples[p * 3]!, rawSamples[p * 3 + 1]!, rawSamples[p * 3 + 2]!);
      }
    } else {
      for (let p = 0; p < pixelCount; p++) { if (++work % 16384 === 0) yield; rgba[p * 4 + 3] = 255; }
    }
  } else if (csInfo.colorSpace === "gray") {
    const writeGrayPixel = (p: number, gByte: number) => {
      const gU = remapUnitSampleWithDecode(gByte / 255, 0, decodePairs);
      if (csInfo.calibrated) {
        rgba.set(csInfo.calibrated.getRgb([gU], 0), p * 4);
        rgba[p * 4 + 3] = 255;
        return;
      }
      const outG = Math.round(Math.max(0, Math.min(1, gU)) * 255);
      rgba[p * 4] = outG;
      rgba[p * 4 + 1] = outG;
      rgba[p * 4 + 2] = outG;
      rgba[p * 4 + 3] = 255;
    };
    if (bpc === 16 && rawSamples.length >= pixelCount * 2) {
      for (let p = 0; p < pixelCount; p++) {
    if (++work % 16384 === 0) yield;
        writeGrayPixel(p, rawSamples[p * 2] ?? 0);
      }
    } else if (bpc === 1) {
      const rowBytes = Math.ceil(width / 8);
      for (let y = 0; y < height; y++) {
    if (++work % 16384 === 0) yield;
        for (let x = 0; x < width; x++) {
    if (++work % 16384 === 0) yield;
          const byteIdx = y * rowBytes + (x >> 3);
          const bit = ((rawSamples[byteIdx] ?? 0) >> (7 - (x & 7))) & 1;
          const p = y * width + x;
          writeGrayPixel(p, bit ? 255 : 0);
        }
      }
    } else if (bpc === 2) {
      const rowBytes = Math.ceil(width / 4);
      for (let y = 0; y < height; y++) {
    if (++work % 16384 === 0) yield;
        for (let x = 0; x < width; x++) {
    if (++work % 16384 === 0) yield;
          const byteIdx = y * rowBytes + (x >> 2);
          const shift = 6 - ((x & 3) * 2);
          const val2 = ((rawSamples[byteIdx] ?? 0) >> shift) & 0x03;
          const p = y * width + x;
          writeGrayPixel(p, val2 * 85);
        }
      }
    } else if (bpc === 4) {
      const rowBytes = Math.ceil(width / 2);
      for (let y = 0; y < height; y++) {
    if (++work % 16384 === 0) yield;
        for (let x = 0; x < width; x++) {
    if (++work % 16384 === 0) yield;
          const byteIdx = y * rowBytes + (x >> 1);
          const nibble = x & 1 ? (rawSamples[byteIdx] ?? 0) & 0x0f : ((rawSamples[byteIdx] ?? 0) >> 4) & 0x0f;
          const p = y * width + x;
          writeGrayPixel(p, nibble * 17);
        }
      }
    } else {
      for (let p = 0; p < pixelCount; p++) {
    if (++work % 16384 === 0) yield;
        writeGrayPixel(p, rawSamples[p] ?? 0);
      }
    }
  } else if (csInfo.colorSpace === "cmyk") {
    const stride = bpc === 16 ? 8 : 4;
    const chStep = bpc === 16 ? 2 : 1;
    for (let p = 0; p < pixelCount; p++) {
    if (++work % 16384 === 0) yield;
      const c = remapUnitSampleWithDecode((rawSamples[p * stride] ?? 0) / 255, 0, decodePairs);
      const m = remapUnitSampleWithDecode((rawSamples[p * stride + chStep] ?? 0) / 255, 1, decodePairs);
      const y = remapUnitSampleWithDecode((rawSamples[p * stride + chStep * 2] ?? 0) / 255, 2, decodePairs);
      const k = remapUnitSampleWithDecode((rawSamples[p * stride + chStep * 3] ?? 0) / 255, 3, decodePairs);
      if (preserveCmyk) {
        rgba[p * 4] = Math.round(c * 255);
        rgba[p * 4 + 1] = Math.round(m * 255);
        rgba[p * 4 + 2] = Math.round(y * 255);
        rgba[p * 4 + 3] = Math.round(k * 255);
      } else {
        rgba.set(cmykColorSpace.getRgb([c, m, y, k], 0), p * 4);
        rgba[p * 4 + 3] = 255;
      }
    }
  } else if (csInfo.colorSpace === "index") {
    const pal = csInfo.palette;
    if (![1, 2, 4, 8].includes(bpc)) throw new PdfError("E_CAPABILITY", "Unsupported Indexed sample depth");
    const max = (1 << bpc) - 1;
    const pair = decodePairs?.[0] ?? [0, max];
    if (decodePairs && (decodePairs.length !== 1 || !pair.every(Number.isFinite))) throw new PdfError("E_PARSE", "Invalid Indexed Decode");
    const baseComp = csInfo.baseComponents ?? 3;
    const rowBits = width * bpc;
    const rowBytes = Math.max(1, Math.ceil(rowBits / 8));
    for (let y = 0; y < height; y++) {
    if (++work % 16384 === 0) yield;
      const rowStart = y * rowBytes;
      for (let x = 0; x < width; x++) {
    if (++work % 16384 === 0) yield;
        let idx = 0;
        if (bpc === 8) {
          idx = rawSamples[rowStart + x] ?? 0;
        } else if (bpc === 4) {
          const b = rawSamples[rowStart + (x >> 1)] ?? 0;
          idx = x & 1 ? b & 0x0f : (b >> 4) & 0x0f;
        } else if (bpc === 2) {
          const b = rawSamples[rowStart + (x >> 2)] ?? 0;
          const shift = 6 - ((x & 3) * 2);
          idx = (b >> shift) & 0x03;
        } else if (bpc === 1) {
          const b = rawSamples[rowStart + (x >> 3)] ?? 0;
          const shift = 7 - (x & 7);
          idx = (b >> shift) & 0x01;
        }
        const p = y * width + x;
        if (pal) idx = Math.max(0, Math.min(pal.length / baseComp - 1, Math.round(pair[0]! + idx * (pair[1]! - pair[0]!) / max)));
        if (pal && idx * baseComp + (baseComp - 1) < pal.length) {
          if (baseComp === 1) {
            const g = pal[idx]!;
            rgba[p * 4] = g;
            rgba[p * 4 + 1] = g;
            rgba[p * 4 + 2] = g;
          } else if (baseComp === 4) {
            const c = pal[idx * 4]! / 255;
            const m = pal[idx * 4 + 1]! / 255;
            const yel = pal[idx * 4 + 2]! / 255;
            const k = pal[idx * 4 + 3]! / 255;
            rgba.set(cmykColorSpace.getRgb([c, m, yel, k], 0), p * 4);
          } else {
            rgba[p * 4] = pal[idx * baseComp]!;
            rgba[p * 4 + 1] = pal[idx * baseComp + 1]!;
            rgba[p * 4 + 2] = pal[idx * baseComp + 2]!;
          }
        } else {
          rgba[p * 4] = idx;
          rgba[p * 4 + 1] = idx;
          rgba[p * 4 + 2] = idx;
        }
        rgba[p * 4 + 3] = 255;
      }
    }
  }

  if (!(preserveCmyk && csInfo.colorSpace === "cmyk") && alphaSamples && alphaSamples.length >= pixelCount) {
    for (let p = 0; p < pixelCount; p++) {
    if (++work % 16384 === 0) yield;
      rgba[p * 4 + 3] = alphaSamples[p]!;
    }
  }

  return rgba;
}

function computePpiFromCtm(width: number, height: number, ctm: Matrix6): { xPpi: number; yPpi: number } {
  const [a, b, c, d] = ctm;
  return { xPpi: width * 72 / Math.sqrt(a*a + b*b), yPpi: height * 72 / Math.sqrt(c*c + d*d) };
}

export interface DecodedDisplayImage {
  readonly width: number;
  readonly height: number;
  readonly bitsPerComponent: number;
  readonly colorSpace: string;
  readonly rgba: Uint8Array;
}

function *applyStencilFillColorSteps(
  rgba: Uint8Array,
  width: number,
  height: number,
  fillColor: { readonly r: number; readonly g: number; readonly b: number; readonly alpha: number }
): Generator<void, void, void> {
  let work = 0;
  const rByte = Math.max(0, Math.min(255, Math.round(fillColor.r * 255)));
  const gByte = Math.max(0, Math.min(255, Math.round(fillColor.g * 255)));
  const bByte = Math.max(0, Math.min(255, Math.round(fillColor.b * 255)));
  const aByte = Math.max(0, Math.min(255, Math.round(fillColor.alpha * 255)));
  const pixelCount = width * height;
  for (let p = 0; p < pixelCount; p++) {
    if (++work % 16384 === 0) yield;
    if (rgba[p * 4] === 0) {
      rgba[p * 4] = rByte;
      rgba[p * 4 + 1] = gByte;
      rgba[p * 4 + 2] = bByte;
      rgba[p * 4 + 3] = aByte;
    } else {
      rgba[p * 4 + 3] = 0;
    }
  }
}

function *expandMaskedImageSteps(rgba: Uint8Array, width: number, height: number, maskWidth: number, maskHeight: number, limit: number): Generator<void, { rgba: Uint8Array; width: number; height: number }, void> {
  const outputWidth = Math.max(width, maskWidth), outputHeight = Math.max(height, maskHeight);
  if (outputWidth === width && outputHeight === height) return { rgba, width, height };
  assertDecodedByteBudget(outputWidth * outputHeight * 4, limit);
  const output = new Uint8Array(outputWidth * outputHeight * 4);
  for (let y = 0; y < outputHeight; y++) {
    const sourceY = Math.floor(y * height / outputHeight);
    for (let x = 0; x < outputWidth; x++) {
      if (x % 16384 === 0) yield;
      const source = (sourceY * width + Math.floor(x * width / outputWidth)) * 4;
      output.set(rgba.subarray(source, source + 4), (y * outputWidth + x) * 4);
    }
  }
  return { rgba: output, width: outputWidth, height: outputHeight };
}

function *applySmaskStreamToRgbaSteps(
  doc: ParsedCosDocument,
  smaskStream: PdfCosStream,
  rgba: Uint8Array,
  width: number,
  height: number,
  activeRes: PdfCosDict | undefined
): Generator<void, { rgba: Uint8Array; width: number; height: number }, void> {
  let work = 0;
  const smaskDecoded = (yield* decodeXObjectImageToRgbaSteps(doc, smaskStream, activeRes));
  ({ rgba, width, height } = yield* expandMaskedImageSteps(rgba, width, height, smaskDecoded.width, smaskDecoded.height, doc.maxDecompressedBytes));
  const sw = smaskDecoded.width;
  const sh = smaskDecoded.height;
  const matteArr = doc.resolveArray(dictGet(smaskStream.dict, "Matte"));
  let matteRgb: [number, number, number] | undefined;
  if (matteArr && matteArr.items.length > 0) {
    const nums = matteArr.items.map(it => {
      const r = doc.resolve(it);
      return r?.kind === "number" ? r.value : 0;
    });
    if (nums.length >= 4) {
      const c = nums[0]!, m = nums[1]!, y = nums[2]!, k = nums[3]!;
      matteRgb = [
        Math.round((1 - c) * (1 - k) * 255),
        Math.round((1 - m) * (1 - k) * 255),
        Math.round((1 - y) * (1 - k) * 255),
      ];
    } else if (nums.length >= 3) {
      matteRgb = [
        Math.round(nums[0]! * 255),
        Math.round(nums[1]! * 255),
        Math.round(nums[2]! * 255),
      ];
    } else if (nums.length >= 1) {
      const g = Math.round(nums[0]! * 255);
      matteRgb = [g, g, g];
    }
  }
  for (let y = 0; y < height; y++) {
    if (++work % 16384 === 0) yield;
    const sy = Math.min(sh - 1, Math.floor((y * sh) / height));
    for (let x = 0; x < width; x++) {
    if (++work % 16384 === 0) yield;
      const sx = Math.min(sw - 1, Math.floor((x * sw) / width));
      const aByte = smaskDecoded.rgba[(sy * sw + sx) * 4]!;
      const dstIdx = (y * width + x) * 4;
      applyImageMaskPixel(rgba, dstIdx, aByte, "soft", matteRgb);
    }
  }
  return { rgba, width, height };
}

function *applyExplicitMaskStreamToRgbaSteps(
  doc: ParsedCosDocument,
  maskStream: PdfCosStream,
  rgba: Uint8Array,
  width: number,
  height: number,
  activeRes: PdfCosDict | undefined
): Generator<void, { rgba: Uint8Array; width: number; height: number }, void> {
  let work = 0;
  const maskDecoded = (yield* decodeXObjectImageToRgbaSteps(doc, maskStream, activeRes));
  ({ rgba, width, height } = yield* expandMaskedImageSteps(rgba, width, height, maskDecoded.width, maskDecoded.height, doc.maxDecompressedBytes));
  const mw = maskDecoded.width;
  const mh = maskDecoded.height;
  for (let y = 0; y < height; y++) {
    if (++work % 16384 === 0) yield;
    const my = Math.min(mh - 1, Math.floor((y * mh) / height));
    for (let x = 0; x < width; x++) {
    if (++work % 16384 === 0) yield;
      const mx = Math.min(mw - 1, Math.floor((x * mw) / width));
      const maskLuma = maskDecoded.rgba[(my * mw + mx) * 4]!;
      applyImageMaskPixel(rgba, (y * width + x) * 4, maskLuma, "explicit");
    }
  }
  return { rgba, width, height };
}

export function *decodeXObjectImageToRgbaSteps(
  doc: ParsedCosDocument,
  xobjStream: PdfCosStream,
  activeRes: PdfCosDict | undefined,
  fillColor?: { readonly r: number; readonly g: number; readonly b: number; readonly alpha: number },
  preserveCmyk = false,
  stencilAsBitmap = false
): Generator<void, DecodedDisplayImage, void> {
  let work = 0;
  const dict = xobjStream.dict;
  const wNode = doc.resolve(dictGet(dict, "Width") ?? dictGet(dict, "W"));
  const hNode = doc.resolve(dictGet(dict, "Height") ?? dictGet(dict, "H"));
  const bpcNode = doc.resolve(dictGet(dict, "BitsPerComponent") ?? dictGet(dict, "BPC"));
  const imageMaskNode = doc.resolve(dictGet(dict, "ImageMask") ?? dictGet(dict, "IM"));
  const isMask = imageMaskNode?.kind === "boolean" && imageMaskNode.value;

  let width = wNode?.kind === "number" ? Math.max(1, Math.round(wNode.value)) : 1;
  let height = hNode?.kind === "number" ? Math.max(1, Math.round(hNode.value)) : 1;
  let bitsPerComponent = bpcNode?.kind === "number" ? bpcNode.value : isMask ? 1 : 8;

  assertDecodedByteBudget(width * height * 4, doc.maxDecompressedBytes);

  const csNode = dictGet(dict, "ColorSpace") ?? dictGet(dict, "CS");
  let csInfo: ResolvedColorSpace = isMask
    ? { colorSpace: "gray", components: 1 }
    : (yield* resolveColorSpaceInfoSteps(doc, csNode, activeRes));

  const filters = (yield* extractStreamFilterListSteps(doc, dict));
  const encoding = (yield* resolveEncodingKindSteps(filters));
  // Extracted stencil bitmaps use one for black, independently of /Decode.
  const bitmapDecode = isMask && stencilAsBitmap ? [[1, 0] as const] : undefined;

  const smaskNode = doc.resolve(dictGet(dict, "SMask"));

  let rgba: Uint8Array;
  if (encoding === "jpeg" || encoding === "jbig2" || encoding === "jpx") {
    const rawEncBytes = (yield* extractRawJpegFromStreamSteps(doc, xobjStream, filters));
    if (encoding === "jbig2") {
      const params = doc.resolve(dictGet(dict, "DecodeParms") ?? dictGet(dict, "DP"));
      const decodeParms = params?.kind === "array"
        ? doc.resolveDict(params.items[filters.findIndex(filter => filter === "JBIG2Decode")])
        : doc.resolveDict(params);
      const globals = decodeParms ? doc.resolve(dictGet(decodeParms, "JBIG2Globals")) : undefined;
      rgba = (yield* decodeJbig2ToRgbaSteps(rawEncBytes, width, height, globals?.kind === "stream" ? doc.decodeStream(globals) : undefined, doc.maxDecompressedBytes));
      const decodePairs = bitmapDecode ?? (yield* parseDecodePairsSteps(doc, dict));
      if (decodePairs) for (let at = 0; at < rgba.length; at += 4) {
        if (++work % 16384 === 0) yield;
        const gray = Math.round(255 * remapUnitSampleWithDecode(rgba[at]! / 255, 0, decodePairs));
        rgba[at] = rgba[at + 1] = rgba[at + 2] = gray;
      }
    } else if (encoding === "jpx") {
      const decoded = (yield* decodeJpxSamplesSteps(rawEncBytes, doc.maxDecompressedBytes));
      width = decoded.width;
      height = decoded.height;
      bitsPerComponent = 8;
      if (!csNode) {
        if (![1, 3, 4].includes(decoded.components)) throw new PdfError("E_CAPABILITY", "Unsupported JPEG 2000 component count");
        csInfo = {
          colorSpace: decoded.components === 1 ? "gray" : decoded.components === 4 ? "cmyk" : "rgb",
          components: decoded.components,
        };
      }
      if (csInfo.components !== decoded.components) throw new PdfError("E_PARSE", "JPEG 2000 component count does not match ColorSpace");
      rgba = (yield* decodeSamplesToRgbaSteps(decoded.samples, width, height, 8, csInfo, undefined, undefined, preserveCmyk));
    } else {
      const params = doc.resolve(dictGet(dict, "DecodeParms") ?? dictGet(dict, "DP"));
      const decodeParms = params?.kind === "array"
        ? doc.resolveDict(params.items[filters.findIndex(filter => filter === "DCTDecode" || filter === "DCT")])
        : doc.resolveDict(params);
      const colorTransform = decodeParms ? doc.resolve(dictGet(decodeParms, "ColorTransform")) : undefined;
      const decoded = (yield* decodeJpegToRgbaSteps(rawEncBytes, width, height, doc.maxDecompressedBytes, {
        isSourcePdf: true,
        ...(csInfo.isSeparation || csInfo.isDeviceN ? { color: csInfo } : {}),
        preserveCmyk,
        decode: bitmapDecode ?? (yield* parseDecodePairsSteps(doc, dict)),
        colorTransform: colorTransform?.kind === "number" ? colorTransform.value : undefined,
      }));
      bitsPerComponent = 8;
      rgba = decoded.data;
      // DCT samples form a continuous stream; the PDF dictionary determines
      // its shape. Poppler fills missing samples with white, without scaling.
      if (rgba.length !== width * height * 4) {
        rgba = new Uint8Array(width * height * 4);
        for (let offset = 0; offset < rgba.length; offset += 65536) {
          yield;
          const end = Math.min(offset + 65536, rgba.length);
          rgba.fill(255, offset, end);
          rgba.set(decoded.data.subarray(offset, end), offset);
        }
      }
    }
  } else {
    let decodedSamples: Uint8Array;
    try {
      decodedSamples = doc.decodeStream(xobjStream);
    } catch (error) {
      if (error instanceof PdfError && error.code === "E_LIMIT") throw error;
      decodedSamples = xobjStream.rawBytes;
    }
    const decodePairs = bitmapDecode ?? (yield* parseDecodePairsSteps(doc, dict));
    rgba = (yield* decodeSamplesToRgbaSteps(decodedSamples, width, height, bitsPerComponent, csInfo, undefined, decodePairs, preserveCmyk));
    if (!(isMask && fillColor) && !(preserveCmyk && csInfo.colorSpace === "cmyk")) {
      const maskArr = doc.resolveArray(dictGet(dict, "Mask"));
      if (maskArr && maskArr.items.length >= 2) {
        const bounds = maskArr.items.map(it => {
          const r = doc.resolve(it);
          return r?.kind === "number" ? r.value : 0;
        });
        if (csInfo.colorSpace === "rgb" && bounds.length >= 6) {
          for (let p = 0; p < width * height; p++) {
    if (++work % 16384 === 0) yield;
            const r = rgba[p * 4]!;
            const g = rgba[p * 4 + 1]!;
            const b = rgba[p * 4 + 2]!;
            if (
              r >= bounds[0]! && r <= bounds[1]! &&
              g >= bounds[2]! && g <= bounds[3]! &&
              b >= bounds[4]! && b <= bounds[5]!
            ) {
              rgba[p * 4 + 3] = 0;
            }
          }
        } else if (bounds.length >= 2) {
          for (let p = 0; p < width * height; p++) {
    if (++work % 16384 === 0) yield;
            const rowBytes = Math.ceil(width * bitsPerComponent / 8);
            const bit = (p % width) * bitsPerComponent;
            const v = csInfo.colorSpace === "index"
              ? ((decodedSamples[Math.floor(p / width) * rowBytes + (bit >> 3)] ?? 0) >> (8 - bitsPerComponent - (bit % 8))) & ((1 << bitsPerComponent) - 1)
              : rgba[p * 4]!;
            if (v >= bounds[0]! && v <= bounds[1]!) {
              rgba[p * 4 + 3] = 0;
            }
          }
        }
      }
    }
  }
  if (!(preserveCmyk && csInfo.colorSpace === "cmyk")) {
    if (smaskNode?.kind === "stream") {
      ({ rgba, width, height } = yield* applySmaskStreamToRgbaSteps(doc, smaskNode, rgba, width, height, activeRes));
    }
    const mask = doc.resolve(dictGet(dict, "Mask"));
    if (!(isMask && fillColor) && mask?.kind === "stream") {
      ({ rgba, width, height } = yield* applyExplicitMaskStreamToRgbaSteps(doc, mask, rgba, width, height, activeRes));
    }
    if (isMask && fillColor) yield* applyStencilFillColorSteps(rgba, width, height, fillColor);
    else if (fillColor && fillColor.alpha < 1) {
      for (let p = 0; p < width * height; p++) {
        if (++work % 16384 === 0) yield;
        rgba[p * 4 + 3] = Math.round(rgba[p * 4 + 3]! * fillColor.alpha);
      }
    }
  }

  return {
    width,
    height,
    bitsPerComponent,
    colorSpace: csInfo.colorSpace,
    rgba,
  };
}

export function *decodeInlineImageNodeToRgbaSteps(
  doc: ParsedCosDocument | undefined,
  dict: PdfCosDict,
  rawData: Uint8Array,
  activeRes: PdfCosDict | undefined,
  fillColor?: { readonly r: number; readonly g: number; readonly b: number; readonly alpha: number },
  preserveCmyk = false,
  stencilAsBitmap = false
): Generator<void, DecodedDisplayImage, void> {
  const context = doc ?? new ParsedCosDocument({
    version: "1.7", bytes: new Uint8Array(), objects: new Map(), revisions: [],
    rootRef: { kind: "ref", objectNumber: 0, generationNumber: 0 },
  });
  return (yield* decodeXObjectImageToRgbaSteps(context, { kind: "stream", dict, rawBytes: rawData }, activeRes, fillColor, preserveCmyk, stencilAsBitmap));
}

export function* extractDocumentImagesSteps(doc: ParsedCosDocument, options: {
    /** Defer JPX pixels when masks are extracted separately; bitmap access still decodes. */
    readonly deferJpxPixels?: boolean;
    readonly firstPage?: number;
    readonly lastPage?: number;
    readonly signal?: AbortSignal | undefined;
    readonly separateMasks?: boolean;
    readonly separateSoftMasks?: boolean;
    /** Keep CMYK bitmap data as four ink channels for TIFF extraction. */
    readonly preserveCmyk?: boolean;
} = {}): Generator<void, PdfExtractedImage[], void> {
    let work = 0;
    const catalog = doc.resolveDict(doc.rootRef);
    const leaves = (yield* collectPageLeavesSteps(doc, catalog ? dictGet(catalog, "Pages") : undefined, undefined));
    const totalPages = leaves.length;
    const startPage = Math.max(1, options.firstPage ?? 1);
    const endPage = options.lastPage && options.lastPage > 0 ? Math.min(totalPages, options.lastPage) : totalPages;
    const extracted: PdfExtractedImage[] = [];
    function codecParams(dict: PdfCosDict, filters: readonly string[], encoding: PdfExtractedImage["encoding"]) {
        const node = dictGet(dict, "DecodeParms") ?? dictGet(dict, "DP");
        const array = doc.resolveArray(node);
        return doc.resolveDict(array ? array.items[filters.findIndex(f => pdfImageCodec(f) === encoding)] : node);
    }
    function faxParams(dict: PdfCosDict | undefined) {
        const value = (key: string) => dict && doc.resolve(dictGet(dict, key));
        const k = value("K"), black = value("BlackIs1"), align = value("EncodedByteAlign");
        const columns = value("Columns"), eol = value("EndOfLine");
        return {
            columns: columns?.kind === "number" ? columns.value : 1728,
            endOfLine: eol?.kind === "boolean" && eol.value,
            k: k?.kind === "number" ? k.value : 0,
            blackIs1: black?.kind === "boolean" && black.value,
            byteAlign: align?.kind === "boolean" && align.value,
        };
    }
    function* imageSteps(stream: PdfCosStream, resources: PdfCosDict | undefined, decode: () => Generator<void, DecodedDisplayImage, void>): Generator<void, DecodedDisplayImage, void> {
        if (!options.deferJpxPixels || !options.separateMasks) return yield* decode();
        const filters = yield* extractStreamFilterListSteps(doc, stream.dict);
        if ((yield* resolveEncodingKindSteps(filters)) !== "jpx") return yield* decode();
        if (filters.indexOf("JPXDecode") !== filters.length - 1) throw new PdfError("E_CAPABILITY", "Filters after JPEG 2000 are unsupported");
        const bytes = yield* extractRawJpegFromStreamSteps(doc, stream, filters);
        const header = readJpxHeader(bytes.length, doc.maxDecompressedBytes);
        let step = header.next();
        while (!step.done) {
            options.signal?.throwIfAborted(); yield;
            const { offset, length } = step.value;
            step = header.next(bytes.subarray(offset, offset + length));
        }
        const metadata = step.value;
        const csNode = dictGet(stream.dict, "ColorSpace") ?? dictGet(stream.dict, "CS");
        if (!csNode && ![1, 3, 4].includes(metadata.components)) throw new PdfError("E_CAPABILITY", "Unsupported JPEG 2000 component count");
        const color: ResolvedColorSpace = csNode ? yield* resolveColorSpaceInfoSteps(doc, csNode, resources)
            : { colorSpace: metadata.components === 1 ? "gray" : metadata.components === 4 ? "cmyk" : "rgb", components: metadata.components };
        if (color.components !== metadata.components) throw new PdfError("E_PARSE", "JPEG 2000 color component mismatch");
        let pixels: Uint8Array | undefined;
        return { ...metadata, colorSpace: color.colorSpace, get rgba() {
            if (!pixels) {
                const program = decode(); let next = program.next();
                while (!next.done) { options.signal?.throwIfAborted(); next = program.next(); }
                pixels = next.value.rgba;
            }
            return pixels;
        } };
    }
    let imageIndex = 0;
    for (let pageNumber = startPage; pageNumber <= endPage; pageNumber++) {
        yield;
        if (++work % 16384 === 0)
            yield;
        const leaf = leaves[pageNumber - 1];
        if (!leaf)
            continue;
        const pageResources = doc.resolveDict(dictGet(leaf.pageDict, "Resources")) ?? leaf.inheritedResources;
        const contentBytes = (yield* decodeContentBytesSteps(doc, dictGet(leaf.pageDict, "Contents")));
        const rootAst = parseContentStream(contentBytes);
        const extractFromXObjectStreamSteps = function* (xobjStream: PdfCosStream, objectId: {
            readonly objNum: number;
            readonly genNum: number;
        } | undefined, ctm: Matrix6, activeRes: PdfCosDict | undefined, maskType?: "smask" | "mask"): Generator<void, void, void> {
            const dict = xobjStream.dict;
            const interpNode = doc.resolve(dictGet(dict, "Interpolate") ?? dictGet(dict, "I"));
            const imageMaskNode = doc.resolve(dictGet(dict, "ImageMask") ?? dictGet(dict, "IM"));
            const isMask = imageMaskNode?.kind === "boolean" && imageMaskNode.value;
            const source = options.separateMasks || options.separateSoftMasks ? { ...xobjStream, dict: { ...dict, entries: dict.entries.filter(entry =>
                entry.key.decoded !== "SMask" && !(options.separateMasks && entry.key.decoded === "Mask")) } } : xobjStream;
            const decoded = yield* imageSteps(source, activeRes, () => decodeXObjectImageToRgbaSteps(doc, source, activeRes, undefined, options.preserveCmyk, true));
            const { width, height, bitsPerComponent, colorSpace } = decoded;
            const interpolate = interpNode?.kind === "boolean" ? interpNode.value : false;
            const csNode = dictGet(dict, "ColorSpace") ?? dictGet(dict, "CS");
            const csInfo: ResolvedColorSpace = isMask
                ? { colorSpace: "gray", colorSpaceLabel: "-", components: 1 }
                : csNode ? (yield* resolveColorSpaceInfoSteps(doc, csNode, activeRes)) : { colorSpace: colorSpace as ResolvedColorSpace["colorSpace"], components: colorSpace === "gray" ? 1 : colorSpace === "cmyk" ? 4 : 3 };
            const filters = (yield* extractStreamFilterListSteps(doc, dict));
            const encoding = (yield* resolveEncodingKindSteps(filters));
            const { xPpi, yPpi } = computePpiFromCtm(width, height, ctm);
            let rawJpegBytes: Uint8Array | undefined;
            let rawEncodedBytes: Uint8Array | undefined;
            let jbig2GlobalsBytes: Uint8Array | undefined;
            let ccittParams: PdfExtractedImage["ccittParams"];
            if (encoding === "jpx" || encoding === "jbig2" || encoding === "ccitt") {
                rawEncodedBytes = (yield* extractRawJpegFromStreamSteps(doc, xobjStream, filters));
                const dpDict = codecParams(dict, filters, encoding);
                if (encoding === "jbig2" && dpDict) {
                    const globalsStream = doc.resolve(dictGet(dpDict, "JBIG2Globals"));
                    if (globalsStream?.kind === "stream") {
                        try {
                            jbig2GlobalsBytes = doc.decodeStream(globalsStream);
                        }
                        catch (error) {
                            if (options.signal?.aborted)
                                throw options.signal.reason;
                            if (error instanceof PdfError && error.code === "E_LIMIT")
                                throw error;
                            jbig2GlobalsBytes = globalsStream.rawBytes;
                        }
                    }
                }
                if (encoding === "ccitt") ccittParams = faxParams(dpDict);
            }
            if (encoding === "jpeg")
                rawJpegBytes = (yield* extractRawJpegFromStreamSteps(doc, xobjStream, filters));
            extracted.push({
                pageNumber,
                imageIndex: imageIndex++,
                type: maskType ?? (isMask ? "stencil" : "image"),
                objectId,
                inline: false,
                matrix: [...ctm],
                width,
                height,
                colorSpace: csInfo.colorSpace,
                colorSpaceLabel: csInfo.colorSpaceLabel ?? csInfo.colorSpace,
                components: csInfo.components,
                bitsPerComponent,
                encoding,
                interpolate,
                xPpi,
                yPpi,
                byteLength: xobjStream.rawBytes.byteLength,
                bitmap: { width, height, get data() { return decoded.rgba; } },
                ...(rawJpegBytes !== undefined ? { rawJpegBytes } : {}),
                ...(rawEncodedBytes !== undefined ? { rawEncodedBytes } : {}),
                ...(jbig2GlobalsBytes !== undefined ? { jbig2GlobalsBytes } : {}),
                ...(ccittParams !== undefined ? { ccittParams } : {}),
            });
            if ((options.separateMasks || options.separateSoftMasks) && !maskType) {
                const softMask = doc.resolve(dictGet(dict, "SMask"));
                const mask = softMask?.kind === "stream" ? softMask : options.separateMasks ? doc.resolve(dictGet(dict, "Mask")) : undefined;
                if (mask?.kind === "stream") yield* extractFromXObjectStreamSteps(mask, objectId, ctm, activeRes, mask === softMask ? "smask" : "mask");
            }
        };
        const ctmStack: Matrix6[] = [[1, 0, 0, 1, 0, 0]];
        const currentCtm = (): Matrix6 => ctmStack[ctmStack.length - 1]!;
        const walkAstSteps = function* (nodes: readonly PdfContentNode[], activeRes: PdfCosDict | undefined, visitedForms: ReadonlySet<string | PdfCosStream>): Generator<void, void, void> {
            for (const node of nodes) {
                yield;
                switch (node.kind) {
                    case "graphics-group": {
                        ctmStack.push([...currentCtm()] as Matrix6);
                        (yield* walkAstSteps(node.ops, activeRes, visitedForms));
                        if (ctmStack.length > 1)
                            ctmStack.pop();
                        break;
                    }
                    case "marked-content": {
                        (yield* walkAstSteps(node.children, activeRes, visitedForms));
                        break;
                    }
                    case "state-op":
                    case "xobject": {
                        let rawTarget: PdfCosNode | undefined;
                        if (node.kind === "state-op") {
                            if (node.operator === "cm" && node.operands.length >= 6) {
                                const nums = node.operands.map(o => (o.kind === "number" ? o.value : 0));
                                const m: Matrix6 = [nums[0]!, nums[1]!, nums[2]!, nums[3]!, nums[4]!, nums[5]!];
                                ctmStack[ctmStack.length - 1] = multiplyMatrices(m, currentCtm());
                            }
                            const name = node.operands[0];
                            if (node.operator !== "gs" || name?.kind !== "name") break;
                            const states = activeRes ? doc.resolveDict(dictGet(activeRes, "ExtGState")) : undefined;
                            const state = states ? doc.resolveDict(dictGet(states, name.decoded)) : undefined;
                            const mask = state ? doc.resolveDict(dictGet(state, "SMask")) : undefined;
                            rawTarget = mask ? dictGet(mask, "G") : undefined;
                        } else {
                            const xobjDict = activeRes ? doc.resolveDict(dictGet(activeRes, "XObject")) : undefined;
                            rawTarget = xobjDict ? dictGet(xobjDict, node.name) : undefined;
                        }
                        if (!rawTarget)
                            break;
                        const objectId = rawTarget.kind === "ref"
                            ? { objNum: rawTarget.objectNumber, genNum: rawTarget.generationNumber }
                            : undefined;
                        const targetStream = doc.resolve(rawTarget);
                        if (targetStream?.kind !== "stream")
                            break;
                        const subtypeNode = doc.resolve(dictGet(targetStream.dict, "Subtype"));
                        const subtype = subtypeNode?.kind === "name" ? subtypeNode.decoded : "";
                        if (subtype === "Image" && node.kind === "xobject") {
                            (yield* extractFromXObjectStreamSteps(targetStream, objectId, currentCtm(), activeRes));
                        }
                        else if (subtype === "Form") {
                            const formKey = objectId ? `${objectId.objNum}:${objectId.genNum}` : targetStream;
                            if (visitedForms.has(formKey)) {
                                break;
                            }
                            const nextVisited = new Set(visitedForms);
                            nextVisited.add(formKey);
                            let formCtm: Matrix6 = [...currentCtm()] as Matrix6;
                            const matArr = doc.resolveArray(dictGet(targetStream.dict, "Matrix"));
                            if (matArr && matArr.items.length >= 6) {
                                const mn = (idx: number, fb = 0) => {
                                    const r = doc.resolve(matArr.items[idx]);
                                    return r?.kind === "number" ? r.value : fb;
                                };
                                const fm: Matrix6 = [mn(0, 1), mn(1, 0), mn(2, 0), mn(3, 1), mn(4, 0), mn(5, 0)];
                                formCtm = multiplyMatrices(fm, formCtm);
                            }
                            const formRes = doc.resolveDict(dictGet(targetStream.dict, "Resources")) ?? activeRes;
                            let formBytes: Uint8Array;
                            try {
                                formBytes = doc.decodeStream(targetStream);
                            }
                            catch (error) {
                                if (options.signal?.aborted)
                                    throw options.signal.reason;
                                if (error instanceof PdfError && error.code === "E_LIMIT")
                                    throw error;
                                formBytes = targetStream.rawBytes;
                            }
                            const formAst = parseContentStream(formBytes);
                            ctmStack.push(formCtm);
                            (yield* walkAstSteps(formAst, formRes, nextVisited));
                            if (ctmStack.length > 1)
                                ctmStack.pop();
                        }
                        break;
                    }
                    case "inline-image": {
                        const dict = node.dict;
                        const inlineIm = dictGet(dict, "IM") ?? dictGet(dict, "ImageMask");
                        const isInlineMask = inlineIm?.kind === "boolean" && inlineIm.value;
                        const interpNode = dictGet(dict, "I") ?? dictGet(dict, "Interpolate");
                        const csNode = dictGet(dict, "CS") ?? dictGet(dict, "ColorSpace");
                        const decoded = yield* imageSteps({ kind: "stream", dict, rawBytes: node.data }, activeRes, () => decodeInlineImageNodeToRgbaSteps(doc, dict, node.data, activeRes, undefined, options.preserveCmyk, true));
                        const { width, height, bitsPerComponent, colorSpace } = decoded;
                        const interpolate = interpNode?.kind === "boolean" ? interpNode.value : false;
                        const csInfo: ResolvedColorSpace = isInlineMask
                            ? { colorSpace: "gray", colorSpaceLabel: "-", components: 1 }
                            : csNode ? (yield* resolveColorSpaceInfoSteps(doc, csNode, activeRes)) : { colorSpace: colorSpace as ResolvedColorSpace["colorSpace"], components: colorSpace === "gray" ? 1 : colorSpace === "cmyk" ? 4 : 3 };
                        const filters = (yield* extractStreamFilterListSteps(doc, dict));
                        const encoding = (yield* resolveEncodingKindSteps(filters));
                        const { xPpi, yPpi } = computePpiFromCtm(width, height, currentCtm());
                        const encodedBytes = encoding === "image" ? undefined
                            : (yield* extractRawJpegFromStreamSteps(doc, { kind: "stream", dict, rawBytes: node.data }, filters));
                        let byteLength = node.data.byteLength;
                        if (filters.length === 1 && (filters[0] === "LZW" || filters[0] === "LZWDecode")) {
                            const params = doc.resolve(dictGet(dict, "DecodeParms") ?? dictGet(dict, "DP"));
                            const parameter = doc.resolveDict(params?.kind === "array" ? params.items[0] : params);
                            const size = lzwImageSize(height * Math.ceil(width * csInfo.components * bitsPerComponent / 8), parameter ? extractDecodeParms(parameter, node => doc.resolve(node)) : undefined);
                            let step = size.next(), at = 0;
                            while (!step.done) {
                                if (++work % 4096 === 0) { options.signal?.throwIfAborted(); yield; }
                                step = size.next(node.data[at++]);
                            }
                            byteLength = step.value;
                        }
                        if (filters.length === 1 && (filters[0] === "AHx" || filters[0] === "ASCIIHexDecode")) {
                            // Poppler reads only enough hex digits for the pixel rows, not the trailing >.
                            let digits = 2 * height * Math.ceil(width * csInfo.components * bitsPerComponent / 8);
                            byteLength = 0;
                            while (byteLength < node.data.length && digits > 0) {
                                if (++work % 4096 === 0) { options.signal?.throwIfAborted(); yield; }
                                const byte = node.data[byteLength++]!;
                                if (byte === 62) break;
                                if ((byte >= 48 && byte <= 57) || (byte >= 65 && byte <= 70) || (byte >= 97 && byte <= 102)) digits--;
                            }
                        }
                        extracted.push({
                            pageNumber,
                            imageIndex: imageIndex++,
                            type: isInlineMask ? "stencil" : "image",
                            objectId: undefined,
                            inline: true,
                            matrix: [...currentCtm()],
                            width,
                            height,
                            colorSpace: csInfo.colorSpace,
                            colorSpaceLabel: csInfo.colorSpaceLabel ?? csInfo.colorSpace,
                            components: csInfo.components,
                            bitsPerComponent,
                            encoding,
                            interpolate,
                            xPpi,
                            yPpi,
                            byteLength,
                            bitmap: { width, height, get data() { return decoded.rgba; } },
                            ...(encoding === "ccitt" ? { ccittParams: faxParams(codecParams(dict, filters, encoding)) } : {}),
                            ...(encoding === "jpeg" ? { rawJpegBytes: encodedBytes } : {}),
                            ...(["jpx", "jbig2", "ccitt"].includes(encoding) ? { rawEncodedBytes: encodedBytes } : {}),
                        });
                        break;
                    }
                    default:
                        break;
                }
            }
        };
        const visitedForms = new Set<string | PdfCosStream>();
        (yield* walkAstSteps(rootAst, pageResources, visitedForms));
        // Also walk /Resources /Pattern tiling pattern streams and Type 3 /CharProcs streams
        if (pageResources) {
            const patMap = doc.resolveDict(dictGet(pageResources, "Pattern"));
            if (patMap) {
                for (const pEntry of patMap.entries) {
                    yield;
                    if (++work % 16384 === 0)
                        yield;
                    const patStream = doc.resolve(pEntry.value);
                    if (patStream?.kind === "stream") {
                        const patRes = doc.resolveDict(dictGet(patStream.dict, "Resources")) ?? pageResources;
                        try {
                            (yield* walkAstSteps(parseContentStream(doc.decodeStream(patStream)), patRes, visitedForms));
                        }
                        catch (error) {
                            if (options.signal?.aborted)
                                throw options.signal.reason;
                            if (error instanceof PdfError && error.code === "E_LIMIT")
                                throw error;
                        }
                    }
                }
            }
            const fontMap = doc.resolveDict(dictGet(pageResources, "Font"));
            if (fontMap) {
                for (const fEntry of fontMap.entries) {
                    yield;
                    if (++work % 16384 === 0)
                        yield;
                    const fDict = doc.resolveDict(fEntry.value);
                    const sub = fDict ? doc.resolve(dictGet(fDict, "Subtype")) : undefined;
                    if (fDict && sub?.kind === "name" && sub.decoded === "Type3") {
                        const fRes = doc.resolveDict(dictGet(fDict, "Resources")) ?? pageResources;
                        const charProcs = doc.resolveDict(dictGet(fDict, "CharProcs"));
                        if (charProcs) {
                            for (const cpEntry of charProcs.entries) {
                                yield;
                                if (++work % 16384 === 0)
                                    yield;
                                const cpStream = doc.resolve(cpEntry.value);
                                if (cpStream?.kind === "stream") {
                                    try {
                                        (yield* walkAstSteps(parseContentStream(doc.decodeStream(cpStream)), fRes, visitedForms));
                                    }
                                    catch (error) {
                                        if (options.signal?.aborted)
                                            throw options.signal.reason;
                                        if (error instanceof PdfError && error.code === "E_LIMIT")
                                            throw error;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        // Also walk page /Annots /AP /N Form XObject appearance streams
        const annotsArr = doc.resolveArray(dictGet(leaf.pageDict, "Annots"));
        if (annotsArr) {
            const walkApNodeSteps = function* (apNode: PdfCosNode | undefined): Generator<void, void, void> {
                const resolved = doc.resolve(apNode);
                if (!resolved)
                    return;
                if (resolved.kind === "stream") {
                    const apRes = doc.resolveDict(dictGet(resolved.dict, "Resources")) ?? pageResources;
                    try {
                        (yield* walkAstSteps(parseContentStream(doc.decodeStream(resolved)), apRes, visitedForms));
                    }
                    catch (error) {
                        if (options.signal?.aborted)
                            throw options.signal.reason;
                        if (error instanceof PdfError && error.code === "E_LIMIT")
                            throw error;
                    }
                }
                else if (resolved.kind === "dict") {
                    for (const entry of resolved.entries) {
                        yield;
                        (yield* walkApNodeSteps(entry.value));
                    }
                }
            };
            for (const item of annotsArr.items) {
                yield;
                if (++work % 16384 === 0)
                    yield;
                const aDict = doc.resolveDict(item);
                const apDict = aDict ? doc.resolveDict(dictGet(aDict, "AP")) : undefined;
                if (apDict) {
                    (yield* walkApNodeSteps(dictGet(apDict, "N")));
                }
            }
        }
    }
    return extracted;
}

export function decodeJpegToRgba(
  jpegBytes: Uint8Array,
  fallbackWidth = 1,
  fallbackHeight = 1,
  maxDecodedBytes = Infinity,
  options: JpegDecodeOptions = {}
): { width: number; height: number; components: number; data: Uint8Array } {
  const steps = decodeJpegToRgbaSteps(jpegBytes, fallbackWidth, fallbackHeight, maxDecodedBytes, options);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function decodeJbig2ToRgba(
  jbig2Bytes: Uint8Array,
  fallbackWidth = 1,
  fallbackHeight = 1,
  globals?: Uint8Array,
  maxDecodedBytes = Infinity
): Uint8Array {
  const steps = decodeJbig2ToRgbaSteps(jbig2Bytes, fallbackWidth, fallbackHeight, globals, maxDecodedBytes);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function decodeJpxToRgba(
  jpxBytes: Uint8Array,
  _fallbackWidth = 1,
  _fallbackHeight = 1,
  maxDecodedBytes = Infinity
): Uint8Array {
  const steps = decodeJpxToRgbaSteps(jpxBytes, _fallbackWidth, _fallbackHeight, maxDecodedBytes);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function decodeXObjectImageToRgba(
  doc: ParsedCosDocument,
  xobjStream: PdfCosStream,
  activeRes: PdfCosDict | undefined,
  fillColor?: { readonly r: number; readonly g: number; readonly b: number; readonly alpha: number }
): DecodedDisplayImage {
  const steps = decodeXObjectImageToRgbaSteps(doc, xobjStream, activeRes, fillColor);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function decodeInlineImageNodeToRgba(
  doc: ParsedCosDocument | undefined,
  dict: PdfCosDict,
  rawData: Uint8Array,
  activeRes: PdfCosDict | undefined,
  fillColor?: { readonly r: number; readonly g: number; readonly b: number; readonly alpha: number }
): DecodedDisplayImage {
  const steps = decodeInlineImageNodeToRgbaSteps(doc, dict, rawData, activeRes, fillColor);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function extractDocumentImages(
  doc: ParsedCosDocument,
  options: Parameters<typeof extractDocumentImagesSteps>[1] = {}
): PdfExtractedImage[] {
  const steps = extractDocumentImagesSteps(doc, options);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}
