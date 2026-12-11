/** Automatic Word line spacing is measured in 240ths of the natural line height. */
export function docxLineSpacing(line: string | undefined, rule: string | undefined): number | undefined {
  if (line === undefined) return undefined;
  if (rule !== undefined && rule !== "auto") throw new Error("Unsupported DOCX line spacing rule");
  const value = Number(line);
  if (!line || line.length > 64 || [...line].some(char => char < "0" || char > "9") || !Number.isInteger(value) || value <= 0 || value > 2147483647)
    throw new Error("Invalid DOCX line spacing");
  return value;
}
