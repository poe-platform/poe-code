import {imageStatsSteps} from "./stats.js";
import {ClaheWindow,type ClaheOptions} from "./clahe.js";
import {AffineSampler,normalizedRotation,type AffineSpec} from "./affine.js";
import {buildVipsGaussmat,vipsSrgbToLabForSharpenInto,vipsLabToSrgbForSharpenInto,sharpenLuminance} from "./sharpen.js";
import {blurKernel,blurFloatPixel} from "./blur.js";
import {ConvolutionPixel} from "./convolve.js";
import {extendedCoordinate,PixelMedian,trimBackground} from "./canvas-math.js";
import {srgbToBwByte,srgbToLab,labToSrgb} from "./color.js";
import {NormalizationHistogram,normalizeRgb} from "./normalize.js";
import type {
  ColorSpace,
  CompositeLayer,
  ImageStats,
  RgbaColor,
  RgbaImage
} from "../ast.js";
import { decodeImage } from "../codecs/index.js";
import {CompositePixel,compositeOffset} from "./composite.js";

export function *flipImageSteps(img: RgbaImage): Generator<void, RgbaImage, void> {
  let work = 0;
  const { width, height, data } = img;
  const out = new Uint8Array(data.length);
  const pngIndices = img.pngIndices ? new Uint8Array(out.length / 4) : undefined;
  const data16 = img.data16 ? new Uint16Array(out.length) : undefined;
  const evaluateSamples = img.evaluateSamples ? new Float64Array(out.length) : undefined;
  const hueSamples = img.hueSamples ? new Float64Array(out.length) : undefined;
  const rowBytes = width * 4;
  for (let y = 0; y < height; y++) {
    if (++work % 16384 === 0) yield;
    const srcOffset = y * rowBytes;
    const dstOffset = (height - 1 - y) * rowBytes;
    {
 const copySource = data.subarray(srcOffset, srcOffset + rowBytes);
 const copyTargetOffset = dstOffset;
 for (let copyOffset = 0; copyOffset < copySource.length; copyOffset += 65536) {
  const copyEnd = Math.min(copySource.length, copyOffset + 65536);
  out.set(copySource.subarray(copyOffset, copyEnd), copyTargetOffset + copyOffset);
  if (pngIndices) pngIndices.set(img.pngIndices!.subarray((srcOffset + copyOffset) / 4, (srcOffset + copyEnd) / 4), (copyTargetOffset + copyOffset) / 4);
  if (data16) data16.set(img.data16!.subarray(srcOffset + copyOffset, srcOffset + copyEnd), copyTargetOffset + copyOffset);
  if (evaluateSamples) evaluateSamples.set(img.evaluateSamples!.subarray(srcOffset + copyOffset, srcOffset + copyEnd), copyTargetOffset + copyOffset);
  if (hueSamples) hueSamples.set(img.hueSamples!.subarray(srcOffset + copyOffset, srcOffset + copyEnd), copyTargetOffset + copyOffset);
  work += (copyEnd - copyOffset) / 4;
  if (work >= 16384) { work %= 16384; yield; }
 }
}
  }
  return { ...img, data: out, ...(pngIndices ? { pngIndices } : {}), ...(data16 ? { data16 } : {}), ...(evaluateSamples ? { evaluateSamples } : {}), ...(hueSamples ? { hueSamples } : {}) };
}

export function *flopImageSteps(img: RgbaImage): Generator<void, RgbaImage, void> {
  let work = 0;
  const { width, height, data } = img;
  const out = new Uint8Array(data.length);
  const pngIndices = img.pngIndices ? new Uint8Array(out.length / 4) : undefined;
  const data16 = img.data16 ? new Uint16Array(out.length) : undefined;
  const evaluateSamples = img.evaluateSamples ? new Float64Array(out.length) : undefined;
  const hueSamples = img.hueSamples ? new Float64Array(out.length) : undefined;
  for (let y = 0; y < height; y++) {
    if (++work % 16384 === 0) yield;
    for (let x = 0; x < width; x++) {
    if (++work % 16384 === 0) yield;
      const srcIdx = (y * width + x) * 4;
      const dstIdx = (y * width + (width - 1 - x)) * 4;
      out[dstIdx] = data[srcIdx]!;
      out[dstIdx + 1] = data[srcIdx + 1]!;
      out[dstIdx + 2] = data[srcIdx + 2]!;
      out[dstIdx + 3] = data[srcIdx + 3]!;
      if (pngIndices) pngIndices[dstIdx / 4] = img.pngIndices![srcIdx / 4]!;
      if (data16) data16.set(img.data16!.subarray(srcIdx, srcIdx + 4), dstIdx);
      if (evaluateSamples) evaluateSamples.set(img.evaluateSamples!.subarray(srcIdx, srcIdx + 4), dstIdx);
      if (hueSamples) hueSamples.set(img.hueSamples!.subarray(srcIdx, srcIdx + 4), dstIdx);
    }
  }
  return { ...img, data: out, ...(pngIndices ? { pngIndices } : {}), ...(data16 ? { data16 } : {}), ...(evaluateSamples ? { evaluateSamples } : {}), ...(hueSamples ? { hueSamples } : {}) };
}

function *rotate90CWSteps(img: RgbaImage): Generator<void, RgbaImage, void> {
  let work = 0;
  const { width, height, data } = img;
  const dstW = height;
  const dstH = width;
  const out = new Uint8Array(data.length);
  const pngIndices = img.pngIndices ? new Uint8Array(out.length / 4) : undefined;
  const data16 = img.data16 ? new Uint16Array(out.length) : undefined;
  const evaluateSamples = img.evaluateSamples ? new Float64Array(out.length) : undefined;
  const hueSamples = img.hueSamples ? new Float64Array(out.length) : undefined;
  for (let y = 0; y < height; y++) {
    if (++work % 16384 === 0) yield;
    for (let x = 0; x < width; x++) {
    if (++work % 16384 === 0) yield;
      const srcIdx = (y * width + x) * 4;
      const dstX = height - 1 - y;
      const dstY = x;
      const dstIdx = (dstY * dstW + dstX) * 4;
      out[dstIdx] = data[srcIdx]!;
      out[dstIdx + 1] = data[srcIdx + 1]!;
      out[dstIdx + 2] = data[srcIdx + 2]!;
      out[dstIdx + 3] = data[srcIdx + 3]!;
      if (pngIndices) pngIndices[dstIdx / 4] = img.pngIndices![srcIdx / 4]!;
      if (data16) data16.set(img.data16!.subarray(srcIdx, srcIdx + 4), dstIdx);
      if (evaluateSamples) evaluateSamples.set(img.evaluateSamples!.subarray(srcIdx, srcIdx + 4), dstIdx);
      if (hueSamples) hueSamples.set(img.hueSamples!.subarray(srcIdx, srcIdx + 4), dstIdx);
    }
  }
  return { ...img, width: dstW, height: dstH, data: out, ...(pngIndices ? { pngIndices } : {}), ...(data16 ? { data16 } : {}), ...(evaluateSamples ? { evaluateSamples } : {}), ...(hueSamples ? { hueSamples } : {}) };
}

function *rotate180Steps(img: RgbaImage): Generator<void, RgbaImage, void> {
  let work = 0;
  const { width, height, data } = img;
  const out = new Uint8Array(data.length);
  const pngIndices = img.pngIndices ? new Uint8Array(out.length / 4) : undefined;
  const data16 = img.data16 ? new Uint16Array(out.length) : undefined;
  const evaluateSamples = img.evaluateSamples ? new Float64Array(out.length) : undefined;
  const hueSamples = img.hueSamples ? new Float64Array(out.length) : undefined;
  const total = width * height;
  for (let i = 0; i < total; i++) {
    if (++work % 16384 === 0) yield;
    const srcIdx = i * 4;
    const dstIdx = (total - 1 - i) * 4;
    out[dstIdx] = data[srcIdx]!;
    out[dstIdx + 1] = data[srcIdx + 1]!;
    out[dstIdx + 2] = data[srcIdx + 2]!;
    out[dstIdx + 3] = data[srcIdx + 3]!;
    if (pngIndices) pngIndices[dstIdx / 4] = img.pngIndices![srcIdx / 4]!;
    if (data16) data16.set(img.data16!.subarray(srcIdx, srcIdx + 4), dstIdx);
    if (evaluateSamples) evaluateSamples.set(img.evaluateSamples!.subarray(srcIdx, srcIdx + 4), dstIdx);
    if (hueSamples) hueSamples.set(img.hueSamples!.subarray(srcIdx, srcIdx + 4), dstIdx);
  }
  return { ...img, data: out, ...(pngIndices ? { pngIndices } : {}), ...(data16 ? { data16 } : {}), ...(evaluateSamples ? { evaluateSamples } : {}), ...(hueSamples ? { hueSamples } : {}) };
}

function *rotate270CWSteps(img: RgbaImage): Generator<void, RgbaImage, void> {
  let work = 0;
  const { width, height, data } = img;
  const dstW = height;
  const dstH = width;
  const out = new Uint8Array(data.length);
  const pngIndices = img.pngIndices ? new Uint8Array(out.length / 4) : undefined;
  const data16 = img.data16 ? new Uint16Array(out.length) : undefined;
  const evaluateSamples = img.evaluateSamples ? new Float64Array(out.length) : undefined;
  const hueSamples = img.hueSamples ? new Float64Array(out.length) : undefined;
  for (let y = 0; y < height; y++) {
    if (++work % 16384 === 0) yield;
    for (let x = 0; x < width; x++) {
    if (++work % 16384 === 0) yield;
      const srcIdx = (y * width + x) * 4;
      const dstX = y;
      const dstY = width - 1 - x;
      const dstIdx = (dstY * dstW + dstX) * 4;
      out[dstIdx] = data[srcIdx]!;
      out[dstIdx + 1] = data[srcIdx + 1]!;
      out[dstIdx + 2] = data[srcIdx + 2]!;
      out[dstIdx + 3] = data[srcIdx + 3]!;
      if (pngIndices) pngIndices[dstIdx / 4] = img.pngIndices![srcIdx / 4]!;
      if (data16) data16.set(img.data16!.subarray(srcIdx, srcIdx + 4), dstIdx);
      if (evaluateSamples) evaluateSamples.set(img.evaluateSamples!.subarray(srcIdx, srcIdx + 4), dstIdx);
      if (hueSamples) hueSamples.set(img.hueSamples!.subarray(srcIdx, srcIdx + 4), dstIdx);
    }
  }
  return { ...img, width: dstW, height: dstH, data: out, ...(pngIndices ? { pngIndices } : {}), ...(data16 ? { data16 } : {}), ...(evaluateSamples ? { evaluateSamples } : {}), ...(hueSamples ? { hueSamples } : {}) };
}

