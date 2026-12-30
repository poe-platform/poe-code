import { resolvePath } from "@poe-code/safe-fs/core";
import { Parser, type DefaultTreeAdapterMap } from "parse5";
import { collectCss, type CssBox, type CssTextStyle, type CssStyle, type CssPage } from "./css.js";
import { addFormControl, type HtmlControl } from "./forms.js";
import { layoutTextLines, type TextRun } from "./text-layout.js";
import { WkhtmltopdfError } from "./errors.js";
import { PAGE_SIZES_PT } from "./page-sizes.js";
import { limitImageDpiSteps } from "./image-dpi.js";
import { drainCooperativeSteps } from "safe-bash-contracts/yield";
import {
  PdfDocument,
  PdfMemoryBudget,
  parseTrueTypeFont,
  createTrueTypeFontHandle,
  createStandardFontHandle,
  STANDARD_14_FONTS,
  type Standard14FontName,
  type PdfFontHandle,
  cosArray,
  cosDict,
  cosName,
  cosNumber,
  cosString,
  cosStream,
  encodeJpegSteps,
  type PdfImageHandle,
  decodePng,
  decodeWinAnsiByte,
  encodeWinAnsiChar,
  dictSet,
  dictGet,
  dictDelete,
  type PdfCosDict,
  type PdfRgbColor,
} from "@poe-code/pdf-ast";
import {
  createWkhtmltopdfCommand,
  wkhtmltopdfCommands,
  wkhtmltopdfLimits,
  type RenderedDocument,
  type StaticRenderer,
  type WkhtmltopdfCommandOptions,
} from "./command.js";
import type { CommandDefinition } from "safe-bash-contracts/command";
import type { VirtualShellPlugin } from "safe-bash-contracts/plugin";
import { planPageSequence, type RendererProfile } from "./engine.js";
import type { GlobalSettings, Length, PageSettings } from "./settings.js";

export const pdfAstRendererProfile: RendererProfile = Object.freeze({
  id: "pdf-ast-static",
  features: Object.freeze([
    "html5",
    "computed-css",
    "selectors",
    "css-units",
    "block-inline",
    "lists",
    "images",
    "pagination",
    "break-rules",
    "positioning",
    "page-furniture",
  ] as const),
});

const unsupportedRendererOptions = new Set([
  // Layout already preserves CSS dimensions; disabling smart shrinking needs no transform.
  "--enable-smart-shrinking",
  "--no-print-media-type",
]);

function decodeBase64(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, "");
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const out: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = alphabet.indexOf(clean[i] ?? "A");
    const c1 = alphabet.indexOf(clean[i + 1] ?? "A");
    const c2 = clean[i + 2] === "=" ? -1 : alphabet.indexOf(clean[i + 2] ?? "A");
    const c3 = clean[i + 3] === "=" ? -1 : alphabet.indexOf(clean[i + 3] ?? "A");
    const triple = (Math.max(0, c0) << 18) | (Math.max(0, c1) << 12) | (Math.max(0, c2) << 6) | Math.max(0, c3);
    out.push((triple >> 16) & 0xff);
    if (c2 !== -1) out.push((triple >> 8) & 0xff);
    if (c3 !== -1) out.push(triple & 0xff);
  }
  return new Uint8Array(out);
}

function lengthToPoints(length: Length, dpi: number, fallbackPt: number): number {
  if (!Number.isFinite(length.value) || length.value < 0) return fallbackPt;
  switch (length.unit) {
    case "pt":
      return length.value;
    case "in":
      return length.value * 72;
    case "mm":
      return length.value * (72 / 25.4);
    case "px":
      return length.value * (72 / Math.max(1, dpi || 96));
    case "pc":
      return length.value * 12;
    case "didot":
      return length.value * 1.07;
    case "cicero":
      return length.value * 12.84;
    default:
      return fallbackPt;
  }
}

function resolvePageBox(global: GlobalSettings, page: CssPage): {
  width: number;
  height: number;
  marginTop: number;
  marginBottom: number;
  marginLeft: number;
  marginRight: number;
} {
  const base = PAGE_SIZES_PT[global.pageSize];
  if (!base) throw new WkhtmltopdfError("INVALID_VALUE", "Unknown page size", "--page-size");
  let width = global.pageWidth.value > 0 ? lengthToPoints(global.pageWidth, global.dpi, base[0]) : base[0];
  let height = global.pageHeight.value > 0 ? lengthToPoints(global.pageHeight, global.dpi, base[1]) : base[1];
  if (global.orientation === "Landscape") {
    const tmp = width;
    width = height;
    height = tmp;
  }
  if (page.size === "portrait" || page.size === "landscape") {
    [width, height] = page.size === "portrait" ? [Math.min(width, height), Math.max(width, height)] : [Math.max(width, height), Math.min(width, height)];
  } else if (page.size) [width, height] = page.size;
  const marginTop = page.marginTop ?? lengthToPoints(global.marginTop, global.dpi, 36);
  const marginBottom = page.marginBottom ?? lengthToPoints(global.marginBottom, global.dpi, 36);
  const marginLeft = page.marginLeft ?? lengthToPoints(global.marginLeft, global.dpi, 28.35);
  const marginRight = page.marginRight ?? lengthToPoints(global.marginRight, global.dpi, 28.35);
  if (Object.keys(page).length && (width <= marginLeft + marginRight || height <= marginTop + marginBottom)) {
    throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", "CSS page margins leave no positive content area");
  }
  return { width, height, marginTop, marginBottom, marginLeft, marginRight };
}

interface SvgPrimitive {
  kind: "rect" | "line" | "text";
  x: number;
  y: number;
  w?: number;
  h?: number;
  x2?: number;
  y2?: number;
  text?: string;
}

interface PngImage {
  bitmap: ReturnType<typeof decodePng>;
  pngBytes: Uint8Array;
  displayWidth: number;
  displayHeight: number;
}

interface HtmlBlock {
  kind: "heading" | "paragraph" | "blockquote" | "code" | "list" | "table" | "hr" | "image" | "svg" | "pagebreak" | "box-start" | "box-end" | "anchor";
  css?: CssBox;
  level?: number;
  text?: string;
  textStyle?: CssTextStyle;
  runs?: TextRun[];
  items?: string[];
  ordered?: boolean;
  start?: number;
  depth?: number;
  continuation?: boolean;
  rows?: { cells: { content: (string | PngImage)[]; colspan: number; textStyle: CssTextStyle }[]; header: boolean }[];
  anchors?: string[];
  bitmap?: ReturnType<typeof decodePng>;
  pngBytes?: Uint8Array;
  displayWidth?: number;
  displayHeight?: number;
  svgPrimitives?: SvgPrimitive[];
}

type HtmlNode = DefaultTreeAdapterMap["node"];
type HtmlElement = DefaultTreeAdapterMap["element"];

function children(node: HtmlNode): HtmlNode[] {
  return "childNodes" in node ? node.childNodes : [];
}

function attribute(node: HtmlElement, name: string): string {
  return node.attrs.find(attr => attr.name === name)?.value ?? "";
}

// HTML integer parsing skips only ASCII whitespace, accepts a sign and reads
// the decimal prefix. Number() and trim() accept different input grammars.
function listInteger(value: string): number | undefined {
  let start = 0;
  while (start < value.length && " \t\n\r\f".includes(value[start]!)) start++;
  const digit = value[start] === "+" || value[start] === "-" ? start + 1 : start;
  if (digit >= value.length || value[digit]! < "0" || value[digit]! > "9") return;
  return Number.parseInt(value.slice(start), 10);
}

function readPngImage(node: HtmlElement, css?: CssBox, memoryBudget?: PdfMemoryBudget): PngImage {
  const src = attribute(node, "src");
  if (!src.startsWith("data:image/png;base64,")) {
    throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", "Images require a valid base64 embedded PNG");
  }
  const pngBytes = decodeBase64(src.slice("data:image/png;base64,".length));
  if (memoryBudget && pngBytes.length >= 24) {
    // Match the decoder's last IHDR, without inflating an image to learn its size.
    const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
    let pixels = 0;
    for (let offset = 8; offset + 8 <= pngBytes.length;) {
      const length = view.getUint32(offset);
      if (view.getUint32(offset + 4) === 0x49484452 && offset + 16 <= pngBytes.length) {
        pixels = view.getUint32(offset + 8) * view.getUint32(offset + 12);
      }
      if (view.getUint32(offset + 4) === 0x49454e44) break;
      offset += length + 12;
    }
    // DEFLATE expansion is at most 1032 bytes per encoded byte. Admit two
    // expanded buffers, pixels/embedding scratch and the decoder window first.
    // Keep this arena through rendering, which embeds the same PNG again.
    memoryBudget.reserve(65536 + pngBytes.length * 2064 + pixels * 16);
  }
  try {
    const bitmap = decodePng(pngBytes);
    return {
      pngBytes, bitmap,
      displayWidth: css?.width ?? (css?.height !== undefined ? css.height * bitmap.width / bitmap.height : Number(attribute(node, "width")) || Math.min(240, bitmap.width)),
      displayHeight: css?.height ?? (css?.width !== undefined ? css.width * bitmap.height / bitmap.width : Number(attribute(node, "height")) || Math.min(180, bitmap.height)),
    };
  } catch {
    throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", "Images require a valid base64 embedded PNG");
  }
}

const hiddenTags = new Set(["head", "script", "style", "template"]);
const blockTags = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "p", "pre", "ul", "ol", "dl", "table", "svg", "hr", "img", "blockquote", "form", "html", "body", "div", "section", "article", "li", "dt", "dd", "tr"]);

