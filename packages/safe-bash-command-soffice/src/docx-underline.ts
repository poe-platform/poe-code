/** Number of underline strokes in the run's text color. */
export function docxRunUnderline(value: string | undefined, colored: boolean): number {
  if (value === "none" || value === "off" || value === "false" || value === "0") return 0;
  if (colored || value !== undefined && value !== "single" && value !== "double")
    throw new Error("Unsupported DOCX run underline: expected single, double or none without a separate underline color");
  return value === "double" ? 2 : 1;
}