export function *applyExifOrientationSteps(img: RgbaImage): Generator<void, RgbaImage, void> {
  const orientation = img.orientation;
  if (!orientation || orientation === 1) {
    return { ...img, orientation: 1 };
  }
  let result = img;
  switch (orientation) {
    case 2:
      result = (yield* flopImageSteps(img));
      break;
    case 3:
      result = (yield* rotate180Steps(img));
      break;
    case 4:
      result = (yield* flipImageSteps(img));
      break;
    case 5:
      result = (yield* flopImageSteps((yield* rotate90CWSteps(img))));
      break;
    case 6:
      result = (yield* rotate90CWSteps(img));
      break;
    case 7:
      result = (yield* flipImageSteps((yield* rotate90CWSteps(img))));
      break;
    case 8:
      result = (yield* rotate270CWSteps(img));
      break;
    default:
      break;
  }
  return { ...result, orientation: 1 };
}

export function *rotateImageSteps(
  img: RgbaImage,
  angle: number,
  background: RgbaColor = { r: 0, g: 0, b: 0, a: 255 }
): Generator<void, RgbaImage, void> {
  const norm = normalizedRotation(angle);
  if (Math.abs(norm) < 1e-6) return img;
  if (img.pages && img.pages > 1 && img.pageHeight && img.height === img.pages * img.pageHeight && Math.abs(norm - 180) >= 1e-6) {
    throw new Error("Rotate is not supported for multi-page images");
  }
  if (Math.abs(norm - 90) < 1e-6) return (yield* rotate90CWSteps(img));
  if (Math.abs(norm - 180) < 1e-6) return (yield* rotate180Steps(img));
  if (Math.abs(norm - 270) < 1e-6) return (yield* rotate270CWSteps(img));

  const rad = (norm * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return (yield* affineImageSteps(img, {
    matrix: [cos, -sin, sin, cos],
    background,
    interpolator: "bilinear"
  }));
}

export function *extractImageSteps(
  img: RgbaImage,
  region: { readonly left: number; readonly top: number; readonly width: number; readonly height: number }
): Generator<void, RgbaImage, void> {
  let work = 0;
  const left = Math.round(region.left);
  const top = Math.round(region.top);
  const width = Math.round(region.width);
  const height = Math.round(region.height);
  if (
    width <= 0 ||
    height <= 0 ||
    left < 0 ||
    top < 0 ||
    left + width > img.width ||
    top + height > img.height
  ) {
    throw new Error(
      `extract_area: bad extract area (left=${left}, top=${top}, width=${width}, height=${height} on ${img.width}x${img.height})`
    );
  }
  if (img.pages && img.pages > 1 && img.pageHeight && img.height === img.pages * img.pageHeight && top + height <= img.pageHeight) {
    const pages = img.pages;
    const pageH = img.pageHeight;
    const out = new Uint8Array(width * height * pages * 4);
    const pngIndices = img.pngIndices ? new Uint8Array(out.length / 4) : undefined;
    const data16 = img.data16 ? new Uint16Array(out.length) : undefined;
    const evaluateSamples = img.evaluateSamples ? new Float64Array(out.length) : undefined;
    for (let p = 0; p < pages; p++) {
    if (++work % 16384 === 0) yield;
      for (let y = 0; y < height; y++) {
    if (++work % 16384 === 0) yield;
        const srcStart = ((p * pageH + top + y) * img.width + left) * 4;
        {
 const copySource = img.data.subarray(srcStart, srcStart + width * 4);
 const copyTargetOffset = (p * height + y) * width * 4;
 for (let copyOffset = 0; copyOffset < copySource.length; copyOffset += 65536) {
  const copyEnd = Math.min(copySource.length, copyOffset + 65536);
  out.set(copySource.subarray(copyOffset, copyEnd), copyTargetOffset + copyOffset);
  if (pngIndices) pngIndices.set(img.pngIndices!.subarray((srcStart + copyOffset) / 4, (srcStart + copyEnd) / 4), (copyTargetOffset + copyOffset) / 4);
  if (data16) data16.set(img.data16!.subarray(srcStart + copyOffset, srcStart + copyEnd), copyTargetOffset + copyOffset);
  if (evaluateSamples) evaluateSamples.set(img.evaluateSamples!.subarray(srcStart + copyOffset, srcStart + copyEnd), copyTargetOffset + copyOffset);
  work += (copyEnd - copyOffset) / 4;
  if (work >= 16384) { work %= 16384; yield; }
 }
}
      }
    }
    return { ...img, width, height: height * pages, pageHeight: height, pages, data: out, ...(pngIndices ? { pngIndices } : {}), ...(data16 ? { data16 } : {}), ...(evaluateSamples ? { evaluateSamples } : {}) };
  }
  const out = new Uint8Array(new ArrayBuffer(width * height * 4 + height), 0, width * height * 4);
  const pngIndices = img.pngIndices ? new Uint8Array(out.length / 4) : undefined;
  const data16 = img.data16 ? new Uint16Array(out.length) : undefined;
  const evaluateSamples = img.evaluateSamples ? new Float64Array(out.length) : undefined;
  for (let y = 0; y < height; y++) {
    if (++work % 16384 === 0) yield;
    const srcStart = ((top + y) * img.width + left) * 4;
    {
 const copySource = img.data.subarray(srcStart, srcStart + width * 4);
 const copyTargetOffset = y * width * 4;
 for (let copyOffset = 0; copyOffset < copySource.length; copyOffset += 65536) {
  const copyEnd = Math.min(copySource.length, copyOffset + 65536);
  out.set(copySource.subarray(copyOffset, copyEnd), copyTargetOffset + copyOffset);
  if (pngIndices) pngIndices.set(img.pngIndices!.subarray((srcStart + copyOffset) / 4, (srcStart + copyEnd) / 4), (copyTargetOffset + copyOffset) / 4);
  if (data16) data16.set(img.data16!.subarray(srcStart + copyOffset, srcStart + copyEnd), copyTargetOffset + copyOffset);
  if (evaluateSamples) evaluateSamples.set(img.evaluateSamples!.subarray(srcStart + copyOffset, srcStart + copyEnd), copyTargetOffset + copyOffset);
  work += (copyEnd - copyOffset) / 4;
  if (work >= 16384) { work %= 16384; yield; }
 }
}
  }
  return { ...img, width, height, data: out, ...(pngIndices ? { pngIndices } : {}), ...(data16 ? { data16 } : {}), ...(evaluateSamples ? { evaluateSamples } : {}) };
}

export function *trimImageSteps(
  img: RgbaImage,
  options?: { readonly threshold?: number; readonly background?: RgbaColor; readonly lineArt?: boolean }
): Generator<void, RgbaImage, void> {
  let work = 0;
  if (img.pages && img.pages > 1 && img.pageHeight && img.height === img.pages * img.pageHeight) {
    throw new Error("Trim is not supported for multi-page images");
  }
  const threshold = options?.threshold ?? 10;
  const detectImg =
    options?.lineArt || img.width < 3 || img.height < 3 ? img : (yield* medianImageSteps(img, 3));
  const ref: RgbaColor = options?.background ?? {
    r: detectImg.data[0] ?? 0,
    g: detectImg.data[1] ?? 0,
    b: detectImg.data[2] ?? 0,
    a: detectImg.data[3] ?? 255
  };
  const matches=trimBackground(ref,threshold);
  const isBg=(x:number,y:number):boolean=>{
    const index=(y*img.width+x)*4;
    return matches(detectImg.data[index]!,detectImg.data[index+1]!,detectImg.data[index+2]!,detectImg.data[index+3]!);
  };

  let top = 0;
  while (top < img.height) {
    if (++work % 16384 === 0) yield;
    let allBg = true;
    for (let x = 0; x < img.width; x++) {
    if (++work % 16384 === 0) yield;
      if (!isBg(x, top)) {
        allBg = false;
        break;
      }
    }
    if (!allBg) break;
    top++;
  }
  if (top >= img.height) {
    return {
      ...img,
      trimOffsetLeft: 0,
      trimOffsetTop: 0
    };
  }

  let bottom = img.height - 1;
  while (bottom > top) {
    if (++work % 16384 === 0) yield;
    let allBg = true;
    for (let x = 0; x < img.width; x++) {
    if (++work % 16384 === 0) yield;
      if (!isBg(x, bottom)) {
        allBg = false;
        break;
      }
    }
    if (!allBg) break;
    bottom--;
  }

  let left = 0;
  while (left < img.width) {
    if (++work % 16384 === 0) yield;
    let allBg = true;
    for (let y = top; y <= bottom; y++) {
    if (++work % 16384 === 0) yield;
      if (!isBg(left, y)) {
        allBg = false;
        break;
      }
    }
    if (!allBg) break;
    left++;
  }

  let right = img.width - 1;
  while (right > left) {
    if (++work % 16384 === 0) yield;
    let allBg = true;
    for (let y = top; y <= bottom; y++) {
    if (++work % 16384 === 0) yield;
      if (!isBg(right, y)) {
        allBg = false;
        break;
      }
    }
    if (!allBg) break;
    right--;
  }

  const extracted = (yield* extractImageSteps(img, {
    left,
    top,
    width: right - left + 1,
    height: bottom - top + 1
  }));
  return {
    ...extracted,
    trimOffsetLeft: -left,
    trimOffsetTop: -top
  };
}

export function *extendImageSteps(
  img: RgbaImage,
  spec: {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
    readonly background: RgbaColor;
    readonly extendWith: "background" | "copy" | "repeat" | "mirror";
  }
): Generator<void, RgbaImage, void> {
  let work = 0;
  const pages = img.pages && img.pages > 1 && img.pageHeight && img.height === img.pages * img.pageHeight ? img.pages : 1;
  const pageHeight = img.height / pages;
  const top = Math.max(0, Math.round(spec.top));
  const bottom = Math.max(0, Math.round(spec.bottom));
  const left = Math.max(0, Math.round(spec.left));
  const right = Math.max(0, Math.round(spec.right));
  const dstW = img.width + left + right;
  const outPageHeight = pageHeight + top + bottom;
  const dstH = outPageHeight * pages;
  const out = new Uint8Array(new ArrayBuffer(dstW * dstH * 4 + dstH), 0, dstW * dstH * 4);
  const data16 = img.data16 ? new Uint16Array(out.length) : undefined;

  for (let page = 0; page < pages; page++) for (let y = 0; y < outPageHeight; y++) {
    if (++work % 16384 === 0) yield;
    const sy = extendedCoordinate(y - top, pageHeight, spec.extendWith);
    for (let x = 0; x < dstW; x++) {
      if (++work % 16384 === 0) yield;
      const sx = extendedCoordinate(x - left, img.width, spec.extendWith);
      const dIdx = ((page * outPageHeight + y) * dstW + x) * 4;
      if (sx < 0 || sy < 0) {
        out[dIdx] = spec.background.r;
        out[dIdx + 1] = spec.background.g;
        out[dIdx + 2] = spec.background.b;
        out[dIdx + 3] = spec.background.a;
        if (data16) {
          data16[dIdx] = spec.background.r * 257;
          data16[dIdx + 1] = spec.background.g * 257;
          data16[dIdx + 2] = spec.background.b * 257;
          data16[dIdx + 3] = spec.background.a * 257;
        }
      } else {
        const sIdx = ((page * pageHeight + sy) * img.width + sx) * 4;
        out[dIdx] = img.data[sIdx]!;
        out[dIdx + 1] = img.data[sIdx + 1]!;
        out[dIdx + 2] = img.data[sIdx + 2]!;
        out[dIdx + 3] = img.data[sIdx + 3]!;
        if (data16) for (let channel = 0; channel < 4; channel++) data16[dIdx + channel] = img.data16![sIdx + channel]!;
      }
    }
  }
  const hasAlpha = img.hasAlpha || spec.extendWith === "background" && spec.background.a < 255;
  return {
    ...img,
    width: dstW,
    height: dstH,
    data: out,
    ...(data16 ? { data16 } : {}),
    ...(pages > 1 ? { pageHeight: outPageHeight } : {}),
    hasAlpha,
    channels: hasAlpha ? img.channels < 3 ? 2 : 4 : img.channels
  };
}

export function *compositeImageSteps(
  base: RgbaImage,
  layers: readonly CompositeLayer[],
  readFile?: (path: string) => Uint8Array
): Generator<void, RgbaImage, void> {
  let work = 0;
  const out = new Uint8Array(base.data);
  const baseW = base.width;
  const baseH = base.height;
  const initU32 = new Uint32Array(out.buffer, out.byteOffset, baseW * baseH);
  for (let i = 0; i < initU32.length; i++) {
    if (++work % 16384 === 0) yield;
    if ((initU32[i]! >>> 24) === 0) {
      initU32[i] = 0;
    }
  }

  for (const layer of layers) {
    if (++work % 16384 === 0) yield;
    let overlay: RgbaImage;
    const layerOpts = {
      ...(layer.density !== undefined ? { density: layer.density } : {}),
      ...(layer.page !== undefined ? { page: layer.page } : {}),
      ...(layer.pages !== undefined ? { pages: layer.pages } : {}),
      ...(layer.animated !== undefined ? { animated: layer.animated } : {}),
      ...(layer.raw !== undefined
        ? {
            raw: {
              ...layer.raw,
              premultiplied: false
            }
          }
        : {})
    };
    if (typeof layer.input === "string") {
      if (!layer.input.trimStart().startsWith("<") && !readFile) {
        throw new Error("Composite file inputs require an explicit readFile capability");
      }
      const strBytes = layer.input.trimStart().startsWith("<")
        ? new TextEncoder().encode(layer.input)
        : readFile!(layer.input);
      overlay = decodeImage(strBytes, layerOpts);
    } else if (layer.input instanceof Uint8Array || ArrayBuffer.isView(layer.input) || layer.input instanceof ArrayBuffer) {
      const bufBytes =
        layer.input instanceof Uint8Array
          ? layer.input
          : ArrayBuffer.isView(layer.input)
            ? new Uint8Array(layer.input.buffer, layer.input.byteOffset, layer.input.byteLength)
            : new Uint8Array(layer.input);
      overlay = decodeImage(bufBytes, layerOpts);

    } else {
      overlay = decodeImage(undefined, {
        ...(layer.input.create !== undefined ? { create: layer.input.create } : {}),
        ...(layer.input.text !== undefined ? { text: layer.input.text } : {}),
        ...(layer.density !== undefined ? { density: layer.density } : {})
      });
    }

    if (layer.autoOrient && overlay.orientation && overlay.orientation > 1) {
      overlay = (yield* applyExifOrientationSteps(overlay));
    }
    if (overlay.width > baseW || overlay.height > baseH) {
      throw new Error("Image to composite must have same dimensions or smaller");
    }
    const blend = layer.blend ?? "over";
    const {startX,startY} = compositeOffset(baseW,baseH,overlay,layer);
    const pixel = new CompositePixel(layer);
    // Fast scanline copy for opaque non-tiled "over"/"source" layers (e.g. multi-megapixel panorama/grid merges)
    if (!layer.tile && !overlay.hasAlpha && (blend === "over" || blend === "source")) {
      if (blend === "source") {
        out.fill(0);
      }
      const copyStartX = Math.max(0, startX);
      const copyEndX = Math.min(baseW, startX + overlay.width);
      const copyW = copyEndX - copyStartX;
      if (copyW > 0) {
        const srcOffX = copyStartX - startX;
        const copyStartY = Math.max(0, startY);
        const copyEndY = Math.min(baseH, startY + overlay.height);
        for (let dy = copyStartY; dy < copyEndY; dy++) {
    if (++work % 16384 === 0) yield;
          const sy = dy - startY;
          const sRowOff = (sy * overlay.width + srcOffX) * 4;
          const dRowOff = (dy * baseW + copyStartX) * 4;
          {
 const copySource = overlay.data.subarray(sRowOff, sRowOff + copyW * 4);
 const copyTargetOffset = dRowOff;
 for (let copyOffset = 0; copyOffset < copySource.length; copyOffset += 65536) {
  const copyEnd = Math.min(copySource.length, copyOffset + 65536);
  out.set(copySource.subarray(copyOffset, copyEnd), copyTargetOffset + copyOffset);
  work += (copyEnd - copyOffset) / 4;
  if (work >= 16384) { work %= 16384; yield; }
 }
}
        }
      }
      continue;
    }

    const yStart = layer.tile ? 0 : Math.max(0, -startY);
    const yEnd = layer.tile ? baseH : Math.min(overlay.height, baseH - startY);
    const xStart = layer.tile ? 0 : Math.max(0, -startX);
    const xEnd = layer.tile ? baseW : Math.min(overlay.width, baseW - startX);
    const skipWhenSaZero = pixel.skipWhenSaZero;
    const dstBuf = !skipWhenSaZero && !layer.tile ? new Uint8Array(out) : out;
    if (!skipWhenSaZero && !layer.tile) {
      out.fill(0);
    }

    const ovData = overlay.data;
    const ovW = overlay.width;
    const ovH = overlay.height;
    const xCount = Math.max(0, xEnd - xStart);
    const sxTable = new Int32Array(xCount);
    for (let i = 0; i < xCount; i++) {
    if (++work % 16384 === 0) yield;
      const x = xStart + i;
      const dx = layer.tile ? x : startX + x;
      sxTable[i] = layer.tile ? (((dx - startX) % ovW) + ovW) % ovW : x;
    }

    for (let ty = 0; ty < 1; ty++) {
    if (++work % 16384 === 0) yield;
      for (let tx = 0; tx < 1; tx++) {
    if (++work % 16384 === 0) yield;
        for (let y = yStart; y < yEnd; y++) {
    if (++work % 16384 === 0) yield;
          const dy = layer.tile ? y : startY + y;
          const sy = layer.tile
            ? (((dy - startY) % ovH) + ovH) % ovH
            : y;
          const syRow = sy * ovW;
          const dyRow = dy * baseW;
          for (let xi = 0; xi < xCount; xi++) {
    if (++work % 16384 === 0) yield;
            const x = xStart + xi;
            const dx = layer.tile ? x : startX + x;
            const sx = sxTable[xi]!;
            const sIdx = (syRow + sx) * 4;
            pixel.apply(out,dstBuf,(dyRow+dx)*4,ovData,sIdx);
          }
        }
      }
    }
  }

  return {
    ...base,
    data: out,
    hasAlpha: true,
    channels: base.channels < 3 ? 2 : 4
  };
}

export function *booleanImageSteps(
  img: RgbaImage,
  operand: RgbaImage,
  op: "and" | "or" | "eor"
): Generator<void, RgbaImage, void> {
  let work = 0;
  if (img.channels !== operand.channels && img.channels !== 1 && operand.channels !== 1) {
    throw new Error(`boolean: not one band or ${operand.channels} bands`);
  }
  const out = new Uint8Array(img.data.length);
  const w = img.width;
  const h = img.height;
  const opW = operand.width;
  const opH = operand.height;
  const outChannels = Math.max(img.channels, operand.channels) as 1 | 2 | 3 | 4;
  const hasAlpha = outChannels === 4 || outChannels === 2;
  for (let y = 0; y < h; y++) {
    if (++work % 16384 === 0) yield;
    const oy = Math.min(opH - 1, y);
    for (let x = 0; x < w; x++) {
    if (++work % 16384 === 0) yield;
      const ox = Math.min(opW - 1, x);
      const idx = (y * w + x) * 4;
      const oIdx = (oy * opW + ox) * 4;
      for (let c = 0; c < 4; c++) {
    if (++work % 16384 === 0) yield;
        const a = img.channels === 1 ? img.data[idx]! : img.data[idx + c]!;
        const b = operand.channels === 1 ? operand.data[oIdx]! : operand.data[oIdx + c]!;
        out[idx + c] = op === "and" ? a & b : op === "or" ? a | b : a ^ b;
      }
      if (!hasAlpha) {
        out[idx + 3] = 255;
      }
    }
  }
  return {
    ...img,
    data: out,
    hasAlpha,
    channels: outChannels,
    ...(outChannels >= 3 ? { space: "srgb" as const } : {})
  };
}

export function *grayscaleImageSteps(img: RgbaImage): Generator<void, RgbaImage, void> {
  let work = 0;
  const out = new Uint8Array(img.data.length);
  for (let i = 0; i < img.width * img.height; i++) {
    if (++work % 16384 === 0) yield;
    const idx = i * 4;
    const luma = srgbToBwByte(img.data[idx]!, img.data[idx + 1]!, img.data[idx + 2]!);
    out[idx] = luma;
    out[idx + 1] = luma;
    out[idx + 2] = luma;
    out[idx + 3] = img.data[idx + 3]!;
  }
  return { ...img, data: out, space: "b-w", channels: 1 };
}

export function *flattenImageSteps(img: RgbaImage, background: RgbaColor): Generator<void, RgbaImage, void> {
  let work = 0;
  const out = new Uint8Array(img.data.length);
  const bgG = img.channels === 2 ? background.r : background.g;
  const bgB = img.channels === 2 ? background.r : background.b;
  for (let i = 0; i < img.width * img.height; i++) {
    if (++work % 16384 === 0) yield;
    const idx = i * 4;
    const a = img.data[idx + 3]! / 255;
    out[idx] = Math.floor(img.data[idx]! * a + background.r * (1 - a) + 1e-6);
    out[idx + 1] = Math.floor(img.data[idx + 1]! * a + bgG * (1 - a) + 1e-6);
    out[idx + 2] = Math.floor(img.data[idx + 2]! * a + bgB * (1 - a) + 1e-6);
    out[idx + 3] = 255;
  }
  return {
    ...img,
    data: out,
    hasAlpha: false,
    channels: img.channels === 4 ? 3 : img.channels === 2 ? 1 : img.channels
  };
}

export function *unflattenImageSteps(img: RgbaImage): Generator<void, RgbaImage, void> {
  let work = 0;
  const out = new Uint8Array(img.data.length);
  for (let i = 0; i < img.width * img.height; i++) {
    if (++work % 16384 === 0) yield;
    const idx = i * 4;
    const r = img.data[idx]!;
    const g = img.data[idx + 1]!;
    const b = img.data[idx + 2]!;
    out[idx] = r;
    out[idx + 1] = g;
    out[idx + 2] = b;
    out[idx + 3] = r === 255 && g === 255 && b === 255 ? 0 : img.data[idx + 3]!;
  }
  return { ...img, data: out, hasAlpha: true, channels: 4 };
}

export function *negateImageSteps(img: RgbaImage, options?: { readonly alpha?: boolean }): Generator<void, RgbaImage, void> {
  let work = 0;
  const out = new Uint8Array(img.data.length);
  const negAlpha = options?.alpha ?? false;
  for (let i = 0; i < img.width * img.height; i++) {
    if (++work % 16384 === 0) yield;
    const idx = i * 4;
    out[idx] = 255 - img.data[idx]!;
    out[idx + 1] = 255 - img.data[idx + 1]!;
    out[idx + 2] = 255 - img.data[idx + 2]!;
    out[idx + 3] = negAlpha ? 255 - img.data[idx + 3]! : img.data[idx + 3]!;
  }
  return { ...img, data: out };
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      case bn:
        h = (rn - gn) / d + 4;
        break;
    }
    h *= 60;
  }
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hn = (((h % 360) + 360) % 360) / 360;
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number): number => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const r = Math.max(0, Math.min(255, Math.round(hue2rgb(p, q, hn + 1 / 3) * 255)));
  const g = Math.max(0, Math.min(255, Math.round(hue2rgb(p, q, hn) * 255)));
  const b = Math.max(0, Math.min(255, Math.round(hue2rgb(p, q, hn - 1 / 3) * 255)));
  return [r, g, b];
}

