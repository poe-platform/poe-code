/** Writer imports tbRlV as TB_RL, including rotated Latin glyphs. */
export function docxCellDirection(value: string | undefined): "tbRl" | "btLr" | undefined {
  return value === "tbRlV" ? "tbRl" : value === "tbRl" || value === "btLr" ? value : undefined;
}
