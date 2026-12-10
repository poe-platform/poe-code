import type { PdfRect } from "../ast.js";

/** Reading-order blocks share a flow across paragraph and font changes. Keep
 * columns, upward jumps, larger headings and gaps over 2.5 em separate. */
export function continuesTextFlow(previous: PdfRect, previousFontSize: number, next: PdfRect, nextFontSize: number,
  transform?: readonly [number, number, number, number, number, number]): boolean {
  const continues = () => nextFontSize <= previousFontSize
    && next[3] < previous[3]
    && previous[1] - next[3] <= 2.5 * previousFontSize
    && next[0] <= previous[2] && next[2] >= previous[0];
  // The text transform may cancel content rotation, leaving upright displayed boxes.
  if (continues()) return true;
  if (transform && transform[0] !== 1) {
    // Undo the page quarter-turn, preserving text's own rotation. Translation
    // cancels when comparing the two rectangles.
    const [a, b, c, d] = transform;
    const unrotate = ([x0, y0, x1, y1]: PdfRect): PdfRect => [
      Math.min(d * x0 - c * y0, d * x1 - c * y1),
      Math.min(a * y0 - b * x0, a * y1 - b * x1),
      Math.max(d * x0 - c * y0, d * x1 - c * y1),
      Math.max(a * y0 - b * x0, a * y1 - b * x1),
    ];
    previous = unrotate(previous); next = unrotate(next);
  }
  return continues();
}
