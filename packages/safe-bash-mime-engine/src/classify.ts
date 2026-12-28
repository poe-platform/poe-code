import { ebmlMimeType } from "./ebml.js";
import { decodeEbcdic, isText, isTextCode } from "./ebcdic.js";
import { sourceFormat } from "./source.js";
import { elfDescription } from "./elf.js";

export interface Classification {
  readonly description: string;
  readonly mime: string;
  readonly encoding: string;
}

export interface ClassificationOptions {
  readonly exclude?: ReadonlySet<string>;
  readonly keepGoing?: boolean;
  readonly parameters?: Partial<Record<"bytes" | "encoding" | "regex" | "elf_phnum" | "elf_shnum" | "elf_shsize" | "elf_notes" | "indir" | "name", number>>;
}

export const binary: Classification = { description: "data", mime: "application/octet-stream", encoding: "binary" };

function result(description: string, mime: string, encoding = "binary"): Classification {
  return { description, mime, encoding };
}

function matches(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  return bytes.length >= offset + signature.length && signature.every((value, index) => bytes[offset + index] === value);
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

function officeZip(bytes: Uint8Array): Classification | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  while (offset <= bytes.length - 30 && matches(bytes, [80, 75, 3, 4], offset)) {
    const nameLength = view.getUint16(offset + 26, true);
    const dataStart = offset + 30 + nameLength + view.getUint16(offset + 28, true);
    if (dataStart > bytes.length) return undefined;
    if (nameLength === 15 || nameLength === 17 || nameLength === 20) {
      const name = ascii(bytes, offset + 30, nameLength);
      if (name === "xl/workbook.xml") return result("Microsoft Excel 2007+", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      if (name === "word/document.xml") return result("Microsoft Word 2007+", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      if (name === "ppt/presentation.xml") return result("Microsoft PowerPoint 2007+", "application/vnd.openxmlformats-officedocument.presentationml.presentation");
    }
    let size = view.getUint32(offset + 18, true);
    const zip64 = size === 0xffffffff || view.getUint32(offset + 22, true) === 0xffffffff;
    if ((view.getUint16(offset + 6, true) & 8) !== 0) {
      // Search only the supplied sample. A candidate header must follow a
      // descriptor whose compressed size accounts for all preceding payload.
      // Merely finding a PK signature inside compressed data is not enough.
      let next = dataStart + (zip64 ? 20 : 12);
      for (; next <= bytes.length - 30; next++) {
        if (!matches(bytes, [80, 75, 3, 4], next)) continue;
        const crc = next - (zip64 ? 20 : 12);
        const compressed = zip64 ? view.getBigUint64(crc + 4, true) : BigInt(view.getUint32(crc + 4, true));
        if (compressed === BigInt(crc - dataStart)
          || (crc >= dataStart + 4 && matches(bytes, [80, 75, 7, 8], crc - 4)
            && compressed === BigInt(crc - 4 - dataStart))) break;
      }
      offset = next;
      continue;
    }
    if (size === 0xffffffff) {
      let extra = offset + 30 + nameLength;
      for (; extra <= dataStart - 4;) {
        const length = view.getUint16(extra + 2, true);
        if (extra + 4 + length > dataStart) return undefined;
        if (view.getUint16(extra, true) === 1) {
          const skip = view.getUint32(offset + 22, true) === 0xffffffff ? 8 : 0;
          if (length < skip + 8) return undefined;
          const compressed = view.getBigUint64(extra + 4 + skip, true);
          if (compressed > BigInt(bytes.length - dataStart)) return undefined;
          size = Number(compressed);
          break;
        }
        extra += 4 + length;
      }
      if (size === 0xffffffff) return undefined;
    }
    offset = dataStart + size;
  }
  return undefined;
}

function mpegAudio(bytes: Uint8Array): boolean {
  let offset = 0;
  if (bytes.length >= 10 && ascii(bytes, 0, 3) === "ID3") {
    if (![2, 3, 4].includes(bytes[3]!) || bytes[4] === 255 || bytes.subarray(6, 10).some(value => value >= 128)) return false;
    // ID3 sizes use four seven-bit integers; never scan or allocate the tag body.
    offset = 10 + bytes[6]! * 2 ** 21 + bytes[7]! * 2 ** 14 + bytes[8]! * 128 + bytes[9]!;
    if (bytes[3] === 4 && (bytes[5]! & 16) !== 0) offset += 10;
  }
  return bytes.length >= offset + 4 && bytes[offset] === 255 && (bytes[offset + 1]! & 224) === 224
    && (bytes[offset + 1]! & 24) !== 8 && (bytes[offset + 1]! & 6) !== 0
    && (bytes[offset + 2]! & 240) !== 240 && (bytes[offset + 2]! & 12) !== 12
    && (bytes[offset + 3]! & 3) !== 2;
}

function* magic(bytes: Uint8Array, options: ClassificationOptions): Generator<Classification> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!options.exclude?.has("soft")) {
    if (bytes.length >= 100 && view.getUint32(0) > 99 && view.getUint32(4) === 7
      && view.getUint32(8) < 3 && view.getUint32(12) < 33) {
      yield result("X-Window screen dump image data, version X11", "image/x-xwindowdump");
    }
    if (matches(bytes, [0x44, 0x44, 0x53, 0x20, 124, 0, 0, 0])) yield result("Microsoft DirectDraw Surface (DDS)", "application/octet-stream");
    if (matches(bytes, [0x59, 0xa6, 0x6a, 0x95])) yield result("Sun raster image data", "application/octet-stream");
    if (matches(bytes, [0x01, 0xda])) yield result("SGI image data", "application/octet-stream");
    if (ascii(bytes, 0, 8) === "farbfeld") {
      let description = "farbfeld image data,";
      if (bytes.length >= 12) description += ` ${view.getUint32(8)}x`;
      if (bytes.length >= 16) description += view.getUint32(12);
      yield result(description, "application/octet-stream");
    }
    // FILE5_45 searches 256 possible starts, then checks the following byte.
    const miffSignature = "id=imagemagick";
    const miffOffset = ascii(bytes, 0, 255 + miffSignature.length).toLowerCase().indexOf(miffSignature);
    if (miffOffset >= 0 && bytes.length > miffOffset + miffSignature.length
      && (bytes[miffOffset + miffSignature.length]! & 0xd5) === 0) yield result("MIFF image data", "image/x-miff");
    if (ascii(bytes, 0, 9) === "SIMPLE  =") yield result("FITS image data", "image/fits");
    if (ascii(bytes, 0, 11) === "#?RADIANCE\n") yield result("Radiance HDR image data", "image/vnd.radiance");
    if (matches(bytes, [0x8a, 0x4d, 0x4e, 0x47])) {
      let description = "MNG video data,";
      if (bytes.length >= 8) {
        if (view.getUint32(4) !== 0x0d0a1a0a) description += " CORRUPTED,";
        else {
          if (bytes.length >= 20) description += ` ${view.getUint32(16)} x`;
          if (bytes.length >= 24) description += ` ${view.getUint32(20)}`;
        }
      }
      yield result(description, "video/x-mng");
    }
    if (matches(bytes, [137, 80, 78, 71, 13, 10, 26, 10])) {
      const ihdr = matches(bytes, [0, 0, 0, 4, 67, 103, 66, 73], 8) ? 32 : 16;
      if (bytes.length >= ihdr + 17 && view.getUint32(ihdr - 8) === 13 && ascii(bytes, ihdr - 4, 4) === "IHDR"
        && view.getUint32(ihdr) > 0 && view.getUint32(ihdr + 4) > 0
        && bytes[ihdr + 10] === 0 && bytes[ihdr + 11] === 0 && bytes[ihdr + 12]! <= 1) {
        const depth = bytes[ihdr + 8]!, color = bytes[ihdr + 9]!;
        const allowed: Record<number, readonly number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
        if (allowed[color]?.includes(depth)) {
          const colors: Record<number, string> = { 0: "grayscale", 2: "RGB", 3: "colormap", 4: "gray+alpha", 6: "RGBA" };
          yield result(`PNG image data${ihdr === 32 ? " (CgBI)" : ""}, ${view.getUint32(ihdr)} x ${view.getUint32(ihdr + 4)}, ${depth}-bit${color === 2 || color === 6 ? "/color" : ""} ${colors[color]}, ${bytes[ihdr + 12] ? "interlaced" : "non-interlaced"}`, "image/png");
        }
      }
    }
    if (bytes.length >= 3 && bytes[0] === 80 && bytes[1]! >= 52 && bytes[1]! <= 54 && [32, 9, 12, 13, 10].includes(bytes[2]!)) {
      const kind = ["bitmap", "greymap", "pixmap"][bytes[1]! - 52]!;
      yield result(`Netpbm image data, rawbits, ${kind}`, `image/x-portable-${kind}`);
    }
    if (matches(bytes, [80, 55, 10])) {
      // file(1) searches for PAM dimensions in a bounded header, never in pixels.
      const header = ascii(bytes, 3, 256);
      const width = header.indexOf("WIDTH");
      if (width >= 0) {
        const height = header.indexOf("HEIGHT");
        const dimensions = header.slice(width + 6).split("\n", 1)[0]!.trimEnd()
          + (height < 0 ? "" : ` x ${header.slice(height + 7).split("\n", 1)[0]!.trimEnd()}`);
        yield result(`Netpbm PAM image file, size = ${dimensions}`, "image/x-portable-arbitrarymap");
      }
    }
    if (bytes.length >= 4 && bytes[0] === 10 && [0, 2, 3, 4, 5].includes(bytes[1]!) && bytes[2]! <= 1 && bytes[3]! > 0) {
      const versions: Record<number, string> = { 0: "ver. 2.5 image data", 2: "ver. 2.8 image data, with palette",
        3: "ver. 2.8 image data, without palette", 4: "for Windows image data", 5: "ver. 3.0 image data" };
      let description = `PCX ${versions[bytes[1]!]}`;
      if (bytes.length >= 6) description += ` bounding box [${view.getUint16(4, true)},`;
      if (bytes.length >= 8) description += ` ${view.getUint16(6, true)}] -`;
      if (bytes.length >= 10) description += ` [${view.getUint16(8, true)},`;
      if (bytes.length >= 12) description += ` ${view.getUint16(10, true)}],`;
      if (bytes.length >= 66 && bytes[65]! > 1) description += ` ${bytes[65]} planes each of`;
      description += ` ${bytes[3]}-bit ${bytes[68] === 1 ? "colour" : bytes[68] === 2 ? "grayscale" : "image"},`;
      if (bytes.length >= 14 && view.getUint16(12, true) > 0) {
        description += ` ${view.getUint16(12, true)} x`;
        if (bytes.length >= 16) description += ` ${view.getUint16(14, true)} dpi,`;
      }
      yield result(`${description} ${bytes[2] === 1 ? "RLE compressed" : "uncompressed"}`, "image/x-pcx");
    }
    if (matches(bytes, [0x76, 0x2f, 0x31, 0x01])) yield result("OpenEXR image data", "image/x-exr");
    if (ascii(bytes, 0, 4) === "qoif") yield result("qoif", "image/x-qoi");
    if (bytes.length >= 13 && ["GIF87a", "GIF89a"].includes(ascii(bytes, 0, 6)) && view.getUint16(6, true) > 0 && view.getUint16(8, true) > 0) {
      yield result(`GIF image data, version ${ascii(bytes, 3, 3)}, ${view.getUint16(6, true)} x ${view.getUint16(8, true)}`, "image/gif");
    }
    if (bytes.length >= 22 && ascii(bytes, 0, 4) === "8BPS" && [1, 2].includes(view.getUint16(4)) && view.getUint32(18) > 0) {
      const channels = view.getUint16(12);
      let description = `Adobe Photoshop Image${view.getUint16(4) === 2 ? " (PSB)" : ""}, ${view.getUint32(18)} x ${view.getUint32(14)}`;
      if (bytes.length >= 26) {
        const mode = view.getUint16(24);
        const colors: Record<number, string> = { 0: "bitmap", 1: "grayscale", 2: "indexed", 3: "RGB", 4: "CMYK", 7: "multichannel", 8: "duotone", 9: "lab" };
        if (colors[mode]) description += `, ${colors[mode]}`;
        if (mode === 1 && channels === 2) description += " with alpha";
        if (mode === 3 && channels === 4 || mode === 4 && channels === 5) description += "A";
      }
      if (bytes.length >= 24) description += `, ${channels > 1 ? `${channels}x ` : ""}${view.getUint16(22)}-bit channel${channels > 1 ? "s" : ""}`;
      yield result(description, "image/vnd.adobe.photoshop");
    }
    if (matches(bytes, [0, 0, 0, 12, 0x6a, 0x50, 0x20, 0x20, 13, 10, 0x87, 10])) {
      yield ascii(bytes, 20, 4) === "jp2 "
        ? result("JPEG 2000 Part 1 (JP2)", "image/jp2")
        : result("JPEG 2000", "application/octet-stream");
    }
    if (matches(bytes, [0xff, 0x4f, 0xff, 0x51])) yield result("JPEG 2000 codestream", "image/x-jp2-codestream");
    if (bytes.length >= 4 && matches(bytes, [255, 216, 255]) && bytes[3]! >= 192 && bytes[3]! <= 254) {
      let description = "JPEG image data";
      // Walk length-delimited header segments within the supplied sample only.
      // Stop before scan data; optional metadata never requires raster decoding.
      for (let offset = 2; offset <= bytes.length - 4;) {
        if (bytes[offset] !== 255) break;
        const marker = bytes[offset + 1]!;
        if (marker < 0xc0 || marker >= 0xd0 && marker <= 0xda || marker === 0xff) break;
        const length = view.getUint16(offset + 2);
        if (length < 2 || length > bytes.length - offset - 2) break;
        if (marker === 0xc0) {
          if (length >= 11) {
            const components = bytes[offset + 9]!;
            const height = view.getUint16(offset + 5), width = view.getUint16(offset + 7);
            if (components > 0 && length === 8 + 3 * components && width > 0 && height > 0) {
              description += `, baseline, precision ${bytes[offset + 4]}, ${width}x${height}, components ${components}`;
            }
          }
          break;
        }
        offset += 2 + length;
      }
      yield result(description, "image/jpeg");
    }
    if (bytes.length >= 16 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP" && ["VP8 ", "VP8L", "VP8X"].includes(ascii(bytes, 12, 4)) && view.getUint32(4, true) >= 12) {
      let description = "RIFF (little-endian) data, Web/P image";
      if (matches(bytes, [0x9d, 0x01, 0x2a], 23)) {
        description += ", VP8 encoding";
        if (bytes.length >= 28) description += `, ${view.getUint16(26, true) & 0x3fff}`;
        if (bytes.length >= 30) description += `x${view.getUint16(28, true) & 0x3fff}, Scaling:`;
        if (bytes.length >= 28) {
          // FILE5_45 uses the width bits for both scaling labels and color/clamping.
          if ((bytes[27]! & 0xc0) === 0) description += " [none]x[none]";
          description += bytes[27]! & 0x80 ? ", bad color specification" : ", YUV color";
          description += bytes[27]! & 0x40 ? ", no clamping required" : ", decoders should clamp";
        }
      }
      yield result(description, "image/webp");
    }
    if (ascii(bytes, 0, 4) === ".snd") {
      let description = "Sun/NeXT audio data:";
      const encodings: Record<number, string> = { 1: "8-bit ISDN mu-law", 2: "8-bit linear PCM [REF-PCM]",
        3: "16-bit linear PCM", 4: "24-bit linear PCM", 5: "32-bit linear PCM",
        6: "32-bit IEEE floating point", 7: "64-bit IEEE floating point" };
      const encoding = bytes.length >= 16 ? encodings[view.getUint32(12)] : undefined;
      if (encoding) description += ` ${encoding},`;
      if (bytes.length >= 24) {
        const channels: Record<number, string> = { 1: "mono", 2: "stereo", 4: "quad" };
        const channel = channels[view.getUint32(20)];
        if (channel) description += ` ${channel},`;
      }
      if (bytes.length >= 20 && view.getUint32(16) > 0) description += ` ${view.getUint32(16)} Hz`;
      yield result(description, encoding ? "audio/basic" : "application/octet-stream");
    }
    if (ascii(bytes, 0, 4) === "MThd") {
      let description = "Standard MIDI data";
      if (bytes.length >= 10) description += ` (format ${view.getUint16(8)})`;
      if (bytes.length >= 12) {
        const tracks = view.getUint16(10);
        description += ` using ${tracks} track${tracks > 1 ? "s" : ""}`;
      }
      if (bytes.length >= 14) {
        const division = view.getUint16(12);
        description += ` at 1/${division & 0x7fff}${division & 0x8000 ? " SMPTE" : ""}`;
      }
      yield result(description, "audio/midi");
    }
    if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WAVE" && view.getUint32(4, true) >= 4) {
      let description = "RIFF (little-endian) data, WAVE audio";
      if (bytes.length >= 22 && ascii(bytes, 12, 4) === "fmt " && view.getUint32(16, true) >= 16 && view.getUint16(20, true) === 1) {
        description += ", Microsoft PCM";
        if (bytes.length >= 36) {
          const depth = view.getUint16(34, true);
          if (depth > 0 && depth < 1024) description += `, ${depth} bit`;
        }
        if (bytes.length >= 24) {
          const channels = view.getUint16(22, true);
          if (channels > 0 && channels < 128) description += `, ${channels === 1 ? "mono" : channels === 2 ? "stereo" : `${channels} channels`}`;
        }
        if (bytes.length >= 28) {
          const rate = view.getUint32(24, true);
          if (rate > 0 && rate < 1000000) description += ` ${rate} Hz`;
        }
      }
      yield result(description, "audio/x-wav");
    }
    if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "AVI " && view.getUint32(4, true) >= 4) yield result("RIFF AVI video", "video/x-msvideo");
    if (bytes.length >= 12 && ascii(bytes, 0, 4) === "FORM" && view.getUint32(4) >= 4) {
      if (ascii(bytes, 8, 4) === "AIFF") yield result("AIFF audio", "audio/aiff");
      if (ascii(bytes, 8, 4) === "AIFC") yield result("AIFF-C audio", "audio/aiff");
    }
    if (bytes.length >= 7 && bytes[0] === 255 && (bytes[1]! & 246) === 240 && (bytes[2]! & 60) < 52) {
      const headerLength = bytes[1]! & 1 ? 7 : 9;
      const frameLength = (bytes[3]! & 3) * 2048 + bytes[4]! * 8 + (bytes[5]! >> 5);
      if (bytes.length >= headerLength && frameLength >= headerLength) yield result("AAC audio", "audio/aac");
    }
    if (matches(bytes, [0x1a, 0x45, 0xdf, 0xa3])) {
      const mime = ebmlMimeType(bytes);
      if (mime) yield result(mime === "video/webm" ? "WebM video" : "Matroska video", mime);
    }
    if (ascii(bytes, 0, 4) === "fLaC") {
      let description = "FLAC audio bitstream data";
      if (bytes.length >= 5 && (bytes[4]! & 0x7f) !== 0) description += ", unknown version";
      else if (bytes.length >= 21) {
        // FILE5_45 describes known STREAMINFO values, using only available bytes.
        if (bytes.length >= 22) {
          const depth = ((view.getUint16(20) >> 4) & 31) + 1;
          if ([4, 6, 8, 12, 16, 24].includes(depth)) description += `, ${depth} bit`;
        }
        const channels = ((bytes[20]! >> 1) & 7) + 1;
        description += `, ${channels === 1 ? "mono" : channels === 2 ? "stereo" : `${channels} channels`}`;
        const rate = (view.getUint32(17) & 0xfffff0) >> 4;
        if ([11025, 16000, 22050, 24000, 32000, 44100, 48000, 64000, 88200, 96000, 128000, 176400, 192000, 256000, 352800, 384000].includes(rate)) {
          description += `, ${rate / 1000} kHz`;
        }
        if (bytes.length >= 22 && (bytes[21]! & 15) !== 0) description += ", >4G samples";
        else if (bytes.length >= 26) {
          const samples = view.getUint32(22);
          description += samples === 0 ? ", length unknown" : `, ${samples} samples`;
        }
      }
      yield result(description, "audio/flac");
    }
    if (bytes.length >= 27 && ascii(bytes, 0, 4) === "OggS" && bytes[4] === 0 && (bytes[5]! & ~4) === 2 && bytes[26]! > 0) {
      const packet = 27 + bytes[26]!;
      for (const [signature, description, mime] of [
        ["\x01vorbis", "Vorbis audio", "audio/ogg"], ["OpusHead", "Opus audio", "audio/ogg"],
        ["Speex   ", "Speex audio", "audio/ogg"], ["\x7fFLAC", "FLAC audio", "audio/ogg"],
        ["\x80theora", "Theora video", "video/ogg"],
      ] as const) {
        if (bytes[27]! < signature.length || ascii(bytes, packet, signature.length) !== signature) continue;
        let details = `Ogg data, ${description}`;
        const available = Math.min(bytes.length - packet, bytes[27]!);
        if (signature === "\x01vorbis" && available >= 11) {
          const version = view.getUint32(packet + 7, true);
          if (version !== 0) details += `, UNKNOWN VERSION ${version}`;
          else {
            if (available >= 12) {
              const channels = bytes[packet + 11]!;
              if (channels === 1) details += ", mono";
              else if (channels === 2) details += ", stereo";
              else if (channels > 2) details += `, ${channels} channels`;
            }
            if (available >= 16) details += `, ${view.getUint32(packet + 12, true)} Hz`;
            if (available >= 24 && view.getUint32(packet + 20, true) !== 0xffffffff) {
              details += `, ~${view.getUint32(packet + 20, true)} bps`;
            }
          }
        }
        if (signature === "OpusHead" && available >= 9) {
          const version = bytes[packet + 8]!;
          if (version > 15) details += `, UNKNOWN VERSION ${version}`;
          if ((version & 15) !== 0) {
            details += `, version 0.${version & 15}`;
            if (available >= 19) {
              const channels = bytes[packet + 9]!, mapping = bytes[packet + 18]!;
              if (mapping > 1) {
                if (mapping !== 255) details += `, unknown channel mapping family ${mapping}`;
                details += `, ${channels} channels`;
              } else {
                const layouts = ["mono", "stereo", "linear surround", "quadraphonic", "5.0 surround", "5.1 surround", "6.1 surround", "7.1 surround"];
                if (channels > 0 && channels <= (mapping === 0 ? 2 : 8)) details += `, ${layouts[channels - 1]}`;
              }
            }
            if (available >= 16 && view.getUint32(packet + 12, true) !== 0) {
              details += `, ${view.getUint32(packet + 12, true)} Hz (Input Sample Rate)`;
            }
          }
        }
        yield result(details, mime);
      }
    }
    if (mpegAudio(bytes)) yield result("MPEG audio", "audio/mpeg");
    if (bytes.length >= 12 && ascii(bytes, 4, 4) === "ftyp" && ascii(bytes, 8, 4) === "qt  " && view.getUint32(0) >= 16) yield result("ISO Media, Apple QuickTime movie", "video/quicktime");
    if (bytes.length >= 12 && ascii(bytes, 4, 4) === "ftyp" && ascii(bytes, 8, 4) === "M4A " && view.getUint32(0) >= 16) yield result("ISO Media, Apple iTunes ALAC/AAC-LC (.M4A) Audio", "audio/x-m4a");
    if (bytes.length >= 16 && ascii(bytes, 4, 4) === "ftyp" && view.getUint32(0) >= 16) {
      const brand = ascii(bytes, 8, 4);
      if (brand === "avif") yield result("ISO Media, AVIF Image", "image/avif");
      if (brand === "avis") yield result("ISO Media, AVIF Image Sequence", "image/avif");
      if (["mif1", "heim", "heis", "avic"].includes(brand)) yield result("ISO Media, HEIF Image", "image/heif");
      if (["msf1", "hevm", "hevs", "avcs"].includes(brand)) yield result("ISO Media, HEIF Image Sequence", "image/heif-sequence");
      if (["heic", "heix"].includes(brand)) yield result("ISO Media, HEIF Image", "image/heic");
      if (["hevc", "hevx"].includes(brand)) yield result("ISO Media, HEIF Image Sequence", "image/heic-sequence");
      if (brand === "M4V ") yield result("ISO Media, MP4 video", "video/x-m4v");
      if (["isom", "iso2", "iso3", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1"].includes(brand)) yield result("ISO Media, MP4 video", "video/mp4");
    }
    if (matches(bytes, [73, 73, 43, 0]) || matches(bytes, [77, 77, 0, 43])) {
      // BigTIFF uses 64-bit offsets and 20-byte IFD entries; only recognize its signature.
      yield result(`Big TIFF image data, ${bytes[0] === 73 ? "little" : "big"}-endian`, "image/tiff");
    }
    if (bytes.length >= 8 && (matches(bytes, [73, 73, 42, 0]) || matches(bytes, [77, 77, 0, 42]))) {
      const little = bytes[0] === 73;
      let description = `TIFF image data, ${little ? "little" : "big"}-endian`;
      const directory = view.getUint32(4, little);
      if (directory >= 8 && directory <= bytes.length - 2) {
        const count = view.getUint16(directory, little);
        description += `, direntries=${count}`;
        const values = new Map<number, number>();
        // Only complete entries in the supplied sample; never follow pixel data or another IFD.
        for (let i = 0, offset = directory + 2; i < count && offset <= bytes.length - 12; i++, offset += 12) {
          const tag = view.getUint16(offset, little), type = view.getUint16(offset + 2, little);
          if (![256, 257, 258, 259, 262].includes(tag) || values.has(tag) || type !== 3 && type !== 4) continue;
          const size = view.getUint32(offset + 4, little);
          if (size === 0 || tag !== 258 && size !== 1) continue;
          // FILE5_45 reports the raw BitsPerSample slot, even when it is an array offset.
          values.set(tag, type === 4 && tag !== 258 ? view.getUint32(offset + 8, little) : view.getUint16(offset + 8, little));
        }
        if (values.has(257)) description += `, height=${values.get(257)}`;
        if (values.has(258)) description += `, bps=${values.get(258)}`;
        const compression = values.get(259);
        if (compression !== undefined) {
          const names: Record<number, string> = { 1: "none", 2: "huffman", 3: "bi-level group 3", 4: "bi-level group 4",
            5: "LZW", 6: "JPEG (old)", 7: "JPEG", 8: "deflate", 32773: "PackBits (Macintosh RLE)" };
          description += `, compression=${names[compression] ?? `(unknown 0x${compression.toString(16)})`}`;
        }
        const photometric = values.get(262);
        if (photometric !== undefined) {
          const names: Record<number, string> = { 0: "WhiteIsZero", 1: "BlackIsZero", 2: "RGB", 3: "RGB Palette",
            4: "Transparency Mask", 5: "CMYK", 6: "YCbCr", 8: "CIELab" };
          description += `, PhotometricInterpretation=${names[photometric] ?? `(unknown=0x${photometric.toString(16)})`}`;
        }
        if (values.has(256)) description += `, width=${values.get(256)}`;
      }
      yield result(description, "image/tiff");
    }
    if (bytes.length >= 18 && ascii(bytes, 0, 2) === "BM" && [12, 40, 52, 56, 108, 124].includes(view.getUint32(14, true))) {
      let description = "PC bitmap image data";
      // BITMAPINFOHEADER fields are fixed offsets; never follow the raster offset.
      if (view.getUint32(14, true) === 40 && bytes.length >= 38) {
        description = `PC bitmap, Windows 3.x format, ${view.getInt32(18, true)} x ${view.getInt32(22, true)} x ${view.getUint16(28, true)}, image size ${view.getUint32(34, true)}, cbSize ${view.getUint32(2, true)}, bits offset ${view.getUint32(10, true)}`;
      }
      yield result(description, "image/bmp");
    }
    if (bytes.length >= 22 && matches(bytes, [0, 0, 1, 0]) && view.getUint16(4, true) > 0) {
      const count = view.getUint16(4, true);
      let description = `MS Windows icon resource - ${count} icon${count > 1 ? "s" : ""}`;
      for (let index = 0; index < Math.min(count, 2); index++) {
        const offset = 6 + index * 16;
        if (bytes.length > offset) description += `, ${bytes[offset] || 256}x`;
        if (bytes.length > offset + 1) description += bytes[offset + 1] || 256;
        if (bytes.length >= offset + 8 && view.getUint16(offset + 6, true) > 1) {
          description += `, ${view.getUint16(offset + 6, true)} bits/pixel`;
        }
      }
      yield result(description, "image/vnd.microsoft.icon");
    }
    if (bytes.length >= 26 && matches(bytes, [0, 0, 2, 0]) && view.getUint16(4, true) > 0 && (bytes[9] === 0 || bytes[9] === 255)) {
      const offset = view.getUint32(18, true);
      // FILE5_45 cur-ico-dir distinguishes cursors from Lotus worksheets by
      // the directory offset bits and the presence of four image payload bytes.
      if (offset >= 22 && (offset & 6) === 6 && offset <= bytes.length - 4) yield result("MS Windows cursor resource", "image/x-win-bitmap");
    }
    if (/^%PDF-[12]\.[0-9](?:\r|\n|\s)/u.test(ascii(bytes, 0, 16))) yield result("PDF document", "application/pdf");
    if (bytes.length >= 10 && matches(bytes, [31, 139, 8]) && (bytes[3]! & 224) === 0) yield result("gzip compressed data", "application/gzip");
    if (bytes.length >= 10 && ascii(bytes, 0, 3) === "BZh" && bytes[3]! >= 49 && bytes[3]! <= 57 && (ascii(bytes, 4, 6) === "1AY&SY" || matches(bytes, [23, 114, 69, 56, 80, 144], 4))) yield result("bzip2 compressed data", "application/x-bzip2");
    if (bytes.length >= 12 && matches(bytes, [253, 55, 122, 88, 90, 0]) && bytes[6] === 0 && bytes[7]! <= 15) yield result("XZ compressed data", "application/x-xz");
    if (bytes.length >= 6 && matches(bytes, [40, 181, 47, 253]) && (bytes[4]! & 24) === 0) yield result("Zstandard compressed data", "application/zstd");
    if ((bytes.length >= 30 && matches(bytes, [80, 75, 3, 4])) || (bytes.length >= 22 && matches(bytes, [80, 75, 5, 6]))) {
      const office = officeZip(bytes);
      if (office) yield office;
      yield result("Zip archive data", "application/zip");
    }
    if (bytes.length >= 8 && matches(bytes, [55, 122, 188, 175, 39, 28])) yield result("7-zip archive data", "application/x-7z-compressed");
    if (matches(bytes, [82, 97, 114, 33, 26, 7, 0]) || matches(bytes, [82, 97, 114, 33, 26, 7, 1, 0])) yield result("RAR archive data", "application/vnd.rar");
  }
  if (!options.exclude?.has("tar") && bytes.length >= 512 && ascii(bytes, 257, 5) === "ustar") {
    const checksum = ascii(bytes, 148, 8).replace(/\0.*$/u, "").trim();
    if (/^[0-7]+$/u.test(checksum)) {
      let total = 0;
      for (let index = 0; index < 512; index++) total += index >= 148 && index < 156 ? 32 : bytes[index]!;
      if (parseInt(checksum, 8) === total) yield result("POSIX tar archive", "application/x-tar");
    }
  }
  if (!options.exclude?.has("soft")) {
    if (bytes.length < 18 && matches(bytes, [127, 69, 76, 70])) {
      // libmagic's bare ELF signature is EBCDIC text until header bytes make it binary.
      yield result(elfDescription(bytes), bytes.length === 4 ? "text/plain" : "application/octet-stream",
        bytes.length === 4 && !options.exclude?.has("encoding") ? "ebcdic" : "binary");
    }
    if (bytes.length >= 18 && matches(bytes, [127, 69, 76, 70]) && [1, 2].includes(bytes[4]!) && [1, 2].includes(bytes[5]!) && bytes[6] === 1) {
      const type = view.getUint16(16, bytes[5] === 1);
      const mime = type === 1 ? "application/x-object" : type === 2 ? "application/x-executable" : type === 3 ? "application/x-sharedlib" : "application/octet-stream";
      yield result(elfDescription(bytes, options.exclude?.has("elf") ? { elf_phnum: 0, elf_shnum: 0 } : options.parameters), mime);
    }
    if (bytes.length >= 4 && [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(view.getUint32(0))) yield result("Mach-O binary", "application/x-mach-binary");
    if (bytes.length >= 8 && view.getUint32(0) === 0xcafebabe) {
      // Universal Mach-O counts architectures where Java stores its class version.
      const version = view.getUint32(4);
      if (version > 30) yield result(`compiled Java class data, version ${view.getUint16(6)}.${view.getUint16(4)}`, "application/x-java-applet");
      if (version > 0 && version < 20) yield result("Mach-O universal binary", "application/x-mach-binary");
    }
    if (bytes.length >= 64 && ascii(bytes, 0, 2) === "MZ") {
      const offset = view.getUint32(60, true);
      if (offset >= 64 && offset <= bytes.length - 24 && matches(bytes, [80, 69, 0, 0], offset)) yield result("PE executable", "application/vnd.microsoft.portable-executable");
      else yield result("DOS executable", "application/x-dosexec");
    }
    if (bytes.length >= 8 && matches(bytes, [0, 97, 115, 109, 1, 0, 0, 0])) yield result("WebAssembly binary module", "application/wasm");
    if (bytes.length >= 100 && ascii(bytes, 0, 16) === "SQLite format 3\0") {
      const size = view.getUint16(16);
      if ((size === 1 || (size >= 512 && size <= 32768 && (size & (size - 1)) === 0)) && [1, 2].includes(bytes[18]!) && [1, 2].includes(bytes[19]!) && matches(bytes, [64, 32, 32], 21)) yield result("SQLite 3.x database", "application/vnd.sqlite3");
    }
    if (!options.exclude?.has("cdf") && bytes.length >= 512 && matches(bytes, [208, 207, 17, 224, 161, 177, 26, 225]) && matches(bytes, [254, 255], 28)) yield result("OLE Compound Document", "application/x-ole-storage");
    // FILE5_45 gives this broad header rule lower strength than fixed signatures.
    if (bytes.length >= 18 && (view.getBigUint64(0) & 0x00fec400000000c0n) === 0n
      && (bytes[17]! & 0xc0) !== 0xc0 && bytes[2]! > 0 && bytes[2]! < 34
      && (bytes[17]! & 0x0f) !== 11 && [1, 8, 15, 16, 24, 32].includes(bytes[16]!)) {
      yield result("Targa image data", "image/x-tga");
    }
  }
}

function csv(text: string, complete: boolean): boolean {
  let records = 0, columns = 0, fields = 1, recordStart = 0;
  let state: "start" | "unquoted" | "quoted" | "closed" = "start";
  const endRecord = (): boolean => {
    if (fields < 2 || (records > 0 && fields !== columns)) return false;
    records++;
    columns = fields;
    fields = 1;
    state = "start";
    return true;
  };
  for (let index = 0; index < text.length; index++) {
    const character = text[index]!;
    if (state === "quoted") {
      if (character === '"') {
        if (text[index + 1] === '"') index++;
        else state = "closed";
      }
      continue;
    }
    if (character === ',') { fields++; state = "start"; }
    else if (character === '\n') {
      if (!endRecord()) return false;
      recordStart = index + 1;
    } else if (character === '\r' && (text[index + 1] === '\n' || (!complete && index + 1 === text.length))) continue;
    else if (character === '"' && state === "start") state = "quoted";
    else {
      if (character === '"' || character === '\r' || state === "closed") return false;
      state = "unquoted";
    }
  }
  // A sniff cap is not EOF: count only terminated records in an incomplete sample.
  if (complete && recordStart < text.length && (state === "quoted" || !endRecord())) return false;
  return records >= 2;
}

function xpmDescription(text: string): string | undefined {
  if (!text.startsWith("/* ")) return undefined;
  // file 5.45: the XPM comment starts within 206 bytes, then [] within 1249.
  const header = text.slice(0, 206 + 9 + 1249 + 2);
  const marker = header.slice(0, 206 + 9).indexOf("/* XPM */");
  if (marker < 0 || !header.slice(marker + 9, marker + 9 + 1249 + 2).includes("[]")) return undefined;
  let description = "X pixmap image text";
  const values = header.slice(0, 0x406 + 2).indexOf('\n"');
  if (values >= 0) {
    let offset = values + 2;
    for (const [window, digits, prefix, suffix] of [
      [8, 5, ", ", ""], [8, 5, " x ", ""], [12, 9, " x ", ""], [14, 2, ", ", " chars/pixel"],
    ] as const) {
      const end = Math.min(offset + window, header.length);
      while (offset < end && (header[offset]! < "0" || header[offset]! > "9")) offset++;
      if (offset === end) break;
      const start = offset;
      while (offset < end && offset - start < digits && header[offset]! >= "0" && header[offset]! <= "9") offset++;
      description += prefix + header.slice(start, offset) + suffix;
    }
  }
  if (marker !== 0) description += `, 1st line "${header.split("\n", 1)[0]}"`;
  return description;
}

function textFormat(text: string, options: ClassificationOptions): readonly [string, string] | undefined {
  if (options.exclude?.has("soft")) return undefined;
  text = text.slice(0, options.parameters?.regex);
  const source = sourceFormat(text);
  if (source) return source;
  if (options.exclude?.has("encoding")) return undefined;
  const lower = text.toLowerCase();
  if (lower.startsWith("<?xml") && " \t\r\n".includes(lower[5] ?? "\0")) return ["XML document", "text/xml"];
  for (const marker of ["<!doctype html", "<html", "<head", "<title"]) {
    let offset = lower.indexOf(marker);
    while (offset >= 0) {
      if (" \t\r\n\f>".includes(lower[offset + marker.length] ?? "\0")) return ["HTML document", "text/html"];
      offset = lower.indexOf(marker, offset + marker.length);
    }
  }
  return undefined;
}

function* classifications(bytes: Uint8Array, complete: boolean, options: ClassificationOptions): Generator<Classification> {
  if (!bytes.length) { yield complete ? result("empty", "inode/x-empty") : binary; return; }
  let encoding = "utf-8";
  let bom = 0;
  if (matches(bytes, [255, 254, 0, 0])) { encoding = "utf-32le"; bom = 4; }
  else if (matches(bytes, [0, 0, 254, 255])) { encoding = "utf-32be"; bom = 4; }
  else if (matches(bytes, [239, 187, 191])) bom = 3;
  else if (matches(bytes, [255, 254])) { encoding = "utf-16le"; bom = 2; }
  else if (matches(bytes, [254, 255])) { encoding = "utf-16be"; bom = 2; }
  // A Unicode BOM takes precedence over overlapping binary signatures.
  if (!bom) {
    yield* magic(bytes, options);
  }
  let text = "";
  if (bom === 4) {
    if (complete && bytes.length % 4 !== 0) return;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let offset = 4; offset + 4 <= bytes.length; offset += 4) {
      const code = view.getUint32(offset, encoding === "utf-32le");
      if (code > 0x10ffff || code >= 0xd800 && code <= 0xdfff) return;
      text += String.fromCodePoint(code);
    }
  } else {
    try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: !complete }); }
    catch {
      if (bom) return;
      // WHATWG TextDecoder maps Latin-1 labels to Windows-1252. Preserve the
      // actual ISO-8859-1 code points, including the NEL line terminator.
      if (bytes.every(isTextCode)) {
        encoding = "iso-8859-1";
        // Bound conversion arguments independently of the supplied sample size.
        for (let offset = 0; offset < bytes.length; offset += 8192) {
          text += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
        }
      } else {
        const ebcdic = decodeEbcdic(bytes);
        if (ebcdic === undefined) return;
        text = ebcdic;
        encoding = "ebcdic";
      }
    }
  }
  if (!text.length && bytes.length > bom) return;
  if (!isText(text)) {
    const ebcdic = bom ? undefined : decodeEbcdic(bytes);
    if (ebcdic === undefined) return;
    text = ebcdic;
    encoding = "ebcdic";
  }
  if (!bom && encoding !== "ebcdic" && bytes.every(value => value < 128 || value === 0x85)) encoding = "us-ascii";
  const outputEncoding = options.exclude?.has("encoding") ? "binary" : encoding;
  if (complete && !options.exclude?.has("json")) {
    try { JSON.parse(text); yield result("JSON text data", "application/json", outputEncoding); } catch { /* Not JSON. */ }
  }
  if (!options.exclude?.has("csv") && !options.exclude?.has("encoding") && csv(text, complete)) {
    yield result(`CSV text, ${encoding === "us-ascii" ? "ASCII text" : "Unicode text, UTF-8"}`, "text/csv", outputEncoding);
  }
  if (options.parameters?.encoding !== undefined && bytes.length > options.parameters.encoding) {
    // Text classification uses its own bounded sample; JSON/CSV already used the full sample.
    yield* classifications(bytes.subarray(0, options.parameters.encoding), false, {
      ...options, exclude: new Set([...options.exclude ?? [], "json", "csv", "soft", "tar"]),
    });
    return;
  }
  if (!options.exclude?.has("soft") && /^\{\\rtf[0-9]/u.test(text)) {
    const ansi = text.startsWith("\\ansi", 6) ? ", ANSI" : "";
    yield result(`Rich Text Format data, version ${text[5]}${ansi}`, "text/rtf", outputEncoding);
  }
  let format: readonly [string, string] | undefined;
  if (!options.exclude?.has("soft")) {
    const header = text.slice(0, options.parameters?.regex);
    const svg = header.startsWith("<?xml") ? header.indexOf("<svg", 5) : 0;
    if (svg >= 0 && header.startsWith("<svg", svg) && " \t\r\n/>".includes(header[svg + 4] ?? "\0")) {
      format = ["SVG image", "image/svg+xml"];
    }
  }
  if (options.exclude?.has("text") || options.exclude?.has("ascii")) {
    yield format ? result(format[0], format[1], outputEncoding) : { ...binary, encoding: outputEncoding };
    return;
  }
  if (!options.exclude?.has("soft")) {
    if (text.slice(0, options.parameters?.regex).startsWith("%!PS-Adobe-3.0")) {
      yield result("PostScript document text conforming DSC level 3.0", "application/postscript", outputEncoding);
    }
    const xpm = xpmDescription(text.slice(0, options.parameters?.regex));
    if (xpm) yield result(xpm, "image/x-xpixmap", outputEncoding);
  }
  const description = encoding === "us-ascii" ? "ASCII text"
    : encoding === "iso-8859-1" ? "ISO-8859 text"
    : encoding === "ebcdic" ? `${[...text].some(character => character.charCodeAt(0) > 127) ? "International " : ""}EBCDIC text`
    : encoding === "utf-8" ? "Unicode text, UTF-8"
    : `Unicode text, ${encoding.startsWith("utf-32") ? "UTF-32" : "UTF-16"}, ${encoding.endsWith("le") ? "little" : "big"}-endian`;
  format ??= textFormat(text, options);
  let crlf = false, cr = false, lf = false, nel = false;
  for (let index = 0; index < text.length; index++) {
    if (text[index] === "\u0085") nel = true;
    if (text[index] === "\n") {
      if (text[index - 1] === "\r") crlf = true;
      else lf = true;
    } else if (text[index - 1] === "\r") cr = true;
  }
  const endings = [crlf && "CRLF", cr && "CR", lf && "LF", nel && "NEL"].filter(Boolean);
  const suffix = crlf || cr || nel || !lf ? `, with ${endings.length ? endings.join(", ") : "no"} line terminators` : "";
  if (format) yield result(`${format[0]}, ${description}${suffix}`, format[1], outputEncoding);
  yield result(description + suffix, "text/plain", outputEncoding);
}

export function classify(bytes: Uint8Array, complete: boolean, options: ClassificationOptions = {}): Classification {
  if (options.parameters?.bytes !== undefined && bytes.length > options.parameters.bytes) {
    bytes = bytes.subarray(0, options.parameters.bytes);
    complete = false;
  }
  if (bytes.length === 1) return result("very short file (no magic)", "application/octet-stream");
  const matches: Classification[] = [];
  for (const match of classifications(bytes, complete, options)) {
    if (!options.keepGoing) return match;
    matches.push(match);
  }
  if (!matches.length) return binary;
  const last = matches.at(-1)!;
  return {
    description: matches.map((match, index) => `${index && match.mime === "text/plain" ? ", " : ""}${match.description}`).join("\n- "),
    mime: matches.map(match => match.mime).join("\n- "),
    encoding: last.encoding,
  };
}
