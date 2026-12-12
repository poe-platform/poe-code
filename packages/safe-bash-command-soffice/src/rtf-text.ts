import { docxPageField } from "./docx-body-fields.js";
import { docxFontFamilies, docxRunFont } from "./docx-run-font.js";

/** The RTF compatibility grammar requests bytes and group state from its caller. */
export type RtfTextStep =
  | { readonly kind: "read"; readonly position: number }
  | { readonly kind: "group-read"; readonly index: number }
  | { readonly kind: "group-write"; readonly index: number; readonly value: number }
  | { readonly kind: "page-break" }
  | { readonly kind: "page-size"; readonly value: { width: number; height: number; orientation: "portrait" | "landscape" } }
  | { readonly kind: "row-start" | "cell-end" | "row-end" }
  | { readonly kind: "cell-edge"; readonly value: number }
  | { readonly kind: "header" | "footer"; readonly active: boolean }
  | { readonly kind: "margin"; readonly side: "left" | "right" | "top" | "bottom" | "header" | "footer"; readonly value: number }
  | { readonly kind: "font-write"; readonly index: number; readonly value: number }
  | { readonly kind: "color-write"; readonly index: number; readonly value: number }
  | { readonly kind: "color-read"; readonly index: number }
  | { readonly kind: "text"; readonly pageField?: "NUMPAGES" | undefined; readonly centered: boolean; readonly color: number; readonly font: number; readonly value: string; readonly bold: boolean; readonly italic: boolean; readonly strike: boolean; readonly underline: boolean; readonly script: number; readonly size: number; readonly baselineRise: number };
const latin1 = new TextDecoder("windows-1252").decode(Uint8Array.from({ length: 256 }, (_, index) => index));
const letter = (byte: number | undefined): boolean => byte !== undefined && (byte >= 65 && byte <= 90 || byte >= 97 && byte <= 122);
const digit = (byte: number | undefined): boolean => byte !== undefined && byte >= 48 && byte <= 57;
const hex = (byte: number | undefined): number => byte === undefined ? -1 : "0123456789abcdef".indexOf(String.fromCharCode(byte).toLowerCase());

