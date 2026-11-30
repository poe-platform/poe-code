import type { ImageMetadata } from "../ast.js";
import { parseExifBuffer } from "./exif.js";
import type { MetadataRead } from "./exif-metadata.js";

type Steps<T> = Generator<MetadataRead, T, Uint8Array>;

/** ISO/IEC 23008-12 Annex O: read compact metadata without retaining coded pixels. */
export function* heifMiniMetadataSteps(size: number, format: ImageMetadata["format"]): Steps<ImageMetadata | undefined> {
  for (let position = 0; position + 8 <= size;) {
    const header = yield { position, length: 8 };
    let boxSize = new DataView(header.buffer, header.byteOffset, 8).getUint32(0);
    const type = String.fromCharCode(...header.subarray(4));
    let start = position + 8;
    if (boxSize === 1) {
      if (start + 8 > size) throw new Error("Truncated HEIF mini box");
      const extended = yield { position: start, length: 8 };
      boxSize = Number(new DataView(extended.buffer, extended.byteOffset, 8).getBigUint64(0));
      start += 8;
    } else if (boxSize === 0) boxSize = size - position;
    const end = position + boxSize;
    if (!Number.isSafeInteger(end) || end > size || end < start) {
      if (type === "mini") throw new Error("Truncated HEIF mini box");
      return;
    }
    position = end;
    if (type !== "mini") continue;

    // The non-HDR bit header is at most 49 bytes, regardless of payload sizes.
    const bytes = yield { position: start, length: Math.min(49, end - start) };
    let bit = 0;
    const read = (count: number): number => {
      if (bit + count > bytes.length * 8) throw new Error("Truncated HEIF mini header");
      let value = 0;
      for (let i = 0; i < count; i++, bit++) value = value * 2 + ((bytes[bit >>> 3]! >>> (7 - bit % 8)) & 1);
      return value;
    };
    const version = read(2), explicitCodec = read(1), floating = read(1), fullRange = read(1),
      alpha = read(1), explicitCicp = read(1), hdr = read(1), iccFlag = read(1),
      exifFlag = read(1), xmpFlag = read(1), chroma = read(2), orientation = read(3) + 1;
    if (version !== 0) throw new Error("Unsupported HEIF mini version");
    const dimensionBits = read(1) ? 15 : 7, width = read(dimensionBits) + 1, height = read(dimensionBits) + 1;
    if (chroma === 1 || chroma === 2) read(1);
    if (chroma === 1) read(1);
    const bitDepth = floating ? 2 ** (read(2) + 4) : read(1) ? read(3) + 9 : 8;
    if (floating) throw new Error("Unsupported HEIF mini floating-point pixels");
    if (alpha) read(1); // premultiplication flag
    const primaries = explicitCicp ? read(8) : iccFlag ? 2 : 1,
      transfer = explicitCicp ? read(8) : iccFlag ? 2 : 13,
      matrix = explicitCicp ? read(8) : chroma === 0 ? 2 : 6;
    let compression: "av1" | "hevc" = format === "avif" ? "av1" : "hevc";
    if (explicitCodec) {
      const codec = read(32), config = read(32);
      if (codec === 0x61763031 && config === 0x61763143) compression = "av1";
      else if (codec === 0x68766331 && config === 0x68766343) compression = "hevc";
      else throw new Error("Unsupported HEIF mini codec");
    }
    if (hdr) throw new Error("Unsupported HEIF mini HDR metadata");
    const metadataBits = (iccFlag || exifFlag || xmpFlag) && read(1) ? 20 : 10,
      configBits = read(1) ? 12 : 3, dataBits = read(1) ? 28 : 15;
    const iccSize = iccFlag ? read(metadataBits) + 1 : 0,
      configSize = read(configBits), dataSize = read(dataBits) + 1,
      alphaSize = alpha ? read(dataBits) : 0,
      alphaConfigSize = alphaSize ? read(configBits) : 0;
    const compressed = (exifFlag || xmpFlag) && read(1);
    const exifSize = exifFlag ? read(metadataBits) + 1 : 0,
      xmpSize = xmpFlag ? read(metadataBits) + 1 : 0;
    let offset = start + Math.ceil(bit / 8);
    if (offset + configSize + alphaConfigSize + iccSize + alphaSize + dataSize + exifSize + xmpSize > end)
      throw new Error("Truncated HEIF mini payload");
    if (compressed) throw new Error("Unsupported compressed HEIF mini metadata");
    offset += configSize + alphaConfigSize;
    function* profile(length: number): Steps<Uint8Array | undefined> {
      if (!length) return;
      const result = new Uint8Array(length);
      for (let p = 0; p < length; p += 4096) {
        const chunk = yield { position: offset + p, length: Math.min(4096, length - p) };
        result.set(chunk, p);
      }
      offset += length;
      return result;
    }
    const icc = yield* profile(iccSize);
    offset += alphaSize + dataSize;
    const exifItem = yield* profile(exifSize), xmp = yield* profile(xmpSize);
    let exif: Uint8Array | undefined;
    if (exifItem && exifItem.length >= 4) {
      const tiffStart = 4 + new DataView(exifItem.buffer, exifItem.byteOffset, exifItem.byteLength).getUint32(0);
      if (tiffStart + 8 <= exifItem.length) {
        const tiff = exifItem.subarray(tiffStart), view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
        const little = tiff[0] === 73 && tiff[1] === 73;
        if ((little || (tiff[0] === 77 && tiff[1] === 77)) && view.getUint16(2, little) === 42) {
          const directory = view.getUint32(4, little);
          if (directory >= 8 && directory + 2 <= tiff.length) exif = tiff;
        }
      }
    }
    const channels = chroma === 0 ? alpha ? 2 : 1 : alpha ? 4 : 3;
    return {
      format, width, height, channels, space: chroma === 0 ? "b-w" : "srgb",
      depth: bitDepth > 8 ? "ushort" : "uchar",
      density: exif ? parseExifBuffer(exif).density ?? 72 : 72, hasAlpha: Boolean(alpha),
      compression, pages: 1, pagePrimary: 0, size,
      ...(exif ? { exif } : {}),
      orientation,
      ...(icc ? { icc } : {}), ...(xmp ? { xmp } : {}),
      properties: { "heic:cicp": `${primaries}/${transfer}/${matrix}/${fullRange}` }
    };
  }
}