function nodeText(node: HtmlNode): string {
  if (node.nodeName === "#text") return (node as DefaultTreeAdapterMap["textNode"]).value;
  if (hiddenTags.has(node.nodeName)) return "";
  if (node.nodeName === "br") return "\n";
  const text = children(node).map(nodeText).join("");
  if (node.nodeName === "td" || node.nodeName === "th") return text + "\t";
  return blockTags.has(node.nodeName) ? "\n" + text + "\n" : text;
}

function* tableCellContent(node: HtmlNode, loadImages: boolean, memoryBudget?: PdfMemoryBudget): Generator<string | PngImage> {
  if (node.nodeName === "#text") { yield (node as DefaultTreeAdapterMap["textNode"]).value; return; }
  if (hiddenTags.has(node.nodeName)) return;
  if (node.nodeName === "br") { yield "\n"; return; }
  if (["b", "strong", "i", "em", "u", "s", "strike", "del", "ins", "small", "big", "sub", "sup", "code", "pre", "font", "mark", "h1", "h2", "h3", "h4", "h5", "h6"].includes(node.nodeName)) {
    throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", `Formatting <${node.nodeName}> inside table cells is unsupported`);
  }
  if ("tagName" in node && node.tagName === "img") {
    if (!loadImages) return;
    const image = readPngImage(node, undefined, memoryBudget);
    if (!image || !Number.isFinite(image.displayWidth) || image.displayWidth <= 0
      || !Number.isFinite(image.displayHeight) || image.displayHeight <= 0) {
      throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", "Table cell images require a valid embedded PNG with positive finite dimensions");
    }
    yield image;
    return;
  }
  if (node.nodeName === "svg") {
    throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", "SVG content inside table cells is unsupported");
  }
  if (blockTags.has(node.nodeName)) yield "\n";
  for (const child of children(node)) yield* tableCellContent(child, loadImages, memoryBudget);
  if (node.nodeName === "td" || node.nodeName === "th") yield "\t";
  if (blockTags.has(node.nodeName)) yield "\n";
}

// Source whitespace collapses, while only explicit br elements start a new line.
function flowText(nodes: HtmlNode[]): string {
  const lines = [""];
  const append = (node: HtmlNode): void => {
    if (hiddenTags.has(node.nodeName)) return;
    if (node.nodeName === "br") { lines.push(""); return; }
    if (node.nodeName === "#text") {
      lines[lines.length - 1] += (node as DefaultTreeAdapterMap["textNode"]).value.replace(/[\t\n\f\r ]+/g, " ");
      return;
    }
    if (blockTags.has(node.nodeName)) lines[lines.length - 1] += " ";
    children(node).forEach(append);
    if (blockTags.has(node.nodeName)) lines[lines.length - 1] += " ";
  };
  nodes.forEach(append);
  return lines.map(line => line.replace(/^ +| +$/g, "")).join("\n");
}

function anchorNames(node: HtmlElement): string[] {
  return [attribute(node, "id"), node.tagName === "a" ? attribute(node, "name") : ""].filter(Boolean);
}

function replaceText(text: string, key: string, value: string, memoryBudget?: PdfMemoryBudget): string {
  if (!key) return text;
  let count = 0;
  for (let at = text.indexOf(key); at >= 0; at = text.indexOf(key, at + key.length)) count++;
  if (!count) return text;
  memoryBudget?.reserve(2 * (2 * text.length + count * (value.length - key.length)) + 16 * (count + 1));
  return text.split(key).join(value);
}

