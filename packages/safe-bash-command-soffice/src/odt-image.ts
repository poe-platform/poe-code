import {odtLength} from "./odt-length.js";
import type {ImageMetadata} from "@poe-code/image-ast";
import type {RetainedImage} from "./retained-blocks.js";

/** ODF clips the natural bitmap in physical units before fitting its frame. */
export function odtImageCrop(clip: string, metadata: Pick<ImageMetadata, "width" | "height" | "resolution">): RetainedImage["crop"] {
  clip = clip.trim();
  if (clip === "auto") return undefined;
  if (clip.length > 280 || !clip.startsWith("rect(") || !clip.endsWith(")")) throw new Error("Invalid ODT image crop");
  const values = clip.slice(5, -1).replaceAll(",", " ").replaceAll("\t", " ").replaceAll("\r", " ").replaceAll("\n", " ").split(" ").filter(Boolean);
  if (values.length !== 4) throw new Error("Invalid ODT image crop");
  const [top, right, bottom, left] = values.map(value => odtLength(value));
  // Match Writer's 96 dpi fallback for bitmaps without physical resolution.
  const resolution = metadata.resolution;
  const inches = resolution?.unit === "inch" ? 1 : resolution?.unit === "cm" ? 2.54 : resolution?.unit === "meter" ? 0.0254 : 0;
  const width = metadata.width * 72 / (inches && resolution!.x > 0 ? resolution!.x * inches : 96);
  const height = metadata.height * 72 / (inches && resolution!.y > 0 ? resolution!.y * inches : 96);
  const crop: NonNullable<RetainedImage["crop"]> = [left! / width * 100000, top! / height * 100000, right! / width * 100000, bottom! / height * 100000];
  if (crop.some(edge => !Number.isFinite(edge)) || crop[0] + crop[2] >= 100000 || crop[1] + crop[3] >= 100000)
    throw new Error("Invalid ODT image crop: empty source rectangle");
  return crop.some(edge => edge !== 0) ? crop : undefined;
}

/** ODF package references never grant access to host files or remote URLs. */
export function odtImagePath(href: string | undefined): string {
  if (!href || href.length > 4096) throw new Error("Invalid ODT image reference");
  let path: string;
  try { path = decodeURIComponent(href); } catch { throw new Error("Invalid ODT image reference"); }
  while (path.startsWith("./")) path = path.slice(2);
  if (!path || path.startsWith("/") || path.includes(":") || path.includes("\\") || path.includes("\0") || path.includes("?") || path.includes("#") || path.split("/").some(part => part === ".."))
    throw new Error("Invalid ODT image reference: expected a package resource");
  return path;
}

export function odtImagePlacement(width: string | undefined, height: string | undefined, anchor: string | undefined, x: string | undefined, y: string | undefined, anchorPageNumber?: string) {
  const size = {width: odtLength(width), height: odtLength(height)};
  if (size.width <= 0 || size.height <= 0) throw new Error("Invalid ODT image dimensions");
  if (anchor !== undefined && anchor !== "as-char" && anchor !== "page") throw new Error("Unsupported ODT image anchor");
  const pageNumber = anchor === "page" && anchorPageNumber !== undefined ? Number(anchorPageNumber) : 0;
  if (!Number.isSafeInteger(pageNumber) || pageNumber < 0) throw new Error("Invalid ODT image anchor page number");
  return {...size, pagePosition: anchor === "page" ? {x: odtLength(x ?? "0pt"), y: odtLength(y ?? "0pt"), ...(pageNumber ? {pageNumber} : {})} : undefined};
}

export type OdtImageMargins = {left?: number; top?: number; right?: number; bottom?: number};

/** Writer quantizes transparency to a byte, then truncates PDF transparency percent. */
export function odtPictureOpacity(value: string | undefined): number {
  if (value === undefined) return 1;
  value = value.trim();
  const percent = value.endsWith("%") && value.slice(0, -1).trim() ? Number(value.slice(0, -1)) : NaN;
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) throw new Error("Invalid ODT picture opacity");
  const transparency = Math.round(Math.trunc(100 - percent) * 2.55);
  return (100 - Math.trunc(transparency * 100 / 255)) / 100;
}

export function odtGraphicMargins(attributes: ReadonlyMap<string, string>, property: "margin" | "padding" = "margin"): OdtImageMargins {
  const margins: OdtImageMargins = {};
  for (const side of ["left", "top", "right", "bottom"] as const) {
    const value = attributes.get(`${property}-${side}`) ?? attributes.get(property);
    if (value !== undefined) margins[side] = odtLength(value);
  }
  return margins;
}

/** Writer's integer luminance, applied to decoded RGBA without changing alpha. */
export function grayscalePicturePixels(bytes: Uint8Array): void {
  for (let pixel = 0; pixel < bytes.length; pixel += 4) {
    const gray = (bytes[pixel]! * 77 + bytes[pixel + 1]! * 151 + bytes[pixel + 2]! * 28) >> 8;
    bytes[pixel] = bytes[pixel + 1] = bytes[pixel + 2] = gray;
  }
}

export function odtImageBlue(value: string | undefined): number {
  if (value === undefined) return 0;
  const text = value.trim(), percent = Number(text.slice(0, -1));
  if (!text.endsWith("%") || !text.slice(0, -1).trim() || !Number.isFinite(percent) || percent < -100 || percent > 100)
    throw new Error("Invalid ODT picture blue adjustment");
  return percent;
}

/** Signed ODF blue offset; red, green and alpha remain unchanged. */
export function bluePicturePixels(bytes: Uint8Array, percent: number): void {
  const offset = percent * 2.55;
  for (let pixel = 2; pixel < bytes.length; pixel += 4)
    bytes[pixel] = Math.max(0, Math.min(255, Math.round(bytes[pixel]! + offset)));
}

/** Writer's watermark picture mode: +50% brightness and -70% contrast. */
export function watermarkPicturePixels(bytes: Uint8Array): void {
  const slope = (128 - 1.27 * 70) / 128;
  for (let pixel = 0; pixel < bytes.length; pixel += 4)
    for (let channel = 0; channel < 3; channel++)
      bytes[pixel + channel] = Math.min(255, Math.round((bytes[pixel + channel]! - 128) * slope + 128 + 2.55 * 50));
}

/** Writer's default mono threshold is 128; authored bilevel thresholds override it. */
export function monochromePicturePixels(bytes: Uint8Array, threshold = 128): void {
  for (let pixel = 0; pixel < bytes.length; pixel += 4) {
    const gray = (bytes[pixel]! * 77 + bytes[pixel + 1]! * 151 + bytes[pixel + 2]! * 28) >> 8;
    bytes[pixel] = bytes[pixel + 1] = bytes[pixel + 2] = gray < threshold ? 0 : 255;
  }
}

/** ODF stores gamma as a percentage: 100% is the identity exponent. */
export function odtImageGamma(value: string | undefined): number {
  value = value?.trim();
  const gamma = value?.endsWith("%") ? Number(value.slice(0, -1)) / 100 : NaN;
  return Number.isFinite(gamma) && gamma > 0 ? gamma : 1;
}

/** Apply to clamped RGB channels before inversion, leaving alpha unchanged. */
export function gammaPicturePixels(bytes: Uint8Array, gamma: number): void {
  const channels = Uint8Array.from({length: 256}, (_, value) => Math.round((value / 255) ** (1 / gamma) * 255));
  for (let pixel = 0; pixel < bytes.length; pixel += 4)
    for (let channel = 0; channel < 3; channel++) bytes[pixel + channel] = channels[bytes[pixel + channel]!]!;
}
