import {htmlLanguageChannel, htmlLocale, type HtmlLanguageChannel} from "./html-language.js";
import {htmlNoteElements} from "./html-note-import.js";
export { escapeHtmlText } from "./html-escape.js";
import type {drawDocxBidiLine} from "./docx-bidi-pdf.js";
import type { DocxRunBorder } from "./docx-run-border.js";
import type { FootnoteLine } from "./docx-footnotes.js";
import type { DocxPageSize } from "./docx-page-size.js";
import type {DocxCellVertical} from "./docx-cell-vertical.js";
import type { DocxLineSpacing } from "./docx-line-spacing.js";
import { docxParagraphBorderPaint, type DocxParagraphBorder } from "./docx-paragraph-borders.js";
import type { DocxTabStop } from "./docx-tab-stops.js";
import type { DocxTableBorders } from "./docx-table-borders.js";
import type { HtmlTableBorder } from "./html-table-border.js";
import { docxRunFont, type DocxFontFamily } from "./docx-run-font.js";
import type { DocxIndent } from "./docx-indent.js";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { htmlDataImage } from "./html-image.js";
import { cssLength } from "./html-css-length.js";
import { htmlColors } from "./html-colors.js";
import parseCss from "css-tree/parser";
import { ident } from "css-tree/utils";
import type { Block, CssNode } from "css-tree";
import type { RetainedImage } from "./retained-blocks.js";
import type { DocxMathBox } from "./docx-math.js";
import { docxFontHeight } from "./docx-font-height.js";
import { docxRunWidth } from "./docx-run-size.js";
import { htmlTableWidths } from "./html-table-widths.js";

import { formatCounter } from "./retained-docx-numbering.js";

type Node = DefaultTreeAdapterMap["node"];

export interface DocBlock {
  paragraphStyle?: import("./rtf-styles.js").RtfStyle | undefined;
  bookmarks?: {offset: number; name: string; start: boolean}[];
  list?: import("./rtf-lists.js").RtfList | undefined;
  /** ODT HTML bridge: ancestry includes uncounted paragraphs in the same item. */
  htmlListItems?: {id: number; item: number; start: number; format: string}[];
  /** One-based HTML list depth, including uncounted continuation paragraphs. */
  htmlListLevel?: number;
  textFrame?: import("./docx-text-frame.js").DocxTextFrame & {first: boolean; position?: {x: number; y: number}};
  comments?: {offset: number; contents: string; author: string; date: string}[];
  word97Deletions?: {start: number; end: number; author: string; date: number}[];
  word97Comment?: {start: number; end: number; reference: number; text: string; author: string; initials: string; date: number};
  word97Endnotes?: {offset: number; blocks: DocBlock[]}[];
  word97Footnotes?: {start: number; note: DocBlock}[];
  word97Fields?: {start: number; end: number; instruction: string; uri?: string}[];
  word97Bookmarks?: {name: string; start: number; end: number}[];
  /** Editable single-level decimal list, starting at one. */
  decimalListId?: string | undefined;
  direction?: "ltr" | "rtl" | undefined;
  /** Writer body glyph paint only; layout and decorations keep their origins. */
  bodyGlyphOriginOffset?: number;
  paragraphMarkHidden?: boolean;
  paragraphFont?: {size: number | undefined; bold: boolean; italic: boolean; fontFamily: DocxFontFamily | undefined; sourceFontFamily?: string | undefined; color?: string | undefined; autoKerning?: boolean | undefined};
  outline?: {level: number; title: string};
  pageSize?: DocxPageSize;
  pageNumberStart?: number;
  pageNumberFormat?: string;
  indent?: DocxIndent | undefined;
  tabStops?: DocxTabStop[] | undefined;
  defaultTabStop?: number;
  paragraphBox?: import("./retained-blocks.js").RetainedParagraphBox | undefined;
  paragraphFill?: string | undefined;
  spaceBefore?: number;
  beforeAuto?: boolean;
  afterAuto?: boolean;
  spacingContext?: {style: string; enabled: boolean};
  spaceAfter?: number;
  endnoteSeparator?: number;
  portionBoundaries?: number[];
  bottomBorder?: DocxParagraphBorder | undefined;
  htmlRuleWidthPercent?: number;
  footnotes?: FootnoteLine<Uint8Array>[];
  lineSpacing?: DocxLineSpacing | undefined;
  propLineSpacingShrinksFirstLine?: boolean;
  addExternalLeading?: boolean;
  suppressLineNumbers?: boolean;
  snapToGrid?: boolean;
  keepLines?: boolean | undefined;
  pageBreakBefore?: boolean;
  keepNext?: boolean;
  widowControl?: boolean;
  widows?: number;
  orphans?: number;
  hyphenate?: boolean;
  kind: "heading" | "paragraph" | "table" | "image" | "pageBreak" | "pageBreakBefore" | "columnBreak";
  text?: string;
  textAlignment?: import("./docx-text-alignment.js").DocxTextAlignment | undefined;
  alignment?: "left" | "center" | "right" | "both" | "distribute" | undefined;
  doNotExpandShiftReturn?: boolean;
  justifyLinesWithShrinking?: boolean;
  preformatted?: boolean;
  styles?: { rtfCharacterStyle?: import("./rtf-styles.js").RtfStyle | undefined; characterBoldReset?: boolean | undefined; boldReset?: boolean | undefined; trackedChange?: import("./rtf-revisions.js").RtfRevision | undefined; revision?: boolean | undefined; htmlNote?: {kind: "footnote" | "endnote"; number: number; paragraphs: string[]}; noteId?: number | undefined; noteKind?: "footnote" | "endnote" | undefined; checkbox?: boolean | undefined; legacyDropdown?: {selection: number; choices: string[]} | undefined; hidden?: boolean | undefined; characterStyle?: number | undefined; sourceFontFamily?: string | undefined; word97Insertion?: {author: string; date: number} | undefined; documentField?: import("./docx-body-fields.js").DocxDocumentField | undefined; markerAdvance?: number | undefined; htmlListMarker?: "ordered" | "bullet"; autoKerning?: boolean | undefined; rtfNoLigatures?: boolean | undefined; spaceExpansion?: number; preserveSpace?: boolean; hardBreak?: boolean; start: number; end: number; bold: boolean; italic: boolean; rotation?: boolean | 270 | undefined; outline?: boolean | undefined; border?: DocxRunBorder | undefined; borderNone?: boolean | undefined; caps?: boolean | undefined; smallCaps?: boolean | undefined; turkishCase?: boolean | undefined; language?: string | undefined; languageAsian?: string | undefined; languageCs?: string | undefined; imprint?: boolean | undefined; shadow?: boolean | undefined; emboss?: boolean | undefined; fontFamily?: DocxFontFamily | undefined; strikeWords?: boolean | undefined; strike?: boolean | "double" | "bold" | "/" | "X"; fontStrike?: boolean; overline?: boolean | "wave" | "bold" | "double" | undefined; overlineColor?: string | undefined; underline?: number | undefined; underlineTab?: boolean; underlineOffset?: number | undefined; underlineColor?: string | undefined; color?: string | undefined; highlight?: boolean | string | undefined; shading?: string | false | undefined; tabShading?: string | undefined; fontFamilyCs?: string | undefined; boldCs?: boolean | undefined; italicCs?: boolean | undefined; sizeCs?: number | undefined; size?: number | undefined; emphasis?: number | undefined; ruby?: import("./docx-ruby.js").DocxRuby | undefined; combineBrackets?: string | undefined; combine?: boolean | undefined; horizontalScale?: number | undefined; characterSpacing?: number | undefined; htmlEscapement?: {size: number; percent: 33 | -8}; baselineRise?: number | undefined; baselineReset?: boolean | undefined; position?: number | undefined; citationSize?: number | undefined; footnoteReference?: boolean | undefined; noteLabel?: boolean | undefined; escapementSize?: number | undefined; verticalAlign?: "superscript" | "subscript" | undefined; uri?: string | undefined; pageField?: false | "PAGE" | "NUMPAGES" | undefined; pageFieldFormat?: string | undefined; math?: DocxMathBox | undefined; image?: {textFrame?: {x: number; y: number}; bytes: Uint8Array; frameShadow?: RetainedImage["frameShadow"]; drawShadow?: RetainedImage["drawShadow"]; drawGlow?: RetainedImage["drawGlow"]; frameBorders?: RetainedImage["frameBorders"]; framePadding?: RetainedImage["framePadding"]; opacity?: number | undefined; width: number; height: number; flipHorizontal?: boolean | undefined; rotation?: number; crop?: RetainedImage["crop"]; margins?: RetainedImage["margins"]} }[];
  hyperlinkRanges?: {start: number; end: number; source: number}[];
  rows?: string[][];
  cellVerticals?: DocxCellVertical[][];
  cellColSpans?: number[][];
  cellRowSpans?: number[][];
  cellDirections?: ("tbRl" | "btLr" | undefined)[][];
  cellBorders?: import("./odp-cell-borders.js").OdpCellBorders[][];
  cellFills?: (string | undefined)[][];
  cellStyles?: NonNullable<DocBlock["styles"]>[][];
  cellParagraphs?: {paragraphFont?: DocBlock["paragraphFont"]; boundary?: import("./docx-cell.js").DocxCellBoundary; nested?: number; paragraphFontSize?: number; comments?: (NonNullable<DocBlock["comments"]>[number] & {x?: number | undefined})[] | undefined; spacingContext?: DocBlock["spacingContext"]; tabWidth?: (offset: number) => {width: number; decimal: number} | undefined; tabStops?: DocxTabStop[]; defaultTabStop?: number; tabOffset?: number; firstLine?: number; shaped?: Parameters<typeof drawDocxBidiLine>[2] & {segments?: () => Generator<{line: Parameters<typeof drawDocxBidiLine>[2]; left: number}>} | undefined; direction?: "ltr" | "rtl"; paragraphFontHeight?: number; paragraphMarkMetrics?: {ascent: number; height: number}; left: number; top: number; height?: number; lineSpacing?: DocxLineSpacing | undefined; before?: number | undefined; after?: number | undefined; continuation?: boolean; inset?: number; alignment?: "center" | "right" | undefined; margins?: [number, number]; text: string; styles: NonNullable<DocBlock["styles"]>; image?: {textFrame?: {x: number; y: number}; bytes: Uint8Array; width: number; height: number; margins?: RetainedImage["margins"]}}[][][];
  headerRows?: number;
  borders?: DocxTableBorders | undefined;
  columnWidths?: number[] | undefined;
  htmlAutoWidth?: boolean;
  htmlCellPadding?: number;
  htmlCellSpacing?: number;
  htmlLayoutBorder?: number;
  htmlBorder?: HtmlTableBorder;
  tableIndent?: number | undefined;
  bidiVisual?: boolean | undefined;
  exactRowHeights?: (number | undefined)[];
  minimumRowHeights?: (number | undefined)[];
  imageBytes?: Uint8Array;
  imageOpacity?: number | undefined;
  frameShadow?: RetainedImage["frameShadow"]; drawShadow?: RetainedImage["drawShadow"]; drawGlow?: RetainedImage["drawGlow"];
  frameBorders?: RetainedImage["frameBorders"]; framePadding?: RetainedImage["framePadding"];
  alt?: string;
  crop?: RetainedImage["crop"];
  pagePosition?: RetainedImage["pagePosition"];
  imageMargins?: RetainedImage["margins"];
  imageContinues?: boolean;
  rotation?: number;
  flipHorizontal?: boolean;
  flipVertical?: boolean;
  width?: number;
  height?: number;
}

const hidden = new Set(["head", "script", "style", "template"]);
const boundaries = new Set(["caption", "p", "div", "section", "article", "header", "footer", "main", "aside", "address", "blockquote", "li", "ul", "ol", "pre", "dl", "dt", "dd", "h1", "h2", "h3", "h4", "h5", "h6"]);
const headings = new Map([
  ["h1", {size: 24, before: 12, after: 6}],
  ["h2", {size: 18, before: 10, after: 6}],
  ["h3", {size: 14, before: 7, after: 6}],
  ["h4", {size: 12, before: 6, after: 6}],
  ["h5", {size: 10, before: 6, after: 3}],
  ["h6", {size: 7, before: 3, after: 3}],
]);

