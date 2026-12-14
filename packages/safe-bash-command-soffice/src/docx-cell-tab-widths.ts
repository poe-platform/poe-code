import {DocxCellLines} from "./docx-cell-lines.js";
import {docxDisplayUppercase} from "./docx-small-caps.js";
import {docxCharacterSpacing, docxRunWidth} from "./docx-run-size.js";
import {docxMathSize} from "./docx-math.js";
import type {DocBlock} from "./html.js";
import type {RetainedTextBlocks} from "./retained-blocks.js";

/** Measure the following span and its numeric anchor with cell-layout advances. */
export function docxCellTabWidth(text: string, start: number, styles: NonNullable<DocBlock["styles"]>, styleIndex: number) {
  const span = new DocxCellLines(Infinity);
  let decimal: number | undefined, number = false;
  for (let offset = start; offset < text.length;) {
    const character = String.fromCodePoint(text.codePointAt(offset)!);
    if (character === "\t" || character === "\n" || character === "\r") break;
    while (styles[styleIndex] && styles[styleIndex]!.end <= offset) styleIndex++;
    const next = styles[styleIndex], active = next && next.start <= offset ? next : undefined;
    const display = active?.smallCaps && !active.pageField ? docxDisplayUppercase(character, active.turkishCase) : character;
    const size = (active?.size ?? 10) * (display !== character ? 0.8 : 1);
    const image = active?.image;
    const advance = image ? image.width + (image.margins?.left ?? 0) + (image.margins?.right ?? 0)
      : docxRunWidth(display, size, !!active?.bold, !!active?.italic, active?.fontFamily) * (active?.horizontalScale ?? 100) / 100;
    // Match body decimal tabs: a dot or the first non-digit after a number,
    // allowing comma/apostrophe grouping across run boundaries.
    const digit = character >= "0" && character <= "9";
    if (decimal === undefined && (character === "." || number && !digit && character !== "," && character !== "'")) decimal = span.width;
    number ||= digit;
    // Exhaust the layout iterator; an infinite line cannot wrap.
    for (const _line of span.add(character, character.length, advance, undefined, false, false, undefined, undefined, undefined,
      image ? 0 : docxCharacterSpacing(active?.characterSpacing, size), 0, image ? undefined : active?.border, undefined, undefined, undefined, active)) void _line;
    offset += character.length;
  }
  const width = span.finish().width;
  return {width, decimal: decimal ?? width};
}

/** Forward-only lookahead: one measured span, bounded text chunks, no text buffering. */
export async function* docxCellTabWidths(text: AsyncIterable<Uint8Array>, styles: ReturnType<NonNullable<RetainedTextBlocks["styles"]>>, signal: AbortSignal): AsyncGenerator<ReturnType<typeof docxCellTabWidth>> {
  const iterator = styles[Symbol.asyncIterator](), decoder = new TextDecoder("utf-8", {ignoreBOM: true});
  let style = await iterator.next(), position = 0, span: DocxCellLines | undefined;
  let decimal: number | undefined, number = false;
  try {
    for await (const bytes of text) {
      signal.throwIfAborted();
      for (const character of decoder.decode(bytes, {stream: true})) {
        while (!style.done && style.value.start + style.value.length <= position) style = await iterator.next();
        const active = !style.done && style.value.start <= position ? style.value : undefined;
        const point = character.codePointAt(0)!, length = point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
        position += length;
        if (character === "\t" || character === "\n" || character === "\r") {
          if (span) {
            const width = span.finish().width;
            yield {width, decimal: decimal ?? width};
          }
          span = character === "\t" ? new DocxCellLines(Infinity) : undefined;
          decimal = undefined; number = false;
        } else if (span) {
          const display = active?.smallCaps && !active.pageField ? docxDisplayUppercase(character, active.turkishCase) : character;
          const size = (active?.size ?? 10) * (display !== character ? 0.8 : 1), math = active?.math;
          const advance = math ? math.width * docxMathSize : docxRunWidth(display, size, !!active?.bold, !!active?.italic, active?.fontFamily) * (active?.horizontalScale ?? 100) / 100;
          const digit = character >= "0" && character <= "9";
          if (decimal === undefined && (character === "." || number && !digit && character !== "," && character !== "'")) decimal = span.width;
          number ||= digit;
          for (const _line of span.add(character, length, advance, undefined, false, false, undefined, undefined, undefined,
            math ? 0 : docxCharacterSpacing(active?.characterSpacing, size), 0, math ? undefined : active?.border, undefined, undefined, undefined, active)) void _line;
        }
      }
    }
    if (span) {
      const width = span.finish().width;
      yield {width, decimal: decimal ?? width};
    }
  } finally { await iterator.return?.(); }
}
