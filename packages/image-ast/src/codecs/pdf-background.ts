import type { RgbaColor } from "../ast.js";

/** Opaque backgrounds are painted by the renderer; translucent ones go behind its straight RGBA pixels. */
export function compositePdfBackground(pixels: Uint8Array, background: RgbaColor): void {
  if (background.a === 0 || background.a === 255) return;
  for (let at = 0; at < pixels.length; at += 4) {
    const alpha = pixels[at + 3]! / 255;
    const behind = (1 - alpha) * background.a / 255;
    const combined = alpha + behind;
    pixels[at] = Math.round((pixels[at]! * alpha + background.r * behind) / combined);
    pixels[at + 1] = Math.round((pixels[at + 1]! * alpha + background.g * behind) / combined);
    pixels[at + 2] = Math.round((pixels[at + 2]! * alpha + background.b * behind) / combined);
    pixels[at + 3] = Math.round(combined * 255);
  }
}
