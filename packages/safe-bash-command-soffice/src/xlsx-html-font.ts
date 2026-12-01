import { readXlsxIndexedColor } from "@poe-code/spreadsheet-format-xlsx/xlsx-styles";

/** Compact explicit font properties in bits 0–28 of the retained HTML cell index. */
export function xlsxHtmlFont(bold: string | undefined, rgb: string | undefined, italic: string | undefined, underline: string | undefined, strike: string | undefined): bigint {
  let value = bold !== undefined && !["0", "false", "off"].includes(bold) ? 1n : 0n;
  if (italic !== undefined && !["0", "false", "off"].includes(italic)) value |= 2n;
  if (underline !== undefined && underline !== "none") value |= 4n;
  if (strike !== undefined && !["0", "false", "off"].includes(strike)) value |= 8n;
  if (rgb !== undefined) {
    if (rgb.length !== 8 || [...rgb].some(c => !"0123456789abcdefABCDEF".includes(c)))
      throw new Error("Invalid XLSX font color");
    value |= (BigInt("0x" + rgb.slice(2)) + 1n) << 4n;
  }
  return value;
}

/** Solid fill occupies bits 29–53, keeping the combined style within a uint64. */
export function xlsxHtmlFill(pattern: string | undefined, rgb: string | undefined, indexed: string | undefined, palette: readonly (string | undefined)[]): bigint {
  if (pattern !== "solid") return 0n;
  if (rgb === undefined && indexed !== undefined) {
    const index = Number(indexed);
    // 64 and 65 are automatic system colors, not entries in the workbook palette.
    if (!Number.isInteger(index) || index < 0 || index >= 64) return 0n;
    const custom = palette[index];
    rgb = custom && [6, 8].includes(custom.length) && [...custom].every(c => "0123456789abcdefABCDEF".includes(c))
      ? (custom.length === 6 ? "FF" + custom : custom) : "FF" + readXlsxIndexedColor(index);
  }
  if (rgb === undefined) return 0n;
  if (rgb.length !== 8 || [...rgb].some(c => !"0123456789abcdefABCDEF".includes(c)))
    throw new Error("Invalid XLSX fill color");
  return (BigInt("0x" + rgb.slice(2)) + 1n) << 29n;
}

export function xlsxHtmlCell(font: bigint, columns = 1, rows = 1): string {
  const styles: string[] = [];
  if (font & 1n) styles.push("font-weight:bold");
  const color = (font >> 4n) & 0x1ffffffn;
  if (color) styles.push("color:#" + (color - 1n).toString(16).padStart(6, "0").toUpperCase());
  if (font & 2n) styles.push("font-style:italic");
  const decorations: string[] = [];
  if (font & 4n) decorations.push("underline");
  if (font & 8n) decorations.push("line-through");
  if (decorations.length) styles.push("text-decoration:" + decorations.join(" "));
  if (font >> 29n) styles.push("background-color:#" + ((font >> 29n) - 1n).toString(16).padStart(6, "0").toUpperCase());
  return `<td${columns > 1 ? ` colspan="${columns}"` : ""}${rows > 1 ? ` rowspan="${rows}"` : ""}${styles.length ? ` style="${styles.join(";")}"` : ""}>`;
}
