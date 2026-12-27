import { inlineLinkAt, inlineLinkText } from "./inline-links.js";
import type { PdfContentEvaluationOptions } from "../content/evaluator.js";
import { formatBidiText, textDirectionBalance } from "./bidi-text.js";
import { numericTextPart, logicalLineGeometry, logicalTextOrder, type LogicalOrderReply } from "./logical-text-order.js";
import { continuesTextFlow, textFlowBox, textFlowDirection } from "./text-flow.js";
import { type3WordOrder, type Type3Word, type Type3OrderReply } from "./type3-word-order.js";
import { PdfTextRuns, compareTextRuns, type PdfTextRunGlyph, textDirection, sameTextLine, textWordBreak, PdfTextWordSpacing, PdfTextGlyphOrder, mergeBBox, mergeWordBBox, PdfTextGlyphNormalizer, transformTextGlyph } from "./text-glyphs.js";
import type {
  PdfDisplayList,
  PdfLinkAnnotation,
  PdfExtractedPage,
  PdfPlacedGlyph,
  PdfTextBlock,
  PdfTextLine,
  PdfTextWord,
} from "../ast.js";

export interface ExtractTextOptions extends Pick<PdfContentEvaluationOptions, "maxFormDepth"> {
  /** Apply a page quarter-turn and origin translation before grouping text. */
  readonly textTransform?: readonly [number, number, number, number, number, number];
  /** Keep literal space glyphs for HTML/XML conversion. */
  readonly preserveSpaces?: boolean;
  /** Keep individually reversed character words for bounding-box output. */
  readonly splitReversedGlyphs?: boolean;
  /** Keep drawing order when the output applies the glyph reflection itself. */
  readonly preserveMirroredOrder?: boolean;
  /** Omit invisible and clipping-only text (PDF rendering modes 3 and 7). */
  readonly discardInvisible?: boolean | undefined;
  readonly mode?: "logical" | "layout" | "raw" | "bbox" | undefined;
  readonly rejoinHyphens?: boolean | "soft" | undefined;
  readonly discardDiagonal?: boolean | undefined;
  readonly clipText?: boolean | undefined;
  /** Discard characters whose baseline advance lies outside these page bounds. */
  readonly pageBounds?: readonly [number, number, number, number] | undefined;
  /** Gap that inserts a word space, as a fraction of the preceding glyph height. */
  readonly wordBreakThreshold?: number | undefined;
  readonly colSpacing?: number | undefined;
  readonly fixedPitch?: number | undefined;
  readonly lineSpacing?: number | undefined;
  /** Append bracketed URIs at annotation boundaries in plain text output. */
  readonly inlineLinks?: readonly PdfLinkAnnotation[] | undefined;
}

