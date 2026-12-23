import type {DocxPageSize} from "./docx-page-size.js";
import type {DocxStories} from "./docx-stories.js";

/** Uniform gaps use automatic columns; distinct gaps use the existing explicit layout.
 * Authored column widths are independent of this spacing metadata. */
export function rtfColumns(page: DocxPageSize): Pick<DocxStories, "columnCount" | "columnGap" | "columns"> {
  const columnCount = page.columnCount ?? 1, columnGap = page.columnGap ?? 36;
  if (columnCount <= 1) return {};
  if (!page.columnGaps?.length) return {columnCount, columnGap};
  const gaps = page.columnGaps.slice(0, columnCount - 1), gap = gaps[0] ?? 0;
  if (gaps.every(value => value === gap) && (gaps.length === columnCount - 1 || gap === 0))
    return {columnCount, columnGap: gap};
  const available = page.width - (page.margins?.left ?? 72) - (page.margins?.right ?? 72);
  if (columnCount > Math.floor(available * 20)) throw new Error("Invalid RTF column count");
  const totalGap = gaps.reduce((sum, gap) => sum + gap, 0);
  const width = (available - totalGap) / columnCount;
  if (width <= 0) throw new Error("Invalid RTF column gaps: no usable column width");
  return {columnCount, columnGap, columns: Array.from({length: columnCount}, (_, index) => ({width, gap: page.columnGaps![index] ?? 0}))};
}