function* parseHtmlDocumentSteps(rawHtml: string, settings: PageSettings, signal: AbortSignal, memoryBudget?: PdfMemoryBudget, viewport?: readonly [number, number]): Generator<void, { title: string; base: string; blocks: HtmlBlock[]; page: CssPage }, void> {
  let html = rawHtml;
  for (const [key, value] of settings.replacements) {
    signal.throwIfAborted();
    html = replaceText(html, key, value, memoryBudget);
  }
  // Conservative retained arena: decoded text, HTML/CSS trees, styles, block
  // records, measured runs and draw closures. Charge before parser allocation;
  // each UTF-16 unit admits 256 bytes, including short/empty element overhead.
  memoryBudget?.reserve(4096 + html.length * 256);
  // Feed the HTML5 parser incrementally so large documents remain cancellable.
  const parser = new Parser<DefaultTreeAdapterMap>();
  for (let offset = 0; offset < html.length; offset += 16384) {
    signal.throwIfAborted();
    parser.tokenizer.write(html.slice(offset, offset + 16384), false);
    yield;
  }
  parser.tokenizer.write("", true);
  let title = "";
  let base = "";
  const pending: HtmlNode[] = [parser.document];
  while (pending.length) {
    signal.throwIfAborted();
    yield;
    const node = pending.pop()!;
    if (node.nodeName === "title" && !title) title = nodeText(node).trim();
    if (node.nodeName === "base" && "tagName" in node && !base) base = attribute(node, "href");
    pending.push(...children(node).slice().reverse());
  }
  const blocks: HtmlBlock[] = [];
  const { resolve: resolveCss, page } = yield* collectCss(parser.document, signal, settings.load.printMediaType ? "print" : "screen", viewport);
  const styles = new WeakMap<HtmlElement, CssStyle>();
  const textStyles = new WeakMap<HtmlNode, CssTextStyle>();
  const defaultTextStyle: CssTextStyle = {};
  const elements: HtmlNode[] = [parser.document];
  while (elements.length) {
    signal.throwIfAborted();
    yield;
    const node = elements.pop()!;
    if (hiddenTags.has(node.nodeName)) continue;
    if ("tagName" in node) {
      const direction = attribute(node, "dir").toLowerCase();
      if (direction === "rtl" || direction === "auto" || node.tagName === "bdi" || node.tagName === "bdo") {
        throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY",
          "The static renderer does not support bidirectional layout. Use a trusted renderer with bidi support.");
      }
      const css = yield* resolveCss(node);
      if (css) styles.set(node, css);
      const inherited = node.parentNode ? textStyles.get(node.parentNode) ?? defaultTextStyle : defaultTextStyle;
      textStyles.set(node, css?.fontSize !== undefined || css?.color !== undefined ? {
        ...inherited,
        ...(css.fontSize === undefined ? {} : { fontSize: css.fontSize }),
        ...(css.color === undefined ? {} : { color: css.color }),
      } : inherited);
    }
    elements.push(...children(node).slice().reverse());
  }
  const checkFlattenedContent = (node: HtmlElement) => {
    const descendants = [...children(node)];
    while (descendants.length) {
      const child = descendants.pop()!;
      if (settings.produceForms && ["input", "textarea", "select", "button"].includes(child.nodeName)
        && !["h1", "h2", "h3", "h4", "h5", "h6"].includes(node.tagName)) {
        throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", `Form controls inside <${node.tagName}> content are unsupported`);
      }
      if ("tagName" in child && styles.has(child)
        && !(node.tagName === "table" && ["thead", "tbody", "tfoot", "tr", "th", "td"].includes(child.tagName) && !styles.get(child)?.box)) {
        throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", `CSS layout inside <${node.tagName}> content is unsupported`);
      }
      descendants.push(...children(child));
    }
  };

  function controlRun(node: HtmlElement, style: CssTextStyle): TextRun | undefined {
    const type = node.tagName === "textarea" ? "textarea" : attribute(node, "type").toLowerCase() || "text";
    if (type === "hidden") return;
    if (type !== "text" && type !== "password" && type !== "checkbox" && type !== "textarea") {
      throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", `Unsupported HTML form control: ${type}`);
    }
    const css = styles.get(node)?.box;
    const fontSize = style.fontSize ?? 12;
    const checkbox = type === "checkbox";
    const maxLength = listInteger(attribute(node, "maxlength"));
    const control: HtmlControl = {
      type, name: attribute(node, "name"), value: type === "textarea" ? nodeText(node) : attribute(node, "value"),
      checked: node.attrs.some(attr => attr.name === "checked"), readonly: node.attrs.some(attr => attr.name === "readonly"),
      width: (css?.width ?? (checkbox ? 9.75 : 136.5)) + (checkbox ? 0 : 1.5),
      height: (css?.height ?? (checkbox ? 9.75 : type === "textarea" ? 28.5 : 14.25)) + (checkbox ? 0 : 1.5),
      fontSize,
      ...(maxLength !== undefined && maxLength >= 0 ? { maxLength } : {}),
    };
    return { text: "", style: { ...style, fontSize }, control };
  }

  function* inlineRuns(nodes: HtmlNode[], inherited: CssTextStyle, href?: string): Generator<void, TextRun[]> {
    const runs: TextRun[] = [];
    for (const node of nodes) {
      signal.throwIfAborted();
      yield;
      if (hiddenTags.has(node.nodeName)) continue;
      const style = textStyles.get(node) ?? inherited;
      if ("tagName" in node && (node.tagName === "input" || node.tagName === "textarea")) {
        const css = styles.get(node)?.box;
        if (css && (css.position !== "static" || css.breakBefore || css.breakAfter || css.margin.some(Boolean) || css.padding.some(Boolean))) {
          throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", "Positioned form controls require block layout");
        }
        const run = controlRun(node, style);
        if (run) runs.push(run);
        continue;
      }
      if ("tagName" in node) {
        const anchors = anchorNames(node);
        if (anchors.length) runs.push({ text: "", style, anchors });
      }
      if (node.nodeName === "#text") runs.push({ text: (node as DefaultTreeAdapterMap["textNode"]).value.replace(/[\t\n\f\r ]+/g, " "), style, href });
      else if (node.nodeName === "br") runs.push({ text: "\n", style, href });
      else {
        if ("tagName" in node && styles.get(node)?.box) {
          throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", "CSS layout inside inline content is unsupported");
        }
        runs.push(...yield* inlineRuns(children(node), style, "tagName" in node && node.tagName === "a" ? attribute(node, "href").trim() || undefined : href));
      }
    }
    return runs;
  }

  function* visit(nodes: HtmlNode[], depth = 0, inherited: CssTextStyle = defaultTextStyle): Generator<void> {
    let inline: HtmlNode[] = [];
    const flush = function* (): Generator<void> {
      const runs = yield* inlineRuns(inline, inherited);
      if (runs.some(run => run.control || /[^ ]/.test(run.text))) blocks.push({ kind: "paragraph", runs });
      else {
        const anchors = runs.flatMap(run => run.anchors ?? []);
        if (anchors.length) blocks.push({ kind: "anchor", anchors });
      }
      inline = [];
    };
    for (const node of nodes) {
      signal.throwIfAborted();
      yield;
      if (hiddenTags.has(node.nodeName) || node.nodeName === "#comment") continue;
      if (!("tagName" in node)) { inline.push(node); continue; }
      const tag = node.tagName;
      if (tag === "img" && !settings.web.loadImages) continue;
      if (tag === "input" && attribute(node, "type").toLowerCase() === "hidden") continue;
      const css = styles.get(node)?.box;
      const textStyle = textStyles.get(node) ?? inherited;
      if ((tag === "input" || tag === "textarea") && (!css || (css.position === "static" && !css.breakBefore && !css.breakAfter && !css.margin.some(Boolean) && !css.padding.some(Boolean)))) {
        inline.push(node);
        continue;
      }
      if (!blockTags.has(tag) && !css) {
        // Walk wrappers too: an unknown/custom element can contain block content.
        if (children(node).some(child => blockTags.has(child.nodeName))) {
          yield* flush();
          yield* visit(children(node), depth, textStyle);
        } else inline.push(node);
        continue;
      }
      yield* flush();
      if (css?.breakBefore || attribute(node, "class").split(/\s+/).includes("page-break")) blocks.push({ kind: "pagebreak" });
      if (css) blocks.push({ kind: "box-start", css });
      const anchors = anchorNames(node);
      if (anchors.length) blocks.push({ kind: "anchor", anchors });
      if (["h1", "h2", "h3", "h4", "h5", "h6", "pre", "blockquote", "ul", "ol", "dl", "table", "svg"].includes(tag)) checkFlattenedContent(node);
      if (tag === "input" || tag === "textarea") {
        const run = controlRun(node, textStyle);
        if (run) blocks.push({ kind: "paragraph", runs: [run] });
      } else if (tag === "hr") blocks.push({ kind: "hr" });
      else if (tag === "img") {
        const image = readPngImage(node, css, memoryBudget);
        blocks.push({ kind: "image", ...image });
      } else if (["h1", "h2", "h3", "h4", "h5", "h6"].includes(tag)) {
        const text = flowText(children(node));
        if (text) blocks.push({ kind: "heading", textStyle, level: Number(tag[1]), text, runs: yield* inlineRuns(children(node), textStyle) });
      } else if (tag === "pre" || tag === "blockquote") {
        const text = tag === "pre" ? children(node).map(nodeText).join("") : flowText(children(node));
        if (text) blocks.push({ textStyle, kind: tag === "pre" ? "code" : "blockquote", text });
      } else if (tag === "ul" || tag === "ol") {
        const ordered = tag === "ol";
        const step = ordered && node.attrs.some(attr => attr.name === "reversed") ? -1 : 1;
        const start = ordered ? listInteger(attribute(node, "start")) : undefined;
        let ordinal = start ?? (step === 1 ? 1 : 0);
        if (start === undefined && step === -1) {
          for (const child of children(node)) {
            signal.throwIfAborted();
            yield;
            if (child.nodeName === "li") ordinal++;
          }
        }
        for (const item of children(node)) {
          signal.throwIfAborted();
          yield;
          if (!("tagName" in item) || item.tagName !== "li") continue;
          if (ordered) {
            ordinal = listInteger(attribute(item, "value")) ?? ordinal;
            if (!Number.isSafeInteger(ordinal)) {
              throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", "Ordered list counter exceeds the supported integer range");
            }
          }
          let marked = false;
          let fragment: HtmlNode[] = [];
          const flushItem = () => {
            const itemText = flowText(fragment);
            if (itemText || !marked) {
              blocks.push({ kind: "list", textStyle, items: [itemText], ordered, start: ordinal, depth, continuation: marked });
              marked = true;
            }
            fragment = [];
          };
          for (const child of children(item)) {
            if (child.nodeName === "ul" || child.nodeName === "ol" || child.nodeName === "table") {
              flushItem();
              yield* visit([child], depth + 1, textStyle);
            } else fragment.push(child);
          }
          if (fragment.length || !marked) flushItem();
          ordinal += step;
        }
      } else if (tag === "dl") {
        const items: string[] = [];
        let term = "";
        for (const child of children(node)) {
          if (child.nodeName === "dt") term = flowText(children(child));
          else if (child.nodeName === "dd") {
            items.push((term ? term + ": " : "") + flowText(children(child)));
            term = "";
          }
        }
        if (items.length) blocks.push({ kind: "list", textStyle, items, depth });
      } else if (tag === "table") {
        const rows: NonNullable<HtmlBlock["rows"]> = [];
        const queue = [...children(node)].reverse();
        while (queue.length) {
          yield;
          const row = queue.pop()!;
          if (row.nodeName === "tr") {
            const cells = children(row).filter((cell): cell is HtmlElement => "tagName" in cell && (cell.tagName === "td" || cell.tagName === "th"));
            const parsedRow: NonNullable<HtmlBlock["rows"]>[number] = { header: cells.some(cell => cell.tagName === "th"), cells: [] };
            for (const cell of cells) {
              const rowspan = attribute(cell, "rowspan");
              if (rowspan && rowspan !== "1") {
                throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", "Table row spans are unsupported");
              }
              const content: (string | PngImage)[] = [];
              let text = "";
              const flushText = () => {
                const lines = text.split("\n").map(line => line.trim()).filter(Boolean).join("\n");
                if (lines) content.push(lines);
                text = "";
              };
              for (const part of tableCellContent(cell, settings.web.loadImages, memoryBudget)) {
                signal.throwIfAborted();
                yield;
                if (typeof part === "string") text += part;
                else { flushText(); content.push(part); }
              }
              flushText();
              parsedRow.cells.push({ content, colspan: Math.max(1, Number(attribute(cell, "colspan")) || 1), textStyle: textStyles.get(cell) ?? textStyle });
            }
            rows.push(parsedRow);
          } else if (row.nodeName !== "table") queue.push(...children(row).slice().reverse());
        }
        if (rows.length) blocks.push({ kind: "table", textStyle, rows });
      } else if (tag === "svg") {
        if (css?.width !== undefined || css?.height !== undefined) {
          throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", "CSS sizing of SVG content is unsupported");
        }
        const svgPrimitives: SvgPrimitive[] = [];
        const queue: HtmlNode[] = [node];
        while (queue.length) {
          const child = queue.pop()!;
          if (!("tagName" in child)) continue;
          const allowedAttributes = child === node ? ["width", "height", "xmlns", "id", "class"]
            : child.tagName === "rect" ? ["x", "y", "width", "height"]
            : child.tagName === "text" ? ["x", "y"] : undefined;
          if (!allowedAttributes || child.attrs.some(attr => !allowedAttributes.includes(attr.name))) {
            throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", "SVG supports only plain rect and text elements without paint, transforms or other attributes");
          }
          // Initial SVG user units are CSS pixels; layout uses points before zoom.
          if (child.tagName === "rect") {
            const w = Number(attribute(child, "width")) * 72 / 96;
            const h = Number(attribute(child, "height")) * 72 / 96;
            if (w !== 0 && h !== 0) svgPrimitives.push({ kind: "rect", x: Number(attribute(child, "x")) * 72 / 96, y: Number(attribute(child, "y")) * 72 / 96, w, h });
          }
          else if (child.tagName === "text") {
            // SVG default whitespace removes line breaks and collapses only ASCII spaces/tabs.
            const text = nodeText(child).replace(/[\r\n]/g, "").replace(/[\t ]+/g, " ").replace(/^ | $/g, "");
            svgPrimitives.push({ kind: "text", x: Number(attribute(child, "x")) * 72 / 96, y: Number(attribute(child, "y")) * 72 / 96, text });
          }
          queue.push(...children(child).slice().reverse());
        }
        blocks.push({ kind: "svg", textStyle, displayWidth: Number(attribute(node, "width") || 200) * 72 / 96, displayHeight: Number(attribute(node, "height") || 100) * 72 / 96, svgPrimitives });
      } else yield* visit(children(node), depth, textStyle);
      if (css) blocks.push({ kind: "box-end" });
      if (css?.breakAfter) blocks.push({ kind: "pagebreak" });
    }
    yield* flush();
  }
  const htmlNode = children(parser.document).find(node => node.nodeName === "html");
  if (htmlNode) yield* visit([htmlNode]);
  return { title, base, blocks, page };
}

type DrawAction = (page: ReturnType<PdfDocument["addPage"]>, doc: PdfDocument, grayscale: boolean, embedImage: (pngBytes: Uint8Array) => Generator<void, PdfImageHandle>) => Generator<void> | void;