export function extractPageFromDisplayList(
  displayList: PdfDisplayList,
  options: ExtractTextOptions = {}
): PdfExtractedPage {
  const glyphs: PdfPlacedGlyph[] = [];
  const normalizer = new PdfTextGlyphNormalizer(options);
  for (const glyph of displayList.glyphs) for (const normalized of normalizer.push(transformTextGlyph(glyph, options.textTransform))) glyphs.push(normalized);
  for (const normalized of normalizer.finish()) glyphs.push(normalized);
  if (glyphs.length === 0) {
    return {
      pageIndex: displayList.pageIndex,
      width: displayList.width,
      height: displayList.height,
      blocks: [],
      tables: [],
    };
  }

  const lines: PdfTextLine[] = [];
  const type3 = options.wordBreakThreshold === undefined && options.mode !== "raw" && glyphs.some(g => g.type3FontSize !== undefined) && glyphs.every(g => !g.vertical && g.matrix[0] > 0 && g.matrix[1] === 0);
  if (type3) {
    const pool: Type3Word[] = [], words: PdfTextWord[] = [];
    let current: PdfPlacedGlyph[] = [], baseline = 0;
    const flushWord = () => {
      if (!current.length) return;
      let bbox = current[0]!.bbox;
      for (const g of current) bbox = mergeBBox(bbox, g.bbox);
      words.push({ text: current.map(g => g.unicode).join(""), bbox, fontSize: current[0]!.type3FontSize ?? current[0]!.fontSize, fontName: current[0]!.fontName, glyphs: current });
      current = [];
    };
    const flushLine = () => {
      flushWord(); if (!words.length) return;
      let bbox = words[0]!.bbox;
      for (const w of words) bbox = mergeBBox(bbox, w.bbox);
      lines.push({ text: words.map(w => w.text).join(" "), bbox, baselineY: baseline, words: words.splice(0) });
    };
    const program = type3WordOrder(0, options.fixedPitch); let reply: Type3OrderReply;
    for (let step = program.next(); !step.done; step = program.next(reply)) {
      const request = step.value; reply = undefined;
      if (request.kind === "glyph") reply = { glyph: glyphs[request.position]!, next: request.position + 1 < glyphs.length ? request.position + 1 : -1 };
      else if (request.kind === "read") reply = [...pool[request.index]!];
      else if (request.kind === "write") pool[request.index] = [...request.word];
      else {
        if (request.lineStart) { flushLine(); baseline = glyphs[request.first]!.baselineY; }
        else if (request.wordStart) flushWord();
        for (let i = request.first; i !== request.end; i = i + 1 < glyphs.length ? i + 1 : -1) current.push(glyphs[i]!);
      }
    }
    flushLine();
  } else {
  const order = new PdfTextGlyphOrder(options.preserveMirroredOrder);
  for (const glyph of glyphs) order.observe(glyph);
  const runs = new PdfTextRuns(options.preserveMirroredOrder);
  const runGlyphs = glyphs.map(glyph => ({ ...glyph, ...runs.push(glyph) }));
  const sortedGlyphs = options.mode === "raw" ? runGlyphs : runGlyphs
    .filter(g => !textDirection(g, options.preserveMirroredOrder).diagonal || (g.unicode !== " " && g.unicode !== "\t"))
    .sort((a, b) => order.compare(a, b));

  const lineGlyphGroups: PdfTextRunGlyph[][] = [];
  let previousNonSpace: PdfPlacedGlyph | undefined;
  for (const g of sortedGlyphs) {
    const previous = previousNonSpace;
    if (g.unicode !== " " && g.unicode !== "\t") previousNonSpace = g;
    const lastGroup = lineGlyphGroups[lineGlyphGroups.length - 1];
    if (!lastGroup) {
      lineGlyphGroups.push([g]);
      continue;
    }
    const ref = options.mode === "raw" && textDirection(g, options.preserveMirroredOrder).diagonal ? previous ?? lastGroup[0]! : lastGroup[0]!;
    // A distant large seed cannot bridge two incompatible neighboring baselines.
    if (sameTextLine(ref, g, options.mode === "raw", options.preserveMirroredOrder, options.wordBreakThreshold)
      && (!previous || sameTextLine(previous, g, options.mode === "raw", options.preserveMirroredOrder, options.wordBreakThreshold))) {
      lastGroup.push(g);
    } else {
      lineGlyphGroups.push([g]);
      if (g.unicode === " " || g.unicode === "\t") previousNonSpace = undefined;
    }
  }

  for (const group of lineGlyphGroups) {
    if (options.mode !== "raw") {
      group.sort((a, b) => compareTextRuns(a, b, options.preserveMirroredOrder));
    }
    const subLines: PdfPlacedGlyph[][] = [];
    let previous: PdfTextRunGlyph | undefined;
    for (const g of group) {
      const prev = previous;
      const space = g.unicode === " " || g.unicode === "\t";
      if (!space || options.preserveSpaces) previous = g;
      const cur = subLines[subLines.length - 1];
      if (!cur || !prev || space) {
        if (cur) cur.push(g);
        else subLines.push([g]);
        continue;
      }
      const gap = textDirection(g, options.preserveMirroredOrder).along - (textDirection(prev, options.preserveMirroredOrder).along + textDirection(prev, options.preserveMirroredOrder).advance);
      // Column spacing can combine blocks beyond the maximum inter-word gap.
      // Compact source spaces stay in their continuous run. Splitting them
      // here would turn repeated table rows into independent prose columns.
      const colSplitThreshold = Math.max(Math.abs(prev.fontSize), Math.abs(g.fontSize))
        * Math.min(options.colSpacing ?? (options.mode === 'logical' && prev.run === g.run ? 1.5 : 0.7), 1.5);
      if ((options.mode !== "raw" && prev.run !== g.run && gap < -Math.min(Math.abs(prev.fontSize), Math.abs(g.fontSize)) * 0.2) || ((options.mode === "logical" || options.mode === "layout" || options.mode === undefined) && gap > colSplitThreshold)) {
        subLines.push([g]);
      } else {
        cur.push(g);
      }
    }

    for (const subLine of subLines) {
      const sl = subLine.filter(glyph => glyph.unicode.length);
      const spacing = new PdfTextWordSpacing(options.preserveMirroredOrder);
      if (options.mode !== "raw" && options.wordBreakThreshold === undefined) for (const glyph of sl) spacing.observe(glyph);
      const words: PdfTextWord[] = [];
      let curWordGlyphs: PdfPlacedGlyph[] = [];

      const flushWord = () => {
        if (curWordGlyphs.length === 0) return;
        let wBox: [number, number, number, number] = [...curWordGlyphs[0]!.bbox];
        let text = "";
        for (const wg of curWordGlyphs) {
          wBox = mergeWordBBox(wBox, curWordGlyphs[0]!, wg);
          text += wg.unicode;
        }
        words.push({
          text,
          bbox: wBox,
          fontSize: curWordGlyphs[0]!.type3FontSize ?? curWordGlyphs[0]!.fontSize,
          fontName: curWordGlyphs[0]!.fontName,
          glyphs: curWordGlyphs,
        });
        curWordGlyphs = [];
      };

      for (const g of sl) {
        if (!options.preserveSpaces && (g.unicode === " " || g.unicode === "\t")) {
          flushWord();
          continue;
        }
        if (curWordGlyphs.length > 0) {
          const prev = curWordGlyphs[curWordGlyphs.length - 1]!;
          // Preserved source whitespace already represents this separator,
          // even when Tw/TJ adds a geometric gap on either side of it.
          const separated = options.preserveSpaces && (prev.unicode === " " || prev.unicode === "\t" || g.unicode === " " || g.unicode === "\t");
          if (!separated && (((options.mode === "bbox" || options.splitReversedGlyphs) && (textDirection(prev, options.preserveMirroredOrder).reversed || textDirection(g, options.preserveMirroredOrder).reversed))
            || textWordBreak(prev, g, options.mode === "raw", options.wordBreakThreshold, spacing.gap, words.length === 0 ? sl[0] : undefined, options.preserveMirroredOrder))) {
            flushWord();
          }
        }
        curWordGlyphs.push(g);
      }
      flushWord();

      if (words.length > 0) {
        // A leading footnote marker must not raise the layout row baseline.
        const baseline = sl.reduce((largest, glyph) => glyph.fontSize > largest.fontSize ? glyph : largest);
        let lBox: [number, number, number, number] = [...words[0]!.bbox];
        for (const w of words) {
          lBox = mergeBBox(lBox, w.bbox);
        }
        lines.push({
          text: words.map(w => w.text).join(" "),
          bbox: lBox,
          baselineY: options.mode === "layout" ? baseline.baselineY : sl[0]!.baselineY,
          words,
        });
      }
    }
  }

  }

  if (!type3 && options.mode === "logical" && lines.length > 1) {
    const assignments: number[] = [], joins: boolean[] = [];
    const primaryLR = lines.reduce((sum, line) => sum + textDirectionBalance(line.text), 0) >= 0;
    const program = logicalTextOrder(lines.length, options.colSpacing, primaryLR); let reply: LogicalOrderReply;
    for (let step = program.next(); !step.done; step = program.next(reply)) {
      const request = step.value; reply = undefined;
      if (request.kind === "line") { const line = lines[request.index]!; reply = { ...logicalLineGeometry(line.bbox, line.words[0]!.glyphs[0]!), numeric: numericTextPart(line.text), fontSize: line.words[0]?.fontSize ?? 12 }; }
      else { assignments[request.index] = request.region; joins[request.index] = request.join; }
    }
    const ordered = lines.map((line, index) => ({ line, region: assignments[index]!, join: joins[index]! }));
    ordered.sort((a, b) => a.region - b.region);
    lines.length = 0;
    for (const { line, join } of ordered) {
      const previous = lines.at(-1);
      if (join && previous) lines[lines.length - 1] = {
        text: previous.text + " " + line.text, bbox: mergeBBox(previous.bbox, line.bbox),
        baselineY: previous.baselineY, words: [...previous.words, ...line.words],
      };
      else lines.push(line);
    }
  }

  const blocks: PdfTextBlock[] = [];
function isBulletPrefixedLine(str: string): boolean {
  const trimmed = str.trimStart();
  if (trimmed.startsWith("•")) return true;
  if ((trimmed.startsWith("-") || trimmed.startsWith("*")) && trimmed.length > 1) {
    const second = trimmed[1]!;
    return second === " " || second === "\t";
  }
  return false;
}


  for (const line of lines) {
    const lineFontSize = line.words[0]?.fontSize ?? 12;
    const lineKind =
      lineFontSize >= 15
        ? "heading"
        : isBulletPrefixedLine(line.text)
          ? "list-item"
          : "paragraph";
    const prevBlock = blocks[blocks.length - 1];
    if (!prevBlock) {
      blocks.push({ kind: lineKind, bbox: [...line.bbox], lines: [line] });
      continue;
    }
    const prevLine = prevBlock.lines[prevBlock.lines.length - 1]!;
    const previousDirection = textFlowDirection(prevLine.words[0]!.glyphs[0]!, options.preserveMirroredOrder);
    const direction = textFlowDirection(line.words[0]!.glyphs[0]!, options.preserveMirroredOrder);
    const previousBox = textFlowBox(prevLine.bbox, previousDirection), box = textFlowBox(line.bbox, direction);
    const sameDirection = previousDirection.ux * direction.ux + previousDirection.uy * direction.uy > 0.85;
    const vGap = previousDirection.normal - direction.normal;
    const avgSize = prevLine.words[0]?.fontSize ?? 12;
    const sameColumn = Math.abs(box[0] - previousBox[0]) < avgSize * 5;
    const sameKind = prevBlock.kind === lineKind && (lineKind === "paragraph"
      || (options.mode !== "raw" && lineKind === "heading" && lineFontSize === prevLine.words[0]?.fontSize));
    const belowSpanningTitle = options.mode === "logical" && prevLine.bbox[0] < displayList.width / 2 - 18 && prevLine.bbox[2] > displayList.width / 2 + 18 && line.bbox[2] <= displayList.width / 2 + 18 && vGap > 0 && vGap <= avgSize * 3;
    const beside = options.mode !== "raw" && options.colSpacing !== undefined && vGap === 0
      && box[0] >= previousBox[2] && box[0] - previousBox[2] <= Math.max(avgSize, lineFontSize) * options.colSpacing;
    if (sameDirection && (belowSpanningTitle || (sameKind && (beside || ((type3 ? vGap >= 0 : vGap > 0) && vGap <= avgSize * 1.5 && sameColumn))))
      && (direction.ux === 1 || continuesTextFlow(previousBox, avgSize, box, lineFontSize))) {
      prevBlock.lines.push(line);
      blocks[blocks.length - 1] = {
        ...prevBlock,
        bbox: mergeBBox(prevBlock.bbox, line.bbox),
      };
    } else {
      blocks.push({ kind: lineKind, bbox: [...line.bbox], lines: [line] });
    }
  }

  let flowIndex = 0;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!, previous = blocks[i - 1];
    if (previous) {
      const last = previous.lines.at(-1)!, first = block.lines[0]!;
      const a = textFlowDirection(last.words[0]!.glyphs[0]!, options.preserveMirroredOrder);
      const b = textFlowDirection(first.words[0]!.glyphs[0]!, options.preserveMirroredOrder);
      // A later caption can span a centered heading and its narrower body.
      // Splitting that caption into a block must not split the existing flow.
      const previousBox = textFlowBox(last.bbox, a);
      let flowBox = textFlowBox(block.bbox, b);
      for (let j = i + 1; j < blocks.length && (flowBox[0] > previousBox[2] || flowBox[2] < previousBox[0]); j++) {
        const next = blocks[j]!, nextFirst = next.lines[0]!, previousLast = blocks[j - 1]!.lines.at(-1)!;
        const nextDirection = textFlowDirection(nextFirst.words[0]!.glyphs[0]!, options.preserveMirroredOrder);
        const nextBox = textFlowBox(next.bbox, nextDirection);
        if (b.ux * nextDirection.ux + b.uy * nextDirection.uy <= 0.85
          || !continuesTextFlow(textFlowBox(previousLast.bbox, b), previousLast.words[0]?.fontSize ?? 12, nextBox, nextFirst.words[0]?.fontSize ?? 12)) break;
        flowBox = mergeBBox(flowBox, nextBox);
      }
      if (a.ux * b.ux + a.uy * b.uy <= 0.85 || !continuesTextFlow(previousBox, last.words[0]?.fontSize ?? 12,
        flowBox, first.words[0]?.fontSize ?? 12)) flowIndex++;
    }
    blocks[i] = { ...block, flowIndex };
  }

  return {
    pageIndex: displayList.pageIndex,
    width: displayList.width,
    height: displayList.height,
    blocks,
    tables: [],
  };
}

