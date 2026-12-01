/** Compact explicit font properties for the retained HTML cell index. */
export function xlsxHtmlFont(bold: string | undefined, rgb: string | undefined): bigint {
  let value = bold !== undefined && !["0", "false", "off"].includes(bold) ? 1n : 0n;
  if (rgb !== undefined) {
    if (rgb.length !== 8 || [...rgb].some(c => !"0123456789abcdefABCDEF".includes(c)))
      throw new Error("Invalid XLSX font color");
    value |= (BigInt("0x" + rgb.slice(2)) + 1n) << 1n;
  }
  return value;
}

export function xlsxHtmlCell(font: bigint): string {
  const styles: string[] = [];
  if (font & 1n) styles.push("font-weight:bold");
  if (font >> 1n) styles.push("color:#" + ((font >> 1n) - 1n).toString(16).padStart(6, "0").toUpperCase());
  return styles.length ? `<td style="${styles.join(";")}">` : "<td>";
}
