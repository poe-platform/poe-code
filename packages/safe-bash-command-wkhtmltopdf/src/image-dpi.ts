import { encodePngSteps, type PdfMemoryBudget, type RgbaBitmap } from "@poe-code/pdf-ast";
import { WkhtmltopdfError } from "./errors.js";

export function* limitImageDpiSteps(
  bitmap: RgbaBitmap, displayWidth: number, displayHeight: number, dpi: number,
  signal: AbortSignal, budget: { work: number; bytes: number }, memoryBudget?: PdfMemoryBudget,
): Generator<void, Uint8Array | undefined, void> {
  const width = Math.min(bitmap.width, Math.max(1, Math.floor(displayWidth * dpi / 72)));
  const height = Math.min(bitmap.height, Math.max(1, Math.floor(displayHeight * dpi / 72)));
  if (width === bitmap.width && height === bitmap.height) return;
  // A source pixel can overlap at most two output pixels on either axis.
  const requiredWork = (bitmap.width + width) * (bitmap.height + height);
  const requiredBytes = 65536 + width * height * 16;
  if (requiredWork > budget.work || requiredBytes > budget.bytes) {
    throw new WkhtmltopdfError("LIMIT_EXCEEDED", "Image resampling limit exceeded");
  }
  budget.work -= requiredWork;
  budget.bytes -= requiredBytes;
  // RGBA output, encoder scanlines/compression buffers and the retained PNG.
  memoryBudget?.reserve(requiredBytes);
  const data = new Uint8Array(width * height * 4);
  const scaleX = bitmap.width / width, scaleY = bitmap.height / height;
  let work = 0;
  for (let y = 0; y < height; y++) {
    const top = y * scaleY, bottom = (y + 1) * scaleY;
    for (let x = 0; x < width; x++) {
      const left = x * scaleX, right = (x + 1) * scaleX;
      let red = 0, green = 0, blue = 0, alpha = 0;
      // Area averaging preserves fine detail; premultiplied alpha prevents
      // invisible source colors from bleeding into translucent edge pixels.
      for (let sy = Math.floor(top); sy < Math.ceil(bottom); sy++) {
        const weightY = Math.min(bottom, sy + 1) - Math.max(top, sy);
        for (let sx = Math.floor(left); sx < Math.ceil(right); sx++) {
          if (work++ % 4096 === 0) { yield; signal.throwIfAborted(); }
          const offset = (sy * bitmap.width + sx) * 4;
          const weight = weightY * (Math.min(right, sx + 1) - Math.max(left, sx));
          const a = bitmap.data[offset + 3]! * weight;
          red += bitmap.data[offset]! * a;
          green += bitmap.data[offset + 1]! * a;
          blue += bitmap.data[offset + 2]! * a;
          alpha += a;
        }
      }
      const offset = (y * width + x) * 4;
      if (alpha > 0) {
        data[offset] = Math.round(red / alpha);
        data[offset + 1] = Math.round(green / alpha);
        data[offset + 2] = Math.round(blue / alpha);
      }
      data[offset + 3] = Math.round(alpha / (scaleX * scaleY));
    }
  }
  return yield* encodePngSteps({ width, height, data });
}
