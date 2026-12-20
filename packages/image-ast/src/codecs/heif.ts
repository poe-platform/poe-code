import { createHeifCodec, checkHeifResult, allocateHeifInput, finishHeifEncoding } from "./heif-codec.js";
import { readHeifCleanAperture } from "./heif-aperture.js";
import { transformBytes } from "@poe-code/compression";
import type { ColorSpace, ImageMetadata, RgbaImage } from "../ast.js";
import { heifMiniMetadataSteps } from "./heif-mini.js";
import { heifMetadataItemSteps } from "./heif-metadata-items.js";
import { composeHeifOrientation } from "./heif-orientation.js";

import {detectHeifFormat} from "./heif-format.js";
export {detectHeifFormat} from "./heif-format.js";

const POE_PIXEL_MAGIC = new Uint8Array([
  0x50, 0x4f, 0x45, 0x48, 0x45, 0x49, 0x46, 0x31 // "POEHEIF1"
]);

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  let out = "";
  const end = Math.min(bytes.length, start + len);
  for (let i = start; i < end; i++) {
    out += String.fromCharCode(bytes[i]!);
  }
  return out;
}

export function isHeifBytes(bytes: Uint8Array): boolean {
  return detectHeifFormat(bytes) !== undefined;
}

interface IsoProp {
  readonly type: string;
  readonly width?: number;
  readonly height?: number;
  readonly channels?: 1 | 2 | 3 | 4;
  readonly depth?: "uchar" | "ushort";
  readonly bitsPerSample?: number;
  readonly transformValue?: number;
  readonly isAlphaAux?: boolean;
  readonly icc?: Uint8Array;
  readonly aperture?: Uint8Array;
  readonly properties?: Record<string, string>;
}

