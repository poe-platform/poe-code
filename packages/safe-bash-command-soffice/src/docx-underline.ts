import { docxRunColor } from "./docx-color.js";

/** The underline kind and its optional paint are independent run properties. */
export function docxRunUnderline(value: string | undefined): number {
  if (value === "none" || value === "off" || value === "false" || value === "0") return 0;
  if (value !== undefined && value !== "single" && value !== "double")
    throw new Error("Unsupported DOCX run underline: expected single, double or none");
  return value === "double" ? 2 : 1;
}

export function docxRunUnderlineColor(value: string | undefined, themed: boolean): string | undefined {
  if (value === "auto" || value === undefined && !themed) return undefined;
  try { return docxRunColor(value, themed); }
  catch { throw new Error("Unsupported DOCX run underline color: expected six-digit RGB or auto"); }
}
