import type { DocBlock } from "./html.js";
import { docxRunWidth } from "./docx-run-size.js";

export function htmlTableWidths(value: string | undefined, rows: string[][], cellStyles: NonNullable<DocBlock["cellStyles"]>, cellPadding: number, available?: number, paragraphs?: DocBlock["cellParagraphs"], border?: number, spacing = 1.5): number[] | undefined {
  const attribute = value?.trim();
  if (available === undefined && (!attribute || !Array.from(attribute).every(char => char >= "0" && char <= "9"))) return;
  const pixels = Number(attribute);
  if (available === undefined && (!Number.isSafeInteger(pixels) || pixels <= 0)) return;
  const minimums: number[] = [], maximums: number[] = [];
  const columns = rows.reduce((count, row) => Math.max(count, row.length), 0);
  for (const [rowIndex, row] of rows.entries()) for (const [column, text] of row.entries()) {
    // Natural tables reserve 1px at the outside edges when BORDER is omitted,
    // without painting it. Interior edges have only cell spacing and padding.
    const layoutBorder = border ?? (available === undefined ? 0 : 0.75);
    let left = cellPadding + spacing + (column === 0 ? layoutBorder : 0);
    let right = cellPadding + (column === columns - 1 ? layoutBorder + spacing : 0);
    if (border !== undefined && border > 0) {
      // Writer GetLeft/RightCellSpace also enforces clearance from painted
      // outer borders and internal hairlines, including the opposite edge.
      const clearance = Math.max(cellPadding, 28 / 20);
      // Fixed allocation also includes Writer's single/double internal hairline.
      const innerBorder = available === undefined ? (spacing === 0 ? 1 : 3) / 20 : 0;
      left = Math.max(left, (column === 0 ? border : innerBorder) + clearance);
      right = Math.max(right, (column === columns - 1 ? border : 0) + clearance);
    }
    const padding = left + right;
    const contents = paragraphs?.[rowIndex]?.[column];
    for (const paragraph of contents?.length ? contents : [{text, styles: cellStyles[rowIndex]?.[column] ?? []}]) {
      let word = 0, minimum = 0, line = 0, maximum = 0, offset = 0, styleIndex = 0;
      let previousImage = false;
      for (const character of paragraph.text) {
        while (paragraph.styles[styleIndex] && paragraph.styles[styleIndex]!.end <= offset) styleIndex++;
        const next = paragraph.styles[styleIndex], active = next && next.start <= offset ? next : undefined;
        const size = active?.size ?? 10;
        // Writer's HTML auto-layout measures on a 96dpi device with integer pixel
        // font heights (VCL ImplNewFont / FreetypeFont). Keep PDF run sizes intact.
        const measuredSize = available === undefined ? size : Math.max(1, Math.round(size / 0.75)) * 0.75;
        const width = active?.image ? active.image.width + (active.image.margins?.left ?? 0) + (active.image.margins?.right ?? 0) : docxRunWidth(character, measuredSize, !!active?.bold, !!active?.italic, active?.fontFamily);
        // Writer joins preceding text and consecutive images, but permits a
        // new text word after an image without requiring whitespace.
        if (previousImage && !active?.image) word = 0;
        if (" \t\r\n".includes(character)) word = 0;
        else word += width;
        line = "\r\n".includes(character) ? 0 : line + width;
        minimum = Math.max(minimum, word);
        maximum = Math.max(maximum, line);
        previousImage = !!active?.image;
        offset += character.length;
      }
      // The 1pt text allowance belongs to measured text, never to images.
      const textPadding = padding + (maximum > 0 && Array.from(paragraph.text).some(character => !"\ufffc \t\r\n".includes(character)) ? 1 : 0);
      const imageWidth = "image" in paragraph && paragraph.image ? paragraph.image.width + (paragraph.image.margins?.left ?? 0) + (paragraph.image.margins?.right ?? 0) + padding : 0;
      minimums[column] = Math.max(minimums[column] ?? 0, Math.ceil((minimum + textPadding) * 20) / 20, imageWidth);
      maximums[column] = Math.max(maximums[column] ?? 0, Math.ceil((maximum + textPadding) * 20) / 20, imageWidth);
    }
  }
  if (!minimums.length) return;
  if (available !== undefined) {
    const minimum = minimums.reduce((sum, width) => sum + width, 0);
    const maximum = maximums.reduce((sum, width) => sum + width, 0);
    if (maximum <= available) return maximums;
    if (minimum >= available) {
      const floors = minimums.map(width => Math.min(width, available / minimums.length));
      const floor = floors.reduce((sum, width) => sum + width, 0);
      return minimums.map((width, column) => floors[column]! + (width - floors[column]!) * (available - floor) / (minimum - floor || 1));
    }
    return minimums.map((width, column) => width + (maximums[column]! - width) * (available - minimum) / (maximum - minimum));
  }
  const requested = pixels * 0.75;
  const minimum = minimums.reduce((sum, width) => sum + width, 0);
  if (requested <= minimum) return minimums;
  const maximum = maximums.reduce((sum, width) => sum + width, 0);
  // Beyond natural line widths, preserve the columns' content proportions.
  const widths = requested >= maximum
    ? maximums.map(width => maximum ? width * requested / maximum : requested / maximums.length)
    // While cells still wrap, distribute space according to their room to grow.
    : minimums.map((width, column) => width + (maximums[column]! - width) * (requested - minimum) / (maximum - minimum));
  if (border !== undefined && border > 0) {
    // Writer allocates integer twips. Keep the authored total in the last column.
    let remaining = requested;
    for (let column = 0; column < widths.length; column++) {
      widths[column] = column === widths.length - 1 ? remaining : Math.floor(widths[column]! * 20) / 20;
      remaining -= widths[column]!;
    }
  }
  return widths;
}
