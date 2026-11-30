import { transformBytes } from "@poe-code/compression";
import type { ColorSpace, ImageMetadata, RgbaImage } from "../ast.js";
import { parseExifBuffer } from "./exif.js";
import { decodeJpegImage, isJpegBytes } from "./jpeg.js";
import { decodePngImage, isPngBytes } from "./png.js";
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
  readonly transformValue?: number;
  readonly isAlphaAux?: boolean;
  readonly icc?: Uint8Array;
  readonly properties?: Record<string, string>;
}

/** Dimensions describe stored pixels; orientation composes the primary item's irot/imir properties. */
export function readHeifMetadata(bytes: Uint8Array): ImageMetadata {
  const fmt = detectHeifFormat(bytes);
  if (!fmt) {
    throw new Error("Invalid HEIF/HEIC/AVIF header");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  let pitmId: number | undefined;
  const props: IsoProp[] = []; // 0-indexed array corresponding to 1-based ipco indices
  const itemProps = new Map<number, number[]>(); // item_ID -> 1-based property indices
  const itemTypes = new Map<number, string>(); // item_ID -> 4CC item_type
  const itemExtents = new Map<number, { offset: number; length: number; constructionMethod: number }>();
  let idatSlice: Uint8Array | undefined;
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
        } else if (mtype === "idat") {
          idatSlice = bytes.subarray(moff + 8, moff + msize);
        } else if (mtype === "iinf" && msize >= 14) {
          const ver = bytes[moff + 8]!;
          let ioff = moff + (ver === 0 ? 14 : 16);
          const iend = moff + msize;
          while (ioff + 8 <= iend) {
            const isize = view.getUint32(ioff, false);
            const itype = readAscii(bytes, ioff + 4, 4);
            if (isize < 8 || ioff + isize > iend) break;
            if (itype === "infe" && isize >= 20) {
              const iver = bytes[ioff + 8]!;
              if (iver >= 2) {
                const itemId =
                  iver === 2 ? view.getUint16(ioff + 12, false) : view.getUint32(ioff + 12, false);
                const typeOff = iver === 2 ? ioff + 16 : ioff + 18;
                const itemType = readAscii(bytes, typeOff, 4);
                itemTypes.set(itemId, itemType);
                if (itemType === "av01") compression = "av1";
                else if (itemType === "hvc1") compression = "hevc";
              }
            }
            ioff += isize;
          }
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
        } else if (mtype === "iloc" && msize >= 16) {
          const ver = bytes[moff + 8]!;
          const b0 = bytes[moff + 12]!;
          const b1 = bytes[moff + 13]!;
          const offsetSize = (b0 >> 4) & 0x0f;
          const lengthSize = b0 & 0x0f;
          const baseOffsetSize = (b1 >> 4) & 0x0f;
          const indexSize = ver === 1 || ver === 2 ? b1 & 0x0f : 0;
          const itemCount =
            ver < 2 ? view.getUint16(moff + 14, false) : view.getUint32(moff + 14, false);
          let q = moff + (ver < 2 ? 16 : 18);
          const qend = moff + msize;
          const readSized = (sz: number): number => {
            if (sz === 0 || q + sz > qend) return 0;
            if (sz === 2) {
              const v = view.getUint16(q, false);
              q += 2;
              return v;
            }
            if (sz === 4) {
              const v = view.getUint32(q, false);
              q += 4;
              return v;
            }
            if (sz === 8) {
              const v = Number(view.getBigUint64(q, false));
              q += 8;
              return v;
            }
            q += sz;
            return 0;
          };
          for (let i = 0; i < itemCount && q < qend; i++) {
            const itemId = ver < 2 ? view.getUint16(q, false) : view.getUint32(q, false);
            q += ver < 2 ? 2 : 4;
            let constructionMethod = 0;
            if (ver === 1 || ver === 2) {
              constructionMethod = view.getUint16(q, false) & 0x0f;
              q += 2;
            }
            q += 2; // data_reference_index
            const baseOffset = readSized(baseOffsetSize);
            const extentCount = view.getUint16(q, false);
            q += 2;
            for (let e = 0; e < extentCount && q < qend; e++) {
              if ((ver === 1 || ver === 2) && indexSize > 0) readSized(indexSize);
              const extOff = readSized(offsetSize);
              const extLen = readSized(lengthSize);
              if (e === 0 && extLen > 0) {
                itemExtents.set(itemId, {
                  offset: baseOffset + extOff,
                  length: extLen,
                  constructionMethod
                });
              }
            }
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
  let hasAlpha = false;
  let orientation: number | undefined;
  let icc: Uint8Array | undefined;
  let properties: Record<string, string> | undefined;

  for (const idx of candidateIndices) {
    const p = props[idx - 1];
    if (!p) continue;
    if (p.type === "ispe" && p.width && p.height) {
      if (p.width * p.height >= width * height) {
        width = p.width;
        height = p.height;
      }
    } else if (p.icc && primaryAssociations !== undefined) {
      icc = p.icc;
    } else if (p.properties && primaryAssociations !== undefined) {
      properties = { ...properties, ...p.properties };
    } else if (p.type === "pixi") {
      if (p.channels) channels = p.channels;
      if (p.depth) depth = p.depth;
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

  // Check Exif item via iinf + iloc
  let density = 72;
  const hasItemTransform = orientation !== undefined;
  for (const [itemId, itemType] of itemTypes.entries()) {
    if (itemType === "Exif") {
      const ext = itemExtents.get(itemId);
      if (ext) {
        const srcBuf = ext.constructionMethod === 1 && idatSlice ? idatSlice : bytes;
        if (ext.offset + ext.length <= srcBuf.length && ext.length > 8) {
          const exifItem = srcBuf.subarray(ext.offset, ext.offset + ext.length);
          const tiffHeaderOffset = new DataView(
            exifItem.buffer,
            exifItem.byteOffset,
            exifItem.byteLength
          ).getUint32(0, false);
          const exifSlice =
            4 + tiffHeaderOffset < exifItem.length
              ? exifItem.subarray(4 + tiffHeaderOffset)
              : exifItem.subarray(4);
          const parsedExif = parseExifBuffer(exifSlice);
          if (parsedExif.density !== undefined) density = parsedExif.density;
          if (!hasItemTransform && parsedExif.orientation !== undefined) orientation = parsedExif.orientation;
        }
      }
    }
  }

  if (width <= 0 || height <= 0) {
    width = 1;
    height = 1;
  }

  const space: ColorSpace = channels < 3 ? "b-w" : "srgb";
  return {
    format: fmt,
    width,
    height,
    space,
    channels,
    depth,
    density,
    hasAlpha,
    compression,
    pages: 1,
    pagePrimary: 0,
    ...(orientation !== undefined ? { orientation } : {}),
    ...(icc === undefined ? {} : { icc }),
    ...(properties === undefined ? {} : { properties }),
    size: bytes.byteLength
  };
}

export function encodeHeifImage(_img: RgbaImage, _options?: {
  readonly format?: "heic" | "heif" | "avif";
  readonly quality?: number;
  readonly compression?: "hevc" | "av1";
  readonly lossless?: boolean;
  readonly density?: number;
  readonly orientation?: number;
}): Uint8Array {
  throw new Error("Unsupported HEIF/HEIC/AVIF output: no HEVC/AV1 encode delegate");
}

function findSubarray(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

export function decodeHeifImage(bytes: Uint8Array): RgbaImage {
  const meta = readHeifMetadata(bytes);

  // 1. Check for our lossless POEHEIF1 pixel payload in mdat
  const magicIdx = findSubarray(bytes, POE_PIXEL_MAGIC);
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

  // 2. Check if an embedded JPEG or PNG preview stream is present inside mdat
  for (let i = 16; i + 4 < bytes.length; i++) {
    if (bytes[i] === 0xff && bytes[i + 1] === 0xd8 && bytes[i + 2] === 0xff) {
      const sub = bytes.subarray(i);
      if (isJpegBytes(sub)) {
        try {
          const decoded = decodeJpegImage(sub);
          return {
            ...decoded,
            format: meta.format,
            density: meta.density,
            ...(meta.orientation !== undefined ? { orientation: meta.orientation } : {})
          };
        } catch {
          // Continue
        }
      }
    } else if (
      bytes[i] === 0x89 &&
      bytes[i + 1] === 0x50 &&
      bytes[i + 2] === 0x4e &&
      bytes[i + 3] === 0x47
    ) {
      const sub = bytes.subarray(i);
      if (isPngBytes(sub)) {
        try {
          const decoded = decodePngImage(sub);
          return {
            ...decoded,
            format: meta.format,
            density: meta.density,
            ...(meta.orientation !== undefined ? { orientation: meta.orientation } : {})
          };
        } catch {
          // Continue
        }
      }
    }
  }

  throw new Error("Unsupported HEIF/HEIC/AVIF compression: no HEVC/AV1 decode delegate or decodable pixel payload");
}
