export interface DocxCellVertical {
  alignment?: "center" | "bottom";
  left?: number;
  right?: number;
  /** Authored top padding before border clearance is added for layout. */
  paddingTop?: number;
  top: number;
  bottom: number;
}

/** Move the measured content within the padded cell; overflow stays at the top. */
export function docxCellVerticalOffset(cell: DocxCellVertical, height: number, contentHeight: number, direction?: "tbRl" | "btLr"): number {
  const top = direction === "tbRl" ? cell.right ?? 6 : direction === "btLr" ? cell.left ?? 6 : cell.top;
  const bottom = direction === "tbRl" ? cell.left ?? 6 : direction === "btLr" ? cell.right ?? 6 : cell.bottom;
  const spare = Math.max(0, height - top - bottom - contentHeight);
  return top - 6 + (cell.alignment === "bottom" ? spare : cell.alignment === "center" ? spare / 2 : 0);
}