export function *modulateImageSteps(
  img: RgbaImage,
  spec: {
    readonly brightness: number;
    readonly saturation: number;
    readonly hue: number;
    readonly lightness: number;
  }
): Generator<void, RgbaImage, void> {
  let work = 0;
  const out = new Uint8Array(img.data.length);
  const f32 = Math.fround;
  for (let i = 0; i < img.width * img.height; i++) {
    if (++work % 16384 === 0) yield;
    const idx = i * 4;
    const [L, a, bLab] = srgbToLab(img.data[idx]!, img.data[idx + 1]!, img.data[idx + 2]!);
    // libvips stores Lab, LCh and the linear modulation result as floats.
    const C = f32(f32(Math.sqrt(f32(f32(a * a) + f32(bLab * bLab)))) * spec.saturation);
    const angle = Math.atan2(bLab, a);
    const hue = f32((angle < 0 ? angle + 2 * Math.PI : angle) * (180 / Math.PI));
    const hRad = f32(f32(hue + spec.hue) * (Math.PI / 180));
    const nL = f32(L * spec.brightness + spec.lightness);
    const [r, g, b] = labToSrgb(nL, f32(C * f32(Math.cos(hRad))), f32(C * f32(Math.sin(hRad))));
    out[idx] = r;
    out[idx + 1] = g;
    out[idx + 2] = b;
    out[idx + 3] = img.data[idx + 3]!;
  }
  return {
    ...img,
    data: out,
    channels: img.hasAlpha ? 4 : 3,
    space: "srgb"
  };
}