/** Dimensions describe stored pixels; orientation composes the primary item's irot/imir properties. */
export function readHeifMetadata(bytes: Uint8Array): ImageMetadata {
  const fmt = detectHeifFormat(bytes);
  if (!fmt) {
    throw new Error("Invalid HEIF/HEIC/AVIF header");
  }
  const miniSteps = heifMiniMetadataSteps(bytes.length, fmt);
  let mini = miniSteps.next();
  while (!mini.done) mini = miniSteps.next(bytes.subarray(mini.value.position, mini.value.position + mini.value.length));
  if (mini.value) return mini.value;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  let pitmId: number | undefined;
  const props: IsoProp[] = []; // 0-indexed array corresponding to 1-based ipco indices
  const itemProps = new Map<number, number[]>(); // item_ID -> 1-based property indices
  let compression: "hevc" | "av1" = fmt === "avif" ? "av1" : "hevc";

  let off = 0;
  while (off + 8 <= bytes.length) {
    let boxSize = view.getUint32(off, false);
    const boxType = readAscii(bytes, off + 4, 4);
    let headerSize = 8;
    if (boxSize === 1) {
      if (off + 16 > bytes.length) break;
      boxSize = Number(view.getBigUint64(off + 8, false));
      headerSize = 16;
    } else if (boxSize === 0) {
      boxSize = bytes.length - off;
    }
    if (boxSize < headerSize || off + boxSize > bytes.length) break;

    if (boxType === "meta" && boxSize >= headerSize + 4) {
      let moff = off + headerSize + 4; // skip FullBox version + flags
      const mend = off + boxSize;
      while (moff + 8 <= mend) {
        let msize = view.getUint32(moff, false);
        const mtype = readAscii(bytes, moff + 4, 4);
        if (msize === 0) msize = mend - moff;
        if (msize < 8 || moff + msize > mend) break;

        if (mtype === "pitm" && msize >= 14) {
          const ver = bytes[moff + 8]!;
          pitmId = ver === 0 ? view.getUint16(moff + 12, false) : view.getUint32(moff + 12, false);
        } else if (mtype === "iprp") {
          let poff = moff + 8;
          const pend = moff + msize;
          while (poff + 8 <= pend) {
            const psize = view.getUint32(poff, false);
            const ptype = readAscii(bytes, poff + 4, 4);
            if (psize < 8 || poff + psize > pend) break;
            if (ptype === "ipco") {
              let coff = poff + 8;
              const cend = poff + psize;
              while (coff + 8 <= cend) {
                const csize = view.getUint32(coff, false);
                const ctype = readAscii(bytes, coff + 4, 4);
                if (csize < 8 || coff + csize > cend) break;
                if (ctype === "ispe" && csize >= 20) {
                  const w = view.getUint32(coff + 12, false);
                  const h = view.getUint32(coff + 16, false);
                  props.push({ type: "ispe", width: w, height: h });
                } else if (ctype === "clap") {
                  props.push({ type: ctype, aperture: bytes.subarray(coff + 8, coff + csize) });
                } else if (ctype === "colr" && csize > 12 &&
                  ["prof", "rICC"].includes(readAscii(bytes, coff + 8, 4))) {
                  props.push({ type: ctype, icc: bytes.subarray(coff + 12, coff + csize) });
                } else if (ctype === "colr" && csize >= 19 && readAscii(bytes, coff + 8, 4) === "nclx") {
                  props.push({ type: ctype, properties: {
                    "heic:cicp": `${view.getUint16(coff + 12)}/${view.getUint16(coff + 14)}/${view.getUint16(coff + 16)}/${bytes[coff + 18]! >>> 7}`
                  } });
                } else if (ctype === "clli" && csize >= 12) {
                  props.push({ type: ctype, properties: {
                    "heic:clli": `${view.getUint16(coff + 8)},${view.getUint16(coff + 10)}`
                  } });
                } else if (ctype === "pixi" && csize >= 14) {
                  const numCh = bytes[coff + 12]!;
                  const bpc = bytes[coff + 13]!;
                  const ch: 1 | 2 | 3 | 4 =
                    numCh >= 4 ? 4 : numCh === 3 ? 3 : numCh === 2 ? 2 : 1;
                  props.push({
                    type: "pixi",
                    channels: ch,
                    bitsPerSample: bpc,
                    depth: bpc > 8 ? "ushort" : "uchar"
                  });
                } else if ((ctype === "irot" || ctype === "imir") && csize >= 9) {
                  props.push({ type: ctype, transformValue: bytes[coff + 8]! });
                } else if (ctype === "auxC" && csize > 12) {
                  const auxUrn = readAscii(bytes, coff + 12, csize - 12);
                  const isAlpha = auxUrn.includes("alpha") || auxUrn.includes("auxid:1");
                  props.push({ type: "auxC", isAlphaAux: isAlpha });
                } else {
                  if (ctype === "av1C") compression = "av1";
                  else if (ctype === "hvcC") compression = "hevc";
                  props.push({ type: ctype });
                }
                coff += csize;
              }
            } else if (ptype === "ipma" && psize >= 16) {
              const ver = bytes[poff + 8]!;
              const flags =
                (bytes[poff + 9]! << 16) | (bytes[poff + 10]! << 8) | bytes[poff + 11]!;
              const entryCount = view.getUint32(poff + 12, false);
              let q = poff + 16;
              const qend = poff + psize;
              for (let i = 0; i < entryCount && q < qend; i++) {
                const itemId = ver < 1 ? view.getUint16(q, false) : view.getUint32(q, false);
                q += ver < 1 ? 2 : 4;
                if (q >= qend) break;
                const assocCount = bytes[q++]!;
                const indices: number[] = [];
                for (let j = 0; j < assocCount && q < qend; j++) {
                  let idx: number;
                  if (flags & 1) {
                    idx = view.getUint16(q, false) & 0x7fff;
                    q += 2;
                  } else {
                    idx = bytes[q++]! & 0x7f;
                  }
                  indices.push(idx);
                }
                itemProps.set(itemId, indices);
              }
            }
            poff += psize;
          }
        }
        moff += msize;
      }
    }
    off += boxSize;
  }

  // Resolve properties for primary item (pitm), falling back to all ipco properties
  const primaryAssociations = pitmId === undefined ? undefined : itemProps.get(pitmId);
  const candidateIndices = primaryAssociations ?? props.map((_, i) => i + 1);

  let width = 0;
  let height = 0;
  let channels: 1 | 2 | 3 | 4 = 3;
  let depth: "uchar" | "ushort" = "uchar";
  let bitsPerSample: number | undefined;
  let hasAlpha = false;
  let orientation: number | undefined;
  let icc: Uint8Array | undefined;
  let aperture: Uint8Array | undefined;
  let properties: Record<string, string> | undefined;

  for (const idx of candidateIndices) {
    const p = props[idx - 1];
    if (!p) continue;
    if (p.type === "ispe" && p.width && p.height) {
      if (p.width * p.height >= width * height) {
        width = p.width;
        height = p.height;
      }
    } else if (p.aperture && primaryAssociations !== undefined) {
      aperture = p.aperture;
    } else if (p.icc && primaryAssociations !== undefined) {
      icc = p.icc;
    } else if (p.properties && primaryAssociations !== undefined) {
      properties = { ...properties, ...p.properties };
    } else if (p.type === "pixi") {
      if (p.channels) channels = p.channels;
      if (p.depth) depth = p.depth;
      bitsPerSample = p.bitsPerSample;
      if (p.channels === 4 || p.channels === 2) hasAlpha = true;
    } else if ((p.type === "irot" || p.type === "imir") && p.transformValue !== undefined) {
      orientation = composeHeifOrientation(orientation, p.type, p.transformValue);
    } else if (p.type === "auxC" && p.isAlphaAux) {
      hasAlpha = true;
      if (channels === 3) channels = 4;
    }
  }

  // Also check if any item in ipco has an alpha auxiliary property
  if (!hasAlpha && props.some(p => p.type === "auxC" && p.isAlphaAux)) {
    hasAlpha = true;
    if (channels === 3) channels = 4;
  }

  // Fallback if pitm had no ispe in ipma
  if (width === 0 || height === 0) {
    for (const p of props) {
      if (p.type === "ispe" && p.width && p.height && p.width * p.height > width * height) {
        width = p.width;
        height = p.height;
      }
    }
  }

  const steps = heifMetadataItemSteps(bytes.length);
  let next = steps.next();
  while (!next.done)
    next = steps.next(bytes.subarray(next.value.position, next.value.position + next.value.length));
  const { exif, xmp, density = 72 } = next.value;
  orientation ??= next.value.orientation;
  compression = next.value.compression ?? compression;

  if (width <= 0 || height <= 0) {
    width = 1;
    height = 1;
  }

  const heifCleanAperture = aperture && readHeifCleanAperture(aperture, width, height);
  const space: ColorSpace = channels < 3 ? "b-w" : "srgb";
  return {
    format: fmt,
    width,
    height,
    space,
    channels,
    depth,
    ...(bitsPerSample === undefined ? {} : { bitsPerSample }),
    density,
    hasAlpha,
    compression,
    pages: 1,
    pagePrimary: 0,
    ...(orientation !== undefined ? { orientation } : {}),
    ...(heifCleanAperture === undefined ? {} : { heifCleanAperture }),
    ...(icc === undefined ? {} : { icc }),
    ...(properties === undefined ? {} : { properties }),
    ...(exif === undefined ? {} : { exif }),
    ...(xmp === undefined ? {} : { xmp }),
    size: bytes.byteLength
  };
}

