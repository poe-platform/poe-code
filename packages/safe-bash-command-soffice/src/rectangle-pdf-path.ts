import { formatPdfNumber } from "@poe-code/pdf-ast";
import type { RetainedRectangle } from "./retained-blocks.js";

export function rectanglePdfPath(rectangle: RetainedRectangle, pageHeight: number): string {
  const {x, y, width, height, corners, cornerRadius} = rectangle;
  if (!cornerRadius) {
    let points = corners;
    if (points && rectangle.dash.length) {
      const [origin, first, second] = points;
      // A reflection reverses the polygon, but LibreOffice retains the primitive's
      // dash direction. Keep its transformed midpoint and reverse only traversal.
      if ((first!.x - origin!.x) * (second!.y - origin!.y)
        - (first!.y - origin!.y) * (second!.x - origin!.x) < 0)
        points = [origin!, ...points.slice(1).reverse()];
    }
    return points
      ? points.map(({x, y}, index) => `${formatPdfNumber(x)} ${formatPdfNumber(pageHeight - y)} ${index ? "l" : "m"}`).join("\n") + "\nh"
      : `${[x, pageHeight - y - height, width, height].map(formatPdfNumber).join(" ")} re`;
  }

  const k = 4 * (Math.sqrt(2) - 1) / 3;
  // Existing transformed corners are bottom-left, top-left, top-right, bottom-right,
  // optionally preceded by the dash origin. Map curves into that same plane so
  // rotation and shear affect geometry without scaling the absolute radius.
  const left = corners?.at(-3) ?? {x, y};
  const right = corners?.at(-2) ?? {x: x + width, y};
  const bottom = corners?.at(-4) ?? {x, y: y + height};
  const ux = right.x - left.x, uy = right.y - left.y;
  const vx = bottom.x - left.x, vy = bottom.y - left.y;
  const modelWidth = Math.hypot(ux, uy);
  // Remove rotation and X shear to recover the final model height. The length
  // of the slanted side includes shear and would incorrectly shrink its radius.
  const modelHeight = modelWidth ? Math.abs(ux * vy - uy * vx) / modelWidth : Math.hypot(vx, vy);
  const rx = Math.min(cornerRadius / modelWidth, 0.5) * width;
  const ry = Math.min(cornerRadius / modelHeight, 0.5) * height;
  const reverse = rectangle.dash.length > 0 && (right.x - left.x) * (bottom.y - left.y)
    - (right.y - left.y) * (bottom.x - left.x) < 0;
  const point = (dx: number, dy: number) => {
    // The rounded contour is symmetric about its bottom-midpoint origin.
    // Reflect local x to reverse traversal without moving the transformed shape.
    if (reverse) dx = width - dx;
    return [
      left.x + (right.x - left.x) * dx / width + (bottom.x - left.x) * dy / height,
      pageHeight - (left.y + (right.y - left.y) * dx / width + (bottom.y - left.y) * dy / height)
    ].map(formatPdfNumber).join(" ");
  };
  // LibreOffice traces rounded rectangles rightward from the bottom midpoint.
  return `${point(width / 2, height)} m
${point(width - rx, height)} l
${point(width - rx + k * rx, height)} ${point(width, height - ry + k * ry)} ${point(width, height - ry)} c
${point(width, ry)} l
${point(width, ry - k * ry)} ${point(width - rx + k * rx, 0)} ${point(width - rx, 0)} c
${point(rx, 0)} l
${point(rx - k * rx, 0)} ${point(0, ry - k * ry)} ${point(0, ry)} c
${point(0, height - ry)} l
${point(0, height - ry + k * ry)} ${point(rx - k * rx, height)} ${point(rx, height)} c
h`;
}