export function *tintImageSteps(img: RgbaImage, color: RgbaColor): Generator<void, RgbaImage, void> {
  let work = 0;
  const [, ta, tb] = srgbToLab(color.r, color.g, color.b);
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    if (++work % 16384 === 0) yield;
    const [L] = srgbToLab(i, i, i);
    const d = L / 100.0 - 0.5;
    const weight = 1.0 - 4.0 * d * d;
    const [ro, go, bo] = labToSrgb(L, ta * weight, tb * weight);
    lut[i * 3] = ro;
    lut[i * 3 + 1] = go;
    lut[i * 3 + 2] = bo;
  }
  const out = new Uint8Array(img.data.length);
  for (let i = 0; i < img.width * img.height; i++) {
    if (++work % 16384 === 0) yield;
    const idx = i * 4;
    const bw = srgbToBwByte(img.data[idx]!, img.data[idx + 1]!, img.data[idx + 2]!);
    out[idx] = lut[bw * 3]!;
    out[idx + 1] = lut[bw * 3 + 1]!;
    out[idx + 2] = lut[bw * 3 + 2]!;
    out[idx + 3] = img.data[idx + 3]!;
  }
  return { ...img, data: out, space: "srgb", channels: img.hasAlpha ? 4 : 3 };
}

export function *gammaImageSteps(img: RgbaImage, gamma = 2.2, gammaOut = gamma): Generator<void, RgbaImage, void> {
  let work = 0;
  const out = new Uint8Array(img.data.length);
  const gIn = Math.max(0.1, gamma);
  const gOut = Math.max(0.1, gammaOut);
  const lut = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    if (++work % 16384 === 0) yield;
    const v1 = Math.min(255, Math.max(0, Math.floor(255 * Math.pow(i / 255, gIn))));
    lut[i] = Math.min(255, Math.max(0, Math.floor(255 * Math.pow(v1 / 255, 1 / gOut))));
  }
  for (let i = 0; i < img.width * img.height; i++) {
    if (++work % 16384 === 0) yield;
    const idx = i * 4;
    out[idx] = lut[img.data[idx]!]!;
    out[idx + 1] = lut[img.data[idx + 1]!]!;
    out[idx + 2] = lut[img.data[idx + 2]!]!;
    out[idx + 3] = img.data[idx + 3]!;
  }
  return { ...img, data: out };
}

