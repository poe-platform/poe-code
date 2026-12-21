/** Word uses 240ths of natural height for auto spacing and twips for exact/minimum spacing. */
export interface DocxLineSpacing { line: number; rule: "auto" | "exact" | "atLeast" | "leading" }
export function docxLineSpacing(line: string | undefined, rule: string | undefined): DocxLineSpacing | undefined {
  if (line === undefined) return undefined;
  if (rule !== undefined && rule !== "auto" && rule !== "exact" && rule !== "atLeast") throw new Error("Unsupported DOCX line spacing rule");
  const negative = line.startsWith("-") && (rule === undefined || rule === "auto");
  const digits = negative ? line.slice(1) : line;
  const value = Number(digits);
  if (!digits || line.length > 64 || [...digits].some(char => char < "0" || char > "9") || !Number.isInteger(value) || (value === 0 && (negative || rule === "exact" || rule === "atLeast")) || value > 2147483647)
    throw new Error("Invalid DOCX line spacing");
  // DomainMapper imports negative automatic spacing as positive fixed twips.
  if (negative) return {line: value, rule: "exact"};
  // Explicit automatic zero is the ordinary 100% spacing sentinel.
  return {line: value === 0 ? 240 : value, rule: rule ?? "auto"};
}

export function docxLineAdvance(natural: number, spacing: DocxLineSpacing | undefined): number {
  if (spacing?.rule === "exact") return spacing.line / 20;
  const twips = Math.round(natural * 20);
  if (spacing?.rule === "leading") return (twips + spacing.line) / 20;
  if (spacing?.rule === "atLeast") return Math.max(twips / 20, spacing.line / 20);
  // Writer imports auto spacing as an integer percent, then truncates the
  // additional height in twips (including negative leading) before adding it.
  const percent = Math.trunc((spacing?.line ?? 240) * 100 / 240);
  return (twips + Math.trunc(twips * (percent - 100) / 100)) / 20;
}

/** DOCX keeps DocumentSettingManager's PROP_LINE_SPACING_SHRINKS_FIRST_LINE default. */
export function docxCompressedLineMetrics(natural: number, textHeight: number, spacing: DocxLineSpacing | undefined, firstLine: boolean): {height: number; ascent: number | undefined} | undefined {
  if (spacing?.rule !== "auto") return undefined;
  // DomainMapper imports w:line in 240ths as an integer percentage.
  const imported = Math.trunc(spacing.line * 100 / 240);
  if (imported >= 100) return undefined;
  const percent = imported ? Math.max(50, imported) : 100;
  const twips = Math.round(natural * 20);
  // SwTextFormatter::CalcRealHeight truncates the first line's product, but
  // later lines subtract truncated text leading from the combined font box.
  const height = Math.max(1, firstLine ? Math.trunc(twips * percent / 100)
    : twips + Math.trunc(Math.round(textHeight * 20) * (percent - 100) / 100));
  return {height: height / 20, ascent: percent < 100 ? Math.trunc(height * 4 / 5) / 20 : undefined};
}
