import type { PdfRect } from "../ast.js";
import { textDirection, type PdfTextGeometry } from "./text-glyphs.js";

export function textFlowDirection(glyph: PdfTextGeometry, preserveMirroredOrder = false) {
  const direction = textDirection(glyph, preserveMirroredOrder);
  // Diagonal glyphs use a snapped axis for word grouping, but their fragments
  // still form separate flows in displayed coordinates.
  return direction.diagonal ? { ...direction, ux: 1, uy: 0, normal: glyph.baselineY } : direction;
}

/** Express displayed bounds along the writing direction and its normal. */
export function textFlowBox([x0, y0, x1, y1]: PdfRect, { ux, uy }: { ux: number; uy: number }): PdfRect {
  return [
    Math.min(x0 * ux, x1 * ux) + Math.min(y0 * uy, y1 * uy),
    Math.min(-x0 * uy, -x1 * uy) + Math.min(y0 * ux, y1 * ux),
    Math.max(x0 * ux, x1 * ux) + Math.max(y0 * uy, y1 * uy),
    Math.max(-x0 * uy, -x1 * uy) + Math.max(y0 * ux, y1 * ux),
  ];
}

/** Reading-order blocks share a flow across paragraph and font changes. Keep
 * columns, upward jumps, larger headings and gaps over 2.5 em separate. */
export function continuesTextFlow(previous: PdfRect, previousFontSize: number, next: PdfRect, nextFontSize: number): boolean {
  return nextFontSize <= previousFontSize
    && next[3] < previous[3]
    && previous[1] - next[3] <= 2.5 * previousFontSize
    && next[0] <= previous[2] && next[2] >= previous[0];
}
