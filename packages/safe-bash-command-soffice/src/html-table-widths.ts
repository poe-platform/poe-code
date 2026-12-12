import type { DocBlock } from "./html.js";
import { docxRunWidth } from "./docx-run-size.js";

export function htmlTableWidths(value: string | undefined, rows: string[][], cellStyles: NonNullable<DocBlock["cellStyles"]>): number[] | undefined {
  const attribute = value?.trim();
  if (!attribute || !Array.from(attribute).every(char => char >= "0" && char <= "9")) return;
  const pixels = Number(attribute);
  if (!Number.isSafeInteger(pixels) || pixels <= 0) return;
  const minimums: number[] = [];
  for (const [rowIndex, row] of rows.entries()) for (const [column, text] of row.entries()) {
    const styles = cellStyles[rowIndex]?.[column] ?? [];
    let word = 0, minimum = 0, offset = 0, styleIndex = 0;
    for (const character of text) {
      while (styles[styleIndex] && styles[styleIndex]!.end <= offset) styleIndex++;
      const next = styles[styleIndex], active = next && next.start <= offset ? next : undefined;
      if (" \t\r\n".includes(character)) word = 0;
      else word += docxRunWidth(character, active?.size ?? 10, !!active?.bold, !!active?.italic, active?.fontFamily);
      minimum = Math.max(minimum, word);
      offset += character.length;
    }
    // Keep unbreakable words and the existing cell margins inside each column.
    minimums[column] = Math.max(minimums[column] ?? 0, Math.ceil((minimum + 12) * 20) / 20);
  }
  if (!minimums.length) return;
  const extra = Math.max(0, pixels * 0.75 - minimums.reduce((sum, width) => sum + width, 0)) / minimums.length;
  return minimums.map(width => width + extra);
}