type InlineStyle = Pick<NonNullable<DocBlock["styles"]>[number], "language" | "languageAsian" | "languageCs" | "noteId" | "noteKind" | "color" | "highlight" | "size" | "fontFamily" | "verticalAlign" | "uri" | "strike" | "underline"> & Partial<Pick<NonNullable<DocBlock["styles"]>[number], "bold" | "italic">> & Pick<DocBlock, "alignment" | "lineSpacing"> & { firstLine?: number; locale?: string | undefined };

function cssColor(value: CssNode | undefined): string | undefined {
  if (value?.type === "Function" && ident.decode(value.name).toLowerCase() === "rgb") {
    const parts = value.children.toArray();
    if (parts.length !== 5 || !parts.every((part, index) => index % 2
      ? part.type === "Operator" && part.value === ","
      : (part.type === "Number" || part.type === "Percentage") && Number.isFinite(Number(part.value)))) return;
    return parts.filter(part => part.type === "Number" || part.type === "Percentage").map(part => {
      // Writer CSS1Expression::GetColor truncates percentages before scaling,
      // but scales decimal channels by 255 and stores the resulting byte.
      let channel = parseInt(part.value, 10) || 0;
      if (channel < 0) channel = 0;
      else if (part.type === "Percentage") channel = Math.trunc(Math.min(channel, 100) * 255 / 100);
      else if (channel > 255) channel = 255;
      else if (part.value.includes(".")) channel = Math.trunc(Number(part.value) * 255);
      return (channel & 255).toString(16).padStart(2, "0");
    }).join("");
  } else if (value?.type === "Identifier") {
    return htmlColors.get(ident.decode(value.name).toLowerCase());
  } else {
    if (value?.type !== "Hash" || ![3, 6].includes(value.value.length) ||
      !Array.from(value.value).every(char => "0123456789abcdefABCDEF".includes(char))) return;
    return value.value.length === 3 ? Array.from(value.value, char => char + char).join("") : value.value;
  }
}

function cssAlignment(value: CssNode | undefined): Pick<InlineStyle, "alignment"> | undefined {
  if (value?.type !== "Identifier" && value?.type !== "String") return;
  const alignment = (value.type === "String" ? value.value : ident.decode(value.name)).toLowerCase();
  if (alignment !== "left" && alignment !== "center" && alignment !== "right" && alignment !== "justify") return;
  return {alignment: alignment === "left" ? undefined : alignment === "justify" ? "both" : alignment};
}

function cssLocale(value: CssNode | undefined): string | undefined {
  const locale = htmlLocale(value?.type === "Identifier" ? ident.decode(value.name) : value?.type === "String" ? value.value : "");
  // Writer ignores unregistered long language names, even when BCP 47 accepts their syntax.
  return locale && new Intl.Locale(locale).language.length <= 3 ? locale : undefined;
}

function cssDecoration(values: CssNode[]): Pick<InlineStyle, "underline" | "strike"> | undefined {
  const lines = values.map(value => value.type === "Identifier" ? ident.decode(value.name).toLowerCase() : "");
  if (!lines.length || lines.some(line => !["none", "underline", "overline", "line-through", "blink"].includes(line)) ||
    new Set(lines).size !== lines.length || lines.includes("none") && lines.length !== 1) return;
  // Writer imports each decoration independently; none explicitly clears them.
  const result: Pick<InlineStyle, "underline" | "strike"> = {};
  if (lines.includes("underline")) result.underline = 1;
  else if (lines.includes("none")) result.underline = 0;
  if (lines.includes("line-through")) result.strike = true;
  else if (lines.includes("none")) result.strike = false;
  return result;
}

function cssFontFamily(values: CssNode[]): Pick<InlineStyle, "fontFamily"> | undefined {
  const families: string[] = [];
  let name: string[] = [];
  for (const part of values) {
    if (part.type === "Identifier") name.push(ident.decode(part.name));
    else if (part.type === "String" && !name.length) name.push(part.value);
    else if (part.type === "Operator" && part.value === "," && name.length) {
      families.push(name.join(" ")); name = [];
    } else return;
  }
  if (!name.length) return;
  families.push(name.join(" "));
  for (const family of families) {
    const generic = family.toLowerCase();
    try {
      return {fontFamily: generic === "serif" ? "Times-Roman" : generic === "sans-serif" ? "Helvetica" :
        generic === "monospace" ? "DejaVu Sans Mono" : docxRunFont(family)};
    } catch { /* Try the next author fallback without accessing host fonts. */ }
  }
  return {};
}

function inlineStyle(style: string, inherited: InlineStyle, tag: string): InlineStyle {
  const declarations = parseCss(style, { context: "declarationList" });
  const result = { ...inherited }, important = new Set<string>();
  if (declarations.type !== "DeclarationList") return result;
  declarations.children.forEach(declaration => {
    if (declaration.type !== "Declaration" || declaration.value.type !== "Value") return;
    const property = ident.decode(declaration.property).toLowerCase();
    if (important.has(property) && !declaration.important) return;
    const values = declaration.value.children.toArray(), value = values[0];
    if (property === "font-family") {
      const fontFamily = cssFontFamily(values);
      if (!fontFamily) return;
      Object.assign(result, fontFamily);
      if (declaration.important) important.add(property);
      return;
    }
    if (property === "text-decoration") {
      const decoration = cssDecoration(values);
      if (!decoration) return;
      Object.assign(result, decoration);
      if (declaration.important) important.add(property);
      return;
    }
    if (values.length !== 1) return;
    if (property === "so-language") {
      const locale = cssLocale(value);
      if (!locale) return;
      if (tag === "body") Object.assign(result, {language: locale, languageAsian: locale, languageCs: locale, locale: undefined});
      else result.locale = locale;
    } else if (property === "color" || property === "background-color" && tag !== "p") {
      const field = property === "color" ? "color" : "highlight";
      if (field === "highlight" && value?.type === "Identifier" && ident.decode(value.name).toLowerCase() === "transparent") {
        result.highlight = false;
        if (declaration.important) important.add(property);
        return;
      }
      const color = cssColor(value);
      if (color === undefined) return;
      result[field] = color;
    } else if (property === "font-weight" && value?.type === "Number") {
      const weight = Number(value.value);
      // Writer converts numeric weights to an unsigned 16-bit integer first.
      if (!Number.isFinite(weight) || weight < 0 || weight > 65535) return;
      result.bold = Math.trunc(weight) > 400;
    } else if (property === "font-weight" || property === "font-style") {
      if (value?.type !== "Identifier") return;
      const name = ident.decode(value.name).toLowerCase();
      const enabled = property === "font-weight" ? "bold" : "italic";
      // Writer treats relative weight keywords as absolute bold/normal values.
      if (name !== enabled && name !== "normal" && !(enabled === "italic" ? name === "oblique" : name === "bolder" || name === "lighter")) return;
      result[enabled] = name !== "normal" && name !== "lighter";
    } else if (property === "font-size") {
      if (value?.type !== "Dimension") return;
      const unit = ident.decode(value.unit).toLowerCase();
      if (unit !== "pt" && unit !== "px") return;
      const size = Number(value.value);
      if (!Number.isFinite(size) || size < 0) return;
      // Writer truncates pixels before converting to twips at 96 DPI;
      // zero heights and values outside its signed-integer guard are ignored.
      if (unit === "px" && (size < 1 || size >= 0x7fffffff / 2)) return;
      result.size = unit === "px" ? Math.trunc(size) * 0.75 : size;
    } else if (property === "line-height") {
      // Writer's normal and zero heights create no spacing item, preserving prior spacing.
      if (value?.type === "Number" || value?.type === "Percentage") {
        // Writer truncates CSS to whole percentages. Round up in shared 240ths
        // so layout's DOCX truncation preserves that percentage (e.g. 121%).
        const percent = Math.trunc(Number(value.value) * (value.type === "Number" ? 100 : 1));
        const line = Math.ceil(percent * 240 / 100);
        if (percent <= 0 || !Number.isSafeInteger(line) || line > 2147483647) return;
        result.lineSpacing = {line, rule: "auto"};
      } else {
        if (value?.type !== "Dimension") return;
        // Writer truncates pixel line heights before converting at 96 DPI.
        const length = cssLength(ident.decode(value.unit).toLowerCase() === "px"
          ? {...value, value: String(Math.trunc(Number(value.value)))} : value);
        if (length === undefined || length <= 0) return;
        // Writer imports absolute CSS lengths as minimum, not exact, heights.
        const line = Math.round(length * 20);
        if (!Number.isSafeInteger(line) || line > 2147483647) return;
        // Writer clamps absolute heights to 2.5mm, rounded to 142 twips.
        result.lineSpacing = {line: Math.max(line, 142), rule: "atLeast"};
      }
    } else if (property === "text-indent") {
      // Writer ignores unitless numbers and percentages, including zero.
      if (value?.type !== "Dimension") return;
      // Pixel text indents truncate toward zero before conversion at 96 DPI.
      const length = cssLength(ident.decode(value.unit).toLowerCase() === "px"
        ? {...value, value: String(Math.trunc(Number(value.value)))} : value);
      if (length === undefined) return;
      result.firstLine = length;
    } else if (property === "text-align") {
      Object.assign(result, cssAlignment(value));
    } else return;
    // Writer applies valid line heights, text indents and alignments in declaration order, ignoring !important.
    if (declaration.important && property !== "line-height" && property !== "text-indent" && property !== "text-align") important.add(property);
  });
  return result;
}

