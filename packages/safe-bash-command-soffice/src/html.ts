import type { DocxPageSize } from "./docx-page-size.js";
import type { DocxLineSpacing } from "./docx-line-spacing.js";
import type { DocxParagraphBorder } from "./docx-paragraph-borders.js";
import type { DocxTabStop } from "./docx-tab-stops.js";
import type { DocxTableBorders } from "./docx-table-borders.js";
import type { DocxFontFamily } from "./docx-run-font.js";
import type { DocxIndent } from "./docx-indent.js";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { htmlPngImage } from "./html-image.js";
import { parse as parseCss, ident } from "css-tree";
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
  cellParagraphs?: {left: number; top: number; inset?: number; alignment?: "center" | "right" | undefined; margins?: [number, number]; text: string; styles: NonNullable<DocBlock["styles"]>}[][][];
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

function inlineColor(style: string, inherited: string | undefined): string | undefined {
  const declarations = parseCss(style, { context: "declarationList" });
  let color = inherited, important = false;
  if (declarations.type !== "DeclarationList") return color;
  declarations.children.forEach(declaration => {
    if (declaration.type !== "Declaration" || ident.decode(declaration.property).toLowerCase() !== "color" ||
      important && !declaration.important || declaration.value.type !== "Value") return;
    const values = declaration.value.children.toArray(), value = values[0];
    if (values.length !== 1 || value?.type !== "Hash" || ![3, 6].includes(value.value.length) ||
      !Array.from(value.value).every(char => "0123456789abcdefABCDEF".includes(char))) return;
    color = value.value.length === 3 ? Array.from(value.value, char => char + char).join("") : value.value;
    important = !!declaration.important;
  });
  return color;
}

/** HTML5 parsing repairs optional closing tags and decodes named/numeric entities. */
export function parseHtmlBlocks(source: string, images = false): DocBlock[] {
  const blocks: DocBlock[] = [];
  let text = "";
  let kind: "heading" | "paragraph" = "paragraph";
  const lists: { next: number | undefined }[] = [];
  let marker = "";
  let preformatted = false;
  let styles: NonNullable<DocBlock["styles"]> = [];
  const tables: { rows: string[][]; row: string[]; cell: string | undefined }[] = [];
  const flush = () => {
    const value = preformatted ? text : text.split("\n").map(line => line.replace(/[\t\r\f ]+/g, " ").trim()).join("\n");
    if (value) {
      const block: DocBlock = preformatted ? { kind, text: marker + value, preformatted: true } : { kind, text: marker + value };
      if (styles.length) {
        const normalized: NonNullable<DocBlock["styles"]> = [];
        let sourceOffset = 0, outputOffset = marker.length, styleIndex = 0;
        const retainColor = (offset: number) => {
          while (styles[styleIndex] && styles[styleIndex]!.end <= offset) styleIndex++;
          const active = styles[styleIndex], color = active && active.start <= offset ? active.color : undefined;
          const previous = normalized.at(-1);
          if (color) {
            if (previous?.color === color && previous.end === outputOffset) previous.end++;
            else normalized.push({ start: outputOffset, end: outputOffset + 1, bold: false, italic: false, color });
          }
          outputOffset++;
        };
        for (const [index, line] of text.split("\n").entries()) {
          if (index) retainColor(sourceOffset - 1);
          const start = preformatted ? 0 : line.length - line.trimStart().length;
          const end = preformatted ? line.length : line.trimEnd().length;
          for (let offset = start; offset < end; offset++) {
            if (!preformatted && line[offset] === " " && offset > start && line[offset - 1] === " ") continue;
            retainColor(sourceOffset + offset);
          }
          sourceOffset += line.length + 1;
        }
        if (normalized.length) block.styles = normalized;
      }
      blocks.push(block);
      marker = "";
    }
    text = "";
    styles = [];
  };
  const append = (value: string, color?: string) => {
    const table = tables.at(-1);
    if (table) {
      if (table.cell !== undefined) table.cell += value;
    } else {
      if (color && value) styles.push({ start: text.length, end: text.length + value.length, bold: false, italic: false, color });
      text += value;
    }
  };
  const stack: { node: Node; exit?: boolean; color?: string | undefined }[] = [{ node: parse(source) }];
  while (stack.length) {
    const { node, exit, color: inherited } = stack.pop()!;
    if ("value" in node && node.nodeName === "#text") {
      append(preformatted ? node.value : node.value.replace(/[\t\n\r\f ]+/g, " "), inherited);
      continue;
    }
    const tag = "tagName" in node ? node.tagName : "";
    if (hidden.has(tag)) continue;
    const style = !exit && "attrs" in node ? node.attrs.find(attr => attr.name === "style")?.value : undefined;
    const color = style === undefined ? inherited : inlineColor(style, inherited);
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
      if (tag === "br" && !exit) append("\n", color);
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
    } else if (tag === "br" && !exit) append("\n", color);
    if (!exit && "childNodes" in node) {
      stack.push({ node, exit: true, color });
      for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push({ node: node.childNodes[i]!, color });
    }
  }
  flush();
  return blocks;
}

export function escapeHtmlText(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