export function encodeHeifImage(img: RgbaImage, options?: {
  readonly format?: "heic" | "heif" | "avif";
  readonly quality?: number;
  readonly compression?: "hevc" | "av1";
  readonly heifSpeed?: number;
  readonly chromaSubsampling?: "4:2:0" | "4:4:4";
  readonly chromaDownsampling?: "nearest-neighbor" | "average";
  readonly lossless?: boolean;
  readonly density?: number;
  readonly orientation?: number;
}): Uint8Array {
  const codec = createHeifCodec(img.width, img.height);
  try {
    const monochrome = img.channels === 1 && !img.hasAlpha &&
      (options?.compression ?? (options?.format === "avif" ? "av1" : "hevc")) === "av1";
    const channels = monochrome ? 1 : 4, step = monochrome ? 4 : 1;
    checkHeifResult(codec, codec._codec_create(img.width, img.height, img.bitsPerSample ?? (img.depth === "ushort" ? 16 : 8), Number(monochrome)));
    const pixels = codec._codec_pixels(), stride = codec._codec_stride();
    const depth = codec._codec_depth();
    for (let row = 0; row < img.height; row++) {
      if (depth > 8) {
        const samples = new DataView(codec.HEAPU8.buffer, pixels + row * stride, img.width * channels * 2);
        for (let sample = 0; sample < img.width * channels; sample++) {
          const source = row * img.width * 4 + sample * step;
          samples.setUint16(sample * 2, (img.data16?.[source] ?? img.data[source]! * 257) >>> (16 - depth), true);
        }
      } else if (monochrome) {
        for (let x = 0; x < img.width; x++)
          codec.HEAPU8[pixels + row * stride + x] = img.data[(row * img.width + x) * 4]!;
      } else codec.HEAPU8.set(img.data.subarray(row * img.width * 4, (row + 1) * img.width * 4), pixels + row * stride);
    }
    finishHeifEncoding(codec, img, options ?? {});
    const start = codec._codec_output();
    return codec.HEAPU8.slice(start, start + codec._codec_output_size());
  } finally { codec._codec_close(); }
}

