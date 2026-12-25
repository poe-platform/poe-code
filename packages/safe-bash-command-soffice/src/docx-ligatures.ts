import {yieldTurn} from "safe-bash-contracts/yield";
import {docxBidiText, type DocxShapedGlyph} from "./docx-bidi.js";
import {sameDocxRunProperties} from "./docx-run-size.js";
import type {RetainedTextBlocks} from "./retained-blocks.js";

type Style = ReturnType<NonNullable<RetainedTextBlocks["styles"]>> extends AsyncIterable<infer T> ? T : never;

function ligatureWindowEnd(value: string) {
  let stop = value.length;
  if (stop <= 2048) return stop;
  const space = value.lastIndexOf(" ", stop - 4);
  if (space >= stop / 2) return space + 1;
  stop -= 4;
  if (value.charCodeAt(stop - 1) >= 0xd800 && value.charCodeAt(stop - 1) <= 0xdbff) stop--;
  // Keep ff/fi/fl/ft/ffi/ffl intact, including an unbroken f sequence.
  let first = stop;
  while (first && value[first - 1] === "f") first--;
  if (first) return first;
  stop -= stop % 2;
  if (value[stop] !== "f") stop -= 2;
  return stop;
}

/** Admit ordinary Latin only when the selected font actually substitutes a
 * cluster. Large plain paragraphs use the retained path's bounded windows. */
