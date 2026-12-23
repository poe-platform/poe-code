import {formatCounter} from "./retained-docx-numbering.js";

export interface OdtPageField {
  adjustment: number;
  selection: number;
}

export function odtPageField(adjustment: string | undefined, selection: string | undefined): OdtPageField | undefined {
  const value = Number(adjustment ?? 0);
  if (!Number.isSafeInteger(value)) throw new Error("Invalid ODT page adjustment");
  const offset = selection === "next" ? 1 : selection === "previous" ? -1 : 0;
  return value || offset ? {adjustment: value + offset, selection: offset} : undefined;
}

export function formatOdtPageField(page: number, total: number, format: string, field?: OdtPageField): string {
  if (field) {
    const emptyZero = ["lowerRoman", "upperRoman", "lowerLetter", "upperLetter"].includes(format);
    // Selector existence is checked even when the authored adjustment cancels it.
    const selected = page + field.selection;
    if (field.selection && (selected < 0 || selected > total || selected === 0 && emptyZero)) return "";
    page += field.adjustment;
    if (page < 0 || page > total || page === 0 && emptyZero) return "";
  }
  return formatCounter(page, format);
}
