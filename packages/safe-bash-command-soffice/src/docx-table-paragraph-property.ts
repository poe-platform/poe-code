import { docxHorizontalBand, docxVerticalBand } from "./docx-table-bands.js";

export const docxTableParagraphRegions: readonly string[] = ["wholeTable", "band1Horz", "band2Horz", "band1Vert", "band2Vert", "firstCol", "lastCol", "firstRow", "lastRow", "nwCell", "neCell", "swCell", "seCell"];

/** Select cell paragraph formatting in table-style precedence order. */
export function docxTableParagraphProperty<T>(values: readonly (T | undefined)[], look: number, row: number, lastRow: boolean, header: boolean, column: number, lastColumn: boolean): T | undefined {
  const first = row === 0 ? !!(look & 0x20) : !lastRow && header;
  const last = row > 0 && lastRow && !!(look & 0x40);
  const left = column === 0 && !!(look & 0x80), right = column > 0 && lastColumn && !!(look & 0x100);
  const horizontal = docxHorizontalBand(look, row, lastRow, header), vertical = docxVerticalBand(look, column, lastColumn);
  return (last && right ? values[12] : undefined) ?? (last && left ? values[11] : undefined)
    ?? (first && right ? values[10] : undefined) ?? (first && left ? values[9] : undefined)
    ?? (last ? values[8] : undefined) ?? (first ? values[7] : undefined)
    ?? (right ? values[6] : undefined) ?? (left ? values[5] : undefined)
    ?? (vertical >= 0 ? values[3 + vertical] : undefined) ?? (horizontal >= 0 ? values[1 + horizontal] : undefined) ?? values[0];
}