export function docxLigatureText<T extends Parameters<typeof docxBidiText>[1][number]>(
  text: string, styles: readonly T[], heading: boolean, signal: AbortSignal,
  paragraphFont?: Partial<Pick<Style, "size" | "bold" | "italic" | "fontFamily">>
) {
  // Inline equations retain their dedicated painter and authored text order.
  if (styles.some(style => style.math)) return undefined;
  if (!["ff", "fi", "fl", "ft"].some(pair => text.includes(pair))) return undefined;
  if (text.length > 65536 || styles.length > 65536) {
    const encoder = new TextEncoder();
    const reader = () => {
      let character = 0, byte = 0;
      return (start: number, length: number, window: boolean) => {
        signal.throwIfAborted();
        // Keep only a cursor into the already-buffered source, not another
        // paragraph-sized character/byte map. Each phase advances independently.
        if (start < byte) {character = 0; byte = 0;}
        while (byte < start && character < text.length) {
          signal.throwIfAborted();
          const cp = text.codePointAt(character)!;
          byte += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
          character += cp > 65535 ? 2 : 1;
        }
        let last = character, size = 0;
        while (last < text.length) {
          const cp = text.codePointAt(last)!, bytes = cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
          if (size + bytes > length) break;
          size += bytes; last += cp > 65535 ? 2 : 1;
        }
        const value = text.slice(character, last), end = start + size;
        let low = 0, high = styles.length;
        while (low < high) {
          const middle = (low + high) >>> 1, style = styles[middle]!;
          if (style.start + style.length <= start) low = middle + 1;
          else high = middle;
        }
        const selected: T[] = [];
        for (let index = low; styles[index] && styles[index]!.start < end; index++) {
          signal.throwIfAborted();
          const style = styles[index]!, first = Math.max(start, style.start);
          const local = {...style, start: first - start, length: Math.min(end, style.start + style.length) - first};
          if (local.length > 0) selected.push(local);
        }
        const stop = window ? ligatureWindowEnd(value) : value.length;
        return {value, size, stop, consumed: encoder.encode(value.slice(0, stop)).length, selected};
      };
    };
    const read = reader();
    let found = false;
    for (let start = 0; !found;) {
      const {value, consumed, selected} = read(start, 4096, true);
      if (!consumed) return undefined;
      found = !!docxLigatureText(value, selected, heading, signal, paragraphFont);
      start += consumed;
    }
    const measurement = reader(), paint = reader();
    let first = -1, end = -1, measured: ReturnType<typeof docxBidiText<T>>;
    const measure = (byte: number) => {
      signal.throwIfAborted();
      if (byte < first || byte >= end) {
        const {value, consumed, selected} = measurement(byte, 4096, true);
        first = byte; end = byte + consumed;
        measured = docxBidiText(value, selected, heading, signal, "ltr", paragraphFont, true, false, true, true);
      }
      return measured!;
    };
    return {
      textAscent: 0, textDescent: 0, mathAscent: 0, mathDescent: 0,
      fontAt(byte: number) {return measure(byte).fontAt(byte - first);},
      widthAt(byte: number) {return measure(byte).widthAt(byte - first);},
      line(start: number, end: number, availableWidth = Infinity, tabs?: ReadonlyMap<number, number>, spacing = 0) {
        function* segments() {
          let left = 0;
          for (let offset = start; offset < end;) {
            const {value, size, stop, consumed, selected} = paint(offset, Math.min(16384, end - offset), end - offset > 16384);
            const shaped = docxBidiText(value, selected, heading, signal, "ltr", paragraphFont, true, false, true, true)!;
            const localTabs = tabs && new Map([...tabs].filter(([byte]) => byte >= offset && byte < offset + size)
              .map(([byte, width]) => [byte - offset, width - left]));
            const line = shaped.line(0, size, availableWidth - left, localTabs, spacing), first = offset;
            let width = line.width;
            if (stop < value.length) {
              width = 0;
              for (let byte = 0; byte < consumed; byte++) width += shaped.widthAt(byte);
              for (const char of value.slice(0, stop)) if (char === " ") width += spacing;
            }
            yield {line: {...line, text: value.slice(0, stop), width,
              glyphs: line.glyphs.filter(glyph => glyph.sourceOffset < consumed),
              checkboxes: line.checkboxes.filter(checkbox => checkbox.index < stop),
              images: line.images.filter(image => image.index < stop),
              equations: line.equations.filter(equation => equation.index < stop),
              borders: line.borders.filter(border => border.left < width).map(border => ({...border, right: Math.min(border.right, width)})),
              anchor(byte: number) {return line.anchor(byte - first);}}, left, end: offset + consumed};
            left += width; offset += consumed;
          }
        }
        if (end - start <= 16384) {
          const {value, size, selected} = paint(start, end - start, false);
          const shaped = docxBidiText(value, selected, heading, signal, "ltr", paragraphFont, true, false, true, true)!;
          const localTabs = tabs && new Map([...tabs].filter(([byte]) => byte >= start && byte < end).map(([byte, width]) => [byte - start, width]));
          const line = shaped.line(0, size, availableWidth, localTabs, spacing);
          return {...line, anchor(byte: number) {return line.anchor(byte - start);}};
        }
        const iterator = segments(), first = iterator.next().value!.line;
        let width = first.width;
        for (const segment of iterator) width += segment.line.width;
        return {...first, width, segments, anchor(byte: number) {
          for (const segment of segments()) if (byte <= segment.end) return segment.left + segment.line.anchor(byte);
          return width;
        }};
      }
    };
  }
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
  if (runs) for await (const style of runs()) if (style.math) return undefined;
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
      const stop = window ? ligatureWindowEnd(value) : value.length;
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
      return {value, size, consumed: encoder.encode(value.slice(0, stop)).length, stop, selected, sources: retained};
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
    async line(start: number, end: number, availableWidth = Infinity, tabs?: ReadonlyMap<number, number>, spacing = 0) {
      async function* segments() {
        let left = 0;
        for (let offset = start; offset < end;) {
          const window = end - offset > 16384;
          const {value, size, consumed, stop, selected, sources} = await paint(offset, Math.min(16384, end - offset + (window ? 0 : 4096)), true);
          const logicalSize = Math.min(size, end - offset);
          const shaped = docxBidiText(value, selected, heading, signal, "ltr", paragraphFont, true, false, true, true)!;
          const localTabs = tabs && new Map([...tabs].filter(([byte]) => byte >= offset && byte < offset + size)
            .map(([byte, width]) => [byte - offset, width - left]));
          const line = shaped.line(0, logicalSize, availableWidth - left, localTabs, spacing), first = offset;
          // Visual coalescing must not transfer hyperlink ownership. Restore
          // each glyph's authored URI after shaping, using original byte offsets
          // even when small capitals expand the rendered text.
          let source = 0;
          for (const glyph of line.glyphs) {
            signal.throwIfAborted();
            const byte = offset + glyph.sourceOffset;
            while (sources[source] && sources[source]!.start + sources[source]!.length <= byte) source++;
            const original = sources[source], uri = original && original.start <= byte ? original.uri : undefined;
            if (glyph.style && glyph.style.uri !== uri) glyph.style = {...glyph.style, uri};
          }
          let width = line.width;
          if (window && consumed < size) {
            width = 0;
            for (let byte = 0; byte < consumed; byte++) width += shaped.widthAt(byte);
            for (const char of value.slice(0, stop)) if (char === " ") width += spacing;
          }
          yield {line: {...line, text: window ? value.slice(0, stop) : line.text, width,
            // Expanded capitals keep their authored byte offset. Rendered
            // character indices cannot delimit this source window's lookahead.
            glyphs: window ? line.glyphs.filter(glyph => glyph.sourceOffset < consumed) : line.glyphs,
            checkboxes: window ? line.checkboxes.filter(checkbox => checkbox.index < stop) : line.checkboxes,
            images: window ? line.images.filter(image => image.index < stop) : line.images,
            equations: window ? line.equations.filter(equation => equation.index < stop) : line.equations,
            borders: line.borders.filter(border => border.left < width).map(border => ({...border, right: Math.min(border.right, width)})),
            anchor(byte: number) {return line.anchor(byte - first);}}, left, end: offset + (window ? consumed : logicalSize)};
          left += width; offset += window ? consumed : logicalSize;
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