export function *linearImageSteps(
  img: RgbaImage,
  a: readonly number[],
  b: readonly number[]
): Generator<void, RgbaImage, void> {
  let work = 0;
  const vecLen = Math.max(a.length, b.length);
  if (vecLen > img.channels) {
    throw new Error("Band expansion using linear is unsupported");
  }
  if (vecLen !== 1 && vecLen !== img.channels && !(img.channels === 4 && vecLen === 3)) {
    throw new Error(`linear: vector must have 1 or ${img.channels} elements`);
  }
  const out = new Uint8Array(img.data.length);
  if (img.channels === 2) {
    const mulG = a[0] ?? 1;
    const offG = b[0] ?? 0;
    const applyAlpha = vecLen >= 2;
    const mulA = a[1] ?? 1;
    const offA = b[1] ?? 0;
    for (let i = 0; i < img.width * img.height; i++) {
    if (++work % 16384 === 0) yield;
      const idx = i * 4;
      const vg = Math.floor(img.data[idx]! * mulG + offG + 1e-6);
      const cg = vg < 0 ? 0 : vg > 255 ? 255 : vg;
      out[idx] = cg;
      out[idx + 1] = cg;
      out[idx + 2] = cg;
      if (applyAlpha) {
        const va = Math.floor(img.data[idx + 3]! * mulA + offA + 1e-6);
        out[idx + 3] = va < 0 ? 0 : va > 255 ? 255 : va;
      } else {
        out[idx + 3] = img.data[idx + 3]!;
      }
    }
    return { ...img, data: out };
  }
  const applyAlpha = a.length >= 4 || b.length >= 4;
  for (let i = 0; i < img.width * img.height; i++) {
    if (++work % 16384 === 0) yield;
    const idx = i * 4;
    for (let c = 0; c < 3; c++) {
    if (++work % 16384 === 0) yield;
      const mul = a[c] ?? a[0] ?? 1;
      const off = b[c] ?? b[0] ?? 0;
      const v = Math.floor(img.data[idx + c]! * mul + off + 1e-6);
      out[idx + c] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
    if (applyAlpha) {
      const mulA = a[3] ?? 1;
      const offA = b[3] ?? 0;
      const va = Math.floor(img.data[idx + 3]! * mulA + offA + 1e-6);
      out[idx + 3] = va < 0 ? 0 : va > 255 ? 255 : va;
    } else {
      out[idx + 3] = img.data[idx + 3]!;
    }
  }
  return { ...img, data: out };
}

export function *normalizeImageSteps(
  img: RgbaImage,
  options?: { readonly lower?: number; readonly upper?: number }
): Generator<void, RgbaImage, void> {
  const numPixels=img.width*img.height;
  if (!(numPixels>0)) return img;
  const histogram=new NormalizationHistogram(numPixels);
  let work=0;
  for(let p=0;p<numPixels;p++) {
    if(++work%16384===0) yield;
    const offset=p*4;
    histogram.add(img.data[offset]!,img.data[offset+1]!,img.data[offset+2]!);
  }
  const scale=histogram.scale(options);
  if(!scale) return img;
  const out=new Uint8Array(img.data.length);
  for(let p=0;p<numPixels;p++) {
    if(++work%16384===0) yield;
    const offset=p*4;
    out.set(normalizeRgb(img.data[offset]!,img.data[offset+1]!,img.data[offset+2]!,scale),offset);
    out[offset+3]=img.data[offset+3]!;
  }
  return {...img,data:out};
}

export function *thresholdImageSteps(
  img: RgbaImage,
  value = 128,
  grayscale = true
): Generator<void, RgbaImage, void> {
  let work = 0;
  const out = new Uint8Array(img.data.length);
  for (let i = 0; i < img.width * img.height; i++) {
    if (++work % 16384 === 0) yield;
    const idx = i * 4;
    if (grayscale) {
      const luma = srgbToBwByte(img.data[idx]!, img.data[idx + 1]!, img.data[idx + 2]!);
      const bit = luma >= value ? 255 : 0;
      out[idx] = bit;
      out[idx + 1] = bit;
      out[idx + 2] = bit;
    } else {
      out[idx] = img.data[idx]! >= value ? 255 : 0;
      out[idx + 1] = img.data[idx + 1]! >= value ? 255 : 0;
      out[idx + 2] = img.data[idx + 2]! >= value ? 255 : 0;
    }
    out[idx + 3] = img.hasAlpha ? (img.data[idx + 3]! >= value ? 255 : 0) : 255;
  }
  return { ...img, data: out, ...(grayscale ? { space: "b-w" as const } : {}) };
}

export function *premultiplyRgbaImageSteps(img: RgbaImage): Generator<void, RgbaImage, void> {
  let work = 0;
  if (img.isPremultiplied) return img;
  const { width, height, data } = img;
  const out = new Uint8Array(data.length);
  for (let i = 0; i < width * height; i++) {
    if (++work % 16384 === 0) yield;
    const idx = i * 4;
    const a = data[idx + 3]!;
    const af = Math.fround(a / 255.0);
    out[idx] = Math.trunc(Math.fround(data[idx]! * af));
    out[idx + 1] = Math.trunc(Math.fround(data[idx + 1]! * af));
    out[idx + 2] = Math.trunc(Math.fround(data[idx + 2]! * af));
    out[idx + 3] = a;
  }
  return { ...img, data: out, isPremultiplied: true };
}

export function *unpremultiplyRgbaImageSteps(img: RgbaImage): Generator<void, RgbaImage, void> {
  let work = 0;
  if (!img.isPremultiplied) return { ...img, wasPremultiplied: true };
  const { width, height, data } = img;
  const out = new Uint8Array(data.length);
  for (let i = 0; i < width * height; i++) {
    if (++work % 16384 === 0) yield;
    const idx = i * 4;
    const a = data[idx + 3]!;
    if (a === 0) {
      out[idx] = 0;
      out[idx + 1] = 0;
      out[idx + 2] = 0;
      out[idx + 3] = 0;
    } else {
      const factor = Math.fround(255.0 / a);
      out[idx] = Math.min(255, Math.max(0, Math.trunc(Math.fround(factor * data[idx]!))));
      out[idx + 1] = Math.min(255, Math.max(0, Math.trunc(Math.fround(factor * data[idx + 1]!))));
      out[idx + 2] = Math.min(255, Math.max(0, Math.trunc(Math.fround(factor * data[idx + 2]!))));
      out[idx + 3] = a;
    }
  }
  return { ...img, data: out, isPremultiplied: false, wasPremultiplied: true };
}

export function *blurImageSteps(
  img: RgbaImage,
  sigma = 1.5,
  minAmplitude = 0.2,
  precision: "integer" | "float" | "approximate" = "integer"
): Generator<void, RgbaImage, void> {
  let work = 0;
  if (sigma < 0) {
    return (yield* convolveImageSteps(img, {
      width: 3,
      height: 3,
      kernel: [1, 1, 1, 1, 1, 1, 1, 1, 1],
      scale: 9,
      offset: 0
    }));
  }
  if (sigma < 0.2) return img;
  const {radius,weights:kernel,shift,half}=blurKernel(sigma,minAmplitude,precision);
  if(radius<=0) {
    if(img.isPremultiplied || !(img.hasAlpha || img.channels===4 || img.channels===2)) return img;
    // Identity kernels still cross libvips' premultiplied byte-cast interval.
    const converted=yield* unpremultiplyRgbaImageSteps(yield* premultiplyRgbaImageSteps(img));
    return {...img,data:converted.data};
  }

  const { width, height, data } = img;
  const out = new Uint8Array(data.length);
  const alreadyPremultiplied = Boolean(img.isPremultiplied);
  const usePremul = alreadyPremultiplied || img.hasAlpha || img.channels === 4 || img.channels === 2;
  const src = new Uint8Array(data.length);
  if (usePremul && !alreadyPremultiplied) {
    for (let i = 0; i < width * height; i++) {
    if (++work % 16384 === 0) yield;
      const idx = i * 4;
      const a = data[idx + 3]!;
      const af = Math.fround(a / 255.0);
      src[idx] = Math.trunc(Math.fround(data[idx]! * af));
      src[idx + 1] = Math.trunc(Math.fround(data[idx + 1]! * af));
      src[idx + 2] = Math.trunc(Math.fround(data[idx + 2]! * af));
      src[idx + 3] = a;
    }
  } else {
    {
 const copySource = data;
 const copyTargetOffset = 0;
 for (let copyOffset = 0; copyOffset < copySource.length; copyOffset += 65536) {
  const copyEnd = Math.min(copySource.length, copyOffset + 65536);
  src.set(copySource.subarray(copyOffset, copyEnd), copyTargetOffset + copyOffset);
  work += (copyEnd - copyOffset) / 4;
  if (work >= 16384) { work %= 16384; yield; }
 }
}
  }

  if (precision !== "float") {
    const mant=kernel;
    const temp = new Uint8Array(data.length);
    const blurred = new Uint8Array(data.length);
    for (let y = 0; y < height; y++) {
    if (++work % 16384 === 0) yield;
      for (let x = 0; x < width; x++) {
    if (++work % 16384 === 0) yield;
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        for (let k = -radius; k <= radius; k++) {
    if (++work % 16384 === 0) yield;
          const sx = Math.max(0, Math.min(width - 1, x + k));
          const sIdx = (y * width + sx) * 4;
          const m = mant[k + radius]!;
          r += src[sIdx]! * m;
          g += src[sIdx + 1]! * m;
          b += src[sIdx + 2]! * m;
          a += src[sIdx + 3]! * m;
        }
        const dIdx = (y * width + x) * 4;
        temp[dIdx] = Math.min(255, Math.max(0, (r + half) >> shift));
        temp[dIdx + 1] = Math.min(255, Math.max(0, (g + half) >> shift));
        temp[dIdx + 2] = Math.min(255, Math.max(0, (b + half) >> shift));
        temp[dIdx + 3] = usePremul ? Math.min(255, Math.max(0, (a + half) >> shift)) : 255;
      }
    }
    for (let y = 0; y < height; y++) {
    if (++work % 16384 === 0) yield;
      for (let x = 0; x < width; x++) {
    if (++work % 16384 === 0) yield;
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        for (let k = -radius; k <= radius; k++) {
    if (++work % 16384 === 0) yield;
          const sy = Math.max(0, Math.min(height - 1, y + k));
          const sIdx = (sy * width + x) * 4;
          const m = mant[k + radius]!;
          r += temp[sIdx]! * m;
          g += temp[sIdx + 1]! * m;
          b += temp[sIdx + 2]! * m;
          a += temp[sIdx + 3]! * m;
        }
        const dIdx = (y * width + x) * 4;
        blurred[dIdx] = Math.min(255, Math.max(0, (r + half) >> shift));
        blurred[dIdx + 1] = Math.min(255, Math.max(0, (g + half) >> shift));
        blurred[dIdx + 2] = Math.min(255, Math.max(0, (b + half) >> shift));
        blurred[dIdx + 3] = usePremul ? Math.min(255, Math.max(0, (a + half) >> shift)) : 255;
      }
    }
    if (alreadyPremultiplied) {
      return { ...img, data: blurred };
    }
    if (usePremul) {
      for (let i = 0; i < width * height; i++) {
    if (++work % 16384 === 0) yield;
        const idx = i * 4;
        const a = blurred[idx + 3]!;
        if (a === 0) {
          out[idx] = 0;
          out[idx + 1] = 0;
          out[idx + 2] = 0;
          out[idx + 3] = 0;
        } else {
          const factor = Math.fround(255.0 / a);
          out[idx] = Math.min(255, Math.max(0, Math.trunc(Math.fround(factor * blurred[idx]!))));
          out[idx + 1] = Math.min(255, Math.max(0, Math.trunc(Math.fround(factor * blurred[idx + 1]!))));
          out[idx + 2] = Math.min(255, Math.max(0, Math.trunc(Math.fround(factor * blurred[idx + 2]!))));
          out[idx + 3] = a;
        }
      }
    } else {
      {
 const copySource = blurred;
 const copyTargetOffset = 0;
 for (let copyOffset = 0; copyOffset < copySource.length; copyOffset += 65536) {
  const copyEnd = Math.min(copySource.length, copyOffset + 65536);
  out.set(copySource.subarray(copyOffset, copyEnd), copyTargetOffset + copyOffset);
  work += (copyEnd - copyOffset) / 4;
  if (work >= 16384) { work %= 16384; yield; }
 }
}
    }
    return { ...img, data: out };
  }

  const temp = new Float32Array(data.length);

  for (let y = 0; y < height; y++) {
    if (++work % 16384 === 0) yield;
    for (let x = 0; x < width; x++) {
    if (++work % 16384 === 0) yield;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = -radius; k <= radius; k++) {
    if (++work % 16384 === 0) yield;
        const sx = Math.max(0, Math.min(width - 1, x + k));
        const sIdx = (y * width + sx) * 4;
        const w = kernel[k + radius]!;
        r += src[sIdx]! * w;
        g += src[sIdx + 1]! * w;
        b += src[sIdx + 2]! * w;
        a += src[sIdx + 3]! * w;
      }
      const dIdx = (y * width + x) * 4;
      temp[dIdx] = Math.fround(r);
      temp[dIdx + 1] = Math.fround(g);
      temp[dIdx + 2] = Math.fround(b);
      temp[dIdx + 3] = Math.fround(a);
    }
  }

  for (let y = 0; y < height; y++) {
    if (++work % 16384 === 0) yield;
    for (let x = 0; x < width; x++) {
    if (++work % 16384 === 0) yield;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = -radius; k <= radius; k++) {
    if (++work % 16384 === 0) yield;
        const sy = Math.max(0, Math.min(height - 1, y + k));
        const sIdx = (sy * width + x) * 4;
        const w = kernel[k + radius]!;
        r += temp[sIdx]! * w;
        g += temp[sIdx + 1]! * w;
        b += temp[sIdx + 2]! * w;
        a += temp[sIdx + 3]! * w;
      }
      const dIdx = (y * width + x) * 4;
      const pixel=blurFloatPixel(r,g,b,a,alreadyPremultiplied,usePremul);
      out[dIdx]=pixel&255;out[dIdx+1]=pixel>>>8&255;out[dIdx+2]=pixel>>>16&255;out[dIdx+3]=pixel>>>24;
    }
  }
  return { ...img, data: out };
}

