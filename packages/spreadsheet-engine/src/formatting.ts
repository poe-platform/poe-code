import type { CellValue } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "./contracts.js";
export interface FormatOptions {
  readonly dateSystem?: "1900" | "1904";
  /** Imported cell precision for callers that apply Calc's General display. */
  readonly generalDecimalPlaces?: number;
  readonly unicodeMinus?: boolean;
  /** Preserve the alignment spaces inserted by cell display rendering. */
  readonly displayLayout?: boolean;
  /** Available display width and font measurement for General numeric layout. */
  /** Repeat the selected number-format fill glyph within the measured cell width. */
  readonly fillLayout?: { readonly width: number; readonly measure: (text: string) => number };
  readonly generalLayout?: { readonly width: number; readonly measure: (text: string) => number };
}
export type TextFormatMode = "automatic" | "raw" | "preserve";
export interface FormattingCapability {
  format(value: CellValue, pattern: string, context: CapabilityContext, options?: FormatOptions): Promise<string>;
}
export { createFormattingCapability, renderCellText } from "./formatting/cell-text.js";
