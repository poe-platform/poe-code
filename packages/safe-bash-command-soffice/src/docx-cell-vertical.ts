export interface DocxCellVertical {
  alignment?: "center" | "bottom";
  left?: number;
  right?: number;
  top: number;
  bottom: number;
}

/** Move the measured content within the padded cell; overflow stays at the top. */
export function docxCellVerticalOffset(cell: DocxCellVertical, height: number, contentHeight: number): number {
  const spare = Math.max(0, height - cell.top - cell.bottom - contentHeight);
  return cell.top - 6 + (cell.alignment === "bottom" ? spare : cell.alignment === "center" ? spare / 2 : 0);
}