const SHARPEN_LAB_OUT = new Float64Array(3);
const SHARPEN_RGB_OUT = new Uint8Array(3);

export function *sharpenImageSteps(
  img: RgbaImage,
  sigma = 1.0,
  m1 = 1.0,
  m2 = 2.0,
  x1 = 2.0,
  y2 = 10.0,
  y3 = 20.0
): Generator<void, RgbaImage, void> {
  let work = 0;
  if (sigma < 0) {
    return (yield* convolveImageSteps(img, {
      width: 3,
      height: 3,
      kernel: [-1, -1, -1, -1, 32, -1, -1, -1, -1],
      scale: 24,
      offset: 0
    }));
  }
  const { width, height, data } = img;
  const alreadyPremultiplied = Boolean(img.isPremultiplied);
  let hasSemiTransparentAlpha = false;
  if (!alreadyPremultiplied && (img.hasAlpha || img.channels === 4 || img.channels === 2)) {
    for (let i = 3; i < data.length; i += 4) {
    if (++work % 16384 === 0) yield;
      if (data[i]! < 255) {
        hasSemiTransparentAlpha = true;
        break;
      }
    }
  }
  let cur = data;
  if (hasSemiTransparentAlpha) {
    const pre = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i += 4) {
    if (++work % 16384 === 0) yield;
      const a = data[i + 3]!;
      const af = Math.fround(a / 255.0);
      pre[i] = Math.max(0, Math.min(255, Math.trunc(Math.fround(data[i]! * af))));
      pre[i + 1] = Math.max(0, Math.min(255, Math.trunc(Math.fround(data[i + 1]! * af))));
      pre[i + 2] = Math.max(0, Math.min(255, Math.trunc(Math.fround(data[i + 2]! * af))));
      pre[i + 3] = a;
    }
    cur = pre;
  }

  const Ls = new Int16Array(width * height);
  const As = new Int16Array(width * height);
  const Bs = new Int16Array(width * height);
  for (let i = 0; i < width * height; i++) {
    if (++work % 16384 === 0) yield;
    const idx = i * 4;
    vipsSrgbToLabForSharpenInto(cur[idx]!, cur[idx + 1]!, cur[idx + 2]!, SHARPEN_LAB_OUT);
    Ls[i] = Math.trunc(SHARPEN_LAB_OUT[0]! * 327.67);
    As[i] = Math.trunc(SHARPEN_LAB_OUT[1]! * 256.0);
    Bs[i] = Math.trunc(SHARPEN_LAB_OUT[2]! * 256.0);
  }

  const { radius, weights, scale } = buildVipsGaussmat(sigma, 0.1);
  const roundAdd = Math.trunc(scale) >> 1;
  const tmpL = new Int16Array(width * height);
  const blurL = new Int16Array(width * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      if (++work % 16384 === 0) yield;
      let sum = 0;
      for (let k = -radius; k <= radius; k++) {
        sum += Ls[rowOff + Math.max(0, Math.min(width - 1, x + k))]! * weights[k + radius]!;
      }
      tmpL[rowOff + x] = Math.floor((sum + roundAdd) / scale);
    }
  }
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      if (++work % 16384 === 0) yield;
      let sum = 0;
      for (let k = -radius; k <= radius; k++) {
        sum += tmpL[Math.max(0, Math.min(height - 1, y + k)) * width + x]! * weights[k + radius]!;
      }
      blurL[rowOff + x] = Math.floor((sum + roundAdd) / scale);
    }
  }

  const out = new Uint8Array(img.data.length);
  for (let i = 0; i < width * height; i++) {
    if (++work % 16384 === 0) yield;
    const idx = i * 4;
    const newLS=sharpenLuminance(Ls[i]!,blurL[i]!,m1,m2,x1,y2,y3);
    vipsLabToSrgbForSharpenInto(newLS / 327.67, As[i]! / 256.0, Bs[i]! / 256.0, SHARPEN_RGB_OUT);
    const nr = SHARPEN_RGB_OUT[0]!;
    const ng = SHARPEN_RGB_OUT[1]!;
    const nb = SHARPEN_RGB_OUT[2]!;
    if (hasSemiTransparentAlpha && !alreadyPremultiplied) {
      const a = cur[idx + 3]!;
      const factor = a === 0 ? 0 : Math.fround(255.0 / a);
      out[idx] = Math.max(0, Math.min(255, Math.trunc(Math.fround(factor * nr))));
      out[idx + 1] = Math.max(0, Math.min(255, Math.trunc(Math.fround(factor * ng))));
      out[idx + 2] = Math.max(0, Math.min(255, Math.trunc(Math.fround(factor * nb))));
      out[idx + 3] = a;
    } else {
      out[idx] = nr;
      out[idx + 1] = ng;
      out[idx + 2] = nb;
      out[idx + 3] = cur[idx + 3]!;
    }
  }
  return { ...img, data: out };
}

export function *medianImageSteps(img: RgbaImage, size = 3): Generator<void, RgbaImage, void> {
  let work = 0;
  const radius = Math.max(1, Math.floor(size / 2));
  const { width, height, data } = img;
  const out = new Uint8Array(data.length);
  const histogram=new PixelMedian();

  for (let y = 0; y < height; y++) {
    if (++work % 16384 === 0) yield;
    for (let x = 0; x < width; x++) {
    if (++work % 16384 === 0) yield;
      histogram.clear();
      for (let ky = -radius; ky <= radius; ky++) {
    if (++work % 16384 === 0) yield;
        const sy = Math.max(0, Math.min(height - 1, y + ky));
        for (let kx = -radius; kx <= radius; kx++) {
    if (++work % 16384 === 0) yield;
          const sx = Math.max(0, Math.min(width - 1, x + kx));
          const sIdx = (sy * width + sx) * 4;
          histogram.add(data[sIdx]!,data[sIdx+1]!,data[sIdx+2]!,data[sIdx+3]!);
        }
      }
      const pixel=histogram.pixel(),dIdx=(y*width+x)*4;
      out[dIdx]=pixel&255;out[dIdx+1]=pixel>>>8&255;out[dIdx+2]=pixel>>>16&255;out[dIdx+3]=pixel>>>24;
    }
  }
  return { ...img, data: out };
}

export function *convolveImageSteps(
  img: RgbaImage,
  spec: {
    readonly width: number;
    readonly height: number;
    readonly kernel: readonly number[];
    readonly scale: number;
    readonly offset: number;
  }
): Generator<void, RgbaImage, void> {
  let work = 0;
  const { width, height, data } = img;
  const kw = spec.width;
  const kh = spec.height;
  const rx = Math.floor(kw / 2);
  const ry = Math.floor(kh / 2);
  const out=new Uint8Array(data.length),accumulator=new ConvolutionPixel(img,spec.scale,spec.offset);

  for (let y = 0; y < height; y++) {
    if (++work % 16384 === 0) yield;
    for (let x = 0; x < width; x++) {
    if (++work % 16384 === 0) yield;
      accumulator.clear();
      for (let ky = 0; ky < kh; ky++) {
    if (++work % 16384 === 0) yield;
        const sy = Math.max(0, Math.min(height - 1, y + ky - ry));
        for (let kx = 0; kx < kw; kx++) {
    if (++work % 16384 === 0) yield;
          const sx = Math.max(0, Math.min(width - 1, x + kx - rx));
          const w = spec.kernel[ky * kw + kx] ?? 0;
          const sIdx = (sy * width + sx) * 4;
          accumulator.add(data[sIdx]!,data[sIdx+1]!,data[sIdx+2]!,data[sIdx+3]!,w);
        }
      }
      const dIdx = (y * width + x) * 4;
      const pixel=accumulator.pixel(data[dIdx+3]!);
      out[dIdx]=pixel&255;out[dIdx+1]=pixel>>>8&255;out[dIdx+2]=pixel>>>16&255;out[dIdx+3]=pixel>>>24;
    }
  }
  return { ...img, data: out };
}

export function *ensureAlphaImageSteps(img: RgbaImage, alpha = 1): Generator<void, RgbaImage, void> {
  let work = 0;
  if (img.hasAlpha) return img;
  const aByte = alpha <= 1 ? Math.floor(alpha * 255) : Math.floor(alpha);
  const out = new Uint8Array(img.data);
  for (let i = 3; i < out.length; i += 4) {
    if (++work % 16384 === 0) yield;
    out[i] = aByte;
  }
  return { ...img, data: out, hasAlpha: true, channels: 4 };
}

