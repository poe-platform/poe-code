import { parseA1 } from "@poe-code/spreadsheet-engine";

export function xlsxHtmlMerge(reference: string): { row: number; column: number; endRow: number; endColumn: number } {
  const [first, last, extra] = reference.split(":");
  if (!first || extra !== undefined) throw new Error("Invalid XLSX merge range");
  const start = parseA1(first), end = parseA1(last ?? first);
  if (end.row < start.row || end.column < start.column) throw new Error("Invalid XLSX merge range");
  return { ...start, endRow: end.row, endColumn: end.column };
}

export type XlsxHtmlMerge = ReturnType<typeof xlsxHtmlMerge>;
