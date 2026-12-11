/** Only ordinary single underlining in the run's text color is admitted. */
export function docxRunUnderline(value: string | undefined, colored: boolean): boolean {
  if (value === "none" || value === "off" || value === "false" || value === "0") return false;
  if (colored || value !== undefined && value !== "single")
    throw new Error("Unsupported DOCX run underline: expected single or none without a separate underline color");
  return true;
}