export function* rtfTextSteps(size: number, pdf = false): Generator<RtfTextStep, void, number | undefined> {
  let position = 0, depth = 0, hidden = false, bold = false, italic = false, strike = false, underline = false, script = 0, fontSize = 24, font = 0, defaultFont = 0, fontTableDepth = 0, fontName = "", fontClass = 0;
  let color = 0, colorTableDepth = 0, colorIndex = 0, red = 0, green = 0, blue = 0;
  let unicodeFallback = 1, skip = 0, centered = false, storyDepth = 0;
  let fieldDepth = 0, instructionDepth = 0, instruction = "";
  let storyKind: "header" | "footer" = "header";
  let width = 612, height = 792, landscape = false;
  let pending: Extract<RtfTextStep, { kind: "text" }> | undefined;
  function* text(value: string, pageField?: "NUMPAGES"): Generator<RtfTextStep, void, number | undefined> {
    const unit = value.charCodeAt(0);
    if (pending) {
      const previous = pending;
      pending = undefined;
      if (unit >= 0xdc00 && unit <= 0xdfff) {
        yield { ...previous, value: previous.value + value };
        return;
      }
      yield previous;
    }
    const step = { kind: "text", pageField, centered, color, font, bold, italic, strike, underline, script, size: fontSize / 2, baselineRise: 0, value } as const;
    if (unit >= 0xd800 && unit <= 0xdbff) pending = step;
    else yield step;
  }
  while (position < size) {
    const byte = yield { kind: "read", position: position++ };
    if (byte === 123) {
      skip = 0;
      yield { kind: "group-write", index: depth * 13, value: hidden ? 1 : 0 };
      yield { kind: "group-write", index: depth * 13 + 1, value: bold ? 1 : 0 };
      yield { kind: "group-write", index: depth * 13 + 2, value: fontSize };
      yield { kind: "group-write", index: depth * 13 + 3, value: font };
      yield { kind: "group-write", index: depth * 13 + 4, value: italic ? 1 : 0 };
      yield { kind: "group-write", index: depth * 13 + 5, value: color };
      yield { kind: "group-write", index: depth * 13 + 6, value: underline ? 1 : 0 };
      yield { kind: "group-write", index: depth * 13 + 7, value: unicodeFallback };
      yield { kind: "group-write", index: depth * 13 + 8, value: strike ? 1 : 0 };
      yield { kind: "group-write", index: depth * 13 + 9, value: script };
      yield { kind: "group-write", index: depth * 13 + 10, value: centered ? 1 : 0 };
      yield { kind: "group-write", index: depth * 13 + 11, value: fieldDepth };
      yield { kind: "group-write", index: depth * 13 + 12, value: 0 };
      depth++;
    } else if (byte === 125) {
      skip = 0;
      if (depth === instructionDepth) {
        if (fieldDepth) yield {kind: "group-write", index: (fieldDepth - 1) * 13 + 12, value: instruction.length < 128 && docxPageField(instruction) === "NUMPAGES" ? 1 : 0};
        instructionDepth = 0; instruction = "";
      }
      if (depth === storyDepth) {
        if (pending) { yield pending; pending = undefined; }
        yield { kind: storyKind, active: false }; storyDepth = 0;
      }
      if (depth === colorTableDepth) colorTableDepth = 0;
      if (depth === fontTableDepth) fontTableDepth = 0;
      if (depth) {
        depth--;
        fieldDepth = (yield {kind: "group-read", index: depth * 13 + 11}) ?? 0;
        hidden = Boolean(yield { kind: "group-read", index: depth * 13 });
        bold = Boolean(yield { kind: "group-read", index: depth * 13 + 1 });
        fontSize = (yield { kind: "group-read", index: depth * 13 + 2 }) ?? 24;
        font = (yield { kind: "group-read", index: depth * 13 + 3 }) ?? defaultFont;
        italic = Boolean(yield { kind: "group-read", index: depth * 13 + 4 });
        color = (yield { kind: "group-read", index: depth * 13 + 5 }) ?? 0;
        unicodeFallback = (yield { kind: "group-read", index: depth * 13 + 7 }) ?? 1;
        underline = Boolean(yield { kind: "group-read", index: depth * 13 + 6 });
        strike = Boolean(yield { kind: "group-read", index: depth * 13 + 8 });
        script = (yield { kind: "group-read", index: depth * 13 + 9 }) ?? 0;
        centered = Boolean(yield { kind: "group-read", index: depth * 13 + 10 });
      } else { centered = false; hidden = false; bold = false; italic = false; strike = false; underline = false; script = 0; fontSize = 24; font = defaultFont; color = 0; unicodeFallback = 1; }
    } else if (byte === 92) {
      const symbol = yield { kind: "read", position: position++ };
      if (symbol === 42) { if (skip) skip--; else hidden = true; }
      else if (symbol === 92 || symbol === 123 || symbol === 125) { if (skip) skip--; else if (instructionDepth && instruction.length < 128) instruction += latin1[symbol]!; else if (!hidden) yield* text(latin1[symbol]!); }
      else if (symbol === 39) {
        const first = hex(yield { kind: "read", position: position++ });
        const second = hex(yield { kind: "read", position: position++ });
        if (skip) skip--; else if (!hidden && first >= 0 && second >= 0) yield* text(latin1[first * 16 + second]!);
      } else if (letter(symbol)) {
        let word = String.fromCharCode(symbol!), next = yield { kind: "read", position };
        while (letter(next)) {
          // No recognized control word exceeds ten characters.
          if (word.length <= 10) word += String.fromCharCode(next!);
          position++; next = yield { kind: "read", position };
        }
        let negative = false, parameter = 0, hasParameter = false;
        if (next === 45) { negative = true; position++; next = yield { kind: "read", position }; }
        while (digit(next)) {
          hasParameter = true; parameter = parameter * 10 + next! - 48;
          position++; next = yield { kind: "read", position };
        }
        if (negative) parameter = -parameter;
        if (next === 32) position++;
        if (skip) {
          skip--;
          if (word === "bin" && Number.isSafeInteger(parameter) && parameter > 0) position += parameter;
          continue;
        }
        // Keep the instruction on its field group; emit one styled marker, never cached digits.
        if (pdf && word === "field" && !hidden) fieldDepth = depth;
        if (pdf && word === "fldinst" && fieldDepth) { instructionDepth = depth; instruction = ""; hidden = true; }
        if (pdf && word === "fldrslt" && !hidden && fieldDepth && (yield {kind: "group-read", index: (fieldDepth - 1) * 13 + 12})) {
          yield* text("1", "NUMPAGES");
          hidden = true;
        }
        if (word === "uc" && hasParameter && Number.isSafeInteger(parameter) && parameter >= 0) unicodeFallback = parameter;
        if (word === "u" && hasParameter && Number.isInteger(parameter) && parameter >= -32768 && parameter <= 65535) {
          if (!hidden) yield* text(String.fromCharCode(parameter & 0xffff));
          skip = unicodeFallback;
        }
        if (word === "colortbl") { colorTableDepth = depth; colorIndex = 0; red = green = blue = 0; }
        if (colorTableDepth && ["red", "green", "blue"].includes(word)) {
          if (!hasParameter || !Number.isInteger(parameter) || parameter < 0 || parameter > 255) throw new Error("Invalid RTF color component");
          if (word === "red") red = parameter;
          else if (word === "green") green = parameter;
          else blue = parameter;
        }
        if (word === "fonttbl") fontTableDepth = depth;
        if (word === "deff" && Number.isSafeInteger(parameter) && parameter >= 0) defaultFont = font = parameter;
        if (word === "f" && Number.isSafeInteger(parameter) && parameter >= 0 && (!hidden || fontTableDepth)) {
          font = parameter;
          if (fontTableDepth) { fontName = ""; fontClass = 0; }
        }
        if (fontTableDepth && word === "froman") fontClass = 2;
        if (fontTableDepth && word === "fmodern") fontClass = 1;
        if (["fonttbl", "colortbl", "stylesheet", "info", "pict", "object"].includes(word)) hidden = true;
        if (word === "bin" && Number.isSafeInteger(parameter) && parameter > 0) position += parameter;
        else if (!hidden) {
          if (word === "paperw" || word === "paperh") {
            if (!hasParameter || !Number.isSafeInteger(parameter) || parameter <= 0 || parameter > 288000)
              throw new Error("Invalid RTF page dimension");
            if (word === "paperw") width = parameter / 20;
            else height = parameter / 20;
          }
          else if (word === "landscape") landscape = true;
          else if (word === "header" || word === "footer") {
            if (pending) { yield pending; pending = undefined; }
            storyDepth = depth; storyKind = word; yield { kind: storyKind, active: true };
          }
          else if (["margl", "margr", "margt", "margb", "headery", "footery"].includes(word) && hasParameter && Number.isSafeInteger(parameter) && parameter >= 0) {
            const side = word === "footery" ? "footer" : word === "headery" ? "header" : word === "margl" ? "left" : word === "margr" ? "right" : word === "margt" ? "top" : "bottom";
            yield {kind: "margin", side, value: parameter / 20};
          }
          else if (word === "trowd" || word === "cell" || word === "row") {
            if (pending) { yield pending; pending = undefined; }
            yield {kind: word === "trowd" ? "row-start" : word === "cell" ? "cell-end" : "row-end"};
          }
          else if (word === "cellx") {
            if (!hasParameter || !Number.isSafeInteger(parameter)) throw new Error("Invalid RTF cell boundary");
            yield {kind: "cell-edge", value: parameter};
          }
          else if (word === "cf") {
            if (!hasParameter || !Number.isSafeInteger(parameter) || parameter < 0) throw new Error("Invalid RTF color reference");
            const selected = parameter === 0 ? 0 : yield { kind: "color-read", index: parameter };
            if (selected === undefined) throw new Error("Invalid RTF color reference");
            color = selected;
          }
          else if (word === "qc") centered = true;
          else if (word === "ql" || word === "qr" || word === "qj" || word === "pard") centered = false;
          else if (word === "b") bold = !hasParameter || parameter !== 0;
          else if (word === "sub") script = 2;
          else if (word === "super") script = 1;
          else if (word === "nosupersub") script = 0;
          else if (word === "strike") strike = !hasParameter || parameter !== 0;
          else if (word === "i") italic = !hasParameter || parameter !== 0;
          else if (word === "ul") underline = !hasParameter || parameter !== 0;
          else if (word === "ulnone") underline = false;
          else if (word === "fs" && Number.isSafeInteger(parameter) && parameter > 0) fontSize = parameter;
          else if (word === "plain") { bold = false; italic = false; strike = false; underline = false; script = 0; fontSize = 24; font = defaultFont; color = 0; }
          else if (word === "page") {
            if (pending) { yield pending; pending = undefined; }
            yield { kind: "page-break" };
          }
          else if (word === "par" || word === "line") yield* text("\n");
          else if (word === "tab") yield* text("\t");
        }
      } else if (skip && symbol !== 13 && symbol !== 10) skip--;
      else if (!hidden && symbol === 126) yield* text("\u00a0");
    } else if (skip && byte !== 13 && byte !== 10) {
      skip--;
    } else if (instructionDepth && byte !== undefined && byte !== 13 && byte !== 10) {
      if (instruction.length < 128) instruction += latin1[byte]!;
    } else if (colorTableDepth && byte === 59) {
      yield { kind: "color-write", index: colorIndex++, value: red * 65536 + green * 256 + blue };
      red = green = blue = 0;
    } else if (fontTableDepth && byte !== undefined) {
      if (byte === 59) {
        let family = fontClass;
        try { family = docxFontFamilies.indexOf(docxRunFont(fontName) ?? "Helvetica"); } catch { /* Unknown names use the declared RTF family. */ }
        yield { kind: "font-write", index: font, value: family };
        fontName = "";
      } else if (byte !== 13 && byte !== 10 && fontName.length < 128) fontName += latin1[byte]!;
    } else if (!hidden && byte !== undefined && byte !== 13 && byte !== 10) yield* text(latin1[byte]!);
  }
  if (pending) yield pending;
  // Document paper controls keep their authored axes, including in landscape.
  yield {kind: "page-size", value: {width, height, orientation: landscape ? "landscape" : "portrait"}};
}
