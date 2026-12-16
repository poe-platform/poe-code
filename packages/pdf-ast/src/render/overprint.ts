import type { PdfRgbColor } from "../ast.js";
import { createDeviceColorTransform, type PdfColorProfiles } from "../content/icc-color.js";
import { DeviceCmykCS } from "../vendor/pdfjs-fonts.mjs";

const cmyk = new DeviceCmykCS();
export const inkSurfaces = new WeakMap<Uint8Array, {
  inks: Uint8Array;
  valid: Uint8Array;
  transform: ReturnType<typeof createDeviceColorTransform>;
}>();

export function createInkSurface(rgba: Uint8Array, profiles?: PdfColorProfiles): void {
  inkSurfaces.set(rgba, { inks: new Uint8Array(rgba.length), valid: new Uint8Array(rgba.length / 4), transform: createDeviceColorTransform("DeviceCMYK", profiles) });
}

/** Preserve zero process components in OPM 1, replacing all four in OPM 0.
 * The ink buffer is bounded by the current raster window, never by page size. */
export function compositeInks(rgba: Uint8Array, at: number, color: PdfRgbColor, alpha: number, blendMode?: string): boolean {
  const surface = inkSurfaces.get(rgba);
  if (!surface) return false;
  const pixel = at / 4;
  if (!color.cmyk || (blendMode && blendMode !== "Normal" && blendMode !== "Compatible")) {
    surface.valid[pixel] = 0;
    return false;
  }
  const { inks, valid, transform } = surface;
  if (!valid[pixel]) {
    const r = rgba[at]! / 255, g = rgba[at + 1]! / 255, b = rgba[at + 2]! / 255;
    const k = rgba[at + 3] ? 1 - Math.max(r, g, b) : 0;
    inks[at] = k === 1 ? 0 : Math.round((1 - r - k) / (1 - k) * 255);
    inks[at + 1] = k === 1 ? 0 : Math.round((1 - g - k) / (1 - k) * 255);
    inks[at + 2] = k === 1 ? 0 : Math.round((1 - b - k) / (1 - k) * 255);
    inks[at + 3] = Math.round(k * 255);
    valid[pixel] = 1;
  }
  const mask = color.overprintMask ?? 15;
  for (let channel = 0; channel < 4; channel++) {
    if (mask & (1 << channel)) inks[at + channel] = Math.round((color.cmyk[channel] ?? 0) * 255 * alpha + inks[at + channel]! * (1 - alpha));
  }
  const components = [inks[at]! / 255, inks[at + 1]! / 255, inks[at + 2]! / 255, inks[at + 3]! / 255];
  const rgb = transform ? transform(components).map(value => Math.round(value * 255)) : cmyk.getRgb(components, 0);
  rgba[at] = rgb[0]!; rgba[at + 1] = rgb[1]!; rgba[at + 2] = rgb[2]!;
  rgba[at + 3] = Math.round((alpha + rgba[at + 3]! / 255 * (1 - alpha)) * 255);
  return true;
}
