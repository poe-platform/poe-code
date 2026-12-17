import { escapeHtmlText } from "./html-escape.js";
import { readXlsxIndexedColor, tint } from "@poe-code/spreadsheet-format-xlsx/xlsx-styles";

export function xlsxHtmlFontColor(rgb: string | undefined, indexed: string | undefined, theme: string | undefined, amount: string | undefined, colors: readonly string[], palette: readonly (string | undefined)[]): string | undefined {
  if (rgb === undefined) {
    const color = indexed !== undefined ? palette[Number(indexed)] ?? readXlsxIndexedColor(Number(indexed))
      : theme !== undefined ? colors[Number(theme)] : undefined;
    if (color !== undefined) rgb = color.length === 6 ? "FF" + color : color;
  }
  if (rgb === undefined) return undefined;
  if (rgb.length !== 8 || [...rgb].some(c => !"0123456789abcdefABCDEF".includes(c)))
    throw new Error("Invalid XLSX font color");
  return amount === undefined ? rgb : "FF" + tint(rgb.slice(2).toUpperCase(), Number(amount));
}

/** Emphasis/color use bits 0–28; size keeps its float64 representation above bit 63. */
export function xlsxHtmlFont(bold: string | undefined, rgb: string | undefined, italic: string | undefined, underline: string | undefined, strike: string | undefined, size?: string): bigint {
  let value = bold !== undefined && !["0", "false", "off"].includes(bold) ? 1n : 0n;
  if (italic !== undefined && !["0", "false", "off"].includes(italic)) value |= 2n;
  if (underline !== undefined && underline !== "none") value |= 4n;
  if (strike !== undefined && !["0", "false", "off"].includes(strike)) value |= 8n;
  if (rgb !== undefined) {
    if (rgb.length !== 8 || [...rgb].some(c => !"0123456789abcdefABCDEF".includes(c)))
      throw new Error("Invalid XLSX font color");
    value |= (BigInt("0x" + rgb.slice(2)) + 1n) << 4n;
  }
  const points = Number(size);
  if (Number.isFinite(points) && points > 0) {
    const bytes = new DataView(new ArrayBuffer(8));
    bytes.setFloat64(0, points);
    value |= bytes.getBigUint64(0) << 64n;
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

/** Horizontal alignment uses bits 54–56; bit 57 marks automatic right alignment for numbers and errors. */
export function xlsxHtmlAlignment(horizontal: string | undefined): bigint {
  return BigInt(Math.max(0, ["general", "left", "right", "center"].indexOf(horizontal ?? "general"))) << 54n;
}

export function xlsxHtmlCell(font: bigint, columns = 1, rows = 1, family?: string, borders?: string): string {
  const styles: string[] = [];
  if (font & 1n) styles.push("font-weight:bold");
  const color = (font >> 4n) & 0x1ffffffn;
  if (color) styles.push("color:#" + (color - 1n).toString(16).padStart(6, "0").toUpperCase());
  if (font & 2n) styles.push("font-style:italic");
  const decorations: string[] = [];
  if (font & 4n) decorations.push("underline");
  if (font & 8n) decorations.push("line-through");
  if (decorations.length) styles.push("text-decoration:" + decorations.join(" "));
  const fill = (font >> 29n) & 0x1ffffffn;
  if (fill) styles.push("background-color:#" + (fill - 1n).toString(16).padStart(6, "0").toUpperCase());
  if (font >> 64n) {
    const bytes = new DataView(new ArrayBuffer(8));
    bytes.setBigUint64(0, font >> 64n);
    styles.push(`font-size:${bytes.getFloat64(0)}pt`);
  }
  if (family) {
    let escaped = "";
    for (const character of family) {
      const code = character.codePointAt(0)!;
      escaped += character === "\\" || character === '"' ? "\\" + character
        : code < 32 || code === 127 ? `\\${code.toString(16)} ` : character;
    }
    styles.push(`font-family:${escapeHtmlText('"' + escaped + '"')}`);
  }
  const alignment = ["", "left", "right", "center"][Number((font >> 54n) & 7n)] || (font & (1n << 57n) ? "right" : "");
  if (alignment) styles.push(`text-align:${alignment}`);
  if (borders) styles.push(borders);
  return `<td${columns > 1 ? ` colspan="${columns}"` : ""}${rows > 1 ? ` rowspan="${rows}"` : ""}${styles.length ? ` style="${styles.join(";")}"` : ""}>`;
}

export function xlsxHtmlBorder(side: string, style: string | undefined, rgb: string | undefined, indexed: string | undefined, theme: string | undefined, amount: string | undefined, colors: readonly string[], palette: readonly (string | undefined)[]): string {
  const styles: Readonly<Record<string, string>> = {
    thin: "1px solid", medium: "2px solid", thick: "3px solid", hair: "1px solid",
    dotted: "1px dotted", dashed: "1px dashed", double: "3px double",
    mediumDashed: "2px dashed", dashDot: "1px dashed", mediumDashDot: "2px dashed",
    dashDotDot: "1px dashed", mediumDashDotDot: "2px dashed", slantDashDot: "2px dashed"
  };
  const css = styles[style ?? "none"];
  if (!css) return "";
  const color = rgb ?? (indexed !== undefined ? palette[Number(indexed)] ?? readXlsxIndexedColor(Number(indexed)) : theme !== undefined ? colors[Number(theme)] : undefined) ?? "000000";
  if (![6, 8].includes(color.length) || [...color].some(c => !"0123456789abcdefABCDEF".includes(c))) throw new Error("Invalid XLSX border color");
  return `border-${side}:${css} #${tint(color.slice(-6).toUpperCase(), Number(amount ?? 0))}`;
}
