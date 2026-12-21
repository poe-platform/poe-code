import { docxDisplayUppercase } from "./docx-small-caps.js";
import {IntegerTable, type PagedStorage} from "@poe-code/safe-fs/storage";
import {yieldTurn} from "safe-bash-contracts/yield";
import type {RetainedTextBlocks} from "./retained-blocks.js";
import {docxFitWidth} from "./docx-pdf-font.js";
import {docxMathSize} from "./docx-math.js";
import {docxFontAscent, docxFontDescent, docxFontHeight, docxParagraphAscent} from "./docx-font-height.js";
import {docxRunWidth, docxCharacterSpacing, sameDocxRunProperties, docxFitSpacing} from "./docx-run-size.js";

/** Byte positions of line starts, kept in caller storage even for large cells. */
export async function retainCellLines(storage: PagedStorage, text: AsyncIterable<Uint8Array>, styles: ReturnType<NonNullable<RetainedTextBlocks["styles"]>> | undefined, width: number, signal: AbortSignal, mode: boolean | "writer" | "odt" = false, paragraphs?: AsyncIterable<{start: number}>) {
  const impress = mode === true, writer = mode === "writer" || mode === "odt";
  const widths = new IntegerTable(storage);
  const starts = new IntegerTable(storage), baselines = new IntegerTable(storage), decoder = new TextDecoder("utf-8", {ignoreBOM: true});
  const iterator = styles?.[Symbol.asyncIterator]();
  let style = await iterator?.next(), position = 0, count = 0, used = 0, wordStart = 0, wordWidth = 0, space = true;
  const paragraphIterator = paragraphs?.[Symbol.asyncIterator]();
  let paragraph = await paragraphIterator?.next(), previousStyle = style?.done ? undefined : style?.value;
  let portionWidth = 0, completedWidth = 0, wordPortionWidth = 0, wordCompletedWidth = 0, wordPhysicalTracking = 0, terminalWidth = 0;
  let italicWidth = 0, beforeWordItalicWidth = 0, terminalRunStart = -1;
  let inkWidth = 0, beforeWordWidth = 0, previousSpacing = 0, wordTracking = 0;
  let size = 0, wordSize = 0, beforeWordSize = 0, baseline = 0, previousSize = 0;
  let descent = 0, wordDescent = 0, beforeWordDescent = 0, previousDescent = 0;
  // Impress measures on a 600dpi device, then retains hundredths of a millimetre.
  const deviceMetric = (points: number) => Math.round(Math.round(points * 600 / 72) * 2540 / 600) * 72 / 2540;
  const finishLine = async (lineSize: number, lineDescent: number, lineWidth = inkWidth, terminalItalicWidth = italicWidth) => {
    await widths.set(BigInt(count), BigInt(Math.round((lineWidth + terminalItalicWidth) * 1_000_000)));
    if (!lineSize) {
      const active = writer && style && !style.done && style.value.start <= position ? style.value : undefined;
      const size = active?.size ?? 10;
      lineSize = writer ? docxParagraphAscent(size, !!active?.bold, !!active?.italic, active?.fontFamily) : impress ? deviceMetric(docxFontAscent(10)) : 10;
      lineDescent = writer ? Math.round(docxFontHeight(size, !!active?.bold, !!active?.italic, active?.fontFamily) * 20) / 20 - lineSize : impress ? deviceMetric(docxFontDescent(10)) : 0;
    }
    baseline += (impress || writer ? previousDescent : previousSize * 0.5) + lineSize;
    await baselines.set(BigInt(count), BigInt(Math.ceil(baseline * 1000)));
    previousSize = lineSize;
    previousDescent = lineDescent;
  };
  const consume = async (value: string) => {
    for (const character of value) {
      while (style && !style.done && style.value.start + style.value.length <= position) style = await iterator!.next();
      const active = style && !style.done && style.value.start <= position ? style.value : undefined;
      const point = character.codePointAt(0)!, bytes = point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
      const samePortion = sameDocxRunProperties(previousStyle, active) && (active?.portionStart === undefined || active.portionStart !== position);
      if (mode === "odt" && !samePortion) {
        completedWidth += Math.round(portionWidth * 20) / 20; portionWidth = 0;
        wordCompletedWidth += Math.round(wordPortionWidth * 20) / 20; wordPortionWidth = 0;
      }
      if (character === "\n") {
        while (paragraph && !paragraph.done && paragraph.value.start <= position) paragraph = await paragraphIterator!.next();
        await finishLine(size, descent, mode === "odt" && paragraph && !paragraph.done && paragraph.value.start === position + bytes ? terminalWidth : inkWidth);
        await starts.set(BigInt(count++), BigInt(position + bytes));
        size = wordSize = descent = wordDescent = 0;
        used = inkWidth = italicWidth = 0; wordWidth = 0; space = true; previousSpacing = 0;
        portionWidth = completedWidth = wordPortionWidth = wordCompletedWidth = terminalWidth = 0;
      } else {
        const blank = character === " " || character === "\t", image = active?.image;
        if (!blank && (space || image)) { wordPortionWidth = wordCompletedWidth = 0; wordStart = position; wordWidth = 0; beforeWordWidth = inkWidth; beforeWordItalicWidth = italicWidth; beforeWordSize = size; beforeWordDescent = descent; wordSize = wordDescent = 0; }
        const math = active?.math;
        const runSize = math ? Math.max(10, (math.ascent + math.descent) * docxMathSize) : active?.escapementSize ?? active?.size ?? 10;
        const fontAscent = writer ? docxParagraphAscent(runSize, !!active?.bold, !!active?.italic, active?.fontFamily) : impress ? deviceMetric(docxFontAscent(runSize, !!active?.bold, !!active?.italic, active?.fontFamily)) : runSize;
        const ascent = Math.max(fontAscent, image ? image.height + (image.margins?.top ?? 0) + (image.margins?.bottom ?? 0) : 0);
        // Keep Writer's rounded total height: separately rounding descent adds
        // a twip per line at some sizes. Mixed runs still maximize both bounds.
        const below = writer ? Math.round(docxFontHeight(runSize, !!active?.bold, !!active?.italic, active?.fontFamily) * 20) / 20 - fontAscent : impress ? deviceMetric(docxFontDescent(runSize, !!active?.bold, !!active?.italic, active?.fontFamily)) : 0;
        const display = active?.smallCaps && !active.pageField ? docxDisplayUppercase(character, active.turkishCase) : character;
        const paintSize = (active?.size ?? runSize) * (display !== character ? 0.8 : 1);
        const tracking = image ? 0 : active?.characterSpacing ?? 0;
        const leadingTracking = tracking < 0 && tracking === previousSpacing ? docxCharacterSpacing(tracking, paintSize) : 0;
        if (!blank && (space || image)) wordTracking = leadingTracking;
        let advance = image ? image.width + (image.margins?.left ?? 0) + (image.margins?.right ?? 0) : math ? math.width * docxMathSize : docxRunWidth(display, paintSize, !!active?.bold, !!active?.italic, active?.fontFamily) * (active?.horizontalScale ?? 100) / 100 + docxCharacterSpacing(Math.max(0, tracking), paintSize) + leadingTracking;
        // Match the cell painter's qualified authored selection; a generic
        // layout family alone does not admit a physical font.
        const family = active?.fontFamily === "Helvetica" && ["arial", "helvetica", "liberation sans"].includes(active.sourceFontFamily?.toLowerCase() ?? "") ? "Arial"
          : active?.fontFamily === "Times-Roman" && active.sourceFontFamily?.toLowerCase() === "times new roman" ? "Times New Roman" : active?.fontFamily;
        const physicalTracking = leadingTracking ? docxFitSpacing(tracking, paintSize) : 0;
        let physical = mode !== "odt" ? 0 : image || math ? advance : docxFitWidth(display, paintSize, !!active?.bold, !!active?.italic, family) * (active?.horizontalScale ?? 100) / 100 + docxFitSpacing(Math.max(0, tracking), paintSize) + physicalTracking;
        if (!blank && (space || image)) wordPhysicalTracking = physicalTracking;
        previousSpacing = tracking;
        if (math && advance > width) throw new Error("Unsupported DOCX equation: wider than the table cell");
        if (!blank && used && used + advance > width) {
          const moveWord = wordWidth > 0 && wordWidth + advance <= width && used > wordWidth;
          await finishLine(moveWord ? beforeWordSize : size, moveWord ? beforeWordDescent : descent, moveWord ? beforeWordWidth : inkWidth, moveWord ? beforeWordItalicWidth : italicWidth);
          await starts.set(BigInt(count++), BigInt(moveWord ? wordStart : position));
          size = moveWord ? wordSize : 0;
          descent = moveWord ? wordDescent : 0;
          if (moveWord) wordWidth -= wordTracking;
          else { advance -= leadingTracking; physical -= physicalTracking; }
          used = inkWidth = moveWord ? wordWidth : 0;
          portionWidth = moveWord ? wordPortionWidth : 0;
          completedWidth = moveWord ? wordCompletedWidth - wordPhysicalTracking : 0;
          wordTracking = wordPhysicalTracking = 0;
          if (!moveWord) { wordStart = position; wordWidth = wordPortionWidth = wordCompletedWidth = 0; wordSize = wordDescent = 0; }
        }
        size = Math.max(size, ascent);
        descent = Math.max(descent, below);
        if (!blank) { wordSize = Math.max(wordSize, ascent); wordDescent = Math.max(wordDescent, below); }
        used += advance;
        if (!blank) {
          wordWidth += advance; inkWidth = used;
          terminalRunStart = active?.start ?? -1;
          // Writer guess.cxx / portxt.cxx reserve Height()/12 integer twips
          // for the terminal italic text portion. This is nonpainted alignment
          // width, never a glyph advance or part of the wrapping budget.
          italicWidth = mode === "odt" && active?.italic && !image && !math
            ? Math.floor(Math.round((fontAscent + below) * 20) / 12) / 20 : 0;
        } else if (character === "\t" || (active?.start ?? -1) !== terminalRunStart && !(active?.preserveSpace && samePortion)) {
          // An isolated blank portion cannot inherit the preceding run's
          // allowance; blanks within that same text portion retain it.
          italicWidth = 0;
        }
        if (mode === "odt") {
          // Writer GetTextSize completes physical font portions in integer twips.
          // Keep that width separate from painted advances and the wrap budget.
          portionWidth += physical;
          if (!blank) wordPortionWidth += physical;
          const fittingWidth = completedWidth + Math.round(portionWidth * 20) / 20;
          if (!blank) inkWidth = fittingWidth;
          // FormatEOL leaves fitting paragraph-terminal spaces in the text
          // portion. Soft-wrap/hard-break holes and overflowing blanks keep
          // their previous ink width. A terminal tab is not an ordinary space.
          terminalWidth = character === " " && inkWidth > 0 && fittingWidth + italicWidth <= width ? fittingWidth : inkWidth;
        }
        space = blank || !!image;
      }
      previousStyle = active;
      position += bytes;
    }
  };
  for await (const bytes of text) { signal.throwIfAborted(); await consume(decoder.decode(bytes, {stream: true})); await yieldTurn(signal); }
  await consume(decoder.decode());
  await finishLine(size, descent, mode === "odt" ? terminalWidth : inkWidth);
  return {starts, count, baselines, widths, height: baseline + (writer ? previousDescent : impress ? previousDescent + 72 / 2540 : Math.max(0, previousSize * 0.5 - 5))};
}
