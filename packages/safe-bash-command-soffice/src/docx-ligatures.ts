import {yieldTurn} from "safe-bash-contracts/yield";
import {docxBidiText, type DocxShapedGlyph} from "./docx-bidi.js";
import {sameDocxRunProperties} from "./docx-run-size.js";
import type {RetainedTextBlocks} from "./retained-blocks.js";

type Style = ReturnType<NonNullable<RetainedTextBlocks["styles"]>> extends AsyncIterable<infer T> ? T : never;

/** Admit ordinary Latin only when the selected font actually substitutes a
 * cluster. Oversized synchronous paragraphs keep their existing plain path. */
export function docxLigatureText<T extends Parameters<typeof docxBidiText>[1][number]>(
  text: string, styles: readonly T[], heading: boolean, signal: AbortSignal,
  paragraphFont?: Partial<Pick<Style, "size" | "bold" | "italic" | "fontFamily">>
) {
  if (text.length > 65536 || styles.length > 65536 || !["ff", "fi", "fl", "ft"].some(pair => text.includes(pair))) return undefined;
  const shaped = docxBidiText(text, styles, heading, signal, "ltr", paragraphFont, true, false, true, true)!;
  return shaped.line(0, new TextEncoder().encode(text).length).glyphs.some(glyph => glyph.unicode.length > 1) ? shaped : undefined;
}

/** Ordinary Latin needs GSUB independently of optional pair kerning. Keep its
 * retained working set local; the paragraph-wide bidi resolver has a hard cap. */
export async function docxLigatureParagraph(
  stream: (range?: {start: number; length: number}) => AsyncIterable<Uint8Array>,
  runs: (() => AsyncIterable<Style>) | undefined, heading: boolean, signal: AbortSignal,
  paragraphFont?: Partial<Pick<Style, "size" | "bold" | "italic" | "fontFamily">>
) {
  const encoder = new TextEncoder();
  const reader = async () => {
    let styles = runs?.()[Symbol.asyncIterator](), next = await styles?.next(), stylePosition = 0;
    let retained: Style[] = [];
    return async (start: number, length: number, window = false) => {
      signal.throwIfAborted();
      const decoder = new TextDecoder();
      let value = "";
      for await (const bytes of stream({start, length})) {
        value += decoder.decode(bytes, {stream: true});
        await yieldTurn(signal);
      }
      // Leave an incomplete UTF-8 character to the next window.
      if (!window) value += decoder.decode();
      let stop = value.length;
      if (window && stop > 2048) {
        const space = value.lastIndexOf(" ", stop - 4);
        if (space >= stop / 2) stop = space + 1;
        else {
          stop -= 4;
          if (value.charCodeAt(stop - 1) >= 0xd800 && value.charCodeAt(stop - 1) <= 0xdbff) stop--;
          // Keep ff/fi/fl/ft/ffi/ffl intact, including an unbroken f sequence.
          let first = stop;
          while (first && value[first - 1] === "f") first--;
          if (first) stop = first;
          else {
            stop -= stop % 2;
            if (value[stop] !== "f") stop -= 2;
          }
        }
      }
      const size = encoder.encode(value).length, end = start + size;
      if (start < stylePosition) {
        await styles?.return?.(); styles = runs?.()[Symbol.asyncIterator](); next = await styles?.next(); retained = [];
      }
      stylePosition = start;
      retained = retained.filter(style => style.start + style.length > start);
      while (next && !next.done && next.value.start < end) {
        signal.throwIfAborted();
        if (next.value.start + next.value.length > start) retained.push(next.value);
        next = await styles!.next();
      }
      const selected: Style[] = [];
      for (const style of retained) {
        if (style.start >= end) break;
        const stop = Math.min(end, style.start + style.length);
        const local = {...style, start: Math.max(start, style.start) - start, length: stop - Math.max(start, style.start)};
        const previous = selected.at(-1);
        if (previous && previous.start + previous.length === local.start && sameDocxRunProperties(previous, local)) previous.length += local.length;
        else selected.push(local);
      }
      // The lookahead supplies outgoing pair kerning without consuming the next
      // cluster. Retain only its few styles when advancing to the next window.
      return {value, size, consumed: encoder.encode(value.slice(0, stop)).length, stop, selected};
    };
  };
  const read = await reader();
  // Confirm a real font substitution before selecting the shaped painter. Arial
  // and text without an ordinary f cluster retain their existing device metrics.
  let found = false;
  for (let start = 0; !found;) {
    const {value, size, consumed, selected} = await read(start, 4096, true);
    if (!size) return undefined;
    found = !!docxLigatureText(value, selected, heading, signal, paragraphFont);
    start += consumed;
  }
  const measure = await reader(), paint = await reader();
  let first = -1, end = -1, shaped: ReturnType<typeof docxBidiText<Style>>;
  return {
    // Preserve ordinary paragraph-mark/first-line metrics. Font selections below
    // still supply each visible character's actual face and size.
    textAscent: 0, textDescent: 0, mathAscent: 0, mathDescent: 0,
    async fontAt(byte: number) {
      if (byte < first || byte >= end) {
        const {value, consumed, selected} = await measure(byte, 4096, true);
        first = byte; end = byte + consumed;
        shaped = docxBidiText(value, selected, heading, signal, "ltr", paragraphFont, true, false, true, true);
      }
      return shaped?.fontAt(byte - first);
    },
    widthAt(byte: number) {return shaped?.widthAt(byte - first) ?? 0;},
    async line(start: number, end: number, availableWidth = Infinity, tabs?: ReadonlyMap<number, number>) {
      async function* segments() {
        let left = 0;
        for (let offset = start; offset < end;) {
          const {value, size, consumed, stop, selected} = await paint(offset, Math.min(16384, end - offset), end - offset > 16384);
          const shaped = docxBidiText(value, selected, heading, signal, "ltr", paragraphFont, true, false, true, true)!;
          const localTabs = tabs && new Map([...tabs].filter(([byte]) => byte >= offset && byte < offset + size)
            .map(([byte, width]) => [byte - offset, width - left]));
          const line = shaped.line(0, size, availableWidth - left, localTabs), first = offset;
          let width = line.width;
          if (consumed < size) {
            width = 0;
            for (let byte = 0; byte < consumed; byte++) width += shaped.widthAt(byte);
          }
          yield {line: {...line, text: value.slice(0, stop), width,
            glyphs: line.glyphs.filter(glyph => glyph.index < stop),
            images: line.images.filter(image => image.index < stop),
            equations: line.equations.filter(equation => equation.index < stop),
            borders: line.borders.filter(border => border.left < width).map(border => ({...border, right: Math.min(border.right, width)})),
            anchor(byte: number) {return line.anchor(byte - first);}}, left, end: offset + consumed};
          left += width; offset += consumed;
        }
      }
      if (end - start <= 16384) return (await segments().next()).value!.line;
      // Even a heavily condensed line can exceed the synchronous working limit.
      // Measure and paint its bounded segments without retaining all its glyphs.
      let width = 0;
      const glyphs: DocxShapedGlyph<Style>[] = [];
      for await (const {line} of segments()) {
        width += line.width;
        if (!glyphs.length) {
          const revision = line.glyphs.find(glyph => glyph.style?.revision);
          if (revision) glyphs.push(revision);
        }
      }
      return {width, glyphs, segments};
    }
  };
}
