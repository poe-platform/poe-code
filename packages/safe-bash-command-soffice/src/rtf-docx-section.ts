import {docxPageDimension, type DocxPageSize} from "./docx-page-size.js";
import type {DocxStories} from "./docx-stories.js";
import {rtfColumns} from "./rtf-columns.js";

/** Word stores a section's geometry at its end, including the final body section. */
export function rtfDocxSection(pageSize: DocxPageSize | undefined, stories: DocxStories<unknown> | undefined, references: string, nextPage = false): string {
  if (!pageSize) return "";
  const width = Math.round(docxPageDimension(String(Math.round(pageSize.width * 20)), 612) * 20);
  const height = Math.round(docxPageDimension(String(Math.round(pageSize.height * 20)), 792) * 20);
  const orientation = pageSize.orientation === "landscape" ? ' w:orient="landscape"' : "";
  const size = width !== 12240 || height !== 15840 || orientation ? `<w:pgSz w:w="${width}" w:h="${height}"${orientation}/>` : "";
  const margins = pageSize.margins;
  const margin = margins && (references || margins.left !== 72 || margins.right !== 72 || margins.top !== 72 || margins.bottom !== 72) ? `<w:pgMar w:left="${Math.round(margins.left * 20)}" w:right="${Math.round(margins.right * 20)}" w:top="${Math.round(margins.top * 20)}" w:bottom="${Math.round(margins.bottom * 20)}"${stories?.header.length ? ` w:header="${Math.round(stories.margins.header * 20)}"` : ""}${stories?.footer.length ? ` w:footer="${Math.round(stories.margins.footer * 20)}"` : ""}/>` : "";
  const numbering = pageSize.pageNumberFormat && pageSize.pageNumberFormat !== "decimal" ? `<w:pgNumType w:fmt="${pageSize.pageNumberFormat}"/>` : "";
  const layout = rtfColumns(pageSize);
  const columns = layout.columnCount ? `<w:cols w:num="${layout.columnCount}" w:space="${Math.round(layout.columnGap! * 20)}"${layout.columnSeparator ? ' w:sep="true"' : ""}${layout.columns ? ` w:equalWidth="0">${layout.columns.map(column => `<w:col w:w="${Math.round(column.width * 20)}" w:space="${Math.round(column.gap * 20)}"/>`).join("")}</w:cols>` : "/>"}` : "";
  return nextPage || size || margin || columns || numbering || references ? `<w:sectPr>${references}${nextPage ? '<w:type w:val="nextPage"/>' : ""}${size}${margin}${numbering}${columns}</w:sectPr>` : "";
}