interface LaidOutPageSpec {
  readonly actions: DrawAction[];
  readonly anchors: { name: string; x: number; y: number }[];
  readonly links: { href: string; rect: [number, number, number, number] }[];
  readonly forms: { control: HtmlControl; rect: [number, number, number, number] }[];
  readonly headings?: readonly { title: string; level: number }[];
  sections?: readonly string[];
}

function rgbColor(r: number, g: number, b: number, grayscale: boolean): PdfRgbColor {
  if (!grayscale) return { r, g, b };
  const lum = Math.round((0.299 * r + 0.587 * g + 0.114 * b) * 1000) / 1000;
  return { r: lum, g: lum, b: lum };
}

// Reject absent glyphs before either WinAnsi substitution or a .notdef reaches a PDF.
function* drawText(page: ReturnType<PdfDocument["addPage"]>, signal: AbortSignal, text: string, options: Parameters<typeof page.drawText>[1]): Generator<void> {
  let work = 0;
  for (const char of text) {
    if (work++ % 1024 === 0) {
      yield;
      signal.throwIfAborted();
    }
    const code = char.codePointAt(0)!;
    const embedded = typeof options?.font === "object" ? options.font.truetype : undefined;
    if (code < 0x20 || (code >= 0x7f && code < 0xa0) || (embedded
      ? embedded.getGlyphId(code) === 0
      : decodeWinAnsiByte(encodeWinAnsiChar(char)) !== char)) {
      throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY",
        `The selected font cannot render U+${code.toString(16).toUpperCase().padStart(4, "0")}. Supply --font-file with a font covering this character.`);
    }
    // Glyph coverage alone cannot make code-point advances a shaping engine.
    // Admit simple scripts and precomposed Hangul; combining marks, controls,
    // variation selectors and joining scripts require a different renderer.
    if (embedded && (/[\p{Mark}\p{Format}\p{Default_Ignorable_Code_Point}\p{Emoji_Modifier}\p{Regional_Indicator}\uFF9E\uFF9F]/u.test(char)
      || !(/[\p{Script=Common}\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Armenian}\p{Script=Georgian}\p{Script=Ethiopic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}]/u.test(char)
        || code >= 0xac00 && code <= 0xd7a3))) {
      throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY",
        `Unsupported text layout for U+${code.toString(16).toUpperCase().padStart(4, "0")}. Use a trusted renderer with shaping and bidi support.`);
    }
  }
  if (options?.size !== 0) page.drawText(text, options);
}

