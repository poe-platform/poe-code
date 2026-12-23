/** Writer's Draw pictures store alphaModFix as an integer opacity percentage. */
export function docxImageOpacity(value: string | undefined): number {
  if (value === undefined) return 1;
  if (value.length > 64) throw new Error("Invalid DOCX picture opacity");
  value = value.trim();
  const digits = value.startsWith("+") ? value.slice(1) : value;
  const amount = Number(value);
  if (!digits || [...digits].some(c => c < "0" || c > "9") || !Number.isInteger(amount) || amount < 0 || amount > 100000)
    throw new Error("Invalid DOCX picture opacity");
  return Math.trunc(amount / 1000) / 100;
}
