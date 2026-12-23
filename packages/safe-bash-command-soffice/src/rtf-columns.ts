import type {DocxPageSize} from "./docx-page-size.js";
import type {DocxStories} from "./docx-stories.js";

/** Explicit widths and distinct gaps use the shared integer column layout. */
export function rtfColumns(page: DocxPageSize): Pick<DocxStories, "columnCount" | "columnGap" | "columns" | "columnSeparator"> {
  const columnCount = page.columnCount ?? 1, columnGap = page.columnGap ?? 36;
  const columnSeparator = page.columnSeparator ?? false;
  if (columnCount <= 1) return {};
  if (page.columnWidths?.length) {
    const available = page.width - (page.margins?.left ?? 72) - (page.margins?.right ?? 72);
    if (columnCount > Math.floor(available * 20)) throw new Error("Invalid RTF column count");
    const widths = page.columnWidths.slice(0, columnCount);
    if (widths.length !== columnCount || widths.some(width => width <= 0)) throw new Error("Invalid RTF column widths");
    const gaps = widths.map((_, index) => index + 1 < columnCount ? page.columnGaps?.[index] ?? 0 : 0);
    const total = widths.reduce((sum, width, index) => sum + width + gaps[index]!, 0);
    // Scale half-gap-inclusive frames to the section's text area, keeping
    // authored gaps fixed. The shared layout retains integer normalization.
    const columns = widths.map((width, index) => {
      const indent = ((gaps[index - 1] ?? 0) + gaps[index]!) / 2;
      return {width: (width + indent) * available / total - indent, gap: gaps[index]!};
    });
    if (columns.some(column => column.width <= 0)) throw new Error("Invalid RTF column widths or gaps");
    return {columnCount, columnGap, columnSeparator, columns};
  }
  if (!page.columnGaps?.length) return {columnCount, columnGap, columnSeparator};
  const gaps = page.columnGaps.slice(0, columnCount - 1), gap = gaps[0] ?? 0;
  if (gaps.every(value => value === gap) && (gaps.length === columnCount - 1 || gap === 0))
    return {columnCount, columnGap: gap, columnSeparator};
  const available = page.width - (page.margins?.left ?? 72) - (page.margins?.right ?? 72);
  if (columnCount > Math.floor(available * 20)) throw new Error("Invalid RTF column count");
  const totalGap = gaps.reduce((sum, gap) => sum + gap, 0);
  const width = (available - totalGap) / columnCount;
  if (width <= 0) throw new Error("Invalid RTF column gaps: no usable column width");
  return {columnCount, columnGap, columnSeparator, columns: Array.from({length: columnCount}, (_, index) => ({width, gap: page.columnGaps![index] ?? 0}))};
}
