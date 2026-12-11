/** Table indentation is a signed twip width; auto and percentage widths are ignored. */
export function docxTableIndent(width: string | undefined, type: string | undefined): number {
  if (type === "nil" || type === "auto" || type === "pct") return 0;
  const value = width?.trim() ?? "0", digits = value.startsWith("-") ? value.slice(1) : value;
  if (type !== undefined && type !== "dxa" || !digits || value.length > 64 || [...digits].some(character => character < "0" || character > "9") || !Number.isSafeInteger(Number(value)))
    throw new Error("Invalid DOCX table indent");
  return Number(value) / 20;
}
