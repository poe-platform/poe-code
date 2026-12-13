/** Word stores the resolved theme paint in val; tint/shade metadata must not be applied twice. */
export function docxRunColor(value: string | undefined, themed: boolean): string | undefined {
  if (themed && value === undefined) throw new Error("Unsupported DOCX run color: theme color without an RGB fallback");
  if (value === "auto") return "000000";
  if (value?.length !== 6 || !Array.from(value).every(char => "0123456789abcdefABCDEF".includes(char)))
    throw new Error("Unsupported DOCX run color: expected six-digit RGB or auto");
  return value;
}

/** Writer's automatic body foreground uses the run background before its parent. */
export function docxRunTextColor(rgb: number): string {
  const luminance = ((rgb >> 16) * 76 + (rgb >> 8 & 255) * 151 + (rgb & 255) * 29) >> 8;
  // LibreOffice color.hxx exempts its default shape fill from the usual threshold.
  return luminance <= (rgb === 0x729fcf ? 62 : 156) ? "FFFFFF" : "000000";
}