export function *removeAlphaImageSteps(img: RgbaImage): Generator<void, RgbaImage, void> {
  let work = 0;
  const out = new Uint8Array(img.data);
  for (let i = 3; i < out.length; i += 4) {
    if (++work % 16384 === 0) yield;
    out[i] = 255;
  }
  return {
    ...img,
    data: out,
    hasAlpha: false,
    channels: img.channels === 4 ? 3 : img.channels === 2 ? 1 : img.channels
  };
}

export function *extractChannelImageSteps(img: RgbaImage, channel: 0 | 1 | 2 | 3): Generator<void, RgbaImage, void> {
  let work = 0;
  const maxChannel = img.hasAlpha ? 3 : 2;
  if (channel > maxChannel) {
    throw new Error(`Cannot extract channel ${channel} from image with channels 0-${maxChannel}`);
  }
  const out = new Uint8Array(img.data.length);
  const data16 = img.data16 ? new Uint16Array(img.data16.length) : undefined;
  for (let i = 0; i < img.width * img.height; i++) {
    if (++work % 16384 === 0) yield;
    const idx = i * 4;
    const v = img.data[idx + channel]!;
    out[idx] = v;
    out[idx + 1] = v;
    out[idx + 2] = v;
    out[idx + 3] = 255;
    if (data16) {
      const value = img.data16![idx + channel]!;
      data16[idx] = data16[idx + 1] = data16[idx + 2] = value;
      data16[idx + 3] = 65535;
    }
  }
  return { ...img, data: out, ...(data16 ? { data16 } : {}), space: "b-w", channels: 1, hasAlpha: false };
}

