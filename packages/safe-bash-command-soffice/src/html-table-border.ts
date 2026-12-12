export interface HtmlTableBorder {width: number; color: string; style: "single" | "double"}

/** Writer's HTML column borders share the outer style; row rules are hairlines. */
export function* htmlTableBorderLines(border: HtmlTableBorder, left: number, top: number, width: number, height: number, columns: number, first: boolean, last: boolean, columnWidths?: readonly number[]) {
  const half = border.width / 2;
  const bottom = top - height + (last ? half : 0), right = left + width;
  if (first) top -= half;
  const stroke = {
    r: parseInt(border.color.slice(0, 2), 16) / 255,
    g: parseInt(border.color.slice(2, 4), 16) / 255,
    b: parseInt(border.color.slice(4, 6), 16) / 255
  };
  const line = (x1: number, y1: number, x2: number, y2: number, strokeWidth: number) => ({x1, y1, x2, y2, strokeWidth, stroke});
  if (!first) yield line(left - half, top, right + half, top, 0.1);
  if (border.style === "single") {
    if (first) yield line(left - half, top, right + half, top, border.width);
    if (last) yield line(left - half, bottom, right + half, bottom, border.width);
    let x = left;
    for (let column = 0; column <= columns; column++) {
      yield line(x, bottom - (last ? half : 0), x, top + (first ? half : 0), border.width);
      x += columnWidths?.[column] ?? width / columns;
    }
    return;
  }
  const band = border.width / 3;
  if (first) yield line(left - half, top + band, right + half, top + band, band);
  if (last) yield line(left - half, bottom - band, right + half, bottom - band, band);
  let x = left;
  for (let column = 0; column < columns; column++) {
    const next = x + (columnWidths?.[column] ?? width / columns);
    // Split the inner horizontal band at every column so it meets the two
    // vertical bands without painting across their gap at a T junction.
    if (first) yield line(x + band / 2, top - band, next - band / 2, top - band, band);
    if (last) yield line(x + band / 2, bottom + band, next - band / 2, bottom + band, band);
    x = next;
  }
  x = left;
  for (let column = 0; column <= columns; column++) {
    for (const side of [-1, 1]) {
      const outside = column === 0 && side === -1 || column === columns && side === 1;
      const extension = outside ? half : -band / 2;
      yield line(x + side * band, bottom - (last ? extension : 0), x + side * band, top + (first ? extension : 0), band);
    }
    x += columnWidths?.[column] ?? width / columns;
  }
}
