import { jpegSourceHash } from "./jpeg-source.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { PdfDocument, PdfImageHandle } from "@poe-code/pdf-ast";
import { loadPdf } from "../pdf-runtime.js";
import { PngPalette } from "./png-palette.js";
import type { RgbaImage } from "../ast.js";

/** Scan current pixels before selecting a PDF image representation. */
export class PdfPixels {
  readonly gray: boolean;
  readonly icc: Uint8Array | undefined;
  alpha = false;
  palette: PngPalette | undefined;
  private binary = true;
  readonly hash;
  constructor(private readonly image: Pick<RgbaImage, "width" | "space" | "channels" | "hasAlpha" | "isPalette" | "pngPalette" | "icc" | "exif" | "xmp" | "properties">, jpeg: boolean) {
    this.gray = image.space === "b-w" || image.space === "grey16" || image.channels === 1 || image.channels === 2;
    // The backing samples are gray or RGB, including CMYK sources decoded to RGBA.
    // Never label those samples with an incompatible ICC component space.
    const profileSpace = image.icc && new TextDecoder().decode(image.icc.subarray(16, 20));
    this.icc = profileSpace === (this.gray ? "GRAY" : "RGB ") ? image.icc : undefined;
    const original = image.pngPalette;
    this.palette = !this.gray && (image.isPalette || original) ? new PngPalette(original ? { ...original, depth: 8 } : undefined) : undefined;
    this.hash = jpeg ? jpegSourceHash(image) : undefined;
  }
  scan(bytes: Uint8Array): void {
    this.hash?.update(bytes);
    for (let i = 3; i < bytes.length; i += 4) if (this.image.hasAlpha && bytes[i] !== 255) this.alpha = true;
    if (this.gray && this.binary) for (let i = 0; i < bytes.length; i += 4) {
      if ((bytes[i] !== 0 && bytes[i] !== 255) || bytes[i + 1] !== bytes[i] || bytes[i + 2] !== bytes[i]) { this.binary = false; break; }
    }
    if (this.palette && !this.palette.add(bytes)) this.palette = undefined;
  }
  matchesJpeg(pixelHash: string): boolean { return !!this.hash && bytesToHex(this.hash.digest()) === pixelHash; }
  get bilevel(): boolean { return this.gray && this.binary && !this.alpha; }
  samples(bytes: Uint8Array, alpha: boolean): Uint8Array {
    if (!alpha && this.bilevel) {
      // Calls start on a row or byte boundary; each row has its own padding.
      const count = bytes.length / 4, width = this.image.width, stride = Math.ceil(width / 8);
      const raw = new Uint8Array(Math.floor(count / width) * stride + Math.ceil((count % width) / 8));
      for (let i = 0; i < count; i++) if (bytes[i * 4] === 255) raw[Math.floor(i / width) * stride + Math.floor(i % width / 8)]! |= 1 << (7 - i % width % 8);
      return raw;
    }
    if (!alpha && this.palette) {
      if (this.palette.depth !== 8) this.palette = new PngPalette({ bytes: this.palette.bytes, depth: 8, ...(this.palette.transparency ? { transparency: this.palette.transparency } : {}) });
      return this.palette.pack(bytes);
    }
    const channels = alpha || this.gray ? 1 : 3, raw = new Uint8Array(bytes.length / 4 * channels);
    for (let i = 0; i < bytes.length / 4; i++) for (let c = 0; c < channels; c++) raw[i * channels + c] = bytes[i * 4 + (alpha ? 3 : c)]!;
    return raw;
  }
}

export function embedPdfImage(document: PdfDocument, image: RgbaImage): PdfImageHandle {
  const { cosArray, cosDict, cosName, cosNumber, cosStream, cosString } = loadPdf();
  const source = image.jpegSource;
  const data = image.data16 ? Uint8Array.from(image.data16, value => Math.round(value / 257)) : image.data;
  const pixels = new PdfPixels(image, !!source);
  let jpeg: typeof source;
  try {
    pixels.scan(data);
    jpeg = source && source.width === image.width && source.height === image.height && source.space === image.space && !pixels.alpha && pixels.matchesJpeg(source.pixelHash) ? source : undefined;
  } finally { pixels.hash?.destroy(); }
  const dictionary = { Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(image.width), Height: cosNumber(image.height), BitsPerComponent: cosNumber(8) };
  const mask = pixels.alpha ? document.cos.allocateObject(cosStream(pixels.samples(data, true), { dict: cosDict({ ...dictionary, ColorSpace: cosName("DeviceGray") }), compress: true })) : undefined;
  const colors = pixels.palette?.bytes;
  const alternate = cosName(pixels.gray ? "DeviceGray" : "DeviceRGB");
  const base = pixels.icc ? cosArray([cosName("ICCBased"), document.cos.allocateObject(cosStream(pixels.icc, { dict: cosDict({ N: cosNumber(pixels.gray ? 1 : 3), Alternate: alternate }), compress: true }))]) : alternate;
  const colorSpace = colors ? cosArray([cosName("Indexed"), base, cosNumber(colors.length / 3 - 1), cosString(colors)]) : base;
  const xobjectRef = document.cos.allocateObject(cosStream(jpeg ? jpeg.bytes : pixels.samples(data, false), { dict: cosDict({ ...dictionary, BitsPerComponent: cosNumber(!jpeg && pixels.bilevel ? 1 : 8), ColorSpace: colorSpace, ...(mask ? { SMask: mask } : {}), ...(jpeg ? { Filter: cosName("DCTDecode") } : {}) }), compress: !jpeg }));
  return { xobjectRef, width: image.width, height: image.height };
}
