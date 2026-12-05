import { sha1 } from "safe-bash-checksum-engine/sha1";
import { snapshotSequence } from "./numeric-index.js";
import { archiveSettings, InputTypeError, InvalidValueError, type ArchiveContext } from "./archive.js";
import { Emu, Inches, isLength, plainLength, type Length } from "./formatting-values.js";
import { characterizeRasterHeader, type RasterHeader } from "./raster-header.js";
import { acquireImageModelInput, type ImageModelContext, type ImageModelInput, type ImageModelAcquisition } from "./image-model-input.js";
import { asciiKey } from "./part-uri.js";
import type { DocxLength } from "./operation-types.js";
export { acquireImageModelInput, type ImageModelContext, type ImageModelInput } from "./image-model-input.js";
const imageAdmission = Symbol("image admission");
/** Internal value import rebinds admission and reads to the destination budget. */
export const copyImageForOwner = Symbol("copy-image-for-owner");

function imageSha1(bytes: Uint8Array, context: ArchiveContext): string {
  const { budget } = archiveSettings(context), padded = Math.ceil((bytes.length + 9) / 64) * 64;
  budget.charge("retainedBytes", padded + 80 * 4 + 256); budget.charge("work", padded * 8);
  // Keep the established conservative budget while Rust hashes bounded slices.
  const hash = sha1.create();
  try {
    for (let offset = 0; offset < bytes.length; offset += 65536) {
      budget.check("work", 0);
      hash.update(bytes.subarray(offset, offset + 65536));
    }
    return Array.from(hash.digest(), byte => byte.toString(16).padStart(2, "0")).join("");
  } finally { hash.destroy(); }
}

/** Immutable admitted image metadata, independent of document mutation authority. */
export class Image {
  readonly #bytes: Uint8Array;
  readonly #header: RasterHeader;
  readonly #context: ArchiveContext;
  readonly filename: string;
  readonly ext: string;
  readonly sha1: string;
  private constructor(acquired: ImageModelAcquisition, token: symbol) {
    if (token !== imageAdmission) throw new InputTypeError("Image values require an always-async admission factory.");
    this.#context = acquired.context; const { budget } = archiveSettings(this.#context); budget.charge("embeddedMediaBytes", acquired.bytes.length);
    this.#bytes = acquired.bytes; this.#header = characterizeRasterHeader(this.#bytes, this.#context);
    const extension = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/bmp": "bmp", "image/tiff": "tiff" }[this.#header.mime];
    this.filename = acquired.filename ?? "image." + extension;
    const dot = this.filename.lastIndexOf("."); this.ext = dot < 0 ? "" : this.filename.slice(dot + 1);
    const assertion = ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", tif: "image/tiff", tiff: "image/tiff" } as Record<string, string>)[asciiKey(this.ext)];
    if (assertion && assertion !== this.#header.mime) throw new InvalidValueError("Image filename suffix conflicts with its byte signature.");
    this.sha1 = imageSha1(this.#bytes, this.#context); Object.freeze(this);
  }
  static async from_blob(blob: Uint8Array, context?: ImageModelContext): Promise<Image> {
    if (!(blob instanceof Uint8Array)) throw new InputTypeError("Expected image bytes.");
    return new Image(await acquireImageModelInput(blob, context), imageAdmission);
  }
  static async from_file(input: ImageModelInput, context?: ImageModelContext): Promise<Image> {
    if (input && typeof input === "object" && Object.hasOwn(input, "kind")) throw new InputTypeError("Primary image input requires bytes, a byte source or an explicit path.");
    return new Image(await acquireImageModelInput(input, context), imageAdmission);
  }
  static async [copyImageForOwner](image: Image, context: ImageModelContext): Promise<Image> {
    const acquired = await acquireImageModelInput(image.blob, context);
    return new Image({ ...acquired, filename: image.filename }, imageAdmission);
  }
  get blob(): Uint8Array { const { budget } = archiveSettings(this.#context); budget.charge("retainedBytes", this.#bytes.length); budget.charge("work", this.#bytes.length); return new Uint8Array(this.#bytes); }
  get content_type(): RasterHeader["mime"] { return this.#header.mime; }
  get px_width(): number { return this.#header.pixelWidth; }
  get px_height(): number { return this.#header.pixelHeight; }
  get horz_dpi(): number { return this.#header.horizontalDpi ?? 72; }
  get vert_dpi(): number { return this.#header.verticalDpi ?? 72; }
  get width(): Length { const value = Inches(this.px_width / this.horz_dpi); if (value.emu <= 0) throw new InvalidValueError("Native image width must round to positive EMUs."); return value; }
  get height(): Length { const value = Inches(this.px_height / this.vert_dpi); if (value.emu <= 0) throw new InvalidValueError("Native image height must round to positive EMUs."); return value; }
  scaled_dimensions(width?: number | Length | DocxLength | null, height?: number | Length | DocxLength | null): readonly [Length, Length] {
    const convert = (value: number | Length | DocxLength | null | undefined): number | null => {
      if (value === null || value === undefined) return null;
      if (typeof value === "number") { if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) throw new InvalidValueError("Image dimensions must be finite safe EMUs."); return Emu(value).emu; }
      const length = isLength(value) ? plainLength(value) : value;
      if (!length || typeof length !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(length)) || !Object.hasOwn(length, "value") || !Object.hasOwn(length, "unit") || Reflect.ownKeys(length).some(key => typeof key !== "string" || !["value", "unit"].includes(key) || !("value" in Object.getOwnPropertyDescriptor(length, key)!))) throw new InputTypeError("Expected a shared length value.");
      if (typeof length.value !== "number" || typeof length.unit !== "string") throw new InputTypeError("Image lengths require a numeric value and an explicit unit.");
      if (!Number.isFinite(length.value)) throw new InvalidValueError("Image dimensions must be finite.");
      const units = { emu: 1, in: 914400, cm: 360000, mm: 36000, pt: 12700, twip: 635 };
      if (!Object.hasOwn(units, length.unit)) throw new InvalidValueError("Unknown image dimension unit.");
      const converted = length.value * units[length.unit];
      if (!Number.isFinite(converted) || Math.abs(converted) > Number.MAX_SAFE_INTEGER) throw new InvalidValueError("Image dimensions must fit safe EMUs.");
      return Emu(converted).emu;
    };
    const explicitWidth = convert(width), explicitHeight = convert(height), nativeWidth = this.px_width / this.horz_dpi * 914400, nativeHeight = this.px_height / this.vert_dpi * 914400;
    let x = explicitWidth ?? nativeWidth, y = explicitHeight ?? nativeHeight;
    if (explicitWidth === null && explicitHeight !== null) x = explicitHeight * (nativeWidth / nativeHeight);
    if (explicitHeight === null && explicitWidth !== null) y = explicitWidth * (nativeHeight / nativeWidth);
    const result = [Emu(x), Emu(y)] as const;
    if (result.some(value => value.emu <= 0)) throw new InvalidValueError("Image dimensions must be positive EMUs.");
    return snapshotSequence(result) as readonly [Length, Length];
  }
}