function* layoutObjectPagesSteps(blocks: readonly HtmlBlock[], box: ReturnType<typeof resolvePageBox>, settings: PageSettings, signal: AbortSignal, memoryBudget?: PdfMemoryBudget, font?: PdfFontHandle, viewport?: readonly [number, number]): Generator<void, LaidOutPageSpec[], void> {
    // Qt's HTML minimum is in CSS pixels (96/in), independent of output DPI.
    // Explicit zero-sized text stays hidden; SVG and page furniture are exempt.
    const minimumFontSize = Math.max(0, settings.web.minimumFontSize) * 72 / 96;
    const textSize = (size: number) => size === 0 ? 0 : Math.max(size, minimumFontSize);
    let cooperativeWork = 0;
    const pages: LaidOutPageSpec[] = [];
    let currentActions: DrawAction[] = [];
    let currentAnchors: LaidOutPageSpec["anchors"] = [];
    let currentLinks: LaidOutPageSpec["links"] = [];
    let currentForms: LaidOutPageSpec["forms"] = [];
    let pendingAnchors: string[] = [];
    let currentHeadings: { title: string; level: number }[] = [];
    const topY = box.height - box.marginTop;
    const bottomY = box.marginBottom;
    let availableWidth = viewport?.[0] ?? Math.max(0, box.width - box.marginLeft - box.marginRight);
    let cursorX = box.marginLeft;
    const boxes: { css: CssBox; x: number; y: number; width: number; contentTop: number; origin: { x: number; y: number } }[] = [];
    let cursorY = topY;
    const flushPage = () => {
        memoryBudget?.reserve(256);
        pages.push({ actions: currentActions, headings: currentHeadings, anchors: currentAnchors, links: currentLinks, forms: currentForms });
        currentAnchors = [];
        currentLinks = [];
        currentForms = [];
        currentActions = [];
        currentHeadings = [];
        cursorY = topY;
    };
    const placeAnchors = () => {
        for (const name of pendingAnchors) currentAnchors.push({ name, x: cursorX, y: cursorY });
        pendingAnchors = [];
    };
    const placeRun = (run: TextRun & { width: number }, x: number, y: number, size: number) => {
        for (const name of run.anchors ?? []) currentAnchors.push({ name, x, y: y + size });
        if (run.href && run.width > 0 && size > 0) {
            currentLinks.push({ href: run.href, rect: [x, y, x + run.width, y + size] });
        }
    };
    const placeControl = (control: HtmlControl, x: number, top: number) => {
        const y = top - control.height;
        if (settings.produceForms) {
            currentForms.push({ control, rect: [x, y, x + control.width, top] });
            return;
        }
        memoryBudget?.reserve(256);
        currentActions.push(function* (page, _doc, grayscale) {
            signal.throwIfAborted();
            const black = rgbColor(0, 0, 0, grayscale);
            page.drawRect({ x, y, width: control.width, height: control.height, stroke: black, strokeWidth: 0.75, fill: rgbColor(1, 1, 1, grayscale) });
            if (control.type === "checkbox") {
                if (control.checked) {
                    page.drawLine({ x1: x + 1, y1: y + 1, x2: x + control.width - 1, y2: top - 1, stroke: black });
                    page.drawLine({ x1: x + 1, y1: top - 1, x2: x + control.width - 1, y2: y + 1, stroke: black });
                }
                return;
            }
            const face = font ?? createStandardFontHandle("Helvetica");
            const text = control.type === "password" ? "*".repeat(control.value.length) : control.value;
            const lines = yield* layoutTextLines([{ text, style: { fontSize: control.fontSize } }], Math.max(0, control.width - 3), face, control.fontSize, signal);
            let baseline = top - control.fontSize - 1;
            for (const line of lines) {
                if (baseline < y) break;
                let visible = "", width = 0;
                for (const char of line.runs.map(run => run.text).join("")) {
                    signal.throwIfAborted();
                    yield;
                    width += face.widthOfTextAtSize(char, control.fontSize);
                    if (width > control.width - 3) break;
                    visible += char;
                }
                yield* drawText(page, signal, visible, { x: x + 1.5, y: baseline, size: control.fontSize, font: face, color: black });
                if (control.type !== "textarea") break;
                baseline -= control.fontSize * 1.2;
            }
        });
    };
    const ensureHeight = (needed: number) => {
        if (boxes.some(entry => entry.css.position === "absolute")) { placeAnchors(); return; }
        if (cursorY - needed < bottomY && (currentActions.length > 0 || currentForms.length > 0)) {
            if (boxes.some(entry => entry.css.position === "relative" || entry.css.height !== undefined)) {
                throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", "CSS positioned or fixed-height boxes must fit on one page");
            }
            flushPage();
        }
        placeAnchors();
    };
    let work = 0;
    for (const block of blocks) {
        if (++cooperativeWork % 64 === 0)
            yield;
        signal.throwIfAborted();
        if (++work % 64 === 0)
            signal.throwIfAborted();
        if (block.kind === "anchor") {
            pendingAnchors.push(...block.anchors!);
            continue;
        }
        if (block.kind === "box-start") {
            const css = block.css!;
            let parent = { x: box.marginLeft, y: topY };
            for (let index = boxes.length - 1; index >= 0; index--) {
                if (boxes[index]!.css.position !== "static") { parent = boxes[index]!.origin; break; }
            }
            const saved = { css, x: cursorX, y: cursorY, width: availableWidth, contentTop: 0, origin: { x: 0, y: 0 } };
            if (css.position === "absolute") {
                if (css.left !== undefined) cursorX = parent.x + css.left;
                if (css.top !== undefined) cursorY = parent.y - css.top;
            } else if (css.position === "relative") {
                cursorX += css.left ?? 0;
                cursorY -= css.top ?? 0;
            }
            cursorX += css.margin[3]!;
            cursorY -= css.margin[0]!;
            saved.origin = { x: cursorX, y: cursorY };
            cursorX += css.padding[3]!;
            cursorY -= css.padding[0]!;
            availableWidth = css.width ?? Math.max(0, availableWidth - css.margin[1]! - css.margin[3]! - css.padding[1]! - css.padding[3]!);
            saved.contentTop = cursorY;
            boxes.push(saved);
            continue;
        }
        if (block.kind === "box-end") {
            const saved = boxes.pop()!;
            if (saved.css.position === "absolute") cursorY = saved.y;
            else {
                if (saved.css.height !== undefined) cursorY = saved.contentTop - saved.css.height;
                cursorY -= saved.css.padding[2]! + saved.css.margin[2]!;
                if (saved.css.position === "relative") cursorY += saved.css.top ?? 0;
            }
            cursorX = saved.x;
            availableWidth = saved.width;
            continue;
        }
        const contentLeft = cursorX;
        const contentWidth = availableWidth;
        if (block.kind === "pagebreak") {
            if (boxes.some(entry => entry.css.position !== "static" || entry.css.height !== undefined)) {
                throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", "CSS page breaks inside positioned or fixed-height boxes are unsupported");
            }
            flushPage();
            continue;
        }
        const level = block.level ?? 1;
        const defaultFontSize = block.kind === "heading" ? (level === 1 ? 20 : level === 2 ? 16 : level === 3 ? 14 : 12) : 11;
        if (minimumFontSize > 0) for (const run of block.runs ?? []) {
            signal.throwIfAborted();
            if (++cooperativeWork % 64 === 0) yield;
            const size = run.style.fontSize ?? defaultFontSize;
            if (size > 0 && size < minimumFontSize) run.style = { ...run.style, fontSize: minimumFontSize };
        }
        if (block.kind === "heading") {
            const fontSize = textSize(block.textStyle?.fontSize ?? defaultFontSize);
            const lineHeight = Math.max(fontSize * 1.35, ...((block.runs ?? []).map(run => run.control?.height ?? 0)));
            const lines = yield* layoutTextLines(block.runs ?? [], contentWidth, font ?? "Helvetica-Bold", fontSize, signal);
            ensureHeight(lines.length * lineHeight + 10);
            if (block.text) {
                memoryBudget?.reserve(256);
                currentHeadings.push({ title: block.text, level });
            }
            cursorY -= 4;
            for (const line of lines) {
                if (++cooperativeWork % 64 === 0) yield;
                const drawY = cursorY - fontSize;
                let x = contentLeft;
                for (const run of line.runs) {
                    if (run.control) {
                        placeControl(run.control, x, cursorY);
                        x += run.width;
                        continue;
                    }
                    const drawX = x;
                    placeRun(run, x, drawY, fontSize);
                    memoryBudget?.reserve(256);
                    currentActions.push(function* (page, _doc, grayscale) {
                        yield* drawText(page, signal, run.text, {
                            x: drawX, y: drawY, size: fontSize, font: font ?? "Helvetica-Bold",
                            color: block.textStyle?.color ? rgbColor(block.textStyle.color.r, block.textStyle.color.g, block.textStyle.color.b, grayscale) : rgbColor(0.1, 0.12, 0.18, grayscale),
                        });
                    });
                    x += run.width;
                }
                cursorY -= lineHeight;
            }
            cursorY -= 6;
            continue;
        }
        if (block.kind === "paragraph") {
            const lines = yield* layoutTextLines(block.runs ?? [], contentWidth, font ?? "Helvetica", textSize(11), signal);
            for (const line of lines) {
                signal.throwIfAborted();
                if (++cooperativeWork % 64 === 0) yield;
                const lineHeight = Math.max(line.size * 15 / 11, line.height);
                if (cursorY - lineHeight < bottomY) {
                    if (boxes.some(entry => entry.css.position !== "static" || entry.css.height !== undefined)) {
                        throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", "CSS positioned or fixed-height boxes must fit on one page");
                    }
                    if (lineHeight > topY - bottomY) {
                        throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", "Paragraph lines must fit on one page");
                    }
                    // Empty hard-break lines consume space even before any drawing actions.
                    flushPage();
                }
                placeAnchors();
                const drawY = cursorY - line.size;
                let x = contentLeft;
                for (const run of line.runs) {
                    signal.throwIfAborted();
                    if (++cooperativeWork % 64 === 0) yield;
                    if (run.control) {
                        placeControl(run.control, x, cursorY);
                        x += run.width;
                        continue;
                    }
                    const drawX = x;
                    const size = run.style.fontSize ?? textSize(11);
                    const color = run.style.color ?? (run.href ? { r: 0.05, g: 0.28, b: 0.72 } : { r: 0.12, g: 0.12, b: 0.12 });
                    placeRun(run, x, drawY, size);
                    if (size > 0) memoryBudget?.reserve(256);
                    if (size > 0) currentActions.push(function* (page, _doc, grayscale) {
                        yield* drawText(page, signal, run.text, {
                            x: drawX, y: drawY, size, font: font ?? "Helvetica",
                            color: rgbColor(color.r, color.g, color.b, grayscale),
                        });
                    });
                    x += run.width;
                }
                cursorY -= lineHeight;
            }
            cursorY -= 6;
            continue;
        }
        if (block.kind === "code") {
            const fontSize = textSize(block.textStyle?.fontSize ?? 9.5);
            const face = font ?? createStandardFontHandle("Courier");
            const tabWidth = 8 * face.widthOfTextAtSize(" ", fontSize);
            const lineHeight = fontSize * 13 / 9.5;
            const rawLines = (block.text ?? "").split("\n");
            // A terminal newline ends the last line without creating another one.
            // Parse5 already consumes the single opening newline of a pre element.
            if (rawLines.at(-1) === "") rawLines.pop();
            const totalHeight = rawLines.length * lineHeight + 12;
            ensureHeight(totalHeight);
            const boxTop = cursorY;
            const boxHeight = totalHeight - 4;
            memoryBudget?.reserve(256);
            currentActions.push((page, _doc, grayscale) => {
                page.drawRect({
                    x: contentLeft,
                    y: boxTop - boxHeight,
                    width: contentWidth,
                    height: boxHeight,
                    fill: rgbColor(0.95, 0.96, 0.97, grayscale),
                    stroke: rgbColor(0.82, 0.84, 0.87, grayscale),
                    strokeWidth: 0.5,
                });
            });
            cursorY -= 6;
            for (const rawLine of rawLines) {
                if (++cooperativeWork % 64 === 0)
                    yield;
                const drawY = cursorY - fontSize;
                const x = contentLeft + 6;
                memoryBudget?.reserve(256);
                currentActions.push(function* (page, _doc, grayscale) {
                    let advance = 0;
                    for (const match of rawLine.matchAll(/\t|[^\t]+/g)) {
                        signal.throwIfAborted();
                        yield;
                        const text = match[0];
                        if (text === "\t") {
                            // Tab stops start at this line's origin, using the selected font's space.
                            // Tolerate roundoff at an exact stop; zero-sized text has no advance.
                            if (tabWidth > 0) advance = (Math.floor(advance / tabWidth + 1e-10) + 1) * tabWidth;
                            continue;
                        }
                        yield* drawText(page, signal, text, {
                            x: x + advance,
                            y: drawY,
                            size: fontSize,
                            font: face,
                            color: block.textStyle?.color ? rgbColor(block.textStyle.color.r, block.textStyle.color.g, block.textStyle.color.b, grayscale) : rgbColor(0.15, 0.15, 0.2, grayscale),
                        });
                        if (match.index + text.length === rawLine.length) break;
                        for (let offset = 0; offset < text.length; offset += 1024) {
                            signal.throwIfAborted();
                            yield;
                            advance += face.widthOfTextAtSize(text.slice(offset, offset + 1024), fontSize);
                        }
                    }
                });
                cursorY -= lineHeight;
            }
            cursorY -= 8;
            continue;
        }
        if (block.kind === "list") {
            const fontSize = textSize(block.textStyle?.fontSize ?? 11);
            const lineHeight = fontSize * 15 / 11;
            const items = block.items ?? [];
            for (let idx = 0; idx < items.length; idx++) {
                if (++cooperativeWork % 64 === 0)
                    yield;
                const prefix = block.continuation ? "" : block.ordered ? `${idx + (block.start ?? 1)}. ` : "• ";
                const indent = (block.depth ?? 0) * 18;
                const lines = (yield* layoutTextLines([{ text: prefix + items[idx]!, style: { fontSize } }], contentWidth - 22 - indent, font ?? "Helvetica", fontSize, signal)).map(line => line.runs.map(run => run.text).join(""));
                ensureHeight(lines.length * lineHeight + 2);
                for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
                    if (++cooperativeWork % 64 === 0)
                        yield;
                    const drawY = cursorY - fontSize;
                    const x = contentLeft + indent + (lineIdx === 0 ? 10 : 22);
                    const lineText = lines[lineIdx]!;
                    memoryBudget?.reserve(256);
                    currentActions.push(function* (page, _doc, grayscale) {
                        yield* drawText(page, signal, lineText, {
                            x,
                            y: drawY,
                            size: fontSize,
                            font: font ?? "Helvetica",
                            color: block.textStyle?.color ? rgbColor(block.textStyle.color.r, block.textStyle.color.g, block.textStyle.color.b, grayscale) : rgbColor(0.12, 0.12, 0.12, grayscale),
                        });
                    });
                    cursorY -= lineHeight;
                }
            }
            cursorY -= 4;
            continue;
        }
        if (block.kind === "blockquote") {
            const fontSize = textSize(block.textStyle?.fontSize ?? 10.5);
            const lineHeight = fontSize * 14.5 / 10.5;
            const lines = (yield* layoutTextLines([{ text: block.text ?? "", style: { fontSize } }], contentWidth - 18, font ?? "Helvetica-Oblique", fontSize, signal)).map(line => line.runs.map(run => run.text).join(""));
            const totalH = lines.length * lineHeight + 6;
            ensureHeight(totalH);
            const barTop = cursorY - 2;
            const barBottom = cursorY - totalH + 4;
            memoryBudget?.reserve(256);
            currentActions.push((page, _doc, grayscale) => {
                page.drawLine({
                    x1: contentLeft + 4,
                    y1: barTop,
                    x2: contentLeft + 4,
                    y2: barBottom,
                    stroke: rgbColor(0.45, 0.5, 0.6, grayscale),
                    strokeWidth: 2.2,
                });
            });
            for (const line of lines) {
                if (++cooperativeWork % 64 === 0)
                    yield;
                const drawY = cursorY - fontSize;
                const x = contentLeft + 14;
                memoryBudget?.reserve(256);
                currentActions.push(function* (page, _doc, grayscale) {
                    yield* drawText(page, signal, line, {
                        x,
                        y: drawY,
                        size: fontSize,
                        font: font ?? "Helvetica-Oblique",
                        color: block.textStyle?.color ? rgbColor(block.textStyle.color.r, block.textStyle.color.g, block.textStyle.color.b, grayscale) : rgbColor(0.25, 0.27, 0.32, grayscale),
                    });
                });
                cursorY -= lineHeight;
            }
            cursorY -= 6;
            continue;
        }
        if (block.kind === "svg") {
            const w = block.displayWidth ?? 200;
            const h = block.displayHeight ?? 100;
            ensureHeight(h + 8);
            if (w === 0 || h === 0) {
                cursorY -= h + 8;
                continue;
            }
            const topBoxY = cursorY;
            const prims = block.svgPrimitives ?? [];
            memoryBudget?.reserve(256);
            currentActions.push(function* (page, _doc, grayscale) {
                const start = page.getContentAst().length;
                for (const p of prims) {
                    if (p.kind === "rect") {
                        const left = Math.max(0, p.x);
                        const top = Math.max(0, p.y);
                        const right = Math.min(w, p.x + (p.w ?? 40));
                        const bottom = Math.min(h, p.y + (p.h ?? 20));
                        if (right <= left || bottom <= top) continue;
                        page.drawRect({
                            x: contentLeft + left,
                            y: topBoxY - bottom,
                            width: right - left,
                            height: bottom - top,
                            fill: rgbColor(0, 0, 0, grayscale),
                        });
                    }
                    else if (p.kind === "text" && p.text) {
                        yield* drawText(page, signal, p.text, {
                            x: contentLeft + p.x,
                            y: topBoxY - p.y,
                            size: block.textStyle?.fontSize ?? 10,
                            font: font ?? "Helvetica",
                            color: block.textStyle?.color ? rgbColor(block.textStyle.color.r, block.textStyle.color.g, block.textStyle.color.b, grayscale) : rgbColor(0.1, 0.12, 0.18, grayscale),
                        });
                    }
                }
                const content = page.getContentAst();
                const drawing = content.splice(start);
                if (drawing.length > 0) {
                    content.push({
                        kind: "graphics-group",
                        ops: [
                            {
                                kind: "path-op",
                                segments: [{ kind: "rect", x: contentLeft, y: topBoxY - h, width: w, height: h }],
                                clip: "W",
                                paint: "n",
                            },
                            ...drawing,
                        ],
                    });
                    page.setContentAst(content);
                }
            });
            cursorY -= h + 8;
            continue;
        }
        if (block.kind === "table") {
            const rows = block.rows ?? [];
            const colCount = Math.max(1, ...rows.map((r) => r.cells.reduce((sum, c) => sum + c.colspan, 0)));
            const colWidth = contentWidth / colCount;

            for (const row of rows) {
                if (++cooperativeWork % 64 === 0)
                    yield;
                const rowHeight = Math.max(20, ...row.cells.map(cell => {
                    const lineHeight = textSize(cell.textStyle.fontSize ?? 9.5) * 13 / 9.5;
                    return cell.content.reduce((height, part) =>
                        height + (typeof part === "string" ? part.split("\n").length * lineHeight : part.displayHeight + 4), 7);
                }));
                if (rowHeight > topY - bottomY && row.cells.some(cell => cell.content.some(part => typeof part !== "string"))) {
                    throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", "Table rows containing images must fit on one page");
                }
                ensureHeight(rowHeight);
                const rowBottom = cursorY - rowHeight;
                let colCursor = 0;
                for (const cell of row.cells) {
                    if (++cooperativeWork % 64 === 0)
                        yield;
                    if (colCursor >= colCount)
                        break;
                    const span = Math.min(cell.colspan, colCount - colCursor);
                    const cellX = contentLeft + colCursor * colWidth;
                    const cellW = span * colWidth;
                    for (const part of cell.content) {
                        if (typeof part !== "string" && part.displayWidth > cellW - 10) {
                            throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", "Table cell images must fit within their column width");
                        }
                    }
                    const isHeader = row.header;
                    const fontSize = textSize(cell.textStyle.fontSize ?? 9.5);
                    const lineHeight = fontSize * 13 / 9.5;
                    memoryBudget?.reserve(256);
                    currentActions.push(function* (page, _doc, grayscale, embedImage) {
                        page.drawRect({
                            x: cellX,
                            y: rowBottom,
                            width: cellW,
                            height: rowHeight,
                            ...(isHeader ? { fill: rgbColor(0.91, 0.93, 0.96, grayscale) } : {}),
                            stroke: rgbColor(0.7, 0.73, 0.78, grayscale),
                            strokeWidth: 0.6,
                        });
                        let contentY = rowBottom + rowHeight - 4.5;
                        for (const part of cell.content) {
                          signal.throwIfAborted();
                          yield;
                          if (typeof part === "string") {
                            for (const line of part.split("\n")) {
                              yield* drawText(page, signal, line.replaceAll("\t", "   "), {
                                x: cellX + 5,
                                y: contentY - fontSize,
                                size: fontSize,
                                font: font ?? (isHeader ? "Helvetica-Bold" : "Helvetica"),
                                color: cell.textStyle.color ? rgbColor(cell.textStyle.color.r, cell.textStyle.color.g, cell.textStyle.color.b, grayscale) : rgbColor(0.1, 0.1, 0.12, grayscale),
                              });
                              contentY -= lineHeight;
                            }
                          } else {
                            page.drawImage(yield* embedImage(part.pngBytes), {
                              x: cellX + 5, y: contentY - part.displayHeight,
                              width: part.displayWidth, height: part.displayHeight,
                            });
                            contentY -= part.displayHeight + 4;
                          }
                        }
                    });
                    colCursor += span;
                }
                cursorY -= rowHeight;
            }
            cursorY -= 8;
            continue;
        }
        if (block.kind === "hr") {
            ensureHeight(12);
            const lineY = cursorY - 6;
            memoryBudget?.reserve(256);
            currentActions.push((page, _doc, grayscale) => {
                page.drawLine({
                    x1: contentLeft,
                    y1: lineY,
                    x2: contentLeft + contentWidth,
                    y2: lineY,
                    stroke: rgbColor(0.75, 0.75, 0.78, grayscale),
                    strokeWidth: 0.75,
                });
            });
            cursorY -= 12;
            continue;
        }
        if (block.kind === "image" && block.pngBytes) {
            const w = block.displayWidth ?? 120;
            const h = block.displayHeight ?? 90;
            ensureHeight(h + 8);
            const drawY = cursorY - h;
            const pngBytes = block.pngBytes;
            memoryBudget?.reserve(256);
            currentActions.push(function* (page, _doc, _grayscale, embedImage) {
                const imgRef = yield* embedImage(pngBytes);
                page.drawImage(imgRef, {
                    x: contentLeft,
                    y: drawY,
                    width: w,
                    height: h,
                });
            });
            cursorY -= h + 8;
        }
    }
    placeAnchors();
    if (currentActions.length > 0 || currentForms.length > 0 || currentAnchors.length > 0 || pages.length === 0) {
        flushPage();
    }
    return pages;
}

