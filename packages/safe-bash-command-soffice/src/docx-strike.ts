/** OOXML on/off values; double strikethrough has no admitted PDF rendering. */
export function docxRunStrike(name: string, value: string | undefined): boolean {
  if (value === "0" || value === "false" || value === "off") return false;
  if (name === "dstrike" || ![undefined, "1", "true", "on"].includes(value))
    throw new Error("Unsupported DOCX strikethrough");
  return true;
}
