import { formatPdfNumber } from "../ast.js";
import { STANDARD_14_FONTS } from "../fonts/standard14.js";
import { formTextLines } from "./form-text-lines.js";
import { encodeFormWinAnsi } from "./form-appearance-font.js";

export interface FormAppearanceOptions {
  readonly encodeCharacter?: (character: string) => number | Uint8Array;
  readonly characterWidth?: (character: string) => number;
  readonly ascent?: number;
  readonly descent?: number;
  readonly bboxTop?: number;
  readonly bboxBottom?: number;
  readonly borderInset?: number;
  readonly width: number;
  readonly height: number;
  readonly fontSize?: number;
  readonly colorOp?: string;
  readonly frame?: string;
  readonly combBorder?: { readonly width: number; readonly stroke: string };
  readonly alignment?: number;
  readonly maxLength?: number;
  readonly comb?: boolean;
  readonly password?: boolean;
  readonly multiline?: boolean;
  readonly signal?: AbortSignal;
}

/** Serialize form text operators in owned chunks of at most 16 KiB. The input
 * string is borrowed; no array of lines, code points, or complete output is built.
 * Consumers control backpressure by requesting the next chunk. */
export function* serializeFormAppearanceChunks(text: string, options: FormAppearanceOptions): Generator<Uint8Array, void, void> {
  options.signal?.throwIfAborted();
  const encoder = new TextEncoder(); let buffer = new Uint8Array(16384), used = 0;
  for (const part of operators(text, options)) {
    let offset = 0;
    while (offset < part.length) {
      options.signal?.throwIfAborted();
      // Bound temporary substrings too, including caller-supplied color operators.
      let end = Math.min(part.length, offset + 4096);
      if (end < part.length && part.charCodeAt(end - 1) >= 0xd800 && part.charCodeAt(end - 1) <= 0xdbff) end--;
      const result = encoder.encodeInto(part.slice(offset, end), buffer.subarray(used));
      used += result.written; offset += result.read;
      if (used === buffer.length || result.read === 0) {
        yield used === buffer.length ? buffer : buffer.slice(0, used);
        options.signal?.throwIfAborted(); buffer = new Uint8Array(16384); used = 0;
      }
    }
  }
  if (used) { yield buffer.slice(0, used); options.signal?.throwIfAborted(); }
}

function* literal(text: string, start: number, end: number, password: boolean, encodeCharacter: (character: string) => number | Uint8Array, signal?: AbortSignal): Generator<string> {
  let part = "";
  for (let i = start; i < end;) {
    signal?.throwIfAborted();
    const point = password ? 42 : text.codePointAt(i)!;
    i += point > 0xffff ? 2 : 1;
    // Tabs carry field data but have no glyph or advance in the appearance.
    if (point === 9) continue;
    const encoded = encodeCharacter(String.fromCodePoint(point));
    for (let byte = 0; byte < (typeof encoded === "number" ? 1 : encoded.length); byte++) {
      const code = typeof encoded === "number" ? encoded : encoded[byte]!;
      if (code < 32 || code >= 127) part += "\\" + code.toString(8).padStart(3, "0");
      else {
        const ch = String.fromCharCode(code);
        if (ch === "(" || ch === ")" || ch === "\\") part += "\\";
        part += ch;
      }
    }
    if (part.length >= 4096) { yield part; part = ""; }
  }
  if (part) yield part;
}