function paragraphStyle(style: string | Block, tag = "p", idStyles: Block[] = []): Pick<DocBlock, "spaceBefore" | "spaceAfter" | "lineSpacing" | "indent" | "paragraphFill" | "paragraphBox" | "bottomBorder" | "keepLines" | "keepNext" | "widows" | "orphans"> & {pageBreakBefore?: "always" | "auto" | "left" | "right"; pageBreakAfter?: boolean; quotationMargins?: {left?: number; right?: number}} {
  const heading = headings.get(tag);
  let bottomPadding = 1.4, topPadding = 1.4, leftPadding = 1.4, rightPadding = 1.4;
  let boxChanged = false;
  // A component-only style has no visible width until a width or full border
  // declaration supplies one. Only the full shorthand defaults to medium.
  const borders = new Map(["top", "right", "bottom", "left"].map(side => [side, {width: 0, color: "000000", style: "none"}]));
  const changedSides = new Set<string>();
  const result: ReturnType<typeof paragraphStyle> = { ...(["ol", "ul", "li"].includes(tag) ? {} : {spaceBefore: heading?.before ?? 0}), ...(heading ? {spaceAfter: heading.after} : {}), lineSpacing: { line: heading ? 240 : 276, rule: "auto" } };
  // Writer's List Contents style adds 1cm; an authored left margin replaces it.
  if (tag === "dd") result.indent = {left: 567 / 20, firstLine: 0};
  const declarations = typeof style === "string" ? parseCss(style, { context: "declarationList" }) : style;
  const important = new Set<string>();
  if (declarations.type !== "DeclarationList" && declarations.type !== "Block") return result;
  const applyDeclaration = (declaration: CssNode) => {
    if (declaration.type !== "Declaration" || declaration.value.type !== "Value") return;
    const property = ident.decode(declaration.property).toLowerCase();
    if ((property === "padding" || property === "padding-bottom" || property === "padding-top" || property === "padding-left" || property === "padding-right") && tag === "p") {
      const values = declaration.value.children.toArray().map(value => {
        const length = property === "padding" && value.type !== "Dimension" ? undefined : cssLength(value);
        return length !== undefined && length >= 0 ? Math.max(1.4, length) : undefined;
      });
      if (property !== "padding" && values.length !== 1) return;
      if (values.some(value => value !== undefined)) boxChanged = true;
      // Writer skips unsupported shorthand components, including unitless zero.
      // Accepted first/second components establish fallbacks before later sides.
      const top = values[0], right = values[1] ?? top, bottom = values[2] ?? top, left = values[3] ?? right;
      if (property === "padding" || property === "padding-top") topPadding = top ?? topPadding;
      if (property === "padding" || property === "padding-right") rightPadding = (property === "padding" ? right : top) ?? rightPadding;
      if (property === "padding" || property === "padding-bottom") bottomPadding = (property === "padding" ? bottom : top) ?? bottomPadding;
      if (property === "padding" || property === "padding-left") leftPadding = (property === "padding" ? left : top) ?? leftPadding;
      return;
    }
    if ((property === "border-width" || property === "border-top-width" || property === "border-right-width" || property === "border-bottom-width" || property === "border-left-width") && tag === "p") {
      const widths = declaration.value.children.toArray().map(value => {
        const name = value.type === "Identifier" ? ident.decode(value.name).toLowerCase() : undefined;
        // Writer resets numeric tokens (including 0) to medium. Only a
        // dimension can supply an absolute zero and remove a styled border.
        const length = value.type === "Dimension" ? cssLength(value) : undefined;
        return name === "thin" ? 0.05 : name === "thick" ? 0.75 : length !== undefined && length >= 0 ? length : 0.5;
      });
      const top = widths[0];
      if (top === undefined) return;
      boxChanged = true;
      const right = widths[1] ?? top, bottom = widths[2] ?? top, left = widths[3] ?? right;
      for (const [side, width] of [["top", top], ["right", right], ["bottom", bottom], ["left", left]] as const) {
        if (property !== "border-width" && property !== `border-${side}-width`) continue;
        changedSides.add(side);
        borders.get(side)!.width = property === "border-width" ? width : top;
      }
      return;
    }
    if (property === "border-color" && tag === "p") {
      boxChanged = true;
      const colors = declaration.value.children.toArray().map(cssColor);
      // Writer applies the first color to bottom, then copies bottom to top
      // and left, and left to right, even when that token is unsupported.
      // The second component updates left and copies it to right; the last
      // two update bottom and left independently without resetting components.
      const top = colors[0] ?? borders.get("bottom")!.color;
      const right = colors[1] ?? top, bottom = colors[2] ?? top, left = colors[3] ?? right;
      for (const [side, color] of [["top", top], ["right", right], ["bottom", bottom], ["left", left]] as const) {
        changedSides.add(side);
        borders.get(side)!.color = color;
      }
      return;
    }
    if (property === "border-style" && tag === "p") {
      boxChanged = true;
      const styles = declaration.value.children.toArray().map(value => {
        const name = value.type === "Identifier" ? ident.decode(value.name).toLowerCase() : undefined;
        return name === "none" || name === "solid" || name === "dotted" || name === "dashed" || name === "double" || name === "inset" || name === "outset" || name === "groove" || name === "ridge" ? name : undefined;
      });
      // Like colors, Writer copies fallback styles even for unsupported tokens.
      // Keep widths and colors when hidden so a later style can restore them.
      const top = styles[0] ?? borders.get("bottom")!.style;
      const right = styles[1] ?? top, bottom = styles[2] ?? top, left = styles[3] ?? right;
      for (const [side, style] of [["top", top], ["right", right], ["bottom", bottom], ["left", left]] as const) {
        changedSides.add(side);
        borders.get(side)!.style = style;
      }
      return;
    }
    if ((property === "border" || property === "border-bottom" || property === "border-top" || property === "border-left" || property === "border-right") && tag === "p") {
      // Writer's shorthand starts at medium width with no style, and updates
      // each side's retained color only when a color token is supplied.
      let width: number | undefined = property === "border" ? 0.5 : undefined;
      let color: string | undefined, style: string | undefined = property === "border" ? "none" : undefined;
      for (const value of declaration.value.children) {
        const name = value.type === "Identifier" ? ident.decode(value.name).toLowerCase() : undefined;
        if (name === "solid" || name === "none" || name === "dotted" || name === "dashed" || name === "double" || name === "inset" || name === "outset" || name === "groove" || name === "ridge") style = name;
        else if (property === "border" && (name === "thin" || name === "medium" || name === "thick")) width = name === "thin" ? 0.05 : name === "medium" ? 0.5 : 0.75;
        else {
          const length = cssLength(value), parsedColor = cssColor(value);
          if (length !== undefined && length >= 0) width = length;
          else if (parsedColor !== undefined) color = parsedColor;
          else return;
        }
      }
      boxChanged = true;
      for (const side of ["top", "right", "bottom", "left"] as const) {
        if (property !== "border" && property !== `border-${side}`) continue;
        changedSides.add(side);
        const border = borders.get(side)!;
        if (color !== undefined) border.color = color;
        if (style === "none" || width === 0 && style === undefined) {
          border.style = "none";
          if (width !== undefined) border.width = width;
        }
        else if ((style === "solid" || style === "dotted" || style === "dashed" || style === "double" || style === "inset" || style === "outset" || style === "groove" || style === "ridge") && width !== undefined) {
          border.width = width;
          border.style = style;
          border.color = color ?? (property === "border" ? border.color : "000000");
        }
      }
      return;
    }
    if (property === "widows" || property === "orphans") {
      const values = declaration.value.children.toArray(), value = values[0];
      if (values.length !== 1 || value?.type !== "Number") return;
      const count = Number(value.value);
      if (!Number.isInteger(count) || count < 0) return;
      // Writer stores an independent byte-sized count, including zero resets.
      result[property] = Math.min(count, 255);
      return;
    }
    if (property === "page-break-before" || property === "page-break-after" || property === "page-break-inside") {
      if (important.has(property) && !declaration.important) return;
      const values = declaration.value.children.toArray(), value = values[0];
      if (values.length !== 1 || value?.type !== "Identifier") return;
      const name = ident.decode(value.name).toLowerCase();
      if (property === "page-break-inside") {
        if (name !== "avoid" && name !== "auto") return;
        result.keepLines = name === "avoid";
      } else if (property === "page-break-before") {
        if (name !== "always" && name !== "auto" && name !== "left" && name !== "right") return;
        result.pageBreakBefore = name;
      } else {
        if (name !== "always" && name !== "auto" && name !== "left" && name !== "right" && name !== "avoid") return;
        result.pageBreakAfter = name !== "auto" && name !== "avoid";
        if (name === "avoid") result.keepNext = true;
        else delete result.keepNext;
      }
      if (declaration.important) important.add(property);
      return;
    }
    if (property === "background-color") {
      if (important.has(property) && !declaration.important) return;
      const values = declaration.value.children.toArray(), value = values[0];
      if (values.length !== 1) return;
      if (value?.type === "Identifier" && ident.decode(value.name).toLowerCase() === "transparent") delete result.paragraphFill;
      else {
        const color = cssColor(value);
        if (color === undefined) return;
        result.paragraphFill = color;
      }
      if (declaration.important) important.add(property);
      return;
    }
    if (!["margin", "margin-top", "margin-bottom", "margin-left", "margin-right"].includes(property)) return;
    if (tag === "blockquote") {
      const values = declaration.value.children.toArray().map(value => cssLength(value));
      if (!values.length || values.length > (property === "margin" ? 4 : 1) || values.some(value => value === undefined)) return;
      if (property === "margin" || property === "margin-left")
        (result.quotationMargins ??= {}).left = property === "margin" ? values[3] ?? values[1] ?? values[0]! : values[0]!;
      if (property === "margin" || property === "margin-right")
        (result.quotationMargins ??= {}).right = property === "margin" ? values[1] ?? values[0]! : values[0]!;
      if (property === "margin" || property === "margin-bottom")
        result.spaceAfter = Math.max(0, property === "margin" ? values[2] ?? values[0]! : values[0]!);
      return;
    }
    const values = declaration.value.children.toArray().map(value => {
      const length = value.type === "Number" ? undefined : cssLength(value);
      return length !== undefined && length >= 0 ? length : undefined;
    });
    if (!values.length || values.length > (property === "margin" ? 4 : 1) ||
      (tag === "img" || heading) && values.some(value => value === undefined)) return;
    // Writer applies inline margins in declaration order, ignoring !important.
    // It skips numeric margin components. Recognized shorthand values set
    // fallback sides before later recognized components override them.
    const left = property === "margin" ? values[3] ?? values[1] ?? values[0] : values[0];
    if (left !== undefined && (property === "margin" || property === "margin-left")) {
      result.indent = {...result.indent, left, firstLine: 0};
    }
    const right = property === "margin" ? values[1] ?? values[0] : values[0];
    if (right !== undefined && (property === "margin" || property === "margin-right")) {
      result.indent = {left: 0, firstLine: 0, ...result.indent, right};
    }
    for (const [name, field, value] of [
      ["margin-top", "spaceBefore", values[0]],
      ["margin-bottom", "spaceAfter", property === "margin" ? values[2] ?? values[0] : values[0]],
    ] as const) {
      if (value === undefined || property !== "margin" && property !== name) continue;
      result[field] = value;
    }
  };
  // ID rules retain temporary side components. Separate rules replace only
  // their touched sides; inline declarations then update those components
  // before the single box resolution. Class/tag boxes are already resolved.
  for (const block of idStyles) {
    const inherited = new Map(borders);
    for (const side of borders.keys()) borders.set(side, {width: 0, color: "000000", style: "none"});
    changedSides.clear();
    block.children.forEach(applyDeclaration);
    for (const [side, border] of inherited) if (!changedSides.has(side)) borders.set(side, border);
  }
  declarations.children.forEach(applyDeclaration);
  if (!boxChanged) return result;
  // An accepted box update replaces both inherited fields, even with no edges.
  // Keep absent fields for unrelated CSS and unsupported numeric padding.
  result.paragraphBox = undefined;
  result.bottomBorder = undefined;
  // Resolve visible borders only after every component update. Hidden or
  // zero-width borders have no clearance; visible ones keep MIN_BORDER_DIST.
  for (const [side, padding] of [["top", topPadding], ["right", rightPadding], ["bottom", bottomPadding], ["left", leftPadding]] as const) {
    const {width, color, style} = borders.get(side)!;
    if (width > 0 && (style === "inset" || style === "outset" || style === "groove" || style === "ridge")) {
      // Keep authored widths for the shared Writer band geometry, including
      // the bottom edge; its layout width differs from its authored width.
      result.paragraphBox ??= {borders: {}, padding: {}};
      result.paragraphBox.borders[side] = {width, color, style};
      result.paragraphBox.padding[side] = padding;
      continue;
    }
    if (width === 0 || style !== "solid" && style !== "dotted" && style !== "dashed" && style !== "double") continue;
    const border: Omit<DocxParagraphBorder, "space"> = {width, color, ...(style !== "solid" ? {style} : {})};
    if (side === "bottom") result.bottomBorder = {...border, space: padding};
    else {
      // The box renderer takes resolved widths; bottom borders resolve later.
      if (border.style === "double") border.width = docxParagraphBorderPaint({...border, space: padding})!.width;
      result.paragraphBox ??= {borders: {}, padding: {}};
      result.paragraphBox.borders[side] = border;
      result.paragraphBox.padding[side] = padding;
    }
  }
  return result;
}

