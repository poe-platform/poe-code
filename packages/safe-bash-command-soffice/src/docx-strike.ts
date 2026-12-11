/** OOXML on/off values for single and double strikethrough. */
export function docxRunStrike(name: string, value: string | undefined): boolean | "double" {
  if (value === "0" || value === "false" || value === "off") return false;
  if (![undefined, "1", "true", "on"].includes(value))
    throw new Error("Unsupported DOCX strikethrough");
  return name === "dstrike" ? "double" : true;
}

export function docxStrikeOffsets(strike: boolean | "double" | undefined): number[] {
  return strike === "double" ? [0.18, 0.3] : strike ? [0.3] : [];
}