export function decodeHeifImage(bytes: Uint8Array): RgbaImage {
  const meta = readHeifMetadata(bytes);

  // 1. Check for our lossless POEHEIF1 pixel payload in mdat
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let magicIdx = -1;
  for (let offset = 0; offset + 8 <= bytes.length;) {
    const size = view.getUint32(offset), header = size === 1 ? 16 : 8;
    if (offset + header > bytes.length) break;
    const length = size === 1 ? Number(view.getBigUint64(offset + 8)) : size || bytes.length - offset;
    if (length < header) break;
    if (readAscii(bytes, offset + 4, 4) === "mdat" &&
        POE_PIXEL_MAGIC.every((byte, index) => bytes[offset + header + index] === byte)) {
      magicIdx = offset + header;
      break;
    }
    if (offset + length > bytes.length) break;
    offset += length;
  }
  if (magicIdx >= 0) {
    const compressedStart = magicIdx + POE_PIXEL_MAGIC.length;
    try {
      const raw = transformBytes(bytes.subarray(compressedStart), {direction: "decode", format: "zlib"});
      if (raw.length >= meta.width * meta.height * 4) {
        return {
          width: meta.width,
          height: meta.height,
          data: raw.subarray(0, meta.width * meta.height * 4),
          format: meta.format,
          space: meta.space,
          channels: meta.channels,
          depth: meta.depth,
          density: meta.density,
          hasAlpha: meta.hasAlpha,
          ...(meta.orientation !== undefined ? { orientation: meta.orientation } : {})
        };
      }
    } catch {
      // Fall through if not zlib stream
    }
  }

  const codec = createHeifCodec(meta.width, meta.height);
  let input = 0;
  try {
    input = allocateHeifInput(codec, bytes.length);
    codec.HEAPU8.set(bytes, input);
    checkHeifResult(codec, codec._codec_decode(input, bytes.length));
    const width = codec._codec_width(), height = codec._codec_height(),
      pixels = codec._codec_pixels(), stride = codec._codec_stride(), data = new Uint8Array(width * height * 4);
    const data16 = codec._codec_depth() > 8 ? new Uint16Array(data.length) : undefined;
    for (let row = 0; row < height; row++) {
      if (data16) {
        const samples = new DataView(codec.HEAPU8.buffer, pixels + row * stride, width * 8);
        for (let sample = 0; sample < width * 4; sample++) {
          const value = samples.getUint16(sample * 2, true), target = row * width * 4 + sample;
          data16[target] = value;
          data[target] = Math.round(value / 257);
        }
      } else data.set(codec.HEAPU8.subarray(pixels + row * stride, pixels + row * stride + width * 4), row * width * 4);
    }
    return { ...meta, width, height, data, ...(data16 ? { data16 } : {}),
      ...(codec._codec_oriented() ? { orientation: 1 } : {}), depth: data16 ? "ushort" : "uchar" };
  } finally {
    codec._codec_close();
    if (input) codec._free(input);
  }
}