function substituteFurnitureTokens(
  template: string,
  tokens: Readonly<Record<string, string | number>>,
  replacements: readonly [string, string][] = [],
  memoryBudget?: PdfMemoryBudget,
): string {
  const values = new Map(replacements.map(([key, value]) => [key.toLowerCase(), value]));
  for (const [key, value] of Object.entries(tokens)) values.set(key, String(value));
  memoryBudget?.reserve(template.length * 2);
  return template.replace(/\[([^\]]+)\]/g, (match: string, key: string) => {
    const value = values.get(key.toLowerCase()) ?? match;
    memoryBudget?.reserve(value.length * 2);
    return value;
  });
}

function* renderPdfAstSteps(request: Parameters<StaticRenderer["open"]>[0], memoryBudget?: PdfMemoryBudget): Generator<void, Uint8Array, void> {
    let cooperativeWork = 0;
    request.signal.throwIfAborted();
    const { job, inputs, signal, limits } = request;
    const imageDpiBudget = { work: limits.resources.maxWork, bytes: limits.resources.maxRetainedBytes };
    let viewport: readonly [number, number] | undefined;
    if (job.global.viewportSize || job.requestedOptions.includes("--viewport-size")) {
      const dimensions = job.global.viewportSize.split("x");
      if (dimensions.length !== 2 || dimensions.some(value => !value.length
        || [...value].some(character => character < "0" || character > "9")
        || Number(value) <= 0 || Number(value) > 2147483647)) {
        throw new WkhtmltopdfError("INVALID_VALUE", "Expected positive integer viewport dimensions WIDTHxHEIGHT in CSS pixels", "--viewport-size");
      }
      // CSS pixels are 1/96 inch, independent of printer DPI and paper dimensions.
      viewport = [Number(dimensions[0]) * 0.75, Number(dimensions[1]) * 0.75];
    }
    for (const option of job.requestedOptions) {
      if (unsupportedRendererOptions.has(option)) {
        throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", "The static renderer does not support this option", option);
      }
    }
    let font: PdfFontHandle | undefined;
    if (job.global.fontFile && !request.font) {
      throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", "The requested font resource was not supplied");
    }
    if (request.font) {
      yield;
      signal.throwIfAborted();
      let retained = request.font.byteLength;
      font = createTrueTypeFontHandle(parseTrueTypeFont(request.font, {
        onAllocation(bytes) {
          signal.throwIfAborted();
          retained += bytes;
          if (retained > limits.resources.maxRetainedBytes) {
            throw new WkhtmltopdfError("LIMIT_EXCEEDED", "Font working memory limit exceeded");
          }
          memoryBudget?.reserve(bytes);
        },
      }));
      yield;
      signal.throwIfAborted();
    }
    const grayscale = job.global.colorMode === "grayscale";
    const laidOutPerObject: LaidOutPageSpec[][] = [];
    const objectMeta: {
        title: string;
        webpage: string;
        settings: PageSettings;
        url: URL;
        base: URL;
        box: ReturnType<typeof resolvePageBox>;
    }[] = [];
    let inferredDocumentTitle = job.global.documentTitle;
    const sections = ["", "", ""];
    for (let i = 0; i < job.objects.length; i++) {
        if (++cooperativeWork % 64 === 0)
            yield;
        signal.throwIfAborted();
        const obj = job.objects[i]!;
        let decoder: TextDecoder;
        try {
          decoder = new TextDecoder(obj.settings.web.defaultEncoding || "utf-8", { fatal: false, ignoreBOM: true });
        } catch {
          throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", "The static renderer does not support this encoding", "--encoding");
        }
        const htmlBytes = inputs[i] ?? new Uint8Array(0);
        memoryBudget?.reserve(htmlBytes.byteLength * 2);
        const htmlText = decoder.decode(htmlBytes);
        const parsed = (yield* parseHtmlDocumentSteps(htmlText, obj.settings, signal, memoryBudget, viewport));
        const imageDPI = job.global.imageDPI * obj.settings.load.zoomFactor;
        for (const block of parsed.blocks) {
            signal.throwIfAborted();
            yield;
            if (block.bitmap) {
                block.pngBytes = (yield* limitImageDpiSteps(block.bitmap, block.displayWidth!, block.displayHeight!, imageDPI, signal, imageDpiBudget, memoryBudget)) ?? block.pngBytes!;
            }
            for (const row of block.rows ?? []) {
                for (const cell of row.cells) {
                    for (const part of cell.content) {
                        if (typeof part === "string") continue;
                        part.pngBytes = (yield* limitImageDpiSteps(part.bitmap, part.displayWidth, part.displayHeight, imageDPI, signal, imageDpiBudget, memoryBudget)) ?? part.pngBytes;
                    }
                }
            }
        }
        const box = resolvePageBox(job.global, parsed.page);
        if (!inferredDocumentTitle && parsed.title) {
            inferredDocumentTitle = parsed.title;
        }
        const zoom = obj.settings.load.zoomFactor;
        // Layout in unscaled content coordinates; paper and margins stay physical.
        const layoutBox = {
            width: box.width / zoom, height: box.height / zoom,
            marginTop: box.marginTop / zoom, marginBottom: box.marginBottom / zoom,
            marginLeft: box.marginLeft / zoom, marginRight: box.marginRight / zoom,
        };
        const pages = (yield* layoutObjectPagesSteps(parsed.blocks, layoutBox, obj.settings, signal, memoryBudget, font, viewport));
        for (const page of pages) {
            for (const anchor of page.anchors) {
                signal.throwIfAborted();
                if (++cooperativeWork % 64 === 0) yield;
                anchor.x *= zoom;
                anchor.y *= zoom;
            }
            for (const link of page.links) {
                signal.throwIfAborted();
                if (++cooperativeWork % 64 === 0) yield;
                for (let axis = 0; axis < 4; axis++) link.rect[axis]! *= zoom;
            }
            for (let level = 1; level <= 3; level++) {
                const heading = page.headings?.find(heading => heading.level === level);
                if (heading) sections[level - 1] = heading.title;
            }
            memoryBudget?.reserve(64);
            page.sections = [...sections];
        }
        laidOutPerObject.push(pages);
        const url = new URL("file:///");
        url.pathname = resolvePath(request.cwd ?? "/", obj.input === "-" ? "." : obj.input ?? ".").split("/").map(encodeURIComponent).join("/");
        const base = URL.canParse(parsed.base, url) ? new URL(parsed.base, url) : url;
        objectMeta.push({
            url, base, box,
            title: parsed.title,
            webpage: obj.input ?? "-",
            settings: obj.settings,
        });
    }
    const sequence = planPageSequence(laidOutPerObject.map((pages, idx) => ({
        physicalPages: pages.length,
        pagesCount: job.objects[idx]!.settings.pagesCount,
    })), {
        copies: job.global.copies,
        collate: job.global.collate,
        pageOffset: job.global.pageOffset,
        limits: {
            maxObjects: limits.parse.maxObjects,
            maxPhysicalPages: limits.maxPages ?? Infinity,
            maxWork: limits.resources.maxWork,
        },
        signal,
        memoryBudget,
    });
    const doc = PdfDocument.create({ memoryBudget });
    doc.setMetadata({
        title: inferredDocumentTitle || "Document",
        creator: "wkhtmltopdf (pdf-ast-static)",
        producer: "@poe-code/pdf-ast",
    });
    let imageWork = 0;
    function* embedImage(pngBytes: Uint8Array): Generator<void, PdfImageHandle> {
        if (!job.requestedOptions.includes("--image-quality")) return doc.embedPng(pngBytes);
        signal.throwIfAborted();
        // PNG decoding/scratch was admitted while parsing the image. JPEG's
        // fixed tables and buffered entropy need an additional arena: allow
        // 4 KiB per RGB 8x8 block for worst-case stuffed entropy, twice for
        // chunk assembly, plus encoder scratch. Reserve before encoding.
        const bitmap = decodePng(pngBytes);
        const { width, height, data } = bitmap;
        imageWork += width * height;
        const encodingBytes = 131072 + Math.ceil(width / 8) * Math.ceil(height / 8) * 8192;
        if (width > 65535 || height > 65535 || imageWork > limits.resources.maxWork
            || encodingBytes > limits.resources.maxRetainedBytes) {
            throw new WkhtmltopdfError("LIMIT_EXCEEDED", "Image encoding limit exceeded");
        }
        memoryBudget?.reserve(encodingBytes);
        signal.throwIfAborted();
        const steps = encodeJpegSteps(bitmap, job.global.imageQuality);
        let next = steps.next();
        while (!next.done) {
            yield;
            signal.throwIfAborted();
            next = steps.next();
        }
        const handle = doc.embedJpeg(next.value);
        let transparent = false;
        for (let i = 3; i < data.length; i += 4) {
            if (i % 16384 === 3) { yield; signal.throwIfAborted(); }
            if (data[i] !== 255) transparent = true;
        }
        if (transparent) {
            const alpha = new Uint8Array(width * height);
            for (let i = 0; i < alpha.length; i++) {
                if (i % 4096 === 0) { yield; signal.throwIfAborted(); }
                alpha[i] = data[i * 4 + 3]!;
            }
            const mask = doc.cos.allocateObject(cosStream(alpha, {
                memory: doc.cos.memory,
                dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Image"),
                    Width: cosNumber(width), Height: cosNumber(height),
                    ColorSpace: cosName("DeviceGray"), BitsPerComponent: cosNumber(8) }),
                compress: true,
            }));
            const stream = doc.cos.resolve(handle.xobjectRef);
            if (stream?.kind === "stream") dictSet(stream.dict, "SMask", mask);
        }
        return handle;
    }
    const outputPages: ReturnType<PdfDocument["addPage"]>[] = [];
    const destinations = new Map<string, { ref: ReturnType<PdfDocument["addPage"]>["ref"]; x: number; y: number }>();
    // One local instant for the entire document, including repeated copies.
    const now = new Date();
    const dateTokens = {
        isodate: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`,
        date: now.toLocaleDateString(),
        time: now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }),
    };
    const outlineEntries: { title: string; level: number; pageRef: ReturnType<PdfDocument["addPage"]>["ref"] }[] = [];
    for (const outPage of sequence.pages) {
        yield;
        signal.throwIfAborted();
        const spec = laidOutPerObject[outPage.objectIndex]![outPage.pageIndex]!;
        const meta = objectMeta[outPage.objectIndex]!;
        const box = meta.box;
        const page = doc.addPage({ width: box.width, height: box.height });
        outputPages.push(page);
        for (const anchor of [{ name: "", x: box.marginLeft, y: box.height - box.marginTop }, ...spec.anchors]) {
            signal.throwIfAborted();
            if (++cooperativeWork % 64 === 0) yield;
            memoryBudget?.reserve(256 + meta.url.href.length * 2 + anchor.name.length * 2);
            const key = `${outPage.copyIndex}:${meta.url.href}#${anchor.name}`;
            if (!destinations.has(key)) destinations.set(key, { ref: page.ref, x: anchor.x, y: anchor.y });
        }
        if (job.global.outline && job.global.outlineDepth > 0 && outPage.copyIndex === 0 && meta.settings.includeInOutline) {
            for (const h of spec.headings ?? []) {
                if (h.level <= job.global.outlineDepth) {
                    outlineEntries.push({ title: h.title, level: h.level, pageRef: page.ref });
                }
            }
        }
        const tokens = {
            ...dateTokens,
            page: outPage.logicalPage,
            frompage: 1 + job.global.pageOffset,
            sitepage: outPage.pageIndex + 1,
            sitepages: laidOutPerObject[outPage.objectIndex]!.length,
            doctitle: inferredDocumentTitle,
            section: spec.sections![0]!,
            subsection: spec.sections![1]!,
            subsubsection: spec.sections![2]!,
            topage: sequence.logicalTotal + job.global.pageOffset,
            webpage: meta.webpage,
            title: meta.title,
        };
        for (const action of spec.actions) {
            if (++cooperativeWork % 64 === 0)
                yield;
            const steps = action(page, doc, grayscale, embedImage);
            if (steps) yield* steps;
        }
        const zoom = meta.settings.load.zoomFactor;
        if (zoom !== 1) page.scaleContent(zoom, zoom);
        for (const field of spec.forms) {
            signal.throwIfAborted();
            yield;
            addFormControl(doc, page, field.control, field.rect.map(n => n * zoom), zoom);
        }
        for (const edge of ["header", "footer"] as const) {
            const furniture = meta.settings[edge];
            if (!furniture.left && !furniture.center && !furniture.right && !furniture.line) continue;
            let face = font;
            if (!face) {
                const name = furniture.fontName.trim().toLowerCase();
                const aliases: Record<string, Standard14FontName> = {
                    arial: "Helvetica", "times new roman": "Times-Roman", "courier new": "Courier",
                };
                const standardName = (Object.hasOwn(aliases, name) ? aliases[name] : undefined) ?? (Object.keys(STANDARD_14_FONTS) as Standard14FontName[])
                    .find(candidate => candidate.toLowerCase() === name && candidate !== "Symbol" && candidate !== "ZapfDingbats");
                if (!standardName) throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY",
                    "Furniture requires a supported PDF font name or --font-file", `--${edge}-font-name`);
                face = createStandardFontHandle(standardName);
            }
            const metrics = face.truetype ?? STANDARD_14_FONTS[face.standardName!];
            const units = face.truetype?.unitsPerEm ?? 1000;
            const size = furniture.fontSize;
            const spacing = furniture.spacing * 72 / 25.4;
            const lineY = edge === "header" ? box.height - box.marginTop + spacing : box.marginBottom - spacing;
            const y = lineY - (edge === "header" ? metrics.descender : metrics.ascender) * size / units;
            for (const alignment of ["left", "center", "right"] as const) {
                if (!furniture[alignment]) continue;
                const text = substituteFurnitureTokens(furniture[alignment], tokens, meta.settings.replacements, memoryBudget);
                let width = 0;
                for (let offset = 0; offset < text.length; offset += 1024) {
                    yield;
                    signal.throwIfAborted();
                    width += face.widthOfTextAtSize(text.slice(offset, offset + 1024), size);
                }
                const remaining = box.width - box.marginLeft - box.marginRight - width;
                const x = box.marginLeft + (alignment === "left" ? 0 : alignment === "center" ? remaining / 2 : remaining);
                yield* drawText(page, signal, text, { x, y, size, font: face, color: rgbColor(0, 0, 0, grayscale) });
            }
            if (furniture.line) page.drawLine({
                x1: box.marginLeft, y1: lineY, x2: box.width - box.marginRight, y2: lineY,
                stroke: rgbColor(0, 0, 0, grayscale), strokeWidth: 0.5,
            });
        }
    }
    const inputUrls = new Set(objectMeta.map(meta => meta.url.href));
    for (const [index, outPage] of sequence.pages.entries()) {
        const page = outputPages[index]!;
        const meta = objectMeta[outPage.objectIndex]!;
        for (const link of laidOutPerObject[outPage.objectIndex]![outPage.pageIndex]!.links) {
            signal.throwIfAborted();
            yield;
            const resolved = URL.canParse(link.href, meta.base) ? new URL(link.href, meta.base) : undefined;
            const uri = job.global.resolveRelativeLinks && resolved && !URL.canParse(link.href) ? resolved.href : link.href;
            let fragment = resolved?.hash.slice(1) ?? "";
            try { fragment = decodeURIComponent(fragment); } catch { /* Keep malformed escapes literal. */ }
            if (resolved) resolved.hash = "";
            if (resolved && inputUrls.has(resolved.href)) {
                if (!meta.settings.useLocalLinks) continue;
                const target = destinations.get(`${outPage.copyIndex}:${resolved.href}#${fragment}`);
                if (!target) continue;
                const pageDict = doc.cos.resolveDict(page.ref)!;
                let annots = doc.cos.resolveArray(dictGet(pageDict, "Annots"));
                if (!annots) { annots = cosArray([]); dictSet(pageDict, "Annots", annots); }
                annots.items.push(doc.cos.allocateObject(cosDict({
                    Type: cosName("Annot"), Subtype: cosName("Link"),
                    Rect: cosArray(link.rect.map(value => cosNumber(value))), Border: cosArray([cosNumber(0), cosNumber(0), cosNumber(0)]),
                    Dest: cosArray([target.ref, cosName("XYZ"), cosNumber(target.x), cosNumber(target.y), { kind: "null" }]),
                })));
            } else if (meta.settings.useExternalLinks) {
                page.addLinkAnnotation({ rect: link.rect, uri });
            }
        }
    }
    if (outlineEntries.length > 0 && doc.cos.rootRef) {
        const catalog = doc.cos.resolveDict(doc.cos.rootRef);
        if (catalog) {
            const outlinesDict = cosDict({ Type: cosName("Outlines") });
            const outlinesRef = doc.cos.allocateObject(outlinesDict);
            dictSet(catalog, "Outlines", outlinesRef);
            interface OutlineParentState {
                ref: ReturnType<typeof doc.cos.allocateObject>;
                dict: PdfCosDict;
                children: Array<{ ref: ReturnType<typeof doc.cos.allocateObject>; dict: PdfCosDict }>;
            }
            const stack: OutlineParentState[] = [{ ref: outlinesRef, dict: outlinesDict, children: [] }];
            for (const bm of outlineEntries) {
                const targetLevel = Math.max(1, bm.level);
                while (stack.length > targetLevel) {
                    stack.pop();
                }
                while (stack.length < targetLevel) {
                    const top = stack[stack.length - 1]!;
                    const lastChild = top.children[top.children.length - 1];
                    if (lastChild) {
                        stack.push({ ref: lastChild.ref, dict: lastChild.dict, children: [] });
                    } else {
                        break;
                    }
                }
                const parentState = stack[stack.length - 1]!;
                const itemDict = cosDict({
                    Title: cosString(bm.title),
                    Parent: parentState.ref,
                    Dest: cosArray([bm.pageRef, cosName("XYZ"), { kind: "null" }, { kind: "null" }, { kind: "null" }]),
                });
                const itemRef = doc.cos.allocateObject(itemDict);
                const prevSibling = parentState.children[parentState.children.length - 1];
                if (prevSibling) {
                    dictSet(prevSibling.dict, "Next", itemRef);
                    dictSet(itemDict, "Prev", prevSibling.ref);
                } else {
                    dictSet(parentState.dict, "First", itemRef);
                }
                dictSet(parentState.dict, "Last", itemRef);
                parentState.children.push({ ref: itemRef, dict: itemDict });
                dictSet(parentState.dict, "Count", cosNumber(parentState.children.length));
            }
        }
    }
    if (!job.global.useCompression) {
        for (const { objectNumber, generationNumber, value } of doc.cos.objects.values()) {
            yield;
            signal.throwIfAborted();
            if (value.kind !== "stream") continue;
            const filter = dictGet(value.dict, "Filter");
            if (filter?.kind !== "name" || filter.decoded !== "FlateDecode") continue;
            // Generated streams retain their decoded bytes in the same memory arena.
            const bytes = doc.cos.decodeStream(value);
            dictDelete(value.dict, "Filter");
            dictDelete(value.dict, "DecodeParms");
            doc.cos.setObject(objectNumber, cosStream(bytes, { dict: value.dict, memory: doc.cos.memory }), generationNumber);
        }
    }
    return yield* doc.saveSteps();
}