function startsWithAsciiLower(str: string): boolean {
  if (str.length === 0) return false;
  const c = str.charCodeAt(0);
  return c >= 0x61 && c <= 0x7a;
}

export function formatExtractedPageText(
  page: PdfExtractedPage,
  options: ExtractTextOptions = {}
): string {
  const mode = options.mode ?? "logical";
  const rejoinHyphens = options.rejoinHyphens ?? true;
  const primaryLR = mode === "raw" || page.blocks.reduce((sum, block) => sum + block.lines.reduce((sum, line) => sum + textDirectionBalance(line.text), 0), 0) >= 0;

  const link = (word: PdfTextWord | undefined) => word ? inlineLinkAt(word.bbox, options) : undefined;
  const suffix = (words: readonly PdfTextWord[], next?: PdfTextWord) => !options.inlineLinks ? "" : words.map((word, i) => {
    const current = link(word);
    return current !== link(words[i + 1] ?? next) ? inlineLinkText(current) : "";
  }).join("");

  if (mode === "bbox") {
    return JSON.stringify(
      page.blocks.flatMap(b =>
        b.lines.map(l => ({
          text: l.text,
          bbox: l.bbox,
          words: l.words.map(w => ({ text: w.text, bbox: w.bbox })),
        }))
      ),
      null,
      2
    );
  }

  if (mode === "layout") {
    // Vertical-writing columns are separate reading lines, ordered right to left.
    const vertical = (line: PdfTextLine) => line.words[0]?.glyphs[0]?.vertical === true;
    const allLines = page.blocks.flatMap(b => b.lines).sort((a, b) => {
      if (vertical(a) && vertical(b)) return b.bbox[0] - a.bbox[0] || b.baselineY - a.baselineY;
      // Physical layout starts at the top edge, so mixed-size rows use the
      // font of the geometrically first line rather than the smallest font.
      return b.bbox[3] - a.bbox[3] || a.bbox[0] - b.bbox[0];
    });
    const columns = new Map<PdfTextLine, number>();
    if (!(options.fixedPitch !== undefined && options.fixedPitch > 0)) {
      const horizontal = allLines.filter(line => !vertical(line)).sort((a, b) => a.bbox[0] - b.bbox[0]);
      for (let i = 0; i < horizontal.length; i++) {
        const line = horizontal[i]!;
        let column = 0;
        for (let j = 0; j < i; j++) {
          const previous = horizontal[j]!;
          // Poppler separates disjoint columns by three characters, independent
          // of the physical gap. Overlapping extents interpolate text columns.
          const offset = line.bbox[0] > previous.bbox[2] ? previous.text.length + 3
            : previous.bbox[2] === previous.bbox[0] ? 0
            : Math.trunc((line.bbox[0] - previous.bbox[0]) / (previous.bbox[2] - previous.bbox[0]) * previous.text.length);
          column = Math.max(column, columns.get(previous)! + offset);
        }
        columns.set(line, column);
      }
    }
    const rows: PdfTextLine[][] = [];
    for (const l of allLines) {
      const lastRow = rows[rows.length - 1];
      const previous = lastRow?.at(-1);
      // A large heading cannot bridge separate small-text baselines before
      // horizontal sorting: an indent would otherwise reverse those lines.
      if (lastRow && previous && !vertical(l) && !vertical(lastRow[0]!)
        && Math.abs(lastRow[0]!.baselineY - l.baselineY) < Math.abs(lastRow[0]!.words[0]?.fontSize ?? 12) * 0.5
        && (previous.bbox[2] <= l.bbox[0] || l.bbox[2] <= previous.bbox[0]
          || Math.abs(previous.baselineY - l.baselineY) <= Math.abs(previous.words[0]?.fontSize ?? 12) * 0.5)) {
        lastRow.push(l);
      } else {
        rows.push([l]);
      }
    }
    // A tall figure can collect several lines in the same baseline band.
    // Split occupied columns and gaps beyond half the preceding font size,
    // but keep overlapping glyph fragments on the same baseline together.
    const outputRows: PdfTextLine[][] = [];
    for (const row of rows) {
      row.sort((a, b) => a.bbox[0] - b.bbox[0]);
      let outputRow: PdfTextLine[] = [];
      for (const line of row) {
        const previous = outputRow.at(-1);
        if (!previous || (previous.baselineY !== line.baselineY && (columns.size ? columns.get(line)! < columns.get(previous)! + previous.text.length : line.bbox[0] < previous.bbox[2]))
          || Math.abs(previous.baselineY - line.baselineY) > Math.abs(previous.words[0]?.fontSize ?? 12) * 0.5) {
          outputRow = [];
          outputRows.push(outputRow);
        }
        outputRow.push(line);
      }
    }
    return outputRows
      .map((row, rowIdx) => {
        if (vertical(row[0]!)) return formatBidiText(row[0]!.text, primaryLR) + suffix(row[0]!.words);
        const pitch = options.fixedPitch !== undefined && options.fixedPitch > 0 ? options.fixedPitch : 6;
        let lineStr = "", visualLength = 0;
        if (options.fixedPitch !== undefined && options.fixedPitch > 0) {
          const words = row.flatMap(seg => seg.words).sort((a, b) => a.bbox[0] - b.bbox[0]);
          for (const w of words) {
            const column = Math.max(0, Math.round(w.bbox[0] / pitch));
            if (column < visualLength) {
              lineStr += "\n";
              visualLength = 0;
            }
            const spaces = column - visualLength;
            lineStr += " ".repeat(Math.min(spaces, 80)) + formatBidiText(w.text, primaryLR);
            visualLength += Math.min(spaces, 80) + w.text.length;
          }
          lineStr += suffix(words);
        } else {
          for (const seg of row) {
            const spaces = Math.max(lineStr.length > 0 ? 1 : 0, columns.get(seg)! - visualLength);
            const uri = suffix(seg.words);
            lineStr += " ".repeat(spaces) + formatBidiText(seg.text, primaryLR) + uri;
            visualLength += spaces + seg.text.length + uri.length;
          }
        }
        let prefixNewlines = "";
        if (rowIdx > 0 && !vertical(outputRows[rowIdx - 1]![0]!)) {
          const prevY = outputRows[rowIdx - 1]![0]!.baselineY;
          const curY = row[0]!.baselineY;
          const previous = outputRows[rowIdx - 1]!.at(-1)!;
          // Poppler truncates the gap in preceding-font units and caps it at five returns.
          const fontSize = previous.words[0]?.fontSize ?? 12;
          const blankCount = options.lineSpacing !== undefined && options.lineSpacing > 0
            ? Math.max(0, Math.min(40, Math.round((prevY - curY) / options.lineSpacing) - 1))
            : Math.max(0, Math.min(4, Math.trunc((previous.baselineY - curY) / (fontSize > 0 ? fontSize : 12)) - 1));
          if (blankCount > 0) {
            prefixNewlines = "\n".repeat(blankCount);
          }
        }
        return prefixNewlines + lineStr.trimEnd();
      })
      .join("\n");
  }

  return page.blocks
    .map((b, index) => {
      let out = "", previousSuffix = "";
      for (let i = 0; i < b.lines.length; i++) {
        const line = b.lines[i]!;
        const nextWord = (b.lines[i + 1] ?? page.blocks[index + 1]?.lines[0])?.words[0];
        const lineText = mode === "raw"
          ? line.words.map((word, j) => formatBidiText(word.text, true) + suffix([word], line.words[j + 1] ?? nextWord)).join(" ")
          : line.text;
        if (i === 0) {
          out = lineText;
        } else if (continuesTextFlow(b.lines[i - 1]!.bbox, b.lines[i - 1]!.words[0]?.fontSize ?? 12, b.lines[i]!.bbox, b.lines[i]!.words[0]?.fontSize ?? 12) && rejoinHyphens && (out.endsWith("\u00ad") || (rejoinHyphens !== "soft" && out.endsWith("-"))) && (mode !== "raw" || startsWithAsciiLower(lineText))) {
          out = out.slice(0, -1) + previousSuffix + lineText;
        } else {
          out += previousSuffix + "\n" + lineText;
        }
        previousSuffix = mode === "raw" ? "" : suffix(line.words, nextWord);
      }
      out += previousSuffix;
      if (mode !== "raw") out = out.split("\n").map(line => formatBidiText(line, primaryLR)).join("\n");
      if (index === 0) return out;
      const sameFlow = b.flowIndex !== undefined && b.flowIndex === page.blocks[index - 1]!.flowIndex;
      return (mode === "raw" || sameFlow ? "\n" : "\n\n") + out;
    })
    .join("");
}
