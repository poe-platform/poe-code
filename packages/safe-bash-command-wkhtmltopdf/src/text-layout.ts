import { createStandardFontHandle, type PdfFontHandle, type Standard14FontName } from "@poe-code/pdf-ast";
import type { HtmlControl } from "./forms.js";
import type { CssTextStyle } from "./css.js";

export interface TextRun {
  text: string;
  control?: HtmlControl;
  style: CssTextStyle;
  href?: string | undefined;
  anchors?: string[];
}

interface MeasuredRun extends TextRun {
  width: number;
}

export interface TextLine {
  runs: MeasuredRun[];
  size: number;
  height: number;
}

/** Collapse spaces across inline boundaries; wrap whole words using the PDF font's advances. */
export function* layoutTextLines(runs: TextRun[], width: number, fontName: Standard14FontName | PdfFontHandle, defaultSize: number, signal: AbortSignal): Generator<void, TextLine[]> {
  const font = typeof fontName === "string" ? createStandardFontHandle(fontName) : fontName;
  const lines: TextLine[] = [];
  let line: TextLine = { runs: [], size: 0, height: 0 };
  let lineWidth = 0;
  let word: MeasuredRun[] = [];
  let wordWidth = 0;
  let space: MeasuredRun | undefined;
  const append = (run: MeasuredRun) => {
    const previous = line.runs.at(-1);
    if (!previous?.control && !run.control && previous?.style === run.style && previous.href === run.href && !run.anchors?.length) {
      previous.text += run.text;
      previous.width += run.width;
    } else line.runs.push({ ...run });
    line.size = Math.max(line.size, run.style.fontSize ?? defaultSize);
    line.height = Math.max(line.height, run.control?.height ?? 0);
    lineWidth += run.width;
  };
  const flushLine = () => {
    lines.push(line);
    line = { runs: [], size: 0, height: 0 };
    lineWidth = 0;
  };
  const flushWord = () => {
    if (!word.length) return;
    if (line.runs.length && lineWidth + (space?.width ?? 0) + wordWidth > width) flushLine();
    if (line.runs.length && space) append(space);
    for (const run of word) append(run);
    word = [];
    wordWidth = 0;
    space = undefined;
  };
  for (const run of runs) {
    if (run.control) {
      signal.throwIfAborted();
      yield;
      flushWord();
      if (line.runs.length && lineWidth + (space?.width ?? 0) + run.control.width > width) flushLine();
      if (line.runs.length && space) append(space);
      append({ ...run, width: run.control.width });
      space = undefined;
      continue;
    }
    if (run.anchors?.length) word.push({ ...run, text: "", width: 0 });
    // Only CSS document whitespace collapses; NBSP remains part of the word,
    // including when that word spans multiple styled inline runs.
    for (const token of run.text.matchAll(/\n|[\t\f\r ]+|[^\t\n\f\r ]+/g)) {
      signal.throwIfAborted();
      yield;
      const text = token[0];
      const size = run.style.fontSize ?? defaultSize;
      if (text === "\n") {
        flushWord();
        line.size = Math.max(line.size, size);
        flushLine();
        line.size = size;
        space = undefined;
      } else if (/^[\t\f\r ]/.test(text)) {
        flushWord();
        space ??= { text: " ", style: run.style, href: run.href, width: font.widthOfTextAtSize(" ", size) };
      } else {
        let measured = 0;
        for (let offset = 0; offset < text.length; offset += 1024) {
          signal.throwIfAborted();
          yield;
          measured += font.widthOfTextAtSize(text.slice(offset, offset + 1024), size);
        }
        word.push({ text, style: run.style, href: run.href, width: measured });
        wordWidth += measured;
      }
    }
  }
  flushWord();
  if (line.runs.length || lines.length) flushLine();
  return lines;
}
