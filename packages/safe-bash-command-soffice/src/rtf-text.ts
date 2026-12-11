import { docxFontFamilies, docxRunFont } from "./docx-run-font.js";

/** The RTF compatibility grammar requests bytes and group state from its caller. */
export type RtfTextStep =
  | { readonly kind: "read"; readonly position: number }
  | { readonly kind: "group-read"; readonly index: number }
  | { readonly kind: "group-write"; readonly index: number; readonly value: number }
  | { readonly kind: "margin"; readonly side: "left" | "right" | "top" | "bottom"; readonly value: number }
  | { readonly kind: "font-write"; readonly index: number; readonly value: number }
  | { readonly kind: "color-write"; readonly index: number; readonly value: number }
  | { readonly kind: "color-read"; readonly index: number }
  | { readonly kind: "text"; readonly color: number; readonly font: number; readonly value: string; readonly bold: boolean; readonly italic: boolean; readonly strike: boolean; readonly underline: boolean; readonly size: number };
const latin1 = new TextDecoder("windows-1252").decode(Uint8Array.from({ length: 256 }, (_, index) => index));
const letter = (byte: number | undefined): boolean => byte !== undefined && (byte >= 65 && byte <= 90 || byte >= 97 && byte <= 122);
const digit = (byte: number | undefined): boolean => byte !== undefined && byte >= 48 && byte <= 57;
const hex = (byte: number | undefined): number => byte === undefined ? -1 : "0123456789abcdef".indexOf(String.fromCharCode(byte).toLowerCase());

export function* rtfTextSteps(size: number): Generator<RtfTextStep, void, number | undefined> {
  let position = 0, depth = 0, hidden = false, bold = false, italic = false, strike = false, underline = false, fontSize = 24, font = 0, defaultFont = 0, fontTableDepth = 0, fontName = "", fontClass = 0;
  let color = 0, colorTableDepth = 0, colorIndex = 0, red = 0, green = 0, blue = 0;
  while (position < size) {
    const byte = yield { kind: "read", position: position++ };
    if (byte === 123) {
      yield { kind: "group-write", index: depth * 8, value: hidden ? 1 : 0 };
      yield { kind: "group-write", index: depth * 8 + 1, value: bold ? 1 : 0 };
      yield { kind: "group-write", index: depth * 8 + 2, value: fontSize };
      yield { kind: "group-write", index: depth * 8 + 3, value: font };
      yield { kind: "group-write", index: depth * 8 + 4, value: italic ? 1 : 0 };
      yield { kind: "group-write", index: depth * 8 + 5, value: color };
      yield { kind: "group-write", index: depth * 8 + 6, value: strike ? 1 : 0 };
      yield { kind: "group-write", index: depth * 8 + 7, value: underline ? 1 : 0 };
      depth++;
    } else if (byte === 125) {
      if (depth === colorTableDepth) colorTableDepth = 0;
      if (depth === fontTableDepth) fontTableDepth = 0;
      if (depth) {
        depth--;
        hidden = Boolean(yield { kind: "group-read", index: depth * 8 });
        bold = Boolean(yield { kind: "group-read", index: depth * 8 + 1 });
        fontSize = (yield { kind: "group-read", index: depth * 8 + 2 }) ?? 24;
        font = (yield { kind: "group-read", index: depth * 8 + 3 }) ?? defaultFont;
        italic = Boolean(yield { kind: "group-read", index: depth * 8 + 4 });
        color = (yield { kind: "group-read", index: depth * 8 + 5 }) ?? 0;
        strike = Boolean(yield { kind: "group-read", index: depth * 8 + 6 });
        underline = Boolean(yield { kind: "group-read", index: depth * 8 + 7 });
      } else { hidden = false; bold = false; italic = false; strike = false; underline = false; fontSize = 24; font = defaultFont; color = 0; }
    } else if (byte === 92) {
      const symbol = yield { kind: "read", position: position++ };
      if (symbol === 42) hidden = true;
      else if (symbol === 92 || symbol === 123 || symbol === 125) { if (!hidden) yield { kind: "text", color, font, bold, italic, strike, underline, size: fontSize / 2, value: latin1[symbol]! }; }
      else if (symbol === 39) {
        const first = hex(yield { kind: "read", position: position++ });
        const second = hex(yield { kind: "read", position: position++ });
        if (!hidden && first >= 0 && second >= 0) yield { kind: "text", color, font, bold, italic, strike, underline, size: fontSize / 2, value: latin1[first * 16 + second]! };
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
          if (["margl", "margr", "margt", "margb"].includes(word) && hasParameter && Number.isSafeInteger(parameter) && parameter >= 0) {
            const side = word === "margl" ? "left" : word === "margr" ? "right" : word === "margt" ? "top" : "bottom";
            yield {kind: "margin", side, value: parameter / 20};
          }
          else if (word === "cf") {
            if (!hasParameter || !Number.isSafeInteger(parameter) || parameter < 0) throw new Error("Invalid RTF color reference");
            const selected = parameter === 0 ? 0 : yield { kind: "color-read", index: parameter };
            if (selected === undefined) throw new Error("Invalid RTF color reference");
            color = selected;
          }
          else if (word === "b") bold = !hasParameter || parameter !== 0;
          else if (word === "strike") strike = !hasParameter || parameter !== 0;
          else if (word === "i") italic = !hasParameter || parameter !== 0;
          else if (word === "ul") underline = !hasParameter || parameter !== 0;
          else if (word === "ulnone") underline = false;
          else if (word === "fs" && Number.isSafeInteger(parameter) && parameter > 0) fontSize = parameter;
          else if (word === "plain") { bold = false; italic = false; strike = false; underline = false; fontSize = 24; font = defaultFont; color = 0; }
          else if (word === "par" || word === "line") yield { kind: "text", color, font, bold, italic, strike, underline, size: fontSize / 2, value: "\n" };
          else if (word === "tab") yield { kind: "text", color, font, bold, italic, strike, underline, size: fontSize / 2, value: "\t" };
        }
      } else if (!hidden && symbol === 126) yield { kind: "text", color, font, bold, italic, strike, underline, size: fontSize / 2, value: "\u00a0" };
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
    } else if (!hidden && byte !== undefined && byte !== 13 && byte !== 10) yield { kind: "text", color, font, bold, italic, strike, underline, size: fontSize / 2, value: latin1[byte]! };
  }
}
