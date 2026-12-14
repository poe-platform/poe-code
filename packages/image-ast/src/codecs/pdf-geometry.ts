import type { SharpInputOptions } from "../ast.js";

/** Match the PDF renderer's box intersection, pixel rounding and rotation without rasterizing. */
export function pdfImageDimensions(
  { mediaBox, cropBox, rotation, userUnit = 1 }: {
    readonly mediaBox: readonly number[];
    readonly cropBox: readonly number[];
    readonly rotation: number;
    readonly userUnit?: number;
  },
  options?: Pick<SharpInputOptions, "density" | "densityY" | "useCropBox">
): { width: number; height: number } {
  const x0 = Math.min(mediaBox[0]!, mediaBox[2]!), y0 = Math.min(mediaBox[1]!, mediaBox[3]!);
  const mediaWidth = Math.abs(mediaBox[2]! - mediaBox[0]!), mediaHeight = Math.abs(mediaBox[3]! - mediaBox[1]!);
  const density = options?.density ?? 72, densityY = options?.densityY ?? density;
  const quarter = rotation === 90 || rotation === 270;
  const xDpi = quarter ? densityY : density, yDpi = quarter ? density : densityY;
  const round = densityY === density ? Math.round : Math.ceil;
  const extent = (points: number, dpi: number) => round(points * userUnit * dpi / 72);
  let width = Math.max(1, extent(mediaWidth, xDpi)), height = Math.max(1, extent(mediaHeight, yDpi));
  if (options?.useCropBox && cropBox.every(Number.isFinite)) {
    const left = Math.max(0, Math.min(cropBox[0]!, cropBox[2]!) - x0);
    const bottom = Math.max(0, Math.min(cropBox[1]!, cropBox[3]!) - y0);
    const right = Math.min(mediaWidth, Math.max(cropBox[0]!, cropBox[2]!) - x0);
    const top = Math.min(mediaHeight, Math.max(cropBox[1]!, cropBox[3]!) - y0);
    if (right > left && top > bottom) {
      const x = Math.max(0, Math.min(width - 1, Math.round(left * userUnit * xDpi / 72)));
      const y = Math.max(0, Math.min(height - 1, Math.round((mediaHeight - top) * userUnit * yDpi / 72)));
      const cropWidth = extent(right - left, xDpi), cropHeight = extent(top - bottom, yDpi);
      width = cropWidth > 0 ? Math.max(1, Math.min(width - x, cropWidth)) : width - x;
      height = cropHeight > 0 ? Math.max(1, Math.min(height - y, cropHeight)) : height - y;
    }
  }
  return quarter ? { width: height, height: width } : { width, height };
}