export function createPdfAstRenderer(): StaticRenderer {
  return Object.freeze({
    profile: pdfAstRendererProfile,
    async open(request: Parameters<StaticRenderer["open"]>[0]): Promise<RenderedDocument> {
      const memoryBudget = request.memoryBudget ? new PdfMemoryBudget(Infinity, request.memoryBudget) : undefined;
      try {
        const pdfBytes = await drainCooperativeSteps(renderPdfAstSteps(request, memoryBudget), request.signal);
        return {
          success: true,
          errorCode: 0,
          chunks: [pdfBytes],
          async close() { memoryBudget?.close(); },
        };
      } catch (error) { memoryBudget?.close(); throw error; }
    },
  });
}

export const pdfAstRenderer: StaticRenderer = createPdfAstRenderer();

export function createPdfAstWkhtmltopdfCommand(
  options: Partial<WkhtmltopdfCommandOptions> = {}
): CommandDefinition {
  return createWkhtmltopdfCommand({
    limits: options.limits ?? wkhtmltopdfLimits,
    renderer: options.renderer ?? pdfAstRenderer,
    ...(options.replace === undefined ? {} : { replace: options.replace }),
  });
}

export const pdfAstWkhtmltopdfCommand: CommandDefinition = createPdfAstWkhtmltopdfCommand();

export function pdfAstWkhtmltopdfCommands(
  options: Partial<WkhtmltopdfCommandOptions> = {}
): VirtualShellPlugin {
  return wkhtmltopdfCommands({
    limits: options.limits ?? wkhtmltopdfLimits,
    renderer: options.renderer ?? pdfAstRenderer,
    ...(options.replace === undefined ? {} : { replace: options.replace }),
  });
}

export function renderPdfAstSync(request: Parameters<StaticRenderer["open"]>[0]): Uint8Array {
  const memoryBudget = request.memoryBudget ? new PdfMemoryBudget(Infinity, request.memoryBudget) : undefined;
  try {
    const steps = renderPdfAstSteps(request, memoryBudget);
    let next = steps.next();
    while (!next.done) next = steps.next();
    return next.value;
  } finally { memoryBudget?.close(); }
}