function htmlStyles(document: Node) {
  const classes = new Map<string, InlineStyle>(), elements = new Map<string, InlineStyle>(), ids = new Map<string, InlineStyle>();
  const paragraphBoxes = new Map<string, Pick<DocBlock, "paragraphBox" | "bottomBorder">>();
  const idBorders = new Map<string, Block[]>();
  const stack = [document];
  while (stack.length) {
    const node = stack.pop()!;
    if (!("childNodes" in node)) continue;
    if ("tagName" in node && node.tagName === "style") {
      const source = node.childNodes.map(child => child.nodeName === "#text" && "value" in child ? child.value : "").join("");
      const sheet = parseCss(source, {positions: true});
      if (sheet.type !== "StyleSheet") continue;
      sheet.children.forEach(rule => {
        // Only standalone and supported Writer element/class selectors; no nested rules or resources.
        if (rule.type !== "Rule" || rule.prelude?.type !== "SelectorList" || rule.prelude.children.size !== 1) return;
        const selector = rule.prelude.children.first;
        if (selector?.type !== "Selector") return;
        const first = selector.children.first, name = selector.children.last;
        if (selector.children.size === 1 && name?.type === "TypeSelector" && ident.decode(name.name).toLowerCase() === "p") {
          const paragraph = paragraphStyle(rule.block);
          if ("paragraphBox" in paragraph) paragraphBoxes.set("p", {
            paragraphBox: paragraph.paragraphBox, bottomBorder: paragraph.bottomBorder
          });
          rule.block.children.forEach(declaration => {
            if (declaration.type !== "Declaration" || ident.decode(declaration.property).toLowerCase() !== "text-align" ||
              declaration.value.type !== "Value" || declaration.value.children.size !== 1) return;
            const alignment = cssAlignment(declaration.value.children.first!);
            if (alignment) elements.set("p", alignment);
          });
          return;
        }
        const id = selector.children.size === 1 && name?.type === "IdSelector";
        const body = selector.children.size === 1 && name?.type === "TypeSelector" && ident.decode(name.name).toLowerCase() === "body";
        if (name?.type !== "ClassSelector" && !id && !body) return;
        const tag = selector.children.size === 2 && first?.type === "TypeSelector" ? ident.decode(first.name).toLowerCase() : undefined;
        // Writer paragraph styles and built-in character styles accept element/class colors.
        // Generic elements (including span, div, abbr, li, td and th) do not.
        if (tag !== undefined ? ![
          "p", "h1", "h2", "h3", "h4", "h5", "h6", "address", "blockquote", "dt", "dd", "pre",
          "em", "cite", "strong", "code", "samp", "kbd", "var", "dfn", "tt",
        ].includes(tag) : selector.children.size !== 1) return;
        // Writer's CSS1 tokenizer needs whitespace before a standalone class dot,
        // except at the start of a sheet. In particular, `p.red{}.red{}` skips `.red`.
        const offset = name.loc!.start.offset;
        if (!id && !body && tag === undefined && offset > 0 && !" \t\r\n".includes(source[offset - 1]!)) return;
        const styles = id ? ids : body || tag !== undefined ? elements : classes, className = ident.decode(name!.name);
        const key = body ? "body" : tag === undefined ? className : `${tag}.${className}`;
        if (id) {
          const children = rule.block.children.filter(declaration => {
            if (declaration.type !== "Declaration") return false;
            const property = ident.decode(declaration.property).toLowerCase();
            return property === "border" || property.startsWith("border-") || property === "padding" || property.startsWith("padding-");
          });
          if (children.size) idBorders.set(key, [...idBorders.get(key) ?? [], {...rule.block, children}]);
        }
        if (!id && !body && (tag === undefined || tag === "p")) {
          const paragraph = paragraphStyle(rule.block);
          if ("paragraphBox" in paragraph) paragraphBoxes.set(`${tag ?? ""}.${className}`, {
            paragraphBox: paragraph.paragraphBox, bottomBorder: paragraph.bottomBorder
          });
        }
        rule.block.children.forEach(declaration => {
          if (declaration.type !== "Declaration" || declaration.value.type !== "Value") return;
          const property = ident.decode(declaration.property).toLowerCase();
          // Writer applies the last valid stylesheet declaration, including after !important.
          const style = styles.get(key) ?? {};
          if (property === "font-family" && !id && !body) {
            const fontFamily = cssFontFamily(declaration.value.children.toArray());
            if (fontFamily) styles.set(key, {...style, ...fontFamily});
            return;
          }
          if (property === "text-decoration" && !id && !body) {
            const decoration = cssDecoration(declaration.value.children.toArray());
            if (decoration) styles.set(key, {...style, ...decoration});
            return;
          }
          if (declaration.value.children.size !== 1) return;
          const value = declaration.value.children.first!;
          if ((property === "color" || property === "background-color") && !id && !body) {
            const field = property === "color" ? "color" : "highlight";
            if (field === "highlight" && value.type === "Identifier" && ident.decode(value.name).toLowerCase() === "transparent") {
              styles.set(key, {...style, highlight: false});
              return;
            }
            const color = cssColor(value);
            if (color !== undefined) styles.set(key, {...style, [field]: color});
          } else if ((property === "font-weight" || property === "font-style") && !id && !body && value.type === "Identifier") {
            const name = ident.decode(value.name).toLowerCase(), enabled = property === "font-weight" ? "bold" : "italic";
            if (name === enabled || name === "normal" || enabled === "italic" && name === "oblique") styles.set(key, {...style, [enabled]: name !== "normal"});
          } else if (property === "text-align" && !body && (tag === undefined || tag === "p")) {
            const alignment = cssAlignment(value);
            if (alignment) styles.set(key, {...style, ...alignment});
          } else if (property === "so-language") {
            const locale = cssLocale(value);
            if (locale) styles.set(key, {...style, ...(body || tag === "p"
              ? {language: locale, languageAsian: locale, languageCs: locale, locale: undefined}
              : {locale})});
          }
        });
      });
    } else {
      for (let index = node.childNodes.length - 1; index >= 0; index--) stack.push(node.childNodes[index]!);
    }
  }
  return {classes, elements, ids, paragraphBoxes, idBorders};
}

function htmlListFormats(root: Node, noteBodies?: Set<Node>) {
  const formats: {format: string; bullet: string}[] = [];
  const discardedStarts = new Set<Node>();
  const stack = [{node: root, depth: 0}];
  while (stack.length) {
    const entry = stack.pop()!, {node} = entry;
    let depth = entry.depth;
    if (noteBodies?.has(node)) continue;
    if ("tagName" in node) {
      const tag = node.tagName;
      if (hidden.has(tag) || tag === "pre") continue;
      // Table cells have their own flattened import; captions remain body blocks.
      if (tag === "table") {
        for (let i = node.childNodes.length - 1; i >= 0; i--) {
          const child = node.childNodes[i]!;
          if ("tagName" in child && child.tagName === "caption") stack.push({node: child, depth});
        }
        continue;
      }
      if (tag === "ol" || tag === "ul") {
        if (!formats[depth]) {
          let format = tag === "ul" ? "bullet" : "decimal", bullet = "•", commit = true;
          // Writer processes attributes backwards. Explicit decimal/unknown TYPE
          // leaves the level undefined unless an earlier START commits it again.
          for (let i = node.attrs.length - 1; i >= 0; i--) {
            const {name, value} = node.attrs[i]!;
            if (name === "start") commit = true;
            else if (name === "type" && value) {
              if (tag === "ol") {
                format = value === "I" ? "upperRoman" : value === "i" ? "lowerRoman" : value === "A" ? "upperLetter" : value === "a" ? "lowerLetter" : "decimal";
                commit = format !== "decimal";
              } else {
                const type = value.toLowerCase();
                bullet = type === "disc" ? "\ue008" : type === "circle" ? "\ue009" : type === "square" ? "\ue00b" : "•";
              }
            }
          }
          // Writer applies inline list styles after TYPE, in declaration order,
          // even after !important. Unsupported values leave the last type intact.
          const css = node.attrs.find(attribute => attribute.name === "style")?.value;
          const declarations = css ? parseCss(css, {context: "declarationList"}) : undefined;
          if (declarations?.type === "DeclarationList") declarations.children.forEach(declaration => {
            if (declaration.type !== "Declaration" || declaration.value.type !== "Value") return;
            const property = ident.decode(declaration.property).toLowerCase();
            if (property !== "list-style-type" && property !== "list-style") return;
            // Writer also accepts shorthand, but only examines its leading type.
            const value = declaration.value.children.first;
            if (value?.type !== "Identifier") return;
            const name = ident.decode(value.name).toLowerCase();
            const numeric = name === "decimal" ? "decimal" : name === "lower-alpha" || name === "lower-latin" ? "lowerLetter" :
              name === "upper-alpha" || name === "upper-latin" ? "upperLetter" : name === "lower-roman" ? "lowerRoman" : name === "upper-roman" ? "upperRoman" : undefined;
            if (numeric) {format = numeric; commit = true;}
            const shape = name === "disc" ? "\ue008" : name === "circle" ? "\ue009" : name === "square" ? "\ue00b" : undefined;
            // Bullet selection does not change an ordered level's numbering type.
            if (shape) {bullet = shape; commit = true;}
          });
          if (commit) formats[depth] = {format, bullet};
          else discardedStarts.add(node);
        }
        depth++;
      }
    }
    if ("childNodes" in node) for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push({node: node.childNodes[i]!, depth});
  }
  return {formats, discardedStarts};
}

