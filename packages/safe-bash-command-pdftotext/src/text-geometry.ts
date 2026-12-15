import type { ExtractTextOptions, PdfRect } from "@poe-code/pdf-ast";

/** Poppler reports unrotated page sizes but extracts in displayed coordinates. */
export function textPageGeometry(mediaBox: PdfRect, rotation: number, cropBox?: PdfRect) {
  const box = cropBox ?? mediaBox;
  const x0 = Math.min(box[0], box[2]), y0 = Math.min(box[1], box[3]);
  const x1 = Math.max(box[0], box[2]), y1 = Math.max(box[1], box[3]);
  const reportedWidth = x1 - x0, reportedHeight = y1 - y0;
  const sideways = rotation === 90 || rotation === 270;
  const textTransform: NonNullable<ExtractTextOptions["textTransform"]> = rotation === 90 ? [0, -1, 1, 0, -y0, x1]
    : rotation === 180 ? [-1, 0, 0, -1, x1, y1]
    : rotation === 270 ? [0, 1, -1, 0, y1, -x0] : [1, 0, 0, 1, -x0, -y0];
  const [a, b, c, d, e, f] = textTransform;
  const left = a * mediaBox[0] + c * mediaBox[1] + e, right = a * mediaBox[2] + c * mediaBox[3] + e;
  const bottom = b * mediaBox[0] + d * mediaBox[1] + f, top = b * mediaBox[2] + d * mediaBox[3] + f;
  const pageBounds: PdfRect = [Math.min(left, right), Math.min(bottom, top), Math.max(left, right), Math.max(bottom, top)];
  return { textTransform, pageBounds, reportedWidth, reportedHeight,
    width: sideways ? reportedHeight : reportedWidth, height: sideways ? reportedWidth : reportedHeight };
}

/** Select baseline advances before grouping ordinary text into words. */
export function ordinaryTextBounds(
  geometry: ReturnType<typeof textPageGeometry>,
  args: { resolution: number; cropX?: number; cropY?: number; cropW?: number; cropH?: number }
): PdfRect {
  const bounds = geometry.pageBounds;
  if (args.cropX === undefined && args.cropY === undefined && args.cropW === undefined && args.cropH === undefined) return bounds;
  const scale = args.resolution / 72;
  const left = (args.cropX ?? 0) / scale, top = geometry.height - (args.cropY ?? 0) / scale;
  const right = args.cropW !== undefined && args.cropW > 0 ? left + args.cropW / scale : geometry.width;
  const bottom = args.cropH !== undefined && args.cropH > 0 ? top - args.cropH / scale : 0;
  const x0 = Math.max(bounds[0], left), y0 = Math.max(bounds[1], bottom);
  const x1 = Math.min(bounds[2], right), y1 = Math.min(bounds[3], top);
  // PDF AST accepts either rectangle orientation. Represent an empty
  // intersection outside all finite glyphs instead of reversing its edges.
  return x0 > x1 || y0 > y1 ? [Infinity, Infinity, Infinity, Infinity] : [x0, y0, x1, y1];
}