function* operators(text: string, options: FormAppearanceOptions): Generator<string> {
  const password = options.password ?? false;
  const comb = options.comb && !password && !options.multiline && Number.isSafeInteger(options.maxLength) && options.maxLength! > 0;
  const advance = (character: string) => character === "\t" ? 0 : options.characterWidth ? options.characterWidth(character)
    : (STANDARD_14_FONTS.Helvetica.widthsByCode[encodeFormWinAnsi(character)] ?? STANDARD_14_FONTS.Helvetica.defaultWidth) / 1000;
  function measure(start: number, end: number) {
    let width = 0;
    for (let at = start; at < end;) {
      options.signal?.throwIfAborted();
      const point = password ? 42 : text.codePointAt(at)!;
      width += advance(String.fromCodePoint(point));
      at += point > 0xffff ? 2 : 1;
    }
    return width;
  }
  function nextNewline(start: number) {
    if (password) return -1;
    for (let at = start; at < text.length; at++) {
      if ((at & 4095) === 0) options.signal?.throwIfAborted();
      if (text[at] === "\r" || text[at] === "\n") return at;
    }
    return -1;
  }
  const firstNewline = nextNewline(0);
  let fontSize = options.fontSize ?? 11;
  let automaticWidth = 0;
  const automatic = fontSize === 0 && !options.multiline && !comb && firstNewline < 0;
  if (fontSize === 0) fontSize = Math.max(0, Math.min(18, Math.floor(options.height * 0.65), options.height - 4));
  if (automatic) {
    automaticWidth = measure(0, text.length);
    if (automaticWidth > 0) fontSize = Math.min(fontSize, Math.max(0, options.width - 4) / automaticWidth);
  }
  const top = (options.bboxTop ?? STANDARD_14_FONTS.Helvetica.bbox[3] / 1000) * fontSize;
  const bottom = (options.bboxBottom ?? STANDARD_14_FONTS.Helvetica.bbox[1] / 1000) * fontSize;
  const lineHeight = options.multiline ? top - bottom : 13;
  const ascent = (options.ascent ?? STANDARD_14_FONTS.Helvetica.ascender / 1000) * fontSize;
  const descent = (options.descent ?? STANDARD_14_FONTS.Helvetica.descender / 1000) * fontSize;
  const inset = options.borderInset ?? 1;
  // PDFtk centers the ascent, then raises short fields enough to retain descenders
  // where the border and available headroom allow it. Keep fractional baselines.
  let startY = Math.max(inset, (options.height - ascent) / 2);
  if (startY - inset < -descent) startY = Math.min(inset - descent, Math.max(startY, options.height - inset - ascent));
  // PDFtk spaces multiline baselines by the font box and anchors its top to
  // the widget's usable height. Single-line/comb centering uses ascent instead.
  startY = options.multiline ? options.height - 2 * inset + Math.max(inset, 1) - top
    : firstNewline >= 0 ? Math.round(Math.max(4, options.height - lineHeight)) : startY;
  startY = Number(startY.toFixed(4));
  if (options.frame) yield options.frame;
  if (comb && options.combBorder && options.maxLength! > 1) {
    const { width: border, stroke } = options.combBorder;
    const bottom = formatPdfNumber(border / 2), top = formatPdfNumber(options.height - border / 2);
    yield `q ${stroke}`;
    // Stroke each divider separately so neither serialized chunks nor the
    // renderer's current path grow with an untrusted MaxLen.
    for (let index = 1; index < options.maxLength!; index++) {
      options.signal?.throwIfAborted();
      const x = formatPdfNumber(options.width / options.maxLength! * index);
      yield `${x} ${bottom} m ${x} ${top} l S `;
    }
    yield "Q\n";
  }
  yield "/Tx BMC q BT ";
  if (options.colorOp) { yield options.colorOp; yield " "; }
  yield `/F1 ${fontSize} Tf `;
  if (comb && options.maxLength && firstNewline < 0) {
    const cell = options.width / options.maxLength;
    for (let at = 0, index = 0; at < text.length && index < Math.floor(options.maxLength); index++) {
      const code = password ? 42 : text.codePointAt(at)!;
      const end = at + (code > 0xffff ? 2 : 1);
      if (index) yield " ";
      yield `1 0 0 1 ${Number((index * cell + Math.max(0, (cell - measure(at, end) * fontSize) / 2)).toFixed(2))} ${startY} Tm (`;
      yield* literal(text, at, end, password, options.encodeCharacter ?? encodeFormWinAnsi, options.signal); yield ") Tj"; at = end;
    }
  } else if (options.multiline) {
    let previousX = 0, first = true;
    for (const line of formTextLines(text, Math.max(0, options.width - 4), character => advance(character) * fontSize, password, options.signal)) {
      const x = options.alignment === 1 ? Math.max(2, (options.width - line.width) / 2) : options.alignment === 2 ? Math.max(2, options.width - line.width - 2) : 2;
      if (!first) yield " ";
      yield `${x - previousX} ${first ? startY : formatPdfNumber(-lineHeight)} Td (`;
      yield* literal(text, line.start, line.end, password, options.encodeCharacter ?? encodeFormWinAnsi, options.signal); yield ") Tj";
      previousX = x; first = false;
    }
  } else {
    let start = 0, previousX = 0, first = true, newline = firstNewline;
    while (true) {
      const end = newline < 0 ? text.length : newline;
      const width = (automatic ? automaticWidth : options.alignment === 1 || options.alignment === 2 ? measure(start, end) : 0) * fontSize;
      const x = options.alignment === 1 ? Math.max(0, Number(((options.width - width) / 2).toFixed(2))) : options.alignment === 2 ? Math.max(0, Number((options.width - width - 2).toFixed(2))) : 2;
      if (!first) yield " ";
      yield `${first ? x : Number((x - previousX).toFixed(2))} ${first ? startY : -lineHeight} Td (`;
      yield* literal(text, start, end, password, options.encodeCharacter ?? encodeFormWinAnsi, options.signal); yield ") Tj";
      if (newline < 0) break;
      previousX = x; first = false; start = newline + (text[newline] === "\r" && text[newline + 1] === "\n" ? 2 : 1); newline = nextNewline(start);
    }
  }
  yield " ET Q EMC\n";
}
