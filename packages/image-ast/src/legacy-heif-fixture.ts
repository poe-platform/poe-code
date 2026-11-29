// Builds legacy private payloads only to test backward-compatible decoding.
import { transformBytes } from "@poe-code/compression";
import type { RgbaImage } from "./ast.js";
import { buildExifApp1Segment } from "./codecs/exif.js";
const POE_PIXEL_MAGIC = new Uint8Array([
  0x50, 0x4f, 0x45, 0x48, 0x45, 0x49, 0x46, 0x31 // "POEHEIF1"
]);

function writeAscii(target: Uint8Array, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    target[offset + i] = str.charCodeAt(i) & 0xff;
  }
}

function createHeifContainer(
  img: Omit<RgbaImage, "data" | "data16">,
  compressedSize: number,
  options?: {
    readonly format?: "heic" | "heif" | "avif";
    readonly quality?: number;
    readonly compression?: "hevc" | "av1";
    readonly lossless?: boolean;
    readonly density?: number;
    readonly orientation?: number;
  }
) {
  const fmt = options?.format ?? "heic";
  const compression = options?.compression ?? (fmt === "avif" ? "av1" : "hevc");
  const majorBrand = fmt === "avif" ? "avif" : fmt === "heif" ? "heif" : "heic";
  const itemType = compression === "av1" ? "av01" : "hvc1";

  const density = Math.round(options?.density ?? img.density ?? 72);
  const orientation = options?.orientation ?? img.orientation;
  const hasAlpha = img.hasAlpha;
  const outChannels: 1 | 2 | 3 | 4 =
    img.space === "b-w" || img.channels === 1 || img.channels === 2
      ? hasAlpha
        ? 2
        : 1
      : hasAlpha
        ? 4
        : 3;

  // 1. Build Exif item payload (4-byte exif_tiff_header_offset = 0 + Exif\0\0 + TIFF)
  const exifApp1 = buildExifApp1Segment({
    density,
    ...(orientation !== undefined ? { orientation } : {})
  });
  const exifItemPayload = new Uint8Array(4 + exifApp1.length);
  // exif_tiff_header_offset = 6 (points to "II\0*" right after "Exif\0\0")
  new DataView(exifItemPayload.buffer).setUint32(0, 6, false);
  exifItemPayload.set(exifApp1, 4);

  // 2. Build lossless compressed RGBA pixel payload for mdat
  const primarySize = POE_PIXEL_MAGIC.length + compressedSize;

  // 3. Build ftyp box (28 bytes)
  // [size:4]["ftyp":4][major:4][minor:4]["mif1":4][compat1:4][compat2:4]
  const ftyp = new Uint8Array(28);
  const ftypView = new DataView(ftyp.buffer);
  ftypView.setUint32(0, 28, false);
  writeAscii(ftyp, 4, "ftyp");
  writeAscii(ftyp, 8, majorBrand);
  ftypView.setUint32(12, 0, false);
  writeAscii(ftyp, 16, "mif1");
  writeAscii(ftyp, 20, fmt === "avif" ? "avif" : fmt === "heif" ? "heif" : "heic");
  writeAscii(ftyp, 24, fmt === "avif" ? "miaf" : fmt === "heif" ? "msf1" : "heix");

  // 4. Build meta sub-boxes
  // 4a. hdlr (34 bytes)
  const hdlr = new Uint8Array(34);
  const hdlrView = new DataView(hdlr.buffer);
  hdlrView.setUint32(0, 34, false);
  writeAscii(hdlr, 4, "hdlr");
  writeAscii(hdlr, 16, "pict");

  // 4b. pitm (14 bytes: FullBox v0 + uint16 item_ID = 1)
  const pitm = new Uint8Array(14);
  const pitmView = new DataView(pitm.buffer);
  pitmView.setUint32(0, 14, false);
  writeAscii(pitm, 4, "pitm");
  pitmView.setUint16(12, 1, false);

  // 4c. iinf (FullBox v0 + uint16 count=2 + infe#1 (itemType) + infe#2 ("Exif"))
  const buildInfe = (id: number, type4cc: string): Uint8Array => {
    const buf = new Uint8Array(21);
    const v = new DataView(buf.buffer);
    v.setUint32(0, 21, false);
    writeAscii(buf, 4, "infe");
    buf[8] = 2; // version 2
    v.setUint16(12, id, false);
    v.setUint16(14, 0, false);
    writeAscii(buf, 16, type4cc);
    buf[20] = 0; // null-terminated item_name
    return buf;
  };
  const infe1 = buildInfe(1, itemType);
  const infe2 = buildInfe(2, "Exif");
  const iinfSize = 14 + infe1.length + infe2.length;
  const iinf = new Uint8Array(iinfSize);
  const iinfView = new DataView(iinf.buffer);
  iinfView.setUint32(0, iinfSize, false);
  writeAscii(iinf, 4, "iinf");
  iinfView.setUint16(12, 2, false);
  iinf.set(infe1, 14);
  iinf.set(infe2, 14 + infe1.length);

  // 4c-2. iref (FullBox v0 + cdsc reference from Exif item 2 -> primary item 1)
  // cdsc box (14 bytes): [size=14:4]["cdsc":4][from_item_ID=2:2][ref_count=1:2][to_item_ID=1:2]
  // iref box (26 bytes): [size=26:4]["iref":4][ver/flags=0:4][cdsc:14]
  const iref = new Uint8Array(26);
  const irefView = new DataView(iref.buffer);
  irefView.setUint32(0, 26, false);
  writeAscii(iref, 4, "iref");
  irefView.setUint32(12, 14, false);
  writeAscii(iref, 16, "cdsc");
  irefView.setUint16(20, 2, false); // from_item_ID = 2 (Exif)
  irefView.setUint16(22, 1, false); // reference_count = 1
  irefView.setUint16(24, 1, false); // to_item_ID = 1 (primary image)

  // 4d. iprp -> ipco (ispe, pixi, optional irot, optional auxC) + ipma
  const ispe = new Uint8Array(20);
  const ispeView = new DataView(ispe.buffer);
  ispeView.setUint32(0, 20, false);
  writeAscii(ispe, 4, "ispe");
  ispeView.setUint32(12, img.width, false);
  ispeView.setUint32(16, img.height, false);

  const pixi = new Uint8Array(13 + outChannels);
  const pixiView = new DataView(pixi.buffer);
  pixiView.setUint32(0, pixi.length, false);
  writeAscii(pixi, 4, "pixi");
  pixi[12] = outChannels;
  for (let c = 0; c < outChannels; c++) pixi[13 + c] = 8;

  const ipcoBoxes: Uint8Array[] = [ispe, pixi];
  const irotCode = exifOrientationToIrotCode(orientation);
  if (irotCode !== undefined) {
    const irot = new Uint8Array(9);
    new DataView(irot.buffer).setUint32(0, 9, false);
    writeAscii(irot, 4, "irot");
    irot[8] = irotCode & 0x03;
    ipcoBoxes.push(irot);
  }
  if (hasAlpha) {
    const urn = "urn:mpeg:hevc:2015:auxid:1\0";
    const auxC = new Uint8Array(12 + urn.length);
    new DataView(auxC.buffer).setUint32(0, auxC.length, false);
    writeAscii(auxC, 4, "auxC");
    writeAscii(auxC, 12, urn);
    ipcoBoxes.push(auxC);
  }

  const ipcoSize = 8 + ipcoBoxes.reduce((s, b) => s + b.length, 0);
  const ipco = new Uint8Array(ipcoSize);
  new DataView(ipco.buffer).setUint32(0, ipcoSize, false);
  writeAscii(ipco, 4, "ipco");
  let ipcoOff = 8;
  for (const b of ipcoBoxes) {
    ipco.set(b, ipcoOff);
    ipcoOff += b.length;
  }

  // ipma: 1 entry (item_ID = 1) associated with properties 1..ipcoBoxes.length
  const ipmaSize = 16 + 2 + 1 + ipcoBoxes.length;
  const ipma = new Uint8Array(ipmaSize);
  const ipmaView = new DataView(ipma.buffer);
  ipmaView.setUint32(0, ipmaSize, false);
  writeAscii(ipma, 4, "ipma");
  ipmaView.setUint32(12, 1, false); // entry_count = 1
  ipmaView.setUint16(16, 1, false); // item_ID = 1
  ipma[18] = ipcoBoxes.length;
  for (let i = 0; i < ipcoBoxes.length; i++) {
    ipma[19 + i] = 0x80 | (i + 1); // essential + 1-based property index
  }

  const iprpSize = 8 + ipco.length + ipma.length;
  const iprp = new Uint8Array(iprpSize);
  new DataView(iprp.buffer).setUint32(0, iprpSize, false);
  writeAscii(iprp, 4, "iprp");
  iprp.set(ipco, 8);
  iprp.set(ipma, 8 + ipco.length);

  // 4e. iloc (FullBox v0, offset_size=4, length_size=4, base_offset_size=0, item_count=2)
  // Each item entry in v0 with base_offset_size=0, 1 extent:
  // item_ID(2) + data_ref_idx(2) + extent_count(2) + extent_offset(4) + extent_length(4) = 14 bytes
  const ilocSize = 16 + 2 * 14;
  const metaSize =
    12 + hdlr.length + pitm.length + iinf.length + iref.length + iprp.length + ilocSize;
  const mdatDataStart = ftyp.length + metaSize + 8; // after mdat 8-byte header

  const iloc = new Uint8Array(ilocSize);
  const ilocView = new DataView(iloc.buffer);
  ilocView.setUint32(0, ilocSize, false);
  writeAscii(iloc, 4, "iloc");
  iloc[12] = 0x44; // offset_size=4, length_size=4
  iloc[13] = 0x00; // base_offset_size=0
  ilocView.setUint16(14, 2, false); // item_count = 2

  // Item 1 (primary image) at mdatDataStart
  ilocView.setUint16(16, 1, false);
  ilocView.setUint16(18, 0, false);
  ilocView.setUint16(20, 1, false);
  ilocView.setUint32(22, mdatDataStart, false);
  ilocView.setUint32(26, primarySize, false);

  // Item 2 (Exif) right after primaryPayload
  const exifOffset = mdatDataStart + primarySize;
  ilocView.setUint16(30, 2, false);
  ilocView.setUint16(32, 0, false);
  ilocView.setUint16(34, 1, false);
  ilocView.setUint32(36, exifOffset, false);
  ilocView.setUint32(40, exifItemPayload.length, false);

  const meta = new Uint8Array(metaSize);
  new DataView(meta.buffer).setUint32(0, metaSize, false);
  writeAscii(meta, 4, "meta");
  let mpos = 12;
  for (const sub of [hdlr, pitm, iinf, iref, iprp, iloc]) {
    meta.set(sub, mpos);
    mpos += sub.length;
  }

  const mdatHeader = new Uint8Array(8);
  new DataView(mdatHeader.buffer).setUint32(0, 8 + primarySize + exifItemPayload.length, false);
  writeAscii(mdatHeader, 4, "mdat");
  const header = new Uint8Array(ftyp.length + meta.length + 8 + POE_PIXEL_MAGIC.length);
  header.set(ftyp);
  header.set(meta, ftyp.length);
  header.set(mdatHeader, ftyp.length + meta.length);
  header.set(POE_PIXEL_MAGIC, ftyp.length + meta.length + 8);
  return {header, suffix: exifItemPayload};
}

export function legacyHeifFixture(img: RgbaImage, options?: Parameters<typeof createHeifContainer>[2]): Uint8Array {
  const compressed = transformBytes(img.data, {direction: "encode", format: "zlib", level: 6});
  const {header, suffix} = createHeifContainer(img, compressed.length, options);
  const out = new Uint8Array(header.length + compressed.length + suffix.length);
  out.set(header);
  out.set(compressed, header.length);
  out.set(suffix, header.length + compressed.length);
  return out;
}

function exifOrientationToIrotCode(orientation: number | undefined): number | undefined {
  if (orientation === 6) return 3; // 90 CW = 270 CCW
  if (orientation === 3) return 2; // 180
  if (orientation === 8) return 1; // 270 CW = 90 CCW
  return undefined;
}
