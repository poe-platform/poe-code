/** DrawingML reflection attributes use XML Schema booleans. */
export function docxImageFlip(value: string | undefined): boolean {
  if (value === undefined) return false;
  if (value.length > 64) throw new Error("Unsupported DOCX image reflection");
  value = value.trim();
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  throw new Error("Unsupported DOCX image reflection");
}
