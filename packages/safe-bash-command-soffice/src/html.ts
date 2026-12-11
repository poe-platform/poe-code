import type { DocxPageSize } from "./docx-page-size.js";
import type { DocxLineSpacing } from "./docx-line-spacing.js";
import type { DocxParagraphBorder } from "./docx-paragraph-borders.js";
import type { DocxTabStop } from "./docx-tab-stops.js";
import type { DocxTableBorders } from "./docx-table-borders.js";
import type { DocxFontFamily } from "./docx-run-font.js";
import type { DocxIndent } from "./docx-indent.js";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { htmlPngImage } from "./html-image.js";
import type { RetainedImage } from "./retained-blocks.js";
import type { DocxMathBox } from "./docx-math.js";

type Node = DefaultTreeAdapterMap["node"];

export interface DocBlock {
  outline?: {level: number; title: string};
  pageSize?: DocxPageSize;
  pageNumberStart?: number;
  indent?: DocxIndent | undefined;
  tabStops?: DocxTabStop[] | undefined;
  paragraphFill?: string | undefined;
  spaceBefore?: number;
  spaceAfter?: number;
  bottomBorder?: DocxParagraphBorder;
  footnotes?: string[];
  lineSpacing?: DocxLineSpacing | undefined;
  keepLines?: boolean;
  keepNext?: boolean;
  kind: "heading" | "paragraph" | "table" | "image" | "pageBreak" | "pageBreakBefore" | "columnBreak";
  text?: string;
  alignment?: "center" | "right" | undefined;
  preformatted?: boolean;
  styles?: { start: number; end: number; bold: boolean; italic: boolean; smallCaps?: boolean | undefined; fontFamily?: DocxFontFamily | undefined; strike?: boolean; underline?: boolean | undefined; color?: string | undefined; highlight?: boolean | undefined; size?: number | undefined; verticalAlign?: "superscript" | "subscript" | undefined; uri?: string | undefined; pageField?: boolean | undefined; math?: DocxMathBox | undefined }[];
  rows?: string[][];
  cellDirections?: ("tbRl" | "btLr" | undefined)[][];
  cellFills?: (string | undefined)[][];
  cellStyles?: NonNullable<DocBlock["styles"]>[][];
  cellParagraphs?: {left: number; top: number; text: string; styles: NonNullable<DocBlock["styles"]>}[][][];
  headerRows?: number;
  borders?: DocxTableBorders | undefined;
  columnWidths?: number[] | undefined;
  exactRowHeights?: (number | undefined)[];
  imageBytes?: Uint8Array;
  crop?: RetainedImage["crop"];
  pagePosition?: RetainedImage["pagePosition"];
  rotation?: number;
  flipHorizontal?: boolean;
  flipVertical?: boolean;
  width?: number;
  height?: number;
}

const hidden = new Set(["head", "script", "style", "template"]);
const boundaries = new Set(["p", "div", "section", "article", "header", "footer", "main", "aside", "blockquote", "li", "ul", "ol", "pre", "dl", "dt", "dd", "h1", "h2", "h3", "h4", "h5", "h6"]);
const headings = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);

/** HTML5 parsing repairs optional closing tags and decodes named/numeric entities. */
export function parseHtmlBlocks(source: string, images = false): DocBlock[] {
  const blocks: DocBlock[] = [];
  let text = "";
  let kind: "heading" | "paragraph" = "paragraph";
  const lists: { next: number | undefined }[] = [];
  let marker = "";
  let preformatted = false;
  const tables: { rows: string[][]; row: string[]; cell: string | undefined }[] = [];
  const flush = () => {
    const value = preformatted ? text : text.split("\n").map(line => line.replace(/[\t\r\f ]+/g, " ").trim()).join("\n");
    if (value) {
      blocks.push(preformatted ? { kind, text: marker + value, preformatted: true } : { kind, text: marker + value });
      marker = "";
    }
    text = "";
  };
  const append = (value: string) => {
    const table = tables.at(-1);
    if (table) {
      if (table.cell !== undefined) table.cell += value;
    } else text += value;
  };
  const stack: { node: Node; exit?: boolean }[] = [{ node: parse(source) }];
  while (stack.length) {
    const { node, exit } = stack.pop()!;
    if ("value" in node && node.nodeName === "#text") {
      append(preformatted ? node.value : node.value.replace(/[\t\n\r\f ]+/g, " "));
      continue;
    }
    const tag = "tagName" in node ? node.tagName : "";
    if (hidden.has(tag)) continue;
    if (tag === "table") {
      if (exit) {
        const table = tables.pop()!;
        if (tables.length) append(table.rows.map(row => row.join(" ")).join(" "));
        else blocks.push({ kind: "table", rows: table.rows });
      } else {
        if (!tables.length) flush();
        tables.push({ rows: [], row: [], cell: undefined });
      }
    } else if (tables.length) {
      const table = tables.at(-1)!;
      if (tag === "tr") {
        if (exit) table.rows.push(table.row);
        else table.row = [];
      } else if (tag === "td" || tag === "th") {
        if (exit) {
          table.row.push((table.cell ?? "").replace(/[\t\n\r\f ]+/g, " ").trim());
          table.cell = undefined;
        } else table.cell = "";
      } else if (boundaries.has(tag) || tag === "br") append(" ");
    } else if (tag === "img" && !exit && images && "attrs" in node) {
      const image = htmlPngImage(node.attrs);
      if (image) { flush(); blocks.push(image); }
    } else if (tag === "pre") {
      flush();
      preformatted = !exit;
      kind = "paragraph";
    } else if (preformatted) {
      if (tag === "br" && !exit) append("\n");
    } else if (boundaries.has(tag)) {
      flush();
      kind = !exit && headings.has(tag) ? "heading" : "paragraph";
      if (tag === "ul" || tag === "ol") {
        if (exit) lists.pop();
        else lists.push({ next: tag === "ol" ? 1 : undefined });
      } else if (tag === "li") {
        const list = lists.at(-1);
        marker = exit || !list ? "" : list.next === undefined ? "• " : `${list.next++}. `;
      }
    } else if (tag === "br" && !exit) append("\n");
    if (!exit && "childNodes" in node) {
      stack.push({ node, exit: true });
      for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push({ node: node.childNodes[i]! });
    }
  }
  flush();
  return blocks;
}

export function escapeHtmlText(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
