import {IntegerTable, type PagedStorage} from "@poe-code/safe-fs/storage";
import {yieldTurn} from "safe-bash-contracts/yield";
import type {RetainedTextBlocks} from "./retained-blocks.js";
import {docxRunWidth} from "./docx-run-size.js";

/** Byte positions of line starts, kept in caller storage even for large cells. */
export async function retainCellLines(storage: PagedStorage, text: AsyncIterable<Uint8Array>, styles: ReturnType<NonNullable<RetainedTextBlocks["styles"]>> | undefined, width: number, signal: AbortSignal) {
  const starts = new IntegerTable(storage), baselines = new IntegerTable(storage), decoder = new TextDecoder("utf-8", {ignoreBOM: true});
  const iterator = styles?.[Symbol.asyncIterator]();
  let style = await iterator?.next(), position = 0, count = 0, used = 0, wordStart = 0, wordWidth = 0, space = true;
  let size = 0, wordSize = 0, beforeWordSize = 0, baseline = 0, previousSize = 0;
  const finishLine = async (lineSize: number) => {
    lineSize ||= 10;
    baseline += previousSize * 0.5 + lineSize;
    await baselines.set(BigInt(count), BigInt(Math.ceil(baseline * 1000)));
    previousSize = lineSize;
  };
  const consume = async (value: string) => {
    for (const character of value) {
      while (style && !style.done && style.value.start + style.value.length <= position) style = await iterator!.next();
      const active = style && !style.done && style.value.start <= position ? style.value : undefined;
      const point = character.codePointAt(0)!, bytes = point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
      if (character === "\n") {
        await finishLine(size);
        await starts.set(BigInt(count++), BigInt(position + bytes));
        size = wordSize = 0;
        used = 0; wordWidth = 0; space = true;
      } else {
        const blank = character === " " || character === "\t";
        if (!blank && space) { wordStart = position; wordWidth = 0; beforeWordSize = size; wordSize = 0; }
        const advance = docxRunWidth(character, active?.size ?? 10, !!active?.bold, !!active?.italic, active?.fontFamily);
        if (!blank && used && used + advance > width) {
          const moveWord = wordWidth > 0 && wordWidth + advance <= width && used > wordWidth;
          await finishLine(moveWord ? beforeWordSize : size);
          await starts.set(BigInt(count++), BigInt(moveWord ? wordStart : position));
          size = moveWord ? wordSize : 0;
          used = moveWord ? wordWidth : 0;
          if (!moveWord) { wordStart = position; wordWidth = 0; wordSize = 0; }
        }
        size = Math.max(size, active?.size ?? 10);
        if (!blank) wordSize = Math.max(wordSize, active?.size ?? 10);
        used += advance;
        if (!blank) wordWidth += advance;
        space = blank;
      }
      position += bytes;
    }
  };
  for await (const bytes of text) { signal.throwIfAborted(); await consume(decoder.decode(bytes, {stream: true})); await yieldTurn(signal); }
  await consume(decoder.decode());
  await finishLine(size);
  return {starts, count, baselines, height: baseline + Math.max(0, previousSize * 0.5 - 5)};
}
