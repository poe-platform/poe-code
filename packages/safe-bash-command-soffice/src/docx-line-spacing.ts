/** Word uses 240ths of natural height for auto spacing and twips for exact/minimum spacing. */
export interface DocxLineSpacing { line: number; rule: "auto" | "exact" | "atLeast" }
export function docxLineSpacing(line: string | undefined, rule: string | undefined): DocxLineSpacing | undefined {
  if (line === undefined) return undefined;
  if (rule !== undefined && rule !== "auto" && rule !== "exact" && rule !== "atLeast") throw new Error("Unsupported DOCX line spacing rule");
  const value = Number(line);
  if (!line || line.length > 64 || [...line].some(char => char < "0" || char > "9") || !Number.isInteger(value) || value <= 0 || value > 2147483647)
    throw new Error("Invalid DOCX line spacing");
  return {line: value, rule: rule ?? "auto"};
}

export function docxLineAdvance(natural: number, spacing: DocxLineSpacing | undefined): number {
  if (spacing?.rule === "exact") return spacing.line / 20;
  const twips = Math.round(natural * 20);
  if (spacing?.rule === "atLeast") return Math.max(twips / 20, spacing.line / 20);
  // Writer imports auto spacing as an integer percent, then truncates the
  // additional height in twips (including negative leading) before adding it.
  const percent = Math.trunc((spacing?.line ?? 240) * 100 / 240);
  return (twips + Math.trunc(twips * (percent - 100) / 100)) / 20;
}