/** HTML5 parsing repairs optional closing tags and decodes named/numeric entities. */
export function parseHtmlBlocks(source: string | Node, images = false, noteBodies?: Map<number, {kind: "footnote" | "endnote"; blocks: DocBlock[]}>, noteKinds: readonly ("footnote" | "endnote")[] = ["footnote", "endnote"], editableNumbering: boolean | "odt" = false): DocBlock[] {
  const document = typeof source === "string" ? parse(source) : source, sheet = htmlStyles(document);
  const notes = noteBodies ? htmlNoteElements(document, noteKinds) : undefined;
  const blocks: DocBlock[] = [];
  let script: HtmlLanguageChannel = "language";
  let text = "";
  let kind: "heading" | "paragraph" = "paragraph";
  let headingLevel = 1;
  const lists: { next: number | undefined; start: number; format: string; bullet: string; id: number; item: number; pending: boolean; restart: boolean; continuation?: {next: number | undefined; start: number; id: number} | undefined; spaceBefore: number | undefined; spaceAfter: number | undefined }[] = [];
  let listFormats: ReturnType<typeof htmlListFormats> | undefined;
  let listId = 0, itemId = 0;
  let definitionDepth = 0;
  let addressDepth = 0;
  let lastAddressParagraph: DocBlock | undefined;
  let lastBodyParagraph: DocBlock | undefined;
  let lastBareListParagraph: DocBlock | undefined;
  let numberedItem: DocBlock["list"];
  let marker = "";
  let paragraphFamily: DocxFontFamily | undefined;
  let wholeFamily: {end: number; fontFamily: DocxFontFamily} | undefined;
  let paragraphSize: number | undefined;
  let wholeSize: {end: number; size: number} | undefined;
  let paragraphBold: boolean | undefined;
  let wholeBold: {end: number; bold: boolean} | undefined;
  let paragraphItalic: boolean | undefined;
  let wholeItalic: {end: number; italic: boolean} | undefined;
  let paragraphColor: string | undefined;
  let wholeColor: {end: number; color: string} | undefined;
  let paragraphStrike: InlineStyle["strike"];
  let wholeStrike: {end: number; strike: NonNullable<InlineStyle["strike"]>} | undefined;
  let preformatted = false;
  let preColumn = 0;
  let alignment: DocBlock["alignment"];
  let firstLine: number | undefined;
  let leftMargin = 0;
  const quotations: {left: number; right: number; firstBlock: number; firstHard?: boolean; authoredLeft?: number; authoredRight?: number}[] = [];
  let spacing: ReturnType<typeof paragraphStyle> = {};
  let preformattedLineSpaceAfter: number | undefined;
  let paragraphCss = "";
  let paragraphBreakAfter = false, pendingBreakAfter = false;
  let styles: NonNullable<DocBlock["styles"]> = [];
  let bookmarks: NonNullable<DocBlock["bookmarks"]> = [];
  const tables: { caption: boolean; blockIndex: number; vertical: string; rowVertical: string; cellVerticals: DocxCellVertical[][]; cellColSpans: number[][]; cellRowSpans: number[][]; groupStart: number; padding: number; rows: string[][]; row: string[]; cell: string | undefined; styles: NonNullable<DocBlock["styles"]>; cellStyles: NonNullable<DocBlock["cellStyles"]>; paragraphs: NonNullable<DocBlock["cellParagraphs"]>; offset: number; styleOffset: number; top: number; lineSpacing: DocxLineSpacing | undefined }[] = [];
  const cellContent = (table: typeof tables[number], offset = 0, styleIndex = 0) => {
    const source = table.cell ?? "";
    let start = offset, end = source.length;
    while (start < end && " \t\r\f".includes(source[start]!)) start++;
    while (end > start && " \t\r\f".includes(source[end - 1]!)) end--;
    let text = "", whitespace = false;
    const styles: NonNullable<DocBlock["styles"]> = [];
    for (let index = start; index < end; index++) {
      const character = source[index]!, space = " \t\r\f".includes(character);
      if (space && (whitespace || text.endsWith("\n"))) continue;
      if (space) {
        let next = index + 1;
        while (next < end && " \t\r\f".includes(source[next]!)) next++;
        if (source[next] === "\n") { index = next - 1; continue; }
      }
      whitespace = space;
      while (table.styles[styleIndex] && table.styles[styleIndex]!.end <= index) styleIndex++;
      const active = table.styles[styleIndex], previous = styles.at(-1);
      if (active && active.start <= index) {
        if (!active.noteId && !previous?.noteId && !active.image && !previous?.image && previous?.end === text.length && previous.language === active.language && previous.languageAsian === active.languageAsian && previous.languageCs === active.languageCs && previous.uri === active.uri && previous.color === active.color && previous.highlight === active.highlight && previous.bold === active.bold && previous.italic === active.italic && previous.fontFamily === active.fontFamily && previous.size === active.size && previous.baselineRise === active.baselineRise && previous.htmlEscapement?.size === active.htmlEscapement?.size && previous.htmlEscapement?.percent === active.htmlEscapement?.percent && previous.underline === active.underline && previous.strike === active.strike) previous.end++;
        else styles.push({...active, start: text.length, end: text.length + 1});
      }
      text += space ? " " : character;
    }
    return {text, styles};
  };
  const flushCell = (table: typeof tables[number], cellEnd = false) => {
    const content = cellContent(table, table.offset, table.styleOffset);
    if (content.text) {
      const paragraphs = table.paragraphs.at(-1)!.at(-1)!, previous = paragraphs.at(-1);
      // Carry the gap between imported blocks separately from their measured lines.
      const before = table.top - (previous ? previous.top + (previous.image?.height ?? 15) : 0);
      if (content.text === "\ufffc" && content.styles[0]?.image) {
        const image = content.styles[0].image;
        paragraphs.push({left: 0, top: table.top, before, text: "", styles: [], image});
        table.top += image.height;
      } else {
        // Keep adjacent graphics in one paragraph so the line layout owns wrapping.
        // Bare terminal graphics have no lower margin; explicit paragraphs flush
        // at their own boundary and retain their authored/default spacing below.
        const imageOnly = !cellEnd && content.styles.some(style => style.image) && Array.from(content.text).every(character => "\ufffc \n".includes(character));
        paragraphs.push({left: 0, top: table.top, before, after: imageOnly ? 283 / 20 : undefined, ...content, margins: [table.padding, table.padding], lineSpacing: table.lineSpacing ?? {line: 240, rule: "auto"}});
        table.top += 15;
      }
    }
    table.offset = table.cell?.length ?? 0;
    table.styleOffset = table.styles.length;
  };
  const flush = (emptyItem = false) => {
    let value = preformatted ? text : text.split("\n").map(line => line.replace(/[\t\r\f ]+/g, " ").trim()).join("\n");
    // Writer consumes at most two terminal hard breaks. Keep the paragraph
    // even when those breaks were its entire content, including counted items.
    const hasContent = value.length > 0;
    let terminalBreaks = 0;
    // Closing PRE consumes one newline, preserving any additional blank lines.
    if (preformatted && value.endsWith("\n")) value = value.slice(0, -1);
    if (!preformatted) for (; terminalBreaks < 2 && value.endsWith("\n"); terminalBreaks++) value = value.slice(0, -1);
    if (hasContent || bookmarks.length || emptyItem && (marker || numberedItem || editableNumbering === "odt" && lists.some(list => list.pending))) {
      const block: DocBlock = preformatted ? { kind, text: marker + value, preformatted: true } : { kind, text: marker + value };
      if (hasContent && !value) {
        // Keep empty-line metrics and distinguish real paragraphs from bookmark-only blocks.
        const font = styles[0];
        block.paragraphFont = {size: font?.size ?? 12, bold: font?.bold ?? false,
          italic: font?.italic ?? false, fontFamily: font?.fontFamily ?? "Times-Roman"};
      }
      if (editableNumbering === "odt") {
        block.htmlListItems = lists.filter(list => list.item).map(({id, item, start, format}) => ({id, item, start, format}));
        for (const list of lists) list.pending = false;
      }
      if (numberedItem) {
        block.list = numberedItem;
        // Writer's HTML list indent is 1.25cm per level, with a 0.5cm label.
        block.indent = {left: (numberedItem.level + 1) * 709 / 20, firstLine: -283 / 20};
      }
      if (kind === "heading") block.outline = {level: headingLevel, title: marker + value};
      if (alignment) block.alignment = alignment;
      Object.assign(block, spacing);
      // Text Body also supplies leading and lower spacing without an explicit P.
      // Specialized Writer styles and list handling keep their own defaults.
      if (kind === "paragraph" && !preformatted && !definitionDepth && !quotations.length && !addressDepth && !lists.length) {
        block.lineSpacing ??= {line: 276, rule: "auto"};
        if (!tables.at(-1)?.caption) {
          block.spaceAfter ??= 283 / 20;
          lastBodyParagraph = block;
        }
      }
      if (addressDepth && kind === "paragraph") lastAddressParagraph = block;
      // Bare definition entries use Standard's zero lower margin. Explicit
      // paragraphs and authored entry margins retain their own spacing.
      if (definitionDepth && block.spaceAfter === undefined) {
        block.spaceAfter = 0;
        lastBareListParagraph = block;
      }
      if (leftMargin || firstLine !== undefined) block.indent = {...block.indent, left: leftMargin, firstLine: firstLine ?? 0};
      if (!editableNumbering && lists.length) {
        block.htmlListLevel = lists.length;
        // Bare list paragraphs use Text Body leading and no intermediate gap.
        // Definition lists retain Standard leading; explicit paragraphs keep
        // their own spacing, including their lower margin.
        block.lineSpacing ??= {line: definitionDepth ? 240 : 276, rule: "auto"};
        if (block.spaceAfter === undefined) {
          // Consuming two breaks restores Text Body's lower margin once.
          block.spaceAfter = terminalBreaks === 2 && !definitionDepth ? 283 / 20 : 0;
          lastBareListParagraph = block;
        }
        // Keep the label in the hanging portion; every continuation, including
        // an unnumbered paragraph after a child list, starts at this level's text.
        block.indent = {...block.indent, left: (block.indent?.left ?? 0) + lists.length * 709 / 20,
          firstLine: marker ? -283 / 20 : 0};
      }
      // Bare quotation paragraphs keep Quotations' lower margin at every
      // nested boundary. Explicit paragraph and list spacing takes precedence.
      if (quotations.length && kind === "paragraph") block.spaceAfter ??= 283 / 20;
      if (styles.length || bookmarks.length) {
        const normalized: NonNullable<DocBlock["styles"]> = [];
        const marks: NonNullable<DocBlock["bookmarks"]> = [];
        let sourceOffset = 0, outputOffset = marker.length, styleIndex = 0, bookmarkIndex = 0;
        const retainStyle = (offset: number) => {
          if (outputOffset >= marker.length + value.length) return;
          while (bookmarks[bookmarkIndex] && bookmarks[bookmarkIndex]!.offset <= offset) {
            const mark = bookmarks[bookmarkIndex++]!;
            marks.push({...mark, offset: outputOffset}, {...mark, offset: outputOffset, start: false});
          }
          while (styles[styleIndex] && styles[styleIndex]!.end <= offset) styleIndex++;
          let active = styles[styleIndex];
          // Styled PRE text and its unstyled gaps share the fixed family in
          // layout as well as paint. Leave plain PRE on its whitespace path.
          if (preformatted && styles.length) {
            if (!active || active.start > offset) active = {start: offset, end: offset + 1, bold: false, italic: false};
            active.fontFamily ??= "Courier";
          }
          const previous = normalized.at(-1);
          if (active && active.start <= offset) {
            if (!active.noteId && !previous?.noteId && !active.image && !previous?.image && previous?.language === active.language && previous?.languageAsian === active.languageAsian && previous?.languageCs === active.languageCs && previous?.bold === active.bold && previous?.italic === active.italic && previous?.fontFamily === active.fontFamily && previous?.color === active.color && previous?.highlight === active.highlight && previous?.size === active.size && previous?.baselineRise === active.baselineRise && previous?.htmlEscapement?.size === active.htmlEscapement?.size && previous?.htmlEscapement?.percent === active.htmlEscapement?.percent && previous?.uri === active.uri && previous?.strike === active.strike && previous?.underline === active.underline && previous?.end === outputOffset) previous.end++;
            else normalized.push({ ...active, start: outputOffset, end: outputOffset + 1 });
          }
          outputOffset++;
        };
        for (const [index, line] of text.split("\n").entries()) {
          if (index) retainStyle(sourceOffset - 1);
          const start = preformatted ? 0 : line.length - line.trimStart().length;
          const end = preformatted ? line.length : line.trimEnd().length;
          for (let offset = start; offset < end; offset++) {
            if (!preformatted && line[offset] === " " && offset > start && line[offset - 1] === " ") continue;
            retainStyle(sourceOffset + offset);
          }
          sourceOffset += line.length + 1;
        }
        for (const mark of bookmarks.slice(bookmarkIndex)) marks.push({...mark, offset: outputOffset}, {...mark, offset: outputOffset, start: false});
        if (marks.length) block.bookmarks = marks;
        if (normalized.length) block.styles = normalized;
      }
      if (marker && !editableNumbering) {
        const list = lists.at(-1), ordered = list?.next !== undefined;
        // Collapsed empty items keep the current number, including explicit restarts.
        if (list?.next !== undefined) list.next++;
        const fontFamily = !ordered ? "OpenSymbol" :
          wholeFamily && wholeFamily.end >= text.trimEnd().length ? wholeFamily.fontFamily : paragraphFamily ?? "Times-Roman";
        const bold = !ordered ? false :
          wholeBold && wholeBold.end >= text.trimEnd().length ? wholeBold.bold : paragraphBold ?? kind === "heading";
        const italic = !ordered ? false :
          wholeItalic && wholeItalic.end >= text.trimEnd().length ? wholeItalic.italic : paragraphItalic ?? false;
        const size = wholeSize && wholeSize.end >= text.trimEnd().length ? wholeSize.size : paragraphSize ?? 12;
        const color = wholeColor && wholeColor.end >= text.trimEnd().length ? wholeColor.color : paragraphColor;
        const strike = wholeStrike && wholeStrike.end >= text.trimEnd().length ? wholeStrike.strike : paragraphStrike;
        (block.styles ??= []).unshift({start: 0, end: marker.length, bold, italic, fontFamily, size, htmlListMarker: ordered ? "ordered" : "bullet",
          ...(color ? {color} : {}),
          ...(strike ? {strike} : {}),
          // The synthetic text separator consumes the remaining label gap;
          // a wide ordered label can exhaust that gap without adding a space.
          markerAdvance: Math.max(283 / 20, docxRunWidth(ordered ? marker.trimEnd() : marker, size, bold, italic, fontFamily))
            - docxRunWidth(marker, size, bold, italic, fontFamily)});
      }
      if (block.styles?.every(style => style.image) && value === "\ufffc".repeat(block.styles.length)) {
        // Writer imports graphic-only paragraphs with Text Body defaults and
        // ignores unitless zero margins; explicit lengths such as 0pt remain valid.
        const imageSpacing = paragraphStyle(paragraphCss, "img");
        block.spaceBefore = imageSpacing.spaceBefore!;
        block.spaceAfter = imageSpacing.spaceAfter ?? 283 / 20;
        block.lineSpacing ??= imageSpacing.lineSpacing;
      }
      // After-breaks belong to the next content paragraph, never to an empty
      // trailing page. Adjacent before/after boundaries share the same marker.
      if (pendingBreakAfter && blocks.at(-1)?.kind !== "pageBreakBefore") blocks.push({kind: "pageBreakBefore"});
      if (preformatted) {
        // Writer imports each PRE source line as a paragraph. Keep wraps inside
        // that paragraph so signed first-line indentation restarts only at LF.
        let offset = 0, styleIndex = 0, bookmarkIndex = 0;
        const runs = block.styles ?? [], marks = block.bookmarks ?? [];
        for (const line of block.text!.split("\n")) {
          const end = offset + line.length, last = end === block.text!.length;
          const paragraph = {...block, text: line};
          if (!last) paragraph.spaceAfter = preformattedLineSpaceAfter ?? 0;
          delete paragraph.styles;
          delete paragraph.bookmarks;
          while (runs[styleIndex] && runs[styleIndex]!.end <= offset) styleIndex++;
          if (!line) {
            const font = runs[styleIndex] ?? runs.at(-1);
            paragraph.paragraphFont = {size: font?.size ?? 10, bold: font?.bold ?? false,
              italic: font?.italic ?? false, fontFamily: font?.fontFamily ?? "Courier"};
          }
          for (let index = styleIndex; runs[index] && runs[index]!.start < end; index++) {
            const run = runs[index]!;
            (paragraph.styles ??= []).push({...run, start: Math.max(offset, run.start) - offset, end: Math.min(end, run.end) - offset});
          }
          while (marks[bookmarkIndex] && marks[bookmarkIndex]!.offset <= end) {
            const mark = marks[bookmarkIndex++]!;
            (paragraph.bookmarks ??= []).push({...mark, offset: mark.offset - offset});
          }
          blocks.push(paragraph);
          offset = end + 1;
        }
      } else blocks.push(block);
      pendingBreakAfter = paragraphBreakAfter;
      marker = "";
      numberedItem = undefined;
    }
    text = "";
    styles = [];
    wholeFamily = undefined;
    wholeSize = undefined;
    wholeBold = undefined;
    wholeItalic = undefined;
    wholeColor = undefined;
    wholeStrike = undefined;
    bookmarks = [];
    script = "language";
  };
  const appendRun = (value: string, style: InlineStyle = {}) => {
    const table = tables.at(-1);
    // Writer's HTML default is 12pt serif in cells as well as body paragraphs.
    if ((table && !table.caption) || (kind === "paragraph" && !preformatted)) style = {size: 12, fontFamily: "Times-Roman", ...style};
    else if (kind === "heading") style = {bold: true, fontFamily: "Times New Roman", ...style};
    const size = style.size ?? (kind === "heading" ? 18 : 11);
    const percent = style.verticalAlign === "superscript" ? 33 : -8;
    // Writer HTML uses HTML_ESC_PROP=80, HTML_ESC_SUPER=33 and HTML_ESC_SUB=-8, in twips.
    const escapement = style.verticalAlign ? {htmlEscapement: {size, percent} as const, size: Math.round(size * 0.8 * 20) / 20,
      baselineRise: Math.round(docxFontHeight(size, style.bold ?? false) * (percent / 100) * 20) / 20} : {};
    if (table && !table.caption) {
      if (table.cell !== undefined) {
        if (value)
          table.styles.push({start: table.cell.length, end: table.cell.length + value.length,
            language: style.language, languageAsian: style.languageAsian, languageCs: style.languageCs, noteId: style.noteId, noteKind: style.noteKind, bold: style.bold ?? false, italic: style.italic ?? false, fontFamily: style.fontFamily, size: style.size, color: style.color, uri: style.uri, ...escapement,
            underline: style.underline ?? 0, highlight: style.highlight,
            ...(style.strike !== undefined ? {strike: style.strike} : {})});
        table.cell += value;
      }
    } else {
      if ((style.language || style.languageAsian || style.languageCs || style.bold !== undefined || style.italic !== undefined || style.fontFamily || style.color || style.highlight || style.size !== undefined || style.verticalAlign || style.uri || style.strike || style.underline) && value) {
        const { verticalAlign: ignoredVerticalAlign, firstLine: ignoredFirstLine, lineSpacing: ignoredLineSpacing, ...run } = style;
        styles.push({ start: text.length, end: text.length + value.length, bold: false, italic: false, ...run, ...escapement });
      }
      // Inline minimum heights also belong to bare body text. Explicit
      // paragraphs already carry their own spacing and keep precedence.
      if (kind === "paragraph" && !preformatted && value.trim() && style.lineSpacing?.rule === "atLeast")
        spacing.lineSpacing ??= style.lineSpacing;
      text += value;
    }
  };
  const append = (value: string, inherited: InlineStyle = {}) => {
    if (preformatted) {
      // Writer expands tabs in the source column, across inline runs, before layout.
      let expanded = "", start = 0;
      for (let index = 0; index < value.length; index++) {
        if (value[index] === "\t") {
          const spaces = 8 - preColumn % 8;
          expanded += value.slice(start, index) + " ".repeat(spaces);
          start = index + 1;
          preColumn += spaces;
        } else if (value[index] === "\n") preColumn = 0;
        else preColumn++;
      }
      value = expanded + value.slice(start);
    }
    const {locale, ...style} = inherited;
    let start = 0, offset = 0, channel = script;
    for (const character of value) {
      const next = htmlLanguageChannel(character, channel);
      if (next !== channel) {
        appendRun(value.slice(start, offset), locale ? {...style, [channel]: locale} : style);
        start = offset; channel = next;
      }
      offset += character.length;
    }
    appendRun(value.slice(start), locale ? {...style, [channel]: locale} : style);
    script = channel;
  };
  const stack: { node: Node; exit?: boolean; style: InlineStyle; left: number; inDefinition?: boolean; familyScope?: {block: number; fontFamily: DocxFontFamily}; sizeScope?: {block: number; size: number}; boldScope?: {block: number; bold: boolean}; italicScope?: {block: number; italic: boolean}; colorScope?: {block: number; color: string}; strikeScope?: {block: number; strike: NonNullable<InlineStyle["strike"]>} }[] = [{ node: document, style: {}, left: 0 }];
  while (stack.length) {
    const { node, exit, style: inherited, left, inDefinition = false, familyScope, sizeScope, boldScope, italicScope, colorScope, strikeScope } = stack.pop()!;
    // A single HTML attribute spanning the paragraph supplies its marker font.
    // Keep its source scope before equal painted runs merge. On equal ranges,
    // the inner attribute closes first and retains precedence over its parent.
    if (exit && familyScope?.block === blocks.length) {
      const end = text.trimEnd().length;
      if (!wholeFamily || end > wholeFamily.end) wholeFamily = {end, fontFamily: familyScope.fontFamily};
    }
    if (exit && sizeScope?.block === blocks.length) {
      const end = text.trimEnd().length;
      if (!wholeSize || end > wholeSize.end) wholeSize = {end, size: sizeScope.size};
    }
    if (exit && boldScope?.block === blocks.length) {
      const end = text.trimEnd().length;
      if (!wholeBold || end > wholeBold.end) wholeBold = {end, bold: boldScope.bold};
    }
    if (exit && italicScope?.block === blocks.length) {
      const end = text.trimEnd().length;
      if (!wholeItalic || end > wholeItalic.end) wholeItalic = {end, italic: italicScope.italic};
    }
    if (exit && colorScope?.block === blocks.length) {
      const end = text.trimEnd().length;
      if (!wholeColor || end > wholeColor.end) wholeColor = {end, color: colorScope.color};
    }
    if (exit && strikeScope?.block === blocks.length) {
      const end = text.trimEnd().length;
      if (!wholeStrike || end > wholeStrike.end) wholeStrike = {end, strike: strikeScope.strike};
    }
    if (notes?.bodies.has(node)) continue;
    const note = notes?.references.get(node);
    if (note) {
      noteBodies!.set(note.id, {kind: note.kind, blocks: parseHtmlBlocks(note.body, images)});
      append("\ufffc", {...inherited, noteId: note.id, noteKind: note.kind});
      continue;
    }
    if ("value" in node && node.nodeName === "#text") {
      append(preformatted ? node.value : node.value.replace(/[\t\n\r\f ]+/g, " "), inherited);
      continue;
    }
    const tag = "tagName" in node ? node.tagName : "";
    if (hidden.has(tag)) continue;
    const attribute = !exit && "attrs" in node ? node.attrs.find(attr => attr.name === "style")?.value : undefined;
    // Writer looks up the complete class attribute, rather than splitting class tokens.
    const className = !exit && "attrs" in node ? node.attrs.find(attr => attr.name === "class")?.value ?? "" : "";
    const {pageBreakBefore, pageBreakAfter, quotationMargins, ...paragraph} = !exit && boundaries.has(tag) ? {
      ...(tag === "p" ? sheet.paragraphBoxes.get(`p.${className}`) ?? sheet.paragraphBoxes.get(`.${className}`) ?? sheet.paragraphBoxes.get("p") : undefined),
      ...paragraphStyle(attribute ?? "", tag, tag === "p" && "attrs" in node ? sheet.idBorders.get(node.attrs.find(attr => attr.name === "id")?.value ?? "") : undefined)
    } : {};
    // A nested DL already inside a DD inherits that step. Elsewhere it adds
    // the step itself so its terms align with the parent level's definitions.
    let margin = left + (paragraph.indent?.left ?? 0)
      + (!exit && tag === "dl" && definitionDepth && !inDefinition ? 567 / 20 : 0);
    let style = inherited;
    if (!exit && tag === "caption") style = { ...style, alignment: "center" };
    // Resolve Writer's HTML heading size while the tag still carries its level.
    // Authored inherited sizes and inline overrides retain their precedence.
    if (!exit && style.size === undefined && headings.has(tag)) style = { ...style, size: headings.get(tag)!.size };
    if (!exit && headings.has(tag) && style.color === undefined) style = { ...style, color: "000000" };
    if (!exit && (tag === "b" || tag === "strong")) style = { ...style, bold: true };
    if (!exit && (tag === "i" || tag === "em" || tag === "address")) style = { ...style, italic: true };
    if (!exit && (tag === "s" || tag === "strike")) style = { ...style, strike: true };
    if (tag === "u" && !exit) style = { ...style, underline: 1 };
    if (tag === "a" && !exit && "attrs" in node) {
      const uri = node.attrs.find(attr => attr.name === "href")?.value;
      // A present href, even empty, applies Writer's hyperlink style before author overrides.
      if (uri !== undefined) style = { ...style, uri, color: "000080", underline: 1 };
    }
    if (!exit && "attrs" in node) {
      const idStyle = {...sheet.ids.get(node.attrs.find(attr => attr.name === "id")?.value ?? "")};
      if (tag !== "p") delete idStyle.alignment;
      style = {...style, ...sheet.elements.get(tag),
        ...sheet.classes.get(className), ...sheet.elements.get(`${tag}.${className}`), ...idStyle};
    }
    if (attribute !== undefined) style = inlineStyle(attribute, style, tag);
    if (!exit && tag === "p" && "attrs" in node) {
      // Writer applies a valid paragraph align attribute after inline CSS.
      const align = node.attrs.find(attr => attr.name === "align")?.value.toLowerCase();
      if (align === "left" || align === "char") style = {...style, alignment: undefined};
      else if (align === "center" || align === "middle") style = {...style, alignment: "center"};
      else if (align === "right" || align === "justify") style = {...style, alignment: align === "justify" ? "both" : align};
    }
    if (!exit && tag !== "html" && "attrs" in node) {
      const locale = htmlLocale(node.attrs.find(attr => attr.name === "lang")?.value ?? "");
      if (locale) {
        if (tag === "body") {
          const script = new Intl.Locale(locale).maximize().script;
          const channel = ["Hans", "Hant", "Jpan", "Kore"].includes(script ?? "") ? "languageAsian" :
            ["Arab", "Hebr", "Syrc", "Thaa", "Deva", "Beng", "Guru", "Gujr", "Orya", "Taml", "Telu", "Knda", "Mlym", "Sinh", "Thai", "Laoo", "Tibt", "Mymr", "Khmr"].includes(script ?? "") ? "languageCs" : "language";
          style = {...style, [channel]: locale};
        } else style = {...style, locale};
      }
    }
    if ((tag === "sup" || tag === "sub") && !exit) style = { ...style, verticalAlign: tag === "sup" ? "superscript" : "subscript" };
    const valign = !exit && ["table", "tr", "td", "th"].includes(tag) && "attrs" in node
      ? node.attrs.find(attr => attr.name === "valign")?.value.toLowerCase() : undefined;
    const vertical = valign === "top" || valign === "middle" || valign === "bottom" ? valign : undefined;
    if (tag === "table") {
      if (exit) {
        const table = tables.pop()!;
        const border = "attrs" in node ? node.attrs.find(attr => attr.name === "border")?.value : undefined;
        const borderPixels = Number.parseInt(border ?? "", 10);
        const attribute = "attrs" in node ? node.attrs.find(attr => attr.name === "cellspacing")?.value.trim() : undefined;
        const pixels = attribute && Array.from(attribute).every(char => char >= "0" && char <= "9") ? Number(attribute) : NaN;
        const spacing = Number.isSafeInteger(pixels) ? pixels * 0.75 : 1.5;
        const borderColor = "attrs" in node ? node.attrs.find(attr => attr.name === "bordercolor")?.value.trim().toLowerCase() : undefined;
        const color = htmlColors.get(borderColor ?? "") ?? (borderColor?.startsWith("#") && borderColor.length === 7 &&
          [...borderColor.slice(1)].every(char => "0123456789abcdef".includes(char)) ? borderColor.slice(1) : "808080");
        const borderWidth = border === undefined ? 0 : Number.isNaN(borderPixels) ? 0.75 : Math.max(0, borderPixels) * 0.75;
        if (borderWidth > 0) {
          // Writer reserves the outer border and a bottom hairline between rows
          // (one twip solid, three twips double), with a minimum border distance.
          // Retain these insets so alignment, row height and pagination agree.
          const distance = Math.max(table.padding, 28 / 20);
          // Text distances also constrain wrapping, independently of the
          // authored padding used to allocate natural column widths.
          for (const row of table.paragraphs) for (const cell of row) for (const paragraph of cell) {
            if (!paragraph.image) paragraph.margins = [distance, distance];
          }
          for (const [row, cells] of table.cellVerticals.entries()) for (const cell of cells) {
            cell.top = distance + (row === 0 ? borderWidth : 0);
            cell.bottom = distance + (row === table.rows.length - 1 ? borderWidth : spacing === 0 ? 1 / 20 : 3 / 20);
          }
        }
        const tableCss = parseCss("attrs" in node ? node.attrs.find(attr => attr.name === "style")?.value ?? "" : "", {context: "declarationList"});
        const cssWidth = tableCss.type === "DeclarationList" && tableCss.children.some(declaration => declaration.type === "Declaration" && ident.decode(declaration.property).toLowerCase() === "width");
        const columnWidths = htmlTableWidths("attrs" in node ? node.attrs.find(attr => attr.name === "width")?.value : undefined, table.rows, table.cellStyles, table.padding, undefined, table.paragraphs, borderWidth, spacing);
        if (tables.length) append(table.rows.map(row => row.join(" ")).join(" "));
        else blocks.splice(table.blockIndex, 0, { kind: "table", rows: table.rows, htmlCellPadding: table.padding, htmlCellSpacing: spacing, cellVerticals: table.cellVerticals, cellColSpans: table.cellColSpans,
          cellRowSpans: table.cellRowSpans.map((row, index) => row.map(span => Math.min(span, table.rows.length - index))),
          ...(border === undefined ? {} : {htmlLayoutBorder: borderWidth}),
          ...(columnWidths ? {columnWidths} : {}),
          htmlAutoWidth: !cssWidth && !("attrs" in node && node.attrs.some(attr => attr.name === "width")),
          borders: {},
          ...(borderWidth > 0 ? {htmlBorder: {width: borderWidth, color, style: spacing ? "double" : "single"}} : {}),
          ...(table.cellStyles.some(row => row.some(styles => styles.length)) ? {cellStyles: table.cellStyles} : {}),
          ...(table.paragraphs.some(row => row.some(cell => cell.length)) ? {cellParagraphs: table.paragraphs} : {}) });
      } else {
        if (!tables.length) flush();
        const attribute = "attrs" in node ? node.attrs.find(attr => attr.name === "cellpadding")?.value.trim() : undefined;
        const pixels = attribute && Array.from(attribute).every(char => char >= "0" && char <= "9") ? Number(attribute) : NaN;
        // Writer preserves zero and floors positive pixel padding at 28 twips.
        const padding = Number.isSafeInteger(pixels) ? pixels === 0 ? 0 : Math.max(28 / 20, pixels * 0.75) : 28 / 20;
        tables.push({ caption: false, blockIndex: blocks.length, vertical: vertical ?? "middle", rowVertical: vertical ?? "middle", cellVerticals: [], cellColSpans: [], cellRowSpans: [], groupStart: 0, padding, rows: [], row: [], cell: undefined, styles: [], cellStyles: [], paragraphs: [], offset: 0, styleOffset: 0, top: 0, lineSpacing: undefined });
      }
    } else if (tables.length && !tables.at(-1)!.caption && tag !== "caption") {
      const table = tables.at(-1)!;
      if (["thead", "tbody", "tfoot"].includes(tag) && exit) {
        for (let row = table.groupStart; row < table.rows.length; row++)
          table.cellRowSpans[row] = table.cellRowSpans[row]!.map(span => Math.min(span, table.rows.length - row));
        table.groupStart = table.rows.length;
      } else if (tag === "tr") {
        if (exit) table.rows.push(table.row);
        else {
          table.row = []; table.cellStyles.push([]); table.paragraphs.push([]); table.cellVerticals.push([]); table.cellColSpans.push([]); table.cellRowSpans.push([]);
          table.rowVertical = vertical ?? table.vertical;
        }
      } else if (tag === "td" || tag === "th") {
        if (exit) {
          flushCell(table, true);
          const content = cellContent(table);
          table.row.push(content.text);
          table.cellStyles.at(-1)!.push(content.styles);
          table.cell = undefined;
        } else {
          script = "language";
          table.cell = ""; table.styles = []; table.offset = 0; table.styleOffset = 0; table.top = 0; table.lineSpacing = style.lineSpacing;
          table.paragraphs.at(-1)!.push([]);
          const span = Number.parseInt("attrs" in node ? node.attrs.find(attr => attr.name === "colspan")?.value ?? "" : "", 10);
          table.cellColSpans.at(-1)!.push(Number.isNaN(span) ? 1 : Math.max(1, Math.min(1000, span)));
          const rowSpan = Number.parseInt("attrs" in node ? node.attrs.find(attr => attr.name === "rowspan")?.value ?? "" : "", 10);
          table.cellRowSpans.at(-1)!.push(Number.isNaN(rowSpan) || rowSpan < 0 ? 1 : rowSpan === 0 ? 65534 : Math.max(1, Math.min(65534, rowSpan)));
          const alignment = vertical ?? table.rowVertical;
          // HTML defaults to middle; keep the existing padding and shared layout.
          table.cellVerticals.at(-1)!.push({top: table.padding, bottom: table.padding,
            ...(alignment === "middle" ? {alignment: "center"} : alignment === "bottom" ? {alignment: "bottom"} : {})});
        }
      } else if (tag === "img" && !exit && images && table.cell !== undefined && "attrs" in node) {
        const image = htmlDataImage(node.attrs);
        if (image) {
          table.styles.push({start: table.cell.length, end: table.cell.length + 1, bold: false, italic: false,
            size: style.size ?? 12, fontFamily: style.fontFamily ?? "Times-Roman",
            image: {bytes: image.imageBytes!, width: image.width!, height: image.height!, margins: image.imageMargins}});
          table.cell += "\uFFFC";
        }
      } else if (tag === "br" && !exit) append("\n", style);
      else if (boundaries.has(tag)) {
        if (tag === "p" && table.cell !== undefined) {
          flushCell(table);
          if (!exit) {
            // Writer adds the upper margin to the preceding paragraph's lower margin.
            table.top += paragraph.spaceBefore ?? 0;
          }
          table.lineSpacing = style.lineSpacing;
          if (exit) {
            const after = paragraphStyle("attrs" in node ? node.attrs.find(attr => attr.name === "style")?.value ?? "" : "").spaceAfter ?? 283 / 20;
            const previous = table.paragraphs.at(-1)!.at(-1)!.at(-1);
            if (previous) previous.after = after;
            // Keep image positions and trailing row height in step with text spacing.
            table.top += after;
          }
        }
        append(" ");
      }
    } else if (tag === "img" && !exit && images && "attrs" in node) {
      const image = htmlDataImage(node.attrs);
      if (image) {
        styles.push({start: text.length, end: text.length + 1, bold: false, italic: false,
          size: style.size ?? 12, fontFamily: style.fontFamily ?? "Times-Roman",
          image: {bytes: image.imageBytes!, width: image.width!, height: image.height!, margins: image.imageMargins}});
        text += "\uFFFC";
      }
    } else if (tag === "hr" && !exit) {
      // InsertHorzRule closes bare text without paragraph spacing, then adds
      // an empty Horizontal Line paragraph. Each rule owns its border.
      if (text.trim()) {
        spacing.spaceAfter = 0;
        spacing.lineSpacing ??= {line: 276, rule: "auto"};
      }
      flush();
      if (pendingBreakAfter) blocks.push({kind: "pageBreakBefore"});
      pendingBreakAfter = false;
      const width = "attrs" in node ? node.attrs.find(attr => attr.name === "width")?.value.trim() : undefined;
      const percent = width?.endsWith("%") ? Number.parseInt(width, 10) : 100;
      const ruleAlignment = "attrs" in node ? node.attrs.find(attr => attr.name === "align")?.value.toLowerCase() : undefined;
      const noshade = "attrs" in node && node.attrs.some(attr => attr.name === "noshade");
      const size = Number.parseInt("attrs" in node ? node.attrs.find(attr => attr.name === "size")?.value ?? "" : "", 10);
      const ruleColor = "attrs" in node ? node.attrs.find(attr => attr.name === "color")?.value.trim().toLowerCase() : undefined;
      const color = htmlColors.get(ruleColor ?? "") ?? (ruleColor?.startsWith("#") && ruleColor.length === 7 &&
        [...ruleColor.slice(1)].every(char => "0123456789abcdef".includes(char)) ? ruleColor.slice(1) : undefined);
      blocks.push({kind: "paragraph", text: "", spaceBefore: 0, spaceAfter: 283 / 20,
        ...(percent > 0 && percent < 100 ? {htmlRuleWidthPercent: percent} : {}),
        ...(ruleAlignment === "left" || ruleAlignment === "right" ? {alignment: ruleAlignment} : {}),
        paragraphFont: {size: 6, bold: false, italic: false, fontFamily: "Times-Roman"},
        lineSpacing: {line: 240, rule: "auto"},
        paragraphBox: {borders: {}, padding: {}, joinBorder: false},
        bottomBorder: {width: size > 0 && size <= 65535 ? size * 15 / 20 : noshade ? 1.5 : color ? 0.05 : 0.15, color: color ?? "808080", space: 0, ...(noshade ? {} : {style: "double"})}});
      // The rule's next paragraph uses Text Body defaults.
      spacing = {spaceBefore: 0, spaceAfter: 283 / 20, lineSpacing: style.lineSpacing ?? {line: 276, rule: "auto"}};
      kind = "paragraph";
      paragraphCss = "";
      paragraphBreakAfter = false;
    } else if (tag === "pre") {
      flush();
      // Authored lower margins apply after each PRE line paragraph. Without
      // one, only block close restores Text Body's default lower gap.
      spacing = exit ? {} : {spaceBefore: paragraph.spaceBefore ?? 0, spaceAfter: paragraph.spaceAfter ?? 283 / 20, lineSpacing: style.lineSpacing, indent: paragraph.indent};
      preformattedLineSpaceAfter = exit ? undefined : paragraph.spaceAfter;
      paragraphCss = "";
      leftMargin = margin;
      alignment = style.alignment;
      firstLine = style.firstLine;
      preformatted = !exit;
      preColumn = 0;
      kind = "paragraph";
    } else if (preformatted) {
      // Inline line-height is a paragraph property, including inside PRE.
      if (!exit && style.lineSpacing) spacing.lineSpacing = style.lineSpacing;
      if (tag === "br" && !exit) append("\n", style);
    } else if (boundaries.has(tag) || tag === "body") {
      // Painted lists collapse empty items until the list closes, retaining one
      // final counted paragraph. Editable lists retain their item boundaries.
      flush(editableNumbering ? tag === "li" && exit || (tag === "ol" || tag === "ul") && !exit
        : (tag === "ol" || tag === "ul") && exit);
      if (tag === "blockquote") {
        if (exit) quotations.pop();
        else {
          // Quotations adds 1cm to the enclosing context. CSS hard attributes
          // can replace the first paragraph when that context still matches
          // the style; nested or positive margins require an explicit indent.
          margin = Math.max(0, left + (quotationMargins?.left ?? 0)) + 567 / 20;
          const right = Math.max(0, (quotations.at(-1)?.right ?? 0) + (quotationMargins?.right ?? 0)) + 567 / 20;
          const hard = margin === 567 / 20 && right === 567 / 20;
          quotations.push({left: margin, right, firstBlock: blocks.length,
            ...(hard && attribute?.trim() ? {firstHard: true} : {}),
            ...(hard && quotationMargins?.left !== undefined ? {authoredLeft: Math.max(0, quotationMargins.left)} : {}),
            ...(hard && quotationMargins?.right !== undefined ? {authoredRight: Math.max(0, quotationMargins.right)} : {})});
        }
      } else if (!exit && attribute?.trim()) {
        // A paragraph's own CSS resolves against the retained quote context.
        const quotation = quotations.at(-1);
        if (quotation) delete quotation.firstHard;
      }
      paragraphFamily = style.fontFamily;
      paragraphSize = style.size;
      paragraphBold = style.bold;
      paragraphItalic = style.italic;
      paragraphColor = style.color;
      paragraphStrike = style.strike;
      if (tag === "dl") definitionDepth += exit ? -1 : 1;
      if (tag === "address") addressDepth += exit ? -1 : 1;
      const previous = blocks.at(-1);
      // Explicit P keeps zero spacing; an implicit body paragraph restores it
      // when a following P opens, including across empty container boundaries.
      if (tag === "p") {
        if (exit) lastBodyParagraph = undefined;
        else if (previous === lastBodyParagraph && previous?.spaceAfter === 0) previous.spaceAfter = 283 / 20;
      }
      // Definition and ordinary lists share the outer closing margin. Restore
      // it only for a bare paragraph, preserving authored lower margins.
      if (tag === "dl" && exit && !definitionDepth && !lists.length) {
        if (lastBareListParagraph && previous === lastBareListParagraph) lastBareListParagraph.spaceAfter = 283 / 20;
        lastBareListParagraph = undefined;
      }
      // Opening an inner paragraph restores the preceding bare entry's lower
      // margin, without replacing authored margins or changing bare siblings.
      if (tag === "p" && !exit && definitionDepth && lastBareListParagraph && previous === lastBareListParagraph) {
        lastBareListParagraph.spaceAfter = 283 / 20;
      }
      // NewPara/AddParSpace restores zero Sender spacing before P. Bare text
      // and adjacent addresses keep zero; authored positive margins survive.
      if (tag === "p" && !exit && previous === lastAddressParagraph && previous?.spaceAfter === 0) previous.spaceAfter = 283 / 20;
      // NewHeading/AddParSpace restores a zero lower paragraph margin before
      // opening the heading, while preserving authored positive spacing.
      if (!exit && headings.has(tag) && previous?.kind === "paragraph" && previous.spaceAfter === 0) previous.spaceAfter = 283 / 20;
      paragraphCss = (tag === "p" || headings.has(tag)) && !exit ? attribute ?? "" : "";
      paragraphBreakAfter = (tag === "p" || headings.has(tag)) && !exit && pageBreakAfter === true;
      spacing = (tag === "p" || headings.has(tag)) && !exit ? {...paragraph, spaceAfter: paragraph.spaceAfter ?? 283 / 20, lineSpacing: style.lineSpacing ?? paragraph.lineSpacing} : {};
      // ADDRESS keeps authored margins, with no default lower gap between blocks.
      if (tag === "address" && !exit) {
        spacing.spaceBefore = paragraph.spaceBefore ?? 0;
        spacing.spaceAfter = paragraph.spaceAfter ?? 0;
      }
      if ((tag === "blockquote" || tag === "div") && !exit && paragraph.spaceAfter !== undefined) spacing.spaceAfter = paragraph.spaceAfter;
      // Inner definition, quotation and address paragraphs inherit Standard leading.
      if (tag === "p" && !exit && (definitionDepth || quotations.length || addressDepth) && !style.lineSpacing) spacing.lineSpacing = {line: 240, rule: "auto"};
      if ((tag === "dt" || tag === "dd") && !exit) {
        if (paragraph.spaceBefore !== undefined) spacing.spaceBefore = paragraph.spaceBefore;
        if (paragraph.spaceAfter !== undefined) spacing.spaceAfter = paragraph.spaceAfter;
      }
      // Writer applies the list container's margins to each item. An
      // authored item value, including zero, overrides only that item.
      if (tag === "li" && !exit) {
        spacing.spaceBefore = paragraph.spaceBefore ?? lists.at(-1)?.spaceBefore ?? 0;
        // Authored lower spacing suppresses the terminal-break default gap.
        const after = paragraph.spaceAfter ?? lists.at(-1)?.spaceAfter;
        if (after !== undefined) spacing.spaceAfter = after;
      }
      // Writer captions use Text Body leading without the nested paragraph's lower margin.
      if (tag === "caption" && !exit) spacing = {...paragraph, lineSpacing: style.lineSpacing ?? paragraph.lineSpacing};
      // Bare list paragraphs inherit the current block scope, restored on exit.
      if (!editableNumbering && lists.length) spacing.lineSpacing ??= style.lineSpacing;
      // Authored body leading takes precedence over the implicit Text Body default.
      if (!definitionDepth && !quotations.length && !addressDepth && !lists.length && style.lineSpacing)
        spacing.lineSpacing ??= style.lineSpacing;
      leftMargin = margin;
      const quotation = quotations.at(-1);
      if (quotation && margin === quotation.left && (exit || tag === "blockquote" || !attribute?.trim()))
        leftMargin = blocks.length === quotation.firstBlock && quotation.firstHard ? 0 : quotation.authoredLeft ?? margin;
      if (quotation) {
        const right = quotation.right + (paragraph.indent?.right ?? 0);
        spacing.indent = {left: 0, firstLine: 0, ...spacing.indent,
          right: right === quotation.right && (exit || tag === "blockquote" || !attribute?.trim())
            ? blocks.length === quotation.firstBlock && quotation.firstHard ? 0 : quotation.authoredRight ?? right
            : right};
      }
      // Writer's PageAfter replaces PageBefore, but left/right page styles keep
      // their before boundary independently of the paragraph's after-break.
      if ((tag === "p" || headings.has(tag)) && (pageBreakBefore === "left" || pageBreakBefore === "right" || pageBreakBefore === "always" && !pageBreakAfter)) blocks.push({kind: "pageBreakBefore"});
      alignment = style.alignment;
      firstLine = style.firstLine;
      kind = !exit && headings.has(tag) ? "heading" : "paragraph";
      headingLevel = kind === "heading" ? Number(tag[1]) : 1;
      if (tag === "ul" || tag === "ol") {
        if (exit) {
          const closed = lists.pop(), parent = lists.at(-1);
          // Successive child lists share counters only within this parent item.
          // A nondefault list-level start prevents continuation; li value does not.
          if (parent && closed) parent.continuation = parent.item && !closed.restart
            ? {next: closed.next, start: closed.start, id: closed.id} : undefined;
          if (!lists.length) {
            listFormats = undefined;
            // Writer restores Text Body's lower margin only at the outer exit.
            // Explicit paragraph margins, including zero, keep their own value.
            if (!definitionDepth) {
              if (lastBareListParagraph && previous === lastBareListParagraph) lastBareListParagraph.spaceAfter = 283 / 20;
              lastBareListParagraph = undefined;
            }
          }
        }
        else {
          // Resolve before emitting markers: a later sibling can define a level
          // left unset by an earlier type="1", including that earlier list's labels.
          if (!lists.length) listFormats = htmlListFormats(node, notes?.bodies);
          // A default TYPE can discard START along with the new level format.
          // Once the level is defined, START is an independent item restart.
          const start = Number.parseInt(!listFormats?.discardedStarts.has(node) && "attrs" in node ? node.attrs.find(attr => attr.name === "start")?.value ?? "" : "", 10);
          const continuation = Number.isFinite(start) ? undefined : lists.at(-1)?.continuation;
          const {format, bullet} = listFormats?.formats[lists.length] ?? {format: "decimal", bullet: "•"};
          lists.push({
            ...(continuation ?? {next: format === "bullet" ? undefined : Number.isFinite(start) ? start : 1,
              start: Number.isFinite(start) ? start : 1, id: ++listId}),
            restart: Number.isFinite(start) && start !== 1,
            spaceBefore: paragraph.spaceBefore ?? lists.at(-1)?.spaceBefore,
            spaceAfter: paragraph.spaceAfter ?? lists.at(-1)?.spaceAfter,
            bullet,
            format, item: 0, pending: false });
        }
      } else if (tag === "li") {
        const list = lists.at(-1);
        if (!exit && list?.next !== undefined && "attrs" in node) {
          const value = Number.parseInt(node.attrs.find(attr => attr.name === "value")?.value ?? "", 10);
          if (Number.isFinite(value)) {
            list.next = value;
            list.start = value;
            list.id = ++listId;
          }
        }
        numberedItem = undefined;
        if (list) {list.item = exit ? 0 : ++itemId; list.pending = !exit; list.continuation = undefined;}
        if (!exit && list && editableNumbering === "odt") {
          if (lists.length > 64) throw new Error("HTML ODT numbering exceeds 64 levels");
          if (list.next !== undefined) {
            if (!Number.isSafeInteger(list.next) || list.next < 0 || list.next > 2147483647) throw new Error("Invalid HTML ODT list number");
            list.next++;
          }
          marker = "";
        } else if (!exit && list && editableNumbering === true) {
          if (lists.length > 9) throw new Error("HTML DOCX numbering exceeds nine levels");
          if (list.next !== undefined && (!Number.isSafeInteger(list.next) || list.next < -2147483648 || list.next > 2147483647)) throw new Error("Invalid HTML DOCX list number");
          numberedItem = {id: list.id, level: lists.length - 1, number: list.next === undefined ? 1 : list.next++, levels: lists.map((list, level) => ({
            start: list.next === undefined ? 1 : list.start, format: list.next === undefined ? 23 : list.format === "upperRoman" ? 1 : list.format === "lowerRoman" ? 2 : list.format === "upperLetter" ? 3 : list.format === "lowerLetter" ? 4 : 0,
            text: list.next === undefined ? "\uf0b7" : String.fromCharCode(level) + ".", sourceFontFamily: list.next === undefined ? "Symbol" : undefined,
            follow: 0, alignment: 0, isLegal: false
          }))};
          marker = "";
        } else if (!exit || editableNumbering) marker = exit || !list ? "" : list.next === undefined ? `${list.bullet} ` : `${formatCounter(list.next, list.format)}. `;
      }
    } else if (tag === "br" && !exit) append("\n", style);
    if (tag === "caption" && tables.length) {
      const table = tables.at(-1)!;
      // Captions use ordinary paragraph runs, outside the table's cell storage.
      // Insert the completed table before a bottom caption and after a top caption.
      table.caption = !exit;
      if (exit && !("attrs" in node && node.attrs.some(attr => attr.name === "align" && attr.value.toLowerCase() === "bottom")))
        table.blockIndex = blocks.length;
    }
    if (!exit && "attrs" in node && (!tables.length || tables.at(-1)!.caption) && (tag === "p" || headings.has(tag) || tag === "pre" || tag === "a" || tag === "span")) {
      const id = node.attrs.find(attr => attr.name === "id")?.value;
      const name = tag === "a" && !node.attrs.some(attr => attr.name === "href") ? node.attrs.find(attr => attr.name === "name")?.value : undefined;
      // HTML destinations are point bookmarks, even on text-bearing anchors.
      for (const target of new Set([id, name])) if (target) bookmarks.push({name: target, offset: text.length, start: true});
    }
    if (!exit && "childNodes" in node) {
      stack.push({ node, exit: true, style: inherited, left, inDefinition,
        ...(!boundaries.has(tag) && marker && lists.at(-1)?.next !== undefined && style.fontFamily && style.fontFamily !== inherited.fontFamily && !text.trim()
          ? {familyScope: {block: blocks.length, fontFamily: style.fontFamily}} : {}),
        ...(!boundaries.has(tag) && marker && style.size !== undefined && style.size !== inherited.size && !text.trim()
          ? {sizeScope: {block: blocks.length, size: style.size}} : {}),
        ...(!boundaries.has(tag) && marker && lists.at(-1)?.next !== undefined && style.bold !== undefined && style.bold !== inherited.bold && !text.trim()
          ? {boldScope: {block: blocks.length, bold: style.bold}} : {}),
        ...(!boundaries.has(tag) && marker && lists.at(-1)?.next !== undefined && style.italic !== undefined && style.italic !== inherited.italic && !text.trim()
          ? {italicScope: {block: blocks.length, italic: style.italic}} : {}),
        ...(!boundaries.has(tag) && marker && style.color && style.color !== inherited.color && !text.trim()
          ? {colorScope: {block: blocks.length, color: style.color}} : {}),
        ...(!boundaries.has(tag) && marker && style.strike !== undefined && style.strike !== inherited.strike && !text.trim()
          ? {strikeScope: {block: blocks.length, strike: style.strike}} : {}) });
      for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push({ node: node.childNodes[i]!, style, left: margin,
        inDefinition: tag === "dd" || tag !== "dl" && tag !== "ol" && tag !== "ul" && inDefinition });
    }
  }
  flush();
  return blocks;
}
