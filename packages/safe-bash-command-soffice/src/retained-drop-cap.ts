import type {RetainedDropCap, RetainedTextBlocks, RetainedTextSnapshot} from "./retained-blocks.js";
import {docxDropCapBounds} from "./docx-font-height.js";
import {docxCursorWidth} from "./docx-pdf-font.js";

/** Walk the selected prefix without collecting a whole word or its style runs. */
export async function* dropCapCharacters(text: RetainedTextBlocks, snapshot: RetainedTextSnapshot, block: number,
  cap: RetainedDropCap, signal: AbortSignal) {
  const styles = text.styles?.(snapshot, block)[Symbol.asyncIterator](), decoder = new TextDecoder();
  let style = await styles?.next(), position = 0, count = 0;
  const words = cap.length === "word" ? new Intl.Segmenter(undefined, {granularity: "word"}) : undefined;
  try {
    for await (const bytes of text.streamBlock(snapshot, block)) {
      signal.throwIfAborted();
      const value = decoder.decode(bytes, {stream: true});
      const word = words?.segment(value)[Symbol.iterator]().next().value;
      const prefix = words ? word?.isWordLike ? word.segment : "" : value;
      for (const character of prefix) {
        if (character === "\t" || character === "\n" || cap.length !== "word" && count >= cap.length) return;
        while (style && !style.done && style.value.start + style.value.length <= position) style = await styles!.next();
        const active = style && !style.done && style.value.start <= position ? style.value : undefined;
        const point = character.codePointAt(0)!, length = point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
        const family = cap.fontFamily ?? active?.fontFamily ?? "Helvetica";
        const source = active?.sourceFontFamily?.toLowerCase();
        yield {character, start: position, length, size: active?.size ?? 11,
          bold: cap.bold ?? active?.bold ?? false, italic: cap.italic ?? active?.italic ?? false,
          family: !cap.fontFamily && family === "Helvetica" && (source === "arial" || source === "liberation sans") ? "Arial" as const
            : !cap.fontFamily && family === "Times-Roman" && (source === "times new roman" || source === "liberation serif") ? "Times New Roman" as const : family,
          color: cap.color ?? active?.color ?? "000000"};
        position += length; count++;
      }
      if (prefix.length < value.length) return;
    }
  } finally {await styles?.return?.();}
}

export async function retainDropCap(text: RetainedTextBlocks, snapshot: RetainedTextSnapshot, block: number,
  cap: RetainedDropCap, height: number, maximum: number, signal: AbortSignal) {
  let largest = 0, length = 0;
  for await (const part of dropCapCharacters(text, snapshot, block, cap, signal)) {
    largest = Math.max(largest, Math.round(part.size * 20)); length += part.length;
  }
  if (!length || !largest) return undefined;
  const wanted = Math.round(height * 20);
  let factor = Math.floor(1000 * wanted / largest), lower = 0, upper = Infinity, descent = 0;
  // Integer factors converge monotonically between the last too-small and
  // too-large ink rectangles (SwDropCapCache::CalcFontSize).
  for (;;) {
    let ascent = -Infinity;
    descent = -Infinity;
    for await (const part of dropCapCharacters(text, snapshot, block, cap, signal)) {
      const size = Math.floor(factor * Math.round(part.size * 20) / 1000) / 20;
      const bounds = docxDropCapBounds(part.character, size, part.bold, part.italic, part.family, cap.length !== "word");
      ascent = Math.max(ascent, bounds.ascent); descent = Math.max(descent, bounds.descent);
    }
    const ink = ascent + descent;
    if (!ink) return undefined;
    if (ink > wanted) upper = factor; else lower = factor;
    const next = Math.floor(factor * wanted / ink);
    factor = next;
    if (next <= lower || next >= upper) break;
  }
  let width = 0;
  for await (const part of dropCapCharacters(text, snapshot, block, cap, signal))
    width += docxCursorWidth(part.character, Math.floor(factor * Math.round(part.size * 20) / 1000) / 20, part.bold, part.italic, part.family);
  width = Math.round(width * 20) / 20;
  if (width + cap.distance >= maximum) return undefined;
  return {length, factor, width: width + cap.distance, descent: descent / 20};
}
