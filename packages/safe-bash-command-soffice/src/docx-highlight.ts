/** Direct yellow highlights are painted separately from glyph color. */
export function docxRunHighlight(value: string | undefined): boolean {
  if (value === "yellow") return true;
  if (value === "none") return false;
  throw new Error("Unsupported DOCX run highlight: expected yellow or none");
}
