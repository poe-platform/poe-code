import type { DocBlock } from "./html.js";
import { docxRunWidth } from "./docx-run-size.js";

export function htmlTableWidths(value: string | undefined, rows: string[][], cellStyles: NonNullable<DocBlock["cellStyles"]>, available?: number, paragraphs?: DocBlock["cellParagraphs"]): number[] | undefined {
  const attribute = value?.trim();
  if (available === undefined && (!attribute || !Array.from(attribute).every(char => char >= "0" && char <= "9"))) return;
  const pixels = Number(attribute);
  if (available === undefined && (!Number.isSafeInteger(pixels) || pixels <= 0)) return;
  const minimums: number[] = [], maximums: number[] = [];
  // Writer natural columns include 106 twips of cell spacing; retain numeric-width margins.
  const padding = available === undefined ? 12 : 5.3;
  for (const [rowIndex, row] of rows.entries()) for (const [column, text] of row.entries()) {
    const contents = paragraphs?.[rowIndex]?.[column];
    for (const paragraph of contents?.length ? contents : [{text, styles: cellStyles[rowIndex]?.[column] ?? []}]) {
      let word = 0, minimum = 0, line = 0, maximum = 0, offset = 0, styleIndex = 0;
      for (const character of paragraph.text) {
        while (paragraph.styles[styleIndex] && paragraph.styles[styleIndex]!.end <= offset) styleIndex++;
        const next = paragraph.styles[styleIndex], active = next && next.start <= offset ? next : undefined;
        const width = docxRunWidth(character, active?.size ?? 10, !!active?.bold, !!active?.italic, active?.fontFamily);
        if (" \t\r\n".includes(character)) word = 0;
        else word += width;
        line = "\r\n".includes(character) ? 0 : line + width;
        minimum = Math.max(minimum, word);
        maximum = Math.max(maximum, line);
        offset += character.length;
      }
      const imageWidth = "image" in paragraph && paragraph.image ? paragraph.image.width + 12 : 0;
      minimums[column] = Math.max(minimums[column] ?? 0, Math.ceil((minimum + padding) * 20) / 20, imageWidth);
      maximums[column] = Math.max(maximums[column] ?? 0, Math.ceil((maximum + padding) * 20) / 20, imageWidth);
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
  if (requested >= maximum) return maximums.map(width => width * requested / maximum);
  // While cells still wrap, distribute space according to their room to grow.
  return minimums.map((width, column) => width + (maximums[column]! - width) * (requested - minimum) / (maximum - minimum));
}