function clamp(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function clampFloor(n: number): number {
  return Math.max(0, Math.min(255, Math.floor(n)));
}

export function *recombImageSteps(
  img: RgbaImage,
  matrix: readonly (readonly number[])[]
): Generator<void, RgbaImage, void> {
  let work = 0;
  const is4x4 = matrix.length >= 4 && (matrix[0]?.length ?? 0) >= 4;
  if (is4x4 && !img.hasAlpha) {
    throw new Error("recomb: bands in must equal matrix width");
  }
  const out = new Uint8Array(img.data.length);
  for (let i = 0; i < img.width * img.height; i++) {
    if (++work % 16384 === 0) yield;
    const idx = i * 4;
    const r = img.data[idx]!;
    const g = img.data[idx + 1]!;
    const b = img.data[idx + 2]!;
    const a = img.data[idx + 3]!;
    const rRow = matrix[0] ?? [1, 0, 0, 0];
    const gRow = matrix[1] ?? [0, 1, 0, 0];
    const bRow = matrix[2] ?? [0, 0, 1, 0];
    out[idx] = clampFloor(
      r * (rRow[0] ?? 0) + g * (rRow[1] ?? 0) + b * (rRow[2] ?? 0) + (is4x4 ? a * (rRow[3] ?? 0) : 0)
    );
    out[idx + 1] = clampFloor(
      r * (gRow[0] ?? 0) + g * (gRow[1] ?? 0) + b * (gRow[2] ?? 0) + (is4x4 ? a * (gRow[3] ?? 0) : 0)
    );
    out[idx + 2] = clampFloor(
      r * (bRow[0] ?? 0) + g * (bRow[1] ?? 0) + b * (bRow[2] ?? 0) + (is4x4 ? a * (bRow[3] ?? 0) : 0)
    );
    if (is4x4 && matrix[3]) {
      const aRow = matrix[3]!;
      out[idx + 3] = clampFloor(
        r * (aRow[0] ?? 0) + g * (aRow[1] ?? 0) + b * (aRow[2] ?? 0) + a * (aRow[3] ?? 1)
      );
    } else {
      out[idx + 3] = a;
    }
  }
  return {
    ...img,
    data: out,
    channels: img.hasAlpha ? 4 : 3,
    space: "srgb"
  };
}

export function *toColorspaceImageSteps(img: RgbaImage, space: ColorSpace): Generator<void, RgbaImage, void> {
  if (space === "b-w") {
    return (yield* grayscaleImageSteps(img));
  }
  if (space === "grey16") {
    const g = (yield* grayscaleImageSteps(img));
    return {
      ...g,
      space: "grey16",
      depth: "ushort",
      channels: img.hasAlpha ? 2 : 1
    };
  }
  if (space === "rgb16") {
    return {
      ...img,
      space: "rgb16",
      depth: "ushort",
      channels: img.hasAlpha ? 4 : 3
    };
  }
  return {
    ...img,
    space,
    channels: img.hasAlpha ? 4 : 3
  };
}

export function *bandboolImageSteps(img: RgbaImage, op: "and" | "or" | "eor"): Generator<void, RgbaImage, void> {
  let work = 0;
  const out = new Uint8Array(img.data.length);
  const chCount = img.channels;
  for (let i = 0; i < img.width * img.height; i++) {
    if (++work % 16384 === 0) yield;
    const idx = i * 4;
    let acc = img.data[idx]!;
    for (let c = 1; c < chCount; c++) {
    if (++work % 16384 === 0) yield;
      const v = img.data[idx + c]!;
      if (op === "and") acc &= v;
      else if (op === "or") acc |= v;
      else acc ^= v;
    }
    out[idx] = acc;
    out[idx + 1] = acc;
    out[idx + 2] = acc;
    out[idx + 3] = 255;
  }
  const outChannels = img.channels === 1 ? 1 : 3;
  return {
    ...img,
    data: out,
    space: outChannels === 1 ? "b-w" : "srgb",
    channels: outChannels,
    hasAlpha: false
  };
}

export function *joinChannelImageSteps(img: RgbaImage, extraImages: readonly RgbaImage[]): Generator<void, RgbaImage, void> {
  let work = 0;
  const out = new Uint8Array(img.data);
  const firstExtra = extraImages[0];
  if (!firstExtra) return img;
  if (img.channels === 1 && extraImages.length >= 2) {
    const gImg = extraImages[0]!;
    const bImg = extraImages[1]!;
    const aImg = extraImages[2];
    for (let i = 0; i < img.width * img.height; i++) {
    if (++work % 16384 === 0) yield;
      out[i * 4 + 1] = gImg.data[i * 4] ?? 0;
      out[i * 4 + 2] = bImg.data[i * 4] ?? 0;
      out[i * 4 + 3] = aImg ? (aImg.data[i * 4] ?? 255) : 255;
    }
    return {
      ...img,
      data: out,
      space: "srgb",
      channels: aImg ? 4 : 3,
      hasAlpha: Boolean(aImg)
    };
  }
  if (img.channels === 2) {
    const bImg = extraImages[0]!;
    const aImg = extraImages[1];
    for (let i = 0; i < img.width * img.height; i++) {
    if (++work % 16384 === 0) yield;
      out[i * 4 + 1] = img.data[i * 4 + 3] ?? 0;
      out[i * 4 + 2] = bImg.data[i * 4] ?? 0;
      out[i * 4 + 3] = aImg ? (aImg.data[i * 4] ?? 255) : 255;
    }
    return {
      ...img,
      data: out,
      space: "srgb",
      channels: aImg ? 4 : 3,
      hasAlpha: Boolean(aImg)
    };
  }
  for (let i = 0; i < img.width * img.height; i++) {
    if (++work % 16384 === 0) yield;
    out[i * 4 + 3] = firstExtra.data[i * 4] ?? 255;
  }
  return {
    ...img,
    data: out,
    channels: img.channels === 1 ? 2 : 4,
    hasAlpha: true
  };
}

export function *claheImageSteps(img:RgbaImage,options:ClaheOptions):Generator<void,RgbaImage,void> {
 const window=new ClaheWindow(img,options),out=new Uint8Array(img.data.length);let work=0;
 const pixel=(index:number):number=>{const offset=index*4;return img.data[offset]!|img.data[offset+1]!<<8|img.data[offset+2]!<<16|img.data[offset+3]!<<24;};
 for(let y=0;y<img.height;y++) {
  window.clear();
  for(let dy=0;dy<window.height;dy++) for(let dx=0;dx<window.width;dx++) {
   work+=window.channels.length;if(work>=16384) {work%=16384;yield;}
   window.add(pixel(window.position(dx-window.halfWidth,y+dy-window.halfHeight)),1);
  }
  for(let x=0;x<img.width;x++) {
   work+=window.channels.length*256;if(work>=16384) {work%=16384;yield;}
   const value=window.pixel(pixel(y*img.width+x)),offset=(y*img.width+x)*4;
   out[offset]=value&255;out[offset+1]=value>>>8&255;out[offset+2]=value>>>16&255;out[offset+3]=value>>>24;
   if(x+1<img.width) for(let dy=0;dy<window.height;dy++) {
    work+=window.channels.length*2;if(work>=16384) {work%=16384;yield;}
    const sy=y+dy-window.halfHeight;
    window.add(pixel(window.position(x-window.halfWidth,sy)),-1);
    window.add(pixel(window.position(x+window.width-window.halfWidth,sy)),1);
   }
  }
 }
 return {...img,data:out};
}

export function *affineImageSteps(img:RgbaImage,spec:AffineSpec):Generator<void,RgbaImage,void> {
 const sampler=new AffineSampler(img.width,img.height,spec,img.data16?65535:255);if(sampler.identity) return img;
 const out=new Uint8Array(sampler.width*sampler.height*4),data16=img.data16?new Uint16Array(out.length):undefined;
 const source=img.data16??img.data;let work=0;
 for(let y=0;y<sampler.height;y++) for(let x=0;x<sampler.width;x++) {
  if(++work%16384===0) yield;
  const count=sampler.prepare(x,y);
  for(let i=0;i<count;i++) {
   if(++work%16384===0) yield;
   const position=sampler.positions[i]!*4;
   sampler.add(source[position]??0,source[position+1]??0,source[position+2]??0,source[position+3]??0,i);
  }
  const pixel=sampler.pixel(),offset=(y*sampler.width+x)*4;
  for(let channel=0;channel<4;channel++) {
   if(data16)data16[offset+channel]=pixel[channel]!;
   out[offset+channel]=data16?Math.round(pixel[channel]!/257):pixel[channel]!;
  }
 }
 const hasAlpha=img.hasAlpha || spec.background.a<255;
 return {...img,width:sampler.width,height:sampler.height,data:out,...(data16?{data16}:{}),hasAlpha,channels:hasAlpha?(img.channels<3?2:4):img.channels};
}

export function *computeImageStatsSteps(img: RgbaImage): Generator<void, ImageStats, void> {
  const steps=imageStatsSteps(img);
  let next=steps.next();
  while(!next.done) {
    if(next.value===undefined) {yield;next=steps.next(0);}
    else {
      const offset=next.value*4,data=img.data;
      next=steps.next(data[offset]! | data[offset+1]!<<8 | data[offset+2]!<<16 | data[offset+3]!<<24);
    }
  }
  return next.value;
}

export function *dilateImageSteps(img: RgbaImage, width = 1): Generator<void, RgbaImage, void> {
  let work = 0;
  const w = img.width;
  const h = img.height;
  const radius = Math.max(1, Math.round(width));
  const out = new Uint8Array(img.data.length);
  for (let y = 0; y < h; y++) {
    if (++work % 16384 === 0) yield;
    for (let x = 0; x < w; x++) {
    if (++work % 16384 === 0) yield;
      let r = 255, g = 255, b = 255, a = 255;
      for (let dy = -radius; dy <= radius; dy++) {
    if (++work % 16384 === 0) yield;
        const sy = Math.max(0, Math.min(h - 1, y + dy));
        for (let dx = -radius; dx <= radius; dx++) {
    if (++work % 16384 === 0) yield;
          const sx = Math.max(0, Math.min(w - 1, x + dx));
          const sIdx = (sy * w + sx) * 4;
          r &= img.data[sIdx]!;
          g &= img.data[sIdx + 1]!;
          b &= img.data[sIdx + 2]!;
          a &= img.data[sIdx + 3]!;
        }
      }
      const dIdx = (y * w + x) * 4;
      out[dIdx] = r;
      out[dIdx + 1] = g;
      out[dIdx + 2] = b;
      out[dIdx + 3] = img.hasAlpha ? a : 255;
    }
  }
  return {
    ...img,
    data: out,
    space: "srgb",
    channels: img.hasAlpha ? 4 : 3
  };
}

export function *erodeImageSteps(img: RgbaImage, width = 1): Generator<void, RgbaImage, void> {
  let work = 0;
  const w = img.width;
  const h = img.height;
  const radius = Math.max(1, Math.round(width));
  const out = new Uint8Array(img.data.length);
  for (let y = 0; y < h; y++) {
    if (++work % 16384 === 0) yield;
    for (let x = 0; x < w; x++) {
    if (++work % 16384 === 0) yield;
      let r = 0, g = 0, b = 0, a = 0;
      for (let dy = -radius; dy <= radius; dy++) {
    if (++work % 16384 === 0) yield;
        const sy = Math.max(0, Math.min(h - 1, y + dy));
        for (let dx = -radius; dx <= radius; dx++) {
    if (++work % 16384 === 0) yield;
          const sx = Math.max(0, Math.min(w - 1, x + dx));
          const sIdx = (sy * w + sx) * 4;
          r |= img.data[sIdx]!;
          g |= img.data[sIdx + 1]!;
          b |= img.data[sIdx + 2]!;
          a |= img.data[sIdx + 3]!;
        }
      }
      const dIdx = (y * w + x) * 4;
      out[dIdx] = r;
      out[dIdx + 1] = g;
      out[dIdx + 2] = b;
      out[dIdx + 3] = img.hasAlpha ? a : 255;
    }
  }
  return {
    ...img,
    data: out,
    space: "srgb",
    channels: img.hasAlpha ? 4 : 3
  };
}

export function flipImage(
  img: RgbaImage
): RgbaImage {
  const steps = flipImageSteps(img);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function flopImage(
  img: RgbaImage
): RgbaImage {
  const steps = flopImageSteps(img);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function applyExifOrientation(
  img: RgbaImage
): RgbaImage {
  const steps = applyExifOrientationSteps(img);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function rotateImage(
  img: RgbaImage,
  angle: number,
  background: RgbaColor = { r: 0, g: 0, b: 0, a: 255 }
): RgbaImage {
  const steps = rotateImageSteps(img, angle, background);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function extractImage(
  img: RgbaImage,
  region: { readonly left: number; readonly top: number; readonly width: number; readonly height: number }
): RgbaImage {
  const steps = extractImageSteps(img, region);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function trimImage(
  img: RgbaImage,
  options?: { readonly threshold?: number; readonly background?: RgbaColor; readonly lineArt?: boolean }
): RgbaImage {
  const steps = trimImageSteps(img, options);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function extendImage(
  img: RgbaImage,
  spec: {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
    readonly background: RgbaColor;
    readonly extendWith: "background" | "copy" | "repeat" | "mirror";
  }
): RgbaImage {
  const steps = extendImageSteps(img, spec);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function compositeImage(
  base: RgbaImage,
  layers: readonly CompositeLayer[],
  readFile?: (path: string) => Uint8Array
): RgbaImage {
  const steps = compositeImageSteps(base, layers, readFile);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function booleanImage(
  img: RgbaImage,
  operand: RgbaImage,
  op: "and" | "or" | "eor"
): RgbaImage {
  const steps = booleanImageSteps(img, operand, op);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function grayscaleImage(
  img: RgbaImage
): RgbaImage {
  const steps = grayscaleImageSteps(img);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function flattenImage(
  img: RgbaImage,
  background: RgbaColor
): RgbaImage {
  const steps = flattenImageSteps(img, background);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function unflattenImage(
  img: RgbaImage
): RgbaImage {
  const steps = unflattenImageSteps(img);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function negateImage(
  img: RgbaImage,
  options?: { readonly alpha?: boolean }
): RgbaImage {
  const steps = negateImageSteps(img, options);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function modulateImage(
  img: RgbaImage,
  spec: {
    readonly brightness: number;
    readonly saturation: number;
    readonly hue: number;
    readonly lightness: number;
  }
): RgbaImage {
  const steps = modulateImageSteps(img, spec);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function tintImage(
  img: RgbaImage,
  color: RgbaColor
): RgbaImage {
  const steps = tintImageSteps(img, color);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function gammaImage(
  img: RgbaImage,
  gamma = 2.2,
  gammaOut = gamma
): RgbaImage {
  const steps = gammaImageSteps(img, gamma, gammaOut);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function linearImage(
  img: RgbaImage,
  a: readonly number[],
  b: readonly number[]
): RgbaImage {
  const steps = linearImageSteps(img, a, b);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function normalizeImage(
  img: RgbaImage,
  options?: { readonly lower?: number; readonly upper?: number }
): RgbaImage {
  const steps = normalizeImageSteps(img, options);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function thresholdImage(
  img: RgbaImage,
  value = 128,
  grayscale = true
): RgbaImage {
  const steps = thresholdImageSteps(img, value, grayscale);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function premultiplyRgbaImage(
  img: RgbaImage
): RgbaImage {
  const steps = premultiplyRgbaImageSteps(img);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function unpremultiplyRgbaImage(
  img: RgbaImage
): RgbaImage {
  const steps = unpremultiplyRgbaImageSteps(img);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function blurImage(
  img: RgbaImage,
  sigma = 1.5,
  minAmplitude = 0.2,
  precision: "integer" | "float" | "approximate" = "integer"
): RgbaImage {
  const steps = blurImageSteps(img, sigma, minAmplitude, precision);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function sharpenImage(
  img: RgbaImage,
  sigma = 1.0,
  m1 = 1.0,
  m2 = 2.0,
  x1 = 2.0,
  y2 = 10.0,
  y3 = 20.0
): RgbaImage {
  const steps = sharpenImageSteps(img, sigma, m1, m2, x1, y2, y3);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function medianImage(
  img: RgbaImage,
  size = 3
): RgbaImage {
  const steps = medianImageSteps(img, size);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function convolveImage(
  img: RgbaImage,
  spec: {
    readonly width: number;
    readonly height: number;
    readonly kernel: readonly number[];
    readonly scale: number;
    readonly offset: number;
  }
): RgbaImage {
  const steps = convolveImageSteps(img, spec);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function ensureAlphaImage(
  img: RgbaImage,
  alpha = 1
): RgbaImage {
  const steps = ensureAlphaImageSteps(img, alpha);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function removeAlphaImage(
  img: RgbaImage
): RgbaImage {
  const steps = removeAlphaImageSteps(img);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function extractChannelImage(
  img: RgbaImage,
  channel: 0 | 1 | 2 | 3
): RgbaImage {
  const steps = extractChannelImageSteps(img, channel);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function recombImage(
  img: RgbaImage,
  matrix: readonly (readonly number[])[]
): RgbaImage {
  const steps = recombImageSteps(img, matrix);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function toColorspaceImage(
  img: RgbaImage,
  space: ColorSpace
): RgbaImage {
  const steps = toColorspaceImageSteps(img, space);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function bandboolImage(
  img: RgbaImage,
  op: "and" | "or" | "eor"
): RgbaImage {
  const steps = bandboolImageSteps(img, op);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function joinChannelImage(
  img: RgbaImage,
  extraImages: readonly RgbaImage[]
): RgbaImage {
  const steps = joinChannelImageSteps(img, extraImages);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function claheImage(
  img: RgbaImage,
  options: { readonly width: number; readonly height: number; readonly maxSlope: number }
): RgbaImage {
  const steps = claheImageSteps(img, options);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function affineImage(
  img: RgbaImage,
  spec: {
    readonly matrix: readonly [number, number, number, number];
    readonly background: RgbaColor;
    readonly idx?: number;
    readonly idy?: number;
    readonly odx?: number;
    readonly ody?: number;
    readonly interpolator?: string;
  }
): RgbaImage {
  const steps = affineImageSteps(img, spec);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function computeImageStats(
  img: RgbaImage
): ImageStats {
  const steps = computeImageStatsSteps(img);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function dilateImage(
  img: RgbaImage,
  width = 1
): RgbaImage {
  const steps = dilateImageSteps(img, width);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function erodeImage(
  img: RgbaImage,
  width = 1
): RgbaImage {
  const steps = erodeImageSteps(img, width);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}
