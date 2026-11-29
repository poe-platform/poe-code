import type { PdfRect } from "../ast.js";

/** Reading-order blocks share a flow across paragraph and font changes. Keep
 * columns, upward jumps, larger headings and gaps over 2.5 em separate. */
export function continuesTextFlow(previous: PdfRect, previousFontSize: number, next: PdfRect, nextFontSize: number): boolean {
  return nextFontSize <= previousFontSize
    && next[3] < previous[3]
    && previous[1] - next[3] <= 2.5 * previousFontSize
    && next[0] <= previous[2] && next[2] >= previous[0];
}
