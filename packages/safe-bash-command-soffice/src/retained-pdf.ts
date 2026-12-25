import {RetainedStoryStyleReferences} from "./retained-story-styleref.js";
import type {SofficeSnapshot} from "./retained-input.js";
import { docxParagraphBorderPaint } from "./docx-paragraph-borders.js";
import {DocxCharacterGrid, docxGridPaint, type GridGlyph} from "./docx-character-grid.js";
import {formatOdtPageField, type OdtPageField} from "./odt-page-field.js";
import type {ZipSealedArchive} from "@poe-code/office-package";
import {docxTextAlignmentRise} from "./docx-text-alignment.js";
import {footnoteTableLines} from "./docx-footnote-table.js";
import { docxGridBody, docxGridLine } from "./docx-line-grid.js";
import {dropCapCharacters, retainDropCap} from "./retained-drop-cap.js";
import {pictureContourIntervals} from "./odt-picture-contour.js";
import {docxHighlightBounds} from "./docx-highlight.js";
import { docxJustifiedSpaces } from "./docx-justified-spaces.js";
import { docxHardBlankGlyphs, docxTrackedGlyphs } from "./docx-tracked-glyphs.js";
import {docxColumnBalance} from "./docx-column-balance.js";
import { docxRotationAdvance, docxRotationMetrics } from "./docx-character-rotation.js";
import { docxEmbeddedFont, docxCursorWidth, docxFitWidth, docxTypographicSpaces } from "./docx-pdf-font.js";
import { docxFitSpacing, sameDocxRunProperties } from "./docx-run-size.js";
import { packRunBorder, unpackRunBorder, sameRunBorder, runBorderLines, docxStoryBorderLines } from "./docx-run-border.js";
import type { DocxRunBorder } from "./docx-run-border.js";
import { docxShadowColor, docxUnderlineShadow } from "./docx-shadow.js";
import {docxReliefUnderline} from "./docx-emboss.js";
import { rectanglePdfPath } from "./rectangle-pdf-path.js";
import { continuesRunKerning, runKerning } from "./pptx-kerning.js";
import {docxBidiText} from "./docx-bidi.js";
import { docxNoteSeparator, footnoteHeight, footnoteBaselines, type FootnoteLine } from "./docx-footnotes.js";
import { OdpTableBorderLines } from "./odp-cell-borders.js";
import {paragraphDoubleBorderLines} from "./paragraph-double-border.js";
import {paragraphBorderWidth, paragraphBeveledBorderLines} from "./paragraph-beveled-border.js";
import { docxRunFont, type DocxFontFamily } from "./docx-run-font.js";
import { docxMathSymbolFont } from "./docx-math-font.js";
import { docxMathFont, docxMathSize, docxMathRise, type DocxMathBox } from "./docx-math.js";
import { cosString, formatPdfNumber, serializeCosNodeBytes, serializeContentAst } from "@poe-code/pdf-ast";
import { docxShadowOffset, docxEmphasisMetrics, docxEmphasisPath, docxScript, docxPosition, odpFontMetrics, docxHighlightMetrics, docxFontHeight, docxFontAscent, docxFontDescent, docxParagraphAscent, docxDoubleUnderline, docxDoubleStrike, docxSingleStrike, docxFontStrike, docxSingleUnderline, docxSingleOverline, docxDoubleOverline } from "./docx-font-height.js";
import { docxLineAdvance, docxCompressedLineMetrics } from "./docx-line-spacing.js";
import {docxCellVerticalOffset} from "./docx-cell-vertical.js";
import { formatCounter, formatDocxCounter } from "./retained-docx-numbering.js";
import { docxPageNumberFormats, sameDocxPageSize, docxPageSizeStartsPage } from "./docx-page-size.js";
import { retainCellLines } from "./retained-cell-lines.js";
import { docxPageBorderPaint } from "./docx-page-borders.js";
import { docxTableBorderLines } from "./docx-table-borders.js";
import { nextDocxTab, docxTabLeader, docxTabLeaderSpacing, docxNumberingTabUnderlineWidth } from "./docx-tab-stops.js";
import { docxDisplayUppercase, docxSmallCaps } from "./docx-small-caps.js";
import { docxPortionTracking, docxTextTracking, docxRunWidth, docxCharacterSpacing } from "./docx-run-size.js";
import { patternUnderlineRanges, wordUnderlineRanges, docxScriptUnderlineWidth } from "./docx-underline.js";
import { docxBidiParagraph } from "./docx-bidi.js";
import {docxLigatureParagraph} from "./docx-ligatures.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import { docxColumnTextWidth } from "./docx-columns.js";
import { docxImagePdfCrop } from "./docx-image-crop.js";
import { docxStoryLayout, type DocxStoryStyle, type StoryBidiStyle } from "./docx-stories.js";
import { decodeJpegToStorage } from "@poe-code/image-ast";
import { RetainedPlainText } from "./retained-plain.js";
import { RetainedRtfText } from "./retained-rtf.js";
import { rtfPictureFrame } from "./rtf-picture-frame.js";
import { RetainedPdf } from "./retained-pdf-storage.js";
import { useTaggedPdf } from "./pdf-tags.js";
import { retainPdfImage, retainPdfImageShadow } from "./retained-pdf-image.js";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { RetainedImage, RetainedTextBlocks, RetainedTextSnapshot } from "./retained-blocks.js";
import type { RetainedSofficeContext } from "./retained-input.js";

/** Preserve Writer's wrapping and page layout while words, page content and
 * output objects live in caller storage, including arbitrarily long words. */
export async function retainTextPdf(storage: PagedStorage, text: RetainedTextBlocks, snapshot: RetainedTextSnapshot,
  title: string | { position: number; size: number } | undefined, context: RetainedSofficeContext & {readonly inputPath?: string}, filterOptions?: string, storyPageCount = 1, fieldValues?: IntegerTable, footnotePass = 0, sourceOdt?: ZipSealedArchive, styleReferences?: RetainedStoryStyleReferences, styleReferencePass = 0): Promise<{ size: number; read(): AsyncGenerator<Uint8Array> }> {
  const currentReferences = text instanceof RetainedOfficeBlocks && text.hasStoryStyleReferences
    ? new RetainedStoryStyleReferences(storage, text, snapshot, context.signal) : undefined;
  await currentReferences?.initialize();
  const storyLayout = async (...args: Parameters<typeof docxStoryLayout<SofficeSnapshot>>) => {
    const [width, height, stories, page = 1, , , , sectionPage = page] = args;
    args[2] = await styleReferences?.display(stories, page, sectionPage, width, height) ?? stories;
    return docxStoryLayout(...args);
  };
  const { signal } = context, wordBorders = new IntegerTable(storage), paintAdjustments = new IntegerTable(storage), words = new IntegerTable(storage), tabMetrics = new IntegerTable(storage), pdf = new RetainedPdf(storage, context, useTaggedPdf(filterOptions));
  // Writer's bitmap bottom origin is inclusive (height - 1 logical unit).
  // RTF geometry is in twips: invert Y and convert that unit to PDF points.
  // Apply it only when painting the bitmap, after authored frame/clip geometry.
  pdf.bitmapOriginOffset = text instanceof RetainedRtfText ? 1 / 20 : 0;
  // RTF body paint must not activate the existing ODT host rules.
  const odtGlyphOriginOffset = text instanceof RetainedRtfText ? undefined : text.bodyGlyphOriginOffset;
  const blankMappings = new Map<string, string>();
  const retainGaps = !(text instanceof RetainedPlainText);
  const paragraphSpacing = async (block: number) => {
    const spacing = await text.paragraphSpacing?.(snapshot, block);
    if (!spacing?.context?.enabled || text.addParagraphSpacing || (await text.image?.(snapshot, block))?.pagePosition) return spacing;
    // Page floats belong to a paragraph; they are not neighboring paragraphs.
    let previousBlock = block - 1, nextBlock = block + 1;
    while (previousBlock >= 0 && (await text.image?.(snapshot, previousBlock))?.pagePosition) { await yieldTurn(signal); previousBlock--; }
    while (nextBlock < snapshot.count && (await text.image?.(snapshot, nextBlock))?.pagePosition) { await yieldTurn(signal); nextBlock++; }
    const previous = previousBlock >= 0 ? await text.paragraphSpacing?.(snapshot, previousBlock) : undefined;
    const next = nextBlock < snapshot.count ? await text.paragraphSpacing?.(snapshot, nextBlock) : undefined;
    // Resolve only layout margins; editable exports retain the authored values.
    // Additive Word spacing requires both neighbors; RTF suppresses a flagged
    // paragraph's after margin even when its same-style successor is unflagged.
    return {...spacing,
      before: previous?.context?.style === spacing.context.style && (!text.addParaTableSpacing || previous.context.enabled) ? 0 : spacing.before,
      after: next?.context?.style === spacing.context.style && (!text.addParaTableSpacing || text instanceof RetainedRtfText || next.context.enabled) ? 0 : spacing.after};
  };
  let skipEmptyPages = true, exportNotes = true, notesInMargin = false, losslessImages = false, imageQuality = 80, maxImageResolution = 300;
  if (filterOptions?.trim().startsWith("{")) {
    try {
      const options = JSON.parse(filterOptions);
      const forms = options.ExportFormFields?.value ?? options.ExportFormFields;
      pdf.exportFormFields = forms === true || forms === "true";
      // Empty filter data uses the configured default; bare/nonempty exports use 80.
      if (Object.keys(options).length === 0) imageQuality = 90;
      const skip = options.IsSkipEmptyPages?.value ?? options.IsSkipEmptyPages;
      skipEmptyPages = skip !== false && skip !== "false";
      const compression = options.UseLosslessCompression;
      const lossless = compression && typeof compression === "object" ? compression.value : compression;
      losslessImages = lossless === true || lossless === "true";
      const qualityOption = options.Quality;
      const quality = qualityOption && typeof qualityOption === "object" ? qualityOption.value : qualityOption;
      const requestedQuality = typeof quality === "string" ? Number(quality) : quality;
      if (Number.isInteger(requestedQuality) && requestedQuality >= 1 && requestedQuality <= 100) imageQuality = requestedQuality;
      const margin = options.ExportNotesInMargin?.value ?? options.ExportNotesInMargin;
      notesInMargin = margin === true || margin === "true";
      const option = options.ExportNotes;
      const value = option && typeof option === "object" ? option.value : option;
      // Empty FilterData uses the configured false default; nonempty data defaults to true.
      exportNotes = Object.keys(options).length > 0 && value !== false && value !== "false";
      const placeholders = options.ExportPlaceholders?.value ?? options.ExportPlaceholders;
      pdf.exportPlaceholders = placeholders === true || placeholders === "true";
      const reduce = options.ReduceImageResolution?.value ?? options.ReduceImageResolution ?? true;
      const resolution = Number(options.MaxImageResolution?.value ?? options.MaxImageResolution ?? 300);
      maxImageResolution = (reduce === true || reduce === "true") && Number.isFinite(resolution) && resolution > 0 ? resolution : 0;
    } catch { /* Malformed filters retain the default PDF export settings. */ }
  }
  pdf.exportNotes = exportNotes;
  const paintCheckbox = async (x: number, y: number, checked: boolean, size: number, bold: boolean, italic: boolean, family?: DocxFontFamily) => {
    // Writer reserves the font-height square and insets its static mark by
    // 25 twips. Legacy fields remain page paint even with form export enabled.
    const advance = docxFontHeight(size, bold, italic, family);
    const left = x + 1.25, top = y + docxParagraphAscent(size, bold, italic, family) - 1.25;
    const side = advance - 2.5, right = left + side, bottom = top - side;
    await pdf.append(`ET\nq\n0 G\n0.1 w\n${left} ${bottom} ${side} ${side} re S\n`);
    if (checked) await pdf.append(`${left} ${top} m ${right - 0.05} ${bottom + 0.05} l S\n${left} ${bottom + 0.05} m ${right - 0.05} ${top} l S\n`);
    await pdf.append("Q\nBT\n");
    return advance;
  };
  const paintMath = async (math: DocxMathBox, x: number, mathY: number, color: string) => {
    const runSize = docxMathSize;
    for (const run of math.runs) {
      if (run.actualText) {
        await pdf.append("/Span << /ActualText ");
        await pdf.append(serializeCosNodeBytes(cosString(run.actualText)));
        await pdf.append(" >> BDC\n");
      }
      await pdf.append(`BT\n${run.scaleX ?? 1} 0 0 1 ${x + run.x * runSize} ${mathY + run.y * runSize} Tm\n`);
      await pdf.text(run.text, false, run.size * runSize, run.italic, run.symbol ? docxMathSymbolFont() : docxMathFont);
      await pdf.append("ET\n");
      if (run.actualText) await pdf.append("EMC\n");
    }
    for (const bar of math.bars) await pdf.append(`q\n${color} RG\n${runSize * (bar.thickness ?? 0.045)} w\n${x + bar.x * runSize} ${mathY + bar.y * runSize} m\n${x + (bar.x + bar.width) * runSize} ${mathY + (bar.y + (bar.rise ?? 0)) * runSize} l\nS\nQ\n`);
  };
  const retainField = async (source: number | undefined, value: string) => {
    if (source === undefined || !fieldValues) return;
    const bytes = new TextEncoder().encode(value);
    await fieldValues.set(BigInt(source * 2), BigInt(await storage.append(bytes)));
    await fieldValues.set(BigInt(source * 2 + 1), BigInt(bytes.length));
  };
  const initialSize = snapshot.count && text.pageSizeAt ? await text.pageSizeAt(snapshot, 0) : text.pageSize ?? {width: 612, height: 792};
  let currentSize = initialSize;
  let {width, height} = initialSize;
  let pageBlock = 0, bodyBlock = -1, bodyRow = -1;
  const pageBlocks = new IntegerTable(storage);
  const bodyPageEnds = text.resolveFooterSequences ? new IntegerTable(storage) : undefined;
  const initialPageNumber = (snapshot.count ? await text.pageNumberStartAt?.(snapshot, 0) : text.pageNumberStart) ?? 1;
  const pageNumbers = new IntegerTable(storage), sectionPages = new IntegerTable(storage), pageNumberFormats = new IntegerTable(storage);
  const initialPageNumberFormat = (snapshot.count ? await text.pageNumberFormatAt?.(snapshot, 0) : text.pageNumberFormat) ?? initialSize.pageNumberFormat ?? "decimal";
  let pageNumberFormat = initialPageNumberFormat;
  let sectionIndex = initialSize.sectionIndex ?? 0, sectionStart = 1;
  let stories = text.sectionStories ? await text.sectionStories(sectionIndex) : text.stories;
  // DOCX section letters repeat; explicit switches and other formats do not.
  const formatPageField = (number: number, format: string | undefined, field?: OdtPageField) => stories?.headerFontMetrics && format === undefined
    ? formatDocxCounter(number, pageNumberFormat) : formatOdtPageField(number, storyPageCount, format ?? pageNumberFormat, field);
  let pageBorders = await text.sectionPageBorders?.(sectionIndex) ?? text.pageBorders;
  let pageNumber = initialPageNumber, lineNumber = initialSize.lineNumbering?.start ?? 0;
  let hasPageFields = false;
  let skippedEmptyPages = 0;
  let page = 1, layout = await storyLayout(width, height, stories, 1, storyPageCount, pageNumber, currentSize.margins, 1, pageNumberFormat, signal);
  docxGridBody(layout, currentSize.lineGrid);
  let {contentWidth, left} = layout;
  const footnoteNumbers = text.renumberFootnotes ? new IntegerTable(storage) : undefined;
  let changedFootnotes = false, pageFootnoteCount = 0;
  let y = layout.top, column = 0, previousAfter = 0, previousLeading = 0, pageNotes: FootnoteLine<RetainedImage>[] = [];
  let pendingParagraphBorder: {bottom: number; finish: (joined: boolean) => Promise<void>} | undefined;
  let frameY = 0;
  let imageAdvance = 0, imageLineHeight = 0, imageLineAscent = 0, imageParagraphTop = 0, imageLineOffset = 0;
  const physicalColumn = () => stories?.columnRtl ? (stories.columnCount ?? 1) - 1 - column : column;
  const columnLeft = (index = physicalColumn()) => left + (layout.columns?.[index]?.left
    ?? index * (contentWidth + (stories?.columnGap ?? 0)));
  const storyImages = new Map<string, NonNullable<Awaited<ReturnType<typeof retainPdfImage>>>>();
  const bodyBottom = () => layout.bottom + (pageNotes.length ? footnoteHeight(pageNotes) + 10 : 0);
  const finishColumnNotes = async () => {
    const left = columnLeft();
    const first = pageNotes[0], last = pageNotes.at(-1);
    const trailingLeading = last && typeof last !== "string" ? last.leading ?? 0 : 0;
    if (first && typeof first !== "string" && first.separatorHeight) {
      const rule = docxNoteSeparator(left, contentWidth, layout.bottom + footnoteHeight(pageNotes) - trailingLeading, first.separatorHeight);
      await pdf.append(`q\n0 g 0 G 0.1 w\n${rule.x} ${rule.y} ${rule.width} ${rule.height} re B\nQ\n`);
    }
    const noteBaselines = footnoteBaselines(pageNotes, layout.bottom);
    const paintNotes: FootnoteLine<RetainedImage>[] = [], baselines: number[] = [];
    for (const [index, line] of pageNotes.entries()) {
      const top = noteBaselines[index]!;
      if (typeof line === "string" || !line.table) {paintNotes.push(line); baselines.push(top); continue;}
      const table = line.table;
      for (const border of docxTableBorderLines(table.borders, left, top, table.widths.reduce((sum, n) => sum + n, 0), line.height - (table.last ? table.borders.bottom?.width ?? 0 : 0), table.widths.length, table.first, table.last, table.widths)) {
        signal.throwIfAborted();
        await pdf.append(`q\n${border.stroke.r} ${border.stroke.g} ${border.stroke.b} RG\n${border.strokeWidth} w\n0 J\n[${border.dashArray.join(" ")}] ${border.dashPhase} d\n${border.x1} ${border.y1} m ${border.x2} ${border.y2} l S\nQ\n`);
      }
      for (const cell of footnoteTableLines(table, top)) {
        const line = cell.line;
        paintNotes.push(typeof line === "string" ? line : {...line, runs: line.runs.map(run => ({...run, x: run.x + cell.x})),
          ...(line.bidiSpan ? {bidiSpan: {...line.bidiSpan, x: line.bidiSpan.x + cell.x}} : {})});
        baselines.push(cell.baseline);
      }
    }
    for (const [index, line] of paintNotes.entries()) if (typeof line !== "string")
      for (const border of docxStoryBorderLines(line, left, baselines[index]!)) {
        signal.throwIfAborted();
        await pdf.append(`q\n${border.stroke.r} ${border.stroke.g} ${border.stroke.b} RG\n${border.strokeWidth} w\n${border.style === "dashed" ? "[8 2.5] 0 d\n0 J\n" : border.style === "dotted" ? "[0.5 1] 0 d\n0 J\n" : ""}${border.x1} ${border.y1} m ${border.x2} ${border.y2} l S\nQ\n`);
      }
    let noteBidi: ReturnType<typeof docxBidiText<StoryBidiStyle>>;
    for (const [index, line] of paintNotes.entries()) {
      // Keep one pending span per painted line. Gaps and line wraps end it;
      // formatting changes within the same hyperlink only extend its bounds.
      let link: {uri: {position: number; size: number}; rect: [number, number, number, number]} | undefined;
      const finishLink = async () => {
        if (link) await pdf.link(link.uri, link.rect);
        link = undefined;
      };
      const selection = async (uri: {position: number; size: number} | undefined, rect: readonly number[]) => {
        if (link?.uri.position !== uri?.position || link?.uri.size !== uri?.size) await finishLink();
        if (!uri) return;
        if (link) link.rect = [Math.min(link.rect[0], rect[0]!), Math.min(link.rect[1], rect[1]!), Math.max(link.rect[2], rect[2]!), Math.max(link.rect[3], rect[3]!)];
        else link = {uri, rect: [rect[0]!, rect[1]!, rect[2]!, rect[3]!]};
      };
      if (typeof line !== "string" && line.bidi) noteBidi = docxBidiText(line.bidi.text, line.bidi.styles.map(style => ({...style, uri: style.storyHref})), false, signal, line.bidi.direction, line.bidi.paragraphFont, true, true);
      if (typeof line !== "string" && line.bidiSpan && noteBidi) {
        const span = line.bidiSpan, shaped = noteBidi.line(span.start, span.end, span.width, new Map(span.tabPositions));
        await pdf.append("BT\n");
        await pdf.shapedLine(shaped, left + span.x, baselines[index]!, line.direction === "ltr" ? text.bodyTextOriginOffset ?? 0 : 0, line.direction === "ltr" && !!text.bodyTextOriginOffset && shaped.glyphs.some(glyph => !!glyph.bidiOriginOffset)
          && shaped.glyphs.every(glyph => !glyph.bidiOriginOffset || [...glyph.unicode].every(char => char >= "א" && char <= "ת")), selection);
        await pdf.append("ET\n");
      }
      // Only an ordinary isolated note span follows drawTextLine's local text frame.
      // Common selections, tabs, controls and transformed runs keep their own origins.
      const ordinaryUnderlineLine = typeof line !== "string" && line.direction === "ltr" && !line.bidiSpan
        && line.runs.every(run => "text" in run && run.tabWidth === undefined);
      for (const [runIndex, run] of (typeof line === "string" ? [{text: line, x: 0}] : line.runs).entries()) {
        if (!("text" in run)) {
          await finishLink();
          await paintImage({...run.image, width: run.width, height: run.height}, left + run.x, baselines[index]! + run.height + 0.05);
          continue;
        }
        const style: DocxStoryStyle = run, scale = (style.horizontalScale ?? 100) / 100, size = style.size ?? 11, baseline = baselines[index]! + (style.baselineRise ?? 0);
        // Writer applies one 720dpi device pixel to LTR text after layout.
        const paintX = left + run.x + (typeof line !== "string" && line.direction === "ltr" && !style.rotation ? text.bodyTextOriginOffset ?? 0 : 0);
        const rotation = style.rotation ? docxRotationMetrics(docxRotationAdvance(run.text, style), style) : undefined;
        if (rotation) await pdf.append(`q\n0 1 -1 0 ${left + run.x + rotation.fontAscent + baseline} ${baseline - rotation.descent - left - run.x} cm\n`);
        const spacing = docxCharacterSpacing(style.characterSpacing, size);
        const trackingWidth = docxTextTracking(run.text, spacing);
        if (style.highlight) {
          const {ascent, descent: portionDescent} = style.position === undefined
            ? docxHighlightMetrics(style.escapementSize ?? size, !!style.bold, !!style.italic, style.fontFamily)
            : docxPosition(style.position, size, !!style.bold, !!style.italic, style.fontFamily);
          const descent = portionDescent - (style.position === undefined ? 0 : 0.05);
          const portionBaseline = style.position !== undefined || style.escapementSize !== undefined ? baselines[index]! : baseline;
          const width = docxRunWidth(run.text, style.layoutSize ?? size, !!style.bold, !!style.italic, style.fontFamily) * scale + trackingWidth;
          const highlight = style.highlight;
          const color = typeof highlight === "string" ? [0, 2, 4].map(offset => parseInt(highlight.slice(offset, offset + 2), 16) / 255).join(" ") : "1 1 0";
          await pdf.append(`q\n${color} rg\n${left + run.x} ${portionBaseline - descent} ${width} ${ascent + descent} re f\nQ\n`);
        }
        const color = style.color ?? "000000";
        const rgb = [0, 2, 4].map(offset => Number.parseInt(color.slice(offset, offset + 2), 16) / 255).join(" ");
        await pdf.append("q\nBT\n");
        await pdf.append(`${style.outline && !style.emboss && !style.imprint ? `2 Tr\n0.25 w\n${rgb} RG\n1 1 1` : (style.emboss || style.imprint) && rgb === "0 0 0" ? "1 1 1" : rgb} rg\n`);
        const paint = async (offset = 0) => {
          await pdf.append(`${scale} 0 0 1 ${paintX + offset} ${baseline - offset} Tm\n`);
          // PDF character spacing uses text space; keep authored tracking in page points.
          if (spacing) await pdf.append(`${spacing / scale} Tc\n`);
          let advance = 0, previous = "";
          for (const value of style.layoutSize === undefined && !rotation && !spacing && !style.emphasis ? [run.text] : run.text) {
            const correction = previous ? docxPortionTracking(previous, value[0]!, spacing) - spacing : 0;
            if (correction) await pdf.append(`[${formatPdfNumber(-correction * 1000 / size / scale)}] TJ\n`);
            const painted = await pdf.text(value, !!style.bold, size, style.italic, style.fontFamily, 0, undefined, !!stories?.headerFontMetrics);
            // Keep layout advances and decoration lengths separate from PDF paint widths.
            let width = rotation ? docxRotationAdvance(value, {...style, horizontalScale: 100, characterSpacing: 0}) : style.layoutSize === undefined ? 0 : docxRunWidth(value, style.layoutSize, !!style.bold, !!style.italic, style.fontFamily);
            if (!rotation && style.layoutSize === undefined)
              for (const character of value) width += docxRunWidth(character, size, !!style.bold, !!style.italic, style.fontFamily);
            if (rotation || style.layoutSize !== undefined || spacing || style.emphasis) await pdf.append(`[${formatPdfNumber((painted - width) * 1000 / size)}] TJ\n`);
            advance += width * scale;
            previous = value.slice(-1);
          }
          return advance + trackingWidth;
        };
        if (style.shadow && !style.emboss && !style.imprint) {
          const shadow = docxShadowColor(color);
          await pdf.append(`ET\n/Artifact << /ActualText <> >> BDC\nq\n${shadow} ${shadow} ${shadow} rg\nBT\n0 Tr\n`);
          await paint(docxShadowOffset(size, !!style.bold, !!style.italic, style.fontFamily));
          await pdf.append("ET\nQ\nEMC\nBT\n");
        }
        if (style.emboss || style.imprint) {
          const relief = rgb === "0 0 0" || rgb === "1 1 1" ? "0 0 0" : "0.7529411764705882 0.7529411764705882 0.7529411764705882";
          await pdf.append(`ET\n/Artifact << /ActualText <> >> BDC\nq\n${relief} rg\nBT\n`);
          // Shift the text origin itself: an outer translation rounds differently
          // in font rasterizers at high resolution. Both passes share all advances.
          await paint(style.imprint ? -0.3 : 0.3);
          await pdf.append("ET\nQ\nEMC\nBT\n");
        }
        const advance = await paint();
        await pdf.append("ET\n");
        if (style.storyHref) {
          const ascent = docxParagraphAscent(size, style.bold, style.italic, style.fontFamily);
          const height = docxFontHeight(size, style.bold, style.italic, style.fontFamily);
          await selection(style.storyHref, rotation
            ? [left + run.x, baseline - rotation.descent, left + run.x + rotation.width, baseline + rotation.ascent]
            : [paintX, baseline + ascent - height, paintX + (("tabWidth" in run ? run.tabWidth : undefined) ?? advance), baseline + ascent]);
        } else await finishLink();
        if (style.emphasis) {
          let x = left + run.x, previous = "";
          for (const character of run.text) {
            if (previous) x += docxPortionTracking(previous, character, spacing) - spacing;
            signal.throwIfAborted();
            const segments = docxEmphasisPath(character, style.emphasis, x, baseline, size, !!style.bold, !!style.italic, style.fontFamily, scale);
            if (segments.length) {
              let path = "";
              for (const segment of segments) {
                if (segment.kind === "move") path += `${segment.x} ${segment.y} m\n`;
                else if (segment.kind === "line") path += `${segment.x} ${segment.y} l\n`;
                else if (segment.kind === "cubic") path += `${segment.x1} ${segment.y1} ${segment.x2} ${segment.y2} ${segment.x} ${segment.y} c\n`;
                else if (segment.kind === "close") path += "h\n";
              }
              await pdf.append(`${rgb} rg\n${path}f*\n`);
            }
            x += docxRunWidth(character, size, !!style.bold, !!style.italic, style.fontFamily) * scale + spacing;
            previous = character;
          }
        }
        const previous = typeof line === "string" ? undefined : line.runs[runIndex - 1];
        const next = typeof line === "string" ? undefined : line.runs[runIndex + 1];
        const localUnderline = ordinaryUnderlineLine
          && previous && "text" in previous && !previous.underline && next && "text" in next && !next.underline
          && (style.underline === 1 || style.underline === 5 || style.underline === 6)
          && !style.noteLabel && !style.rotation && !style.outline
          && !style.characterSpacing && !style.autoKerning && !style.layoutSize && !style.escapementSize
          && !style.baselineRise && !style.position && !style.border && !style.smallCaps && !style.emphasis
          && (style.horizontalScale ?? 100) === 100 && [...run.text].every(character => character > " " && character <= "~");
        const underlineX = localUnderline ? 0 : left + run.x, underlineBaseline = localUnderline ? 0 : baseline;
        if (localUnderline) await pdf.append(`q\n1 0 0 1 ${paintX} ${baseline} cm\n`);
        if (style.shadow) {
          await pdf.append(serializeContentAst(docxUnderlineShadow(style, underlineX, underlineX + (("tabWidth" in run ? run.tabWidth : undefined) ?? advance + (run.text.includes("\u00a0") ? 0 : Math.min(0, spacing))), underlineBaseline, size)));
          await pdf.append("\n");
        }

        const underlinePaint = style.underlineColor ? [0, 2, 4].map(i => parseInt(style.underlineColor!.slice(i, i + 2), 16) / 255).join(" ") : rgb;
        if (typeof style.underline === "number" && style.underline >= 4 || (style.underline === true || style.underline === 1) && style.outline) {
          await pdf.append(`${underlinePaint} RG\n`);
          for (const [start, end] of patternUnderlineRanges(run.text, value => docxRunWidth(value, style.layoutSize ?? size, !!style.bold, !!style.italic, style.fontFamily, style.autoKerning) * scale, spacing))
            await pdf.patternUnderline(style.underline === true ? 1 : style.underline!, underlineX + start, underlineX + (style.noteLabel ? Math.trunc(end * 10 + 1e-9) / 10 : end), underlineBaseline, size, !!style.bold, !!style.italic, style.fontFamily);
        } else if (style.underline) {
          const single = style.underline === 2 ? undefined : docxSingleUnderline(size, !!style.bold, !!style.italic, style.fontFamily);
          const metrics = single ? {width: single.width, offsets: [-single.offset]} : docxDoubleUnderline(size, !!style.bold, !!style.italic, style.fontFamily);
          const ranges = style.underline === 3 ? wordUnderlineRanges(run.text, value => docxRunWidth(value, style.layoutSize ?? size, !!style.bold, !!style.italic, style.fontFamily, style.autoKerning) * scale + value.length * spacing) : [[0, ("tabWidth" in run ? run.tabWidth : undefined) ?? advance + (run.text.includes("\u00a0") ? 0 : Math.min(0, spacing))]];
          for (const [start, end] of ranges) for (const offset of metrics.offsets) {
            if ((style.emboss || style.imprint) && (style.underline === 1 || style.underline === true)) {
              await pdf.append(serializeContentAst([docxReliefUnderline(underlineX + start!, underlineX + end!, underlineBaseline + offset, metrics.width, style.color, style.underlineColor, style.imprint ? -0.3 : 0.3)]));
              await pdf.append("\n");
            }
            else await pdf.append(`${underlinePaint} RG\n${metrics.width} w\n${underlineX + start!} ${underlineBaseline + offset} m ${underlineX + (style.noteLabel ? Math.trunc(end! * 10 + 1e-9) / 10 : end!)} ${underlineBaseline + offset} l S\n`);
          }
        }
        if (localUnderline) await pdf.append("Q\n");
        if (style.strike) {
          const single = style.strike === "double" ? undefined : (typeof line !== "string" && line.fontStrike === false ? docxSingleStrike : docxFontStrike)(size, !!style.bold, !!style.italic, style.fontFamily, undefined, style.strike === "bold");
          const metrics = single ? {width: Math.round(single.width * 20) / 20, offsets: [Math.round(single.offset * 20) / 20]} : docxDoubleStrike(size, !!style.bold, !!style.italic, style.fontFamily);
          const ranges = style.strikeWords ? wordUnderlineRanges(run.text, value => docxRunWidth(value, style.layoutSize ?? size, !!style.bold, !!style.italic, style.fontFamily, style.autoKerning) * scale + value.length * spacing) : [[0, advance]];
          const local = style.noteLabel && !!single;
          if (local) await pdf.append(`q\n1 0 0 1 ${paintX} ${baseline} cm\n`);
          for (const [start, end] of ranges) for (const offset of metrics.offsets) {
            const x = local ? 0 : left + run.x, y = (local ? 0 : baseline) + offset;
            await pdf.append(`${rgb} RG\n${metrics.width} w\n${x + start!} ${y} m ${x + (local ? start! + Math.trunc(Math.round((end! - start!) * 120) / 12) / 10 : end!)} ${y} l S\n`);
          }
          if (local) await pdf.append("Q\n");
        }
        await pdf.append(rotation ? "Q\nQ\n" : "Q\n");
      }
      await finishLink();
    }
    pageNotes = [];
  };
  // Each section owns a column region; retain its lowest cursor when columns advance.
  let columnTop = layout.top, columnBottom = layout.top;
  const finishColumnSeparators = async () => {
    if (stories?.columnSeparator) {
      const bottom = Math.max(layout.bottom, Math.min(columnBottom, y) + layout.baselineInset);
      const top = columnTop + layout.baselineInset;
      for (let boundary = 1; boundary < (stories.columnCount ?? 1) && bottom < top; boundary++) {
        signal.throwIfAborted();
        const x = columnLeft(boundary) - (layout.columns?.[boundary]?.marginLeft ?? (stories.columnGap ?? 0) / 2);
        await pdf.append(`q\n0 g 0 G 0.1 w\n${x} ${bottom} 0.1 ${top - bottom} re B\nQ\n`);
      }
    }
  };
  const paintImage = async (image: RetainedImage, imageLeft: number, imageTop: number) => {
    const retained = await retainPdfImage(storage, image, signal, losslessImages, imageQuality, maxImageResolution);
    if (!retained) throw new Error("Invalid referenced DOCX image");
    if (retained.jpeg && retained.position === image.position) await decodeJpegToStorage({size: retained.size, read: (offset, length) => storage.read(retained.position + offset, length)}, storage, signal);
    const paint = async () => {
      if (pdf.tags) await pdf.append(await pdf.tags.begin("Figure", image.alt));
      const contour = image.pagePosition?.contour;
      const frameClip = text instanceof RetainedRtfText && !image.crop?.some(value => value !== 0)
        ? rtfPictureFrame(imageLeft, imageTop - image.height, image.width, image.height, height) : undefined;
      if (frameClip) await pdf.append(`q\n${frameClip.x} ${frameClip.y} ${frameClip.width} ${frameClip.height} re\nW n\n`);
      if (contour) {
        // Keep the image underneath its outline. Empty automatic contours
        // need a zero-area path: closing a path without a current point is invalid.
        await pdf.append(`q\n${contour.map((point, index) => `${formatPdfNumber(imageLeft + point.x)} ${formatPdfNumber(imageTop - point.y)} ${index ? "l" : "m"}`).join("\n") || "0 0 m"}\nh W* n\n`);
      }
      await pdf.image(retained, {
        x: imageLeft + (image.flipHorizontal ? image.width : 0),
        y: image.flipVertical ? imageTop : imageTop - image.height,
        width: image.flipHorizontal ? -image.width : image.width,
        height: image.flipVertical ? -image.height : image.height,
        rotation: image.rotation ?? 0
      }, docxImagePdfCrop(image), image.opacity, image.frameBorders, image.frameShadow, image.framePadding, image.drawShadow, image.drawGlow);
      if (contour) await pdf.append("Q\n");
      if (frameClip) await pdf.append("Q\n");
      if (pdf.tags) await pdf.append(pdf.tags.end());
    };
    if (image.pagePosition?.behindText) {
      if (pdf.tags) await pdf.append(pdf.tags.end());
      await pdf.behindText(paint);
    } else await paint();
  };
  // Index explicit page anchors before pagination, including pictures authored
  // after their target page. Keep only block links in caller-owned storage.
  let pageImages: IntegerTable | undefined, nextPageImage: IntegerTable | undefined;
  let hasTopAndBottomPictures = false, hasSideWrappingPictures = false;
  for (let block = snapshot.count - 1; text.image && block >= 0; block--) {
    await yieldTurn(signal);
    const position = (await text.image(snapshot, block))?.pagePosition;
    hasTopAndBottomPictures ||= !!position?.wrapTopAndBottom;
    hasSideWrappingPictures ||= !!(position?.wrapBothSides || position?.wrapLeft || position?.wrapRight || position?.wrapDynamic);
    const pageNumber = position?.pageNumber;
    if (pageNumber === undefined) continue;
    pageImages ??= new IntegerTable(storage);
    nextPageImage ??= new IntegerTable(storage);
    await nextPageImage.set(BigInt(block), await pageImages.get(BigInt(pageNumber)) ?? 0n);
    await pageImages.set(BigInt(pageNumber), BigInt(block + 1));
  }
  const floatingPictures = new IntegerTable(storage);
  let floatingPictureCount = 0;
  const retainFloatingPicture = async (image: RetainedImage, x: number, top: number) => {
    const bytes = new TextEncoder().encode(JSON.stringify({image, x, top}));
    await floatingPictures.set(BigInt(floatingPictureCount * 2), BigInt(await storage.append(bytes)));
    await floatingPictures.set(BigInt(floatingPictureCount * 2 + 1), BigInt(bytes.length));
    floatingPictureCount++;
  };
  const finishPage = async () => {
    await pendingParagraphBorder?.finish(false);
    pendingParagraphBorder = undefined;
    await currentReferences?.finishPage(stories, page, page + 1 - sectionStart);
    if (pdf.tags) await pdf.append(pdf.tags.end());
    await finishColumnSeparators();
    await finishColumnNotes();
    // Unassigned floating pictures stay on the anchor's page. Resolve their
    // paint layer after all text; pending placements stay in paged storage.
    for (let index = 0; index < floatingPictureCount; index++) {
      await yieldTurn(signal);
      const position = Number(await floatingPictures.get(BigInt(index * 2)));
      const size = Number(await floatingPictures.get(BigInt(index * 2 + 1)));
      const {image, x, top} = JSON.parse(new TextDecoder().decode(await storage.read(position, size))) as {image: RetainedImage; x: number; top: number};
      await paintImage(image, x, top);
      if (image.uri) await pdf.link(image.uri, [x, top - image.height, x + image.width, top]);
    }
    floatingPictureCount = 0;
    for (let entry = await pageImages?.get(BigInt(page)); entry; entry = await nextPageImage!.get(entry - 1n)) {
      await yieldTurn(signal);
      const image = (await text.image!(snapshot, Number(entry - 1n)))!;
      await paintImage(image, image.pagePosition!.x, height - image.pagePosition!.y);
    }
    for (const line of docxPageBorderPaint(pageBorders, width, height, currentSize.margins ?? stories?.margins)) {
      signal.throwIfAborted();
      if (line.fill) {
        await pdf.append(`q\n0 0 0 rg\n${line.x} ${line.y} ${line.width} ${line.height} re f\nQ\n`);
        continue;
      }
      await pdf.append(`q\n${line.stroke.r} ${line.stroke.g} ${line.stroke.b} RG\n${line.strokeWidth} w\n0 J\n[${line.dashArray.join(" ")}] 0 d\n${line.x1} ${line.y1} m\n${line.x2} ${line.y2} l\nS\nQ\n`);
    }
    if (bodyPageEnds && bodyBlock >= 0) {
      await bodyPageEnds.set(BigInt(page * 2), BigInt(bodyBlock + 1));
      await bodyPageEnds.set(BigInt(page * 2 + 1), BigInt(bodyRow + 1));
    }
    bodyBlock = -1; bodyRow = -1;
    await pageNumbers.set(BigInt(page), BigInt(pageNumber));
    await pageNumberFormats.set(BigInt(page), BigInt(Math.max(0, docxPageNumberFormats.indexOf(pageNumberFormat))));
    await pageBlocks.set(BigInt(page), BigInt(pageBlock));
    await sectionPages.set(BigInt(page), BigInt(page + 1 - sectionStart));
    await pdf.finishPage((snapshot.count ? await text.notesPageSizeAt?.(snapshot, pageBlock) : undefined) ?? {width, height});
    layout = await storyLayout(width, height, stories, ++page, storyPageCount, ++pageNumber, currentSize.margins, page + 1 - sectionStart, pageNumberFormat, signal);
    docxGridBody(layout, currentSize.lineGrid);
    ({contentWidth, left} = layout);
    y = layout.top; columnTop = layout.top; columnBottom = layout.top; column = 0; previousAfter = 0; previousLeading = 0; pageFootnoteCount = 0;
    if (currentSize.lineNumbering?.restart === "newPage") lineNumber = 0;
  };
  const nextColumn = async () => {
    await pendingParagraphBorder?.finish(false);
    pendingParagraphBorder = undefined;
    columnBottom = Math.min(columnBottom, y);
    if (column + 1 < (stories?.columnCount ?? 1)) { await finishColumnNotes(); column++; contentWidth = layout.columns?.[physicalColumn()]?.width ?? layout.contentWidth; y = columnTop; previousAfter = 0; previousLeading = 0; }
    else await finishPage();
  };
  // Reverse measurement accumulates each chain once in caller storage. Oversized
  // chains still take linear work and never retry pagination.
  const keeps = new IntegerTable(storage), frameHeights = new IntegerTable(storage), frameAnchors = new IntegerTable(storage);
  const balanceLines = new IntegerTable(storage), balanceHeads = new IntegerTable(storage), balanceDisabled = new IntegerTable(storage);
  let balanceCount = 0, balanceCursor = 0, balanceHeight: number | undefined, balanceUsed = 0;
  let hasBalance = false;
  const lastSection = snapshot.count ? (await text.pageSizeAt?.(snapshot, snapshot.count - 1))?.sectionIndex ?? 0 : 0;
  // Retained RTF snapshots use their first block as the section ID, not zero.
  for (let index = sectionIndex; !hasBalance && index <= lastSection; index++) {
    signal.throwIfAborted();
    hasBalance ||= !!(await text.sectionStories?.(index))?.balanceColumns;
  }

  for (const measuring of hasBalance || text.hasKeepNext || text.hasKeepLines || text.hasAlignedTextFrames ? [true, false] : [false]) {
  sectionIndex = initialSize.sectionIndex ?? 0; sectionStart = 1;
  stories = text.sectionStories ? await text.sectionStories(sectionIndex) : text.stories;
  pageBorders = await text.sectionPageBorders?.(sectionIndex) ?? text.pageBorders;
  currentSize = initialSize;
  ({width, height} = initialSize);
  pageBlock = 0;
  pageNumber = initialPageNumber;
  pageNumberFormat = initialPageNumberFormat;
  layout = await storyLayout(width, height, stories, 1, storyPageCount, pageNumber, currentSize.margins, page + 1 - sectionStart, pageNumberFormat, signal);
  docxGridBody(layout, currentSize.lineGrid);
  ({contentWidth, left} = layout);
  y = layout.top; columnTop = layout.top; columnBottom = layout.top;
  let paragraphPictures = -1;
  for (let block = measuring ? snapshot.count - 1 : 0; measuring ? block >= 0 : block < snapshot.count; block += measuring ? -1 : 1) {
    const frame = await text.textFrame?.(snapshot, block);
    const alignedFrame = frame?.verticalAlign === "middle" || frame?.verticalAlign === "bottom";
    const keepNext = text.hasKeepNext && await text.keepNext?.(snapshot, block);
    const keepLines = text.hasKeepLines && await text.keepLines?.(snapshot, block);
    if (measuring && !hasBalance && !(alignedFrame || keepLines || keepNext || block > 0 && await text.keepNext?.(snapshot, block - 1))) continue;
    signal.throwIfAborted();
    const dimensions = await text.pageSizeAt?.(snapshot, block);
    const numberStart = await text.pageNumberStartAt?.(snapshot, block);
    if (dimensions && (measuring ? !sameDocxPageSize(dimensions, currentSize) : docxPageSizeStartsPage(currentSize, dimensions))) {
      if (!measuring && (y !== layout.top || column)) await finishPage();
      currentSize = dimensions;
      ({width, height} = dimensions);
      layout = await storyLayout(width, height, stories, page, storyPageCount, pageNumber, currentSize.margins, page + 1 - sectionStart, pageNumberFormat, signal);
      docxGridBody(layout, currentSize.lineGrid);
      ({contentWidth, left} = layout);
      y = layout.top; columnTop = layout.top; columnBottom = layout.top; column = 0; previousAfter = 0; previousLeading = 0;
    }
    const pageBreak = await text.pageBreak?.(snapshot, block);
    const startsSection = block === 0 || hasBalance && (await text.pageSizeAt?.(snapshot, block - 1))?.sectionIndex !== dimensions?.sectionIndex;
    if (measuring && hasBalance && block > 0) {
      const preceding = await text.pageSizeAt?.(snapshot, block - 1);
      if (preceding && dimensions && preceding.sectionIndex !== dimensions.sectionIndex && (pageBreak && pageBreak !== "column" || !sameDocxPageSize(preceding, dimensions)))
        await balanceDisabled.set(BigInt(preceding.sectionIndex ?? 0), 1n);
    }
    if (!measuring && (pageBreak || await text.pageBreakBefore?.(snapshot, block))) {
      if (pageBreak === "column") await nextColumn();
      else if (pageBreak === "always" || y !== layout.top || column) await finishPage();
    }
    if (dimensions && (dimensions.sectionIndex ?? 0) !== sectionIndex) {
      if (!measuring && (numberStart !== undefined || dimensions.sectionType === "oddPage" || dimensions.sectionType === "evenPage")) {
        if (y !== layout.top || column) await finishPage();
        const parity = numberStart !== undefined ? numberStart % 2 : dimensions.sectionType === "evenPage" ? 0 : 1;
        const currentPage = numberStart !== undefined ? page + skippedEmptyPages : pageNumber;
        if (currentPage % 2 !== parity) {
          // Omitted parity pages still belong to the layout and NUMPAGES.
          if (!skipEmptyPages) {
            await pdf.finishPage({width, height});
            page++;
          } else skippedEmptyPages++;
          pageNumber++;
        }
      }
      const atTop = y === layout.top && column === 0;
      const bottom = Math.min(columnBottom, y);
      const previousColumns = stories?.columnGap;
      if (!measuring && !atTop) { await finishColumnNotes(); await finishColumnSeparators(); }
      sectionIndex = dimensions.sectionIndex ?? 0; sectionStart = page;
      currentSize = {...dimensions, width, height};
      if (!measuring && dimensions.lineNumbering?.restart === "newSection") lineNumber = dimensions.lineNumbering.start;
      stories = text.sectionStories ? await text.sectionStories(sectionIndex) : text.stories;
      pageBorders = await text.sectionPageBorders?.(sectionIndex) ?? text.pageBorders;
      layout = await storyLayout(width, height, stories, page, storyPageCount, pageNumber, currentSize.margins, 1, pageNumberFormat, signal);
      docxGridBody(layout, currentSize.lineGrid);
      ({contentWidth, left} = layout);
      y = atTop || measuring ? layout.top : bottom;
      columnTop = y; columnBottom = y; column = 0;
      if (previousColumns !== undefined || stories?.columnGap !== undefined) { previousAfter = 0; previousLeading = 0; }
    }
    if (measuring && stories?.balanceColumns && (pageBreak && (pageBreak === "column" || !startsSection) || frame || keepNext || keepLines))
      await balanceDisabled.set(BigInt(sectionIndex), 1n);
    if (!measuring && stories?.balanceColumns && startsSection) {
      balanceCursor = await balanceDisabled.get(BigInt(sectionIndex)) ? 0 : Number(await balanceHeads.get(BigInt(sectionIndex)) ?? 0n);
      const search = docxColumnBalance(balanceCursor, stories.columnCount ?? 1, columnTop - layout.bottom + layout.baselineInset);
      let step = search.next();
      while (!step.done) {
        const at = BigInt(step.value * 2);
        step = search.next({height: Number(await balanceLines.get(at)) / 1_000_000, next: Number(await balanceLines.get(at + 1n))});
        await yieldTurn(signal);
      }
      balanceHeight = step.value; balanceUsed = 0;
    } else if (!stories?.balanceColumns) { balanceHeight = undefined; balanceCursor = 0; }
    if (!measuring) pageBlock = block;
    const numberFormat = await text.pageNumberFormatAt?.(snapshot, block) ?? dimensions?.pageNumberFormat;
    if (!measuring && (numberStart !== undefined || numberFormat !== undefined && numberFormat !== pageNumberFormat)) {
      const atTop = y === layout.top;
      pageNumber = numberStart ?? pageNumber;
      pageNumberFormat = numberFormat ?? pageNumberFormat;
      layout = await storyLayout(width, height, stories, page, storyPageCount, pageNumber, currentSize.margins, page + 1 - sectionStart, pageNumberFormat, signal);
      docxGridBody(layout, currentSize.lineGrid);
      ({contentWidth, left} = layout);
      if (atTop) y = layout.top;
    }
    if (pageBreak) continue;
    if (!measuring) {
      const title = await text.pageOutline?.(snapshot, block);
      if (title) await pdf.outline(1, title, height);
    }
    const line = await text.line?.(snapshot, block);
    if (line) {
      if (measuring && stories?.balanceColumns) await balanceDisabled.set(BigInt(sectionIndex), 1n);
      if (!measuring) {
        const group = line.opacity < 1 && !!(line.startMarker || line.endMarker);
        const paint = async () => {
          const color = [16, 8, 0].map(shift => (line.color >> shift & 255) / 255).join(" ");
          await pdf.append(`q\n${color} RG\n`);
          if (line.opacity < 1 && !group) await pdf.strokeOpacity(line.opacity);
          await pdf.append(`${line.cap} J\n[${line.dash.join(" ")}] 0 d\n`);
          const length = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
          const start = Math.min(length, line.startMarker?.inset ?? 0), end = Math.min(length, line.endMarker?.inset ?? 0);
          const dx = length ? (line.x2 - line.x1) / length : 0, dy = length ? (line.y2 - line.y1) / length : 0;
          if (start + end <= length)
            await pdf.append(`${line.width} w\n${line.x1 + dx * start} ${height - line.y1 - dy * start} m\n${line.x2 - dx * end} ${height - line.y2 + dy * end} l\nS\n`);
          if (line.startMarker || line.endMarker) {
            await pdf.append(`${color} rg\n`);
            for (const marker of [line.startMarker, line.endMarker]) {
              if (!marker) continue;
              for (const [index, point] of marker.points.entries()) {
                if (point.move && index) await pdf.append("h\n");
                if (point.controls) {
                  const [first, second] = point.controls;
                  await pdf.append(`${first.x} ${height - first.y} ${second.x} ${height - second.y} ${point.x} ${height - point.y} c\n`);
                } else await pdf.append(`${point.x} ${height - point.y} ${point.move ? "m" : "l"}\n`);
              }
              await pdf.append("h\nf*\n");
            }
          }
          await pdf.append("Q\n");
        };
        if (group) await pdf.lineOpacity(line.opacity, paint);
        else await paint();
      }
      continue;
    }
    const ellipse = await text.ellipse?.(snapshot, block);
    if (ellipse) {
      if (!measuring) {
        const {points, fill, stroke} = ellipse;
        await pdf.append("q\n");
        if (fill !== undefined) {
          await pdf.append(`${[16, 8, 0].map(shift => (fill >> shift & 255) / 255).join(" ")} rg\n`);
          if (ellipse.opacity < 1) await pdf.fillOpacity(ellipse.opacity);
        }
        if (stroke) {
          await pdf.append(`${[16, 8, 0].map(shift => (stroke.color >> shift & 255) / 255).join(" ")} RG\n${stroke.width} w\n${stroke.lineJoin} j\n${stroke.cap} J\n`);
          // Impress bounds miter tips using a 15-degree minimum half-angle.
          await pdf.append(`${1 / Math.sin(Math.PI / 12)} M\n`);
          await pdf.append(`[${stroke.dash.join(" ")}] 0 d\n`);
          if (stroke.opacity < 1) await pdf.strokeOpacity(stroke.opacity);
        }
        // Transform geometry only: the outline remains uniform in page units.
        const sector = points.length % 3 === 2;
        const path = points.map(({x, y}, index) => `${x} ${height - y}${index === 0 ? " m\n" : sector && index === 1 ? " l\n" : (index - (sector ? 1 : 0)) % 3 === 0 ? " c\n" : " "}`).join("");
        // Paint separately so a translucent outline composites over the fill.
        for (const paint of fill !== undefined && stroke && stroke.opacity < 1 ? ["f", "S"] : [stroke ? fill === undefined ? "S" : "B" : "f"])
          await pdf.append(`${path}${ellipse.open ? "" : "h "}${paint}\n`);
        await pdf.append("Q\n");
      }
      continue;
    }
    const rectangle = await text.rectangle?.(snapshot, block);
    if (rectangle) {
      if (!measuring) {
        const hasFill = rectangle.color >= 0, hasStroke = rectangle.stroke >= 0 && rectangle.strokeOpacity > 0;
        await pdf.append("q\n");
        if (hasFill) {
          const color = [16, 8, 0].map(shift => formatPdfNumber((rectangle.color >> shift & 255) / 255)).join(" ");
          await pdf.append(`${color} rg\n`);
          if (rectangle.opacity < 1) await pdf.fillOpacity(rectangle.opacity);
        }
        if (hasStroke) {
          if (rectangle.strokeOpacity < 1) await pdf.strokeOpacity(rectangle.strokeOpacity);
          const color = [16, 8, 0].map(shift => formatPdfNumber((rectangle.stroke >> shift & 255) / 255)).join(" ");
          await pdf.append(`${color} RG\n${formatPdfNumber(rectangle.strokeWidth)} w\n${rectangle.lineJoin} j\n${rectangle.cap} J\n[${rectangle.dash.map(formatPdfNumber).join(" ")}] 0 d\n`);
        }
        // Transform the path itself, keeping even anisotropic outlines in page units.
        const path = rectanglePdfPath(rectangle, height);
        // Paint separately so a translucent outline composites over the fill.
        for (const paint of hasFill && hasStroke && rectangle.strokeOpacity < 1 ? ["f", "S"] : hasFill || hasStroke ? [hasFill ? hasStroke ? "B" : "f" : "S"] : [])
          await pdf.append(`${path} ${paint}\n`);
        await pdf.append("Q\n");
      }
      continue;
    }
    const endnoteSeparator = await text.endnoteSeparator?.(snapshot, block);
    if (!measuring && endnoteSeparator !== undefined && stories?.columnGap !== undefined) {
      // Document-end notes span the page text area below the column body.
      await finishColumnSeparators(); await finishColumnNotes();
      y = Math.min(y, columnBottom); column = 0;
      stories = {...stories, columnCount: 1};
      delete stories.columnGap; delete stories.columnSeparator;
      layout = await storyLayout(width, height, stories, page, storyPageCount, pageNumber, currentSize.margins, page + 1 - sectionStart, pageNumberFormat, signal);
      docxGridBody(layout, currentSize.lineGrid);
      ({contentWidth, left} = layout);
    }
    if (!measuring && endnoteSeparator) {
      // Endnotes start a new story: discard the final body's paragraph space and
      // auto leading, then reserve the default-font separator line.
      y += previousAfter + previousLeading - endnoteSeparator;
      previousAfter = 0;
    }
    const image = await text.image?.(snapshot, block);
    if (image?.pagePosition?.horizontalRelativeFrom === "paragraph") {
      // Keep only the first retained block index. The paragraph's first line
      // chooses its page before any of its floating pictures are painted.
      if (!measuring && paragraphPictures < 0) paragraphPictures = block;
      continue;
    }
    const paragraphPaintTop = y + (layout.baselineInset || docxParagraphAscent(11)) + previousAfter + previousLeading;
    const precedingLeading = previousLeading, followsParagraph = y < layout.top;
    previousLeading = 0;
    const spacing = await paragraphSpacing(block);
    const bottomBorder = docxParagraphBorderPaint(await text.bottomBorder?.(snapshot, block));
    // Floating pictures do not consume paragraph space.
    if (!measuring && !image?.pagePosition) {
      // Writer adds ODT margins and Word margins when compatibility requests it.
      y -= Math.max(0, (spacing?.before ?? 0) - (text.addParagraphSpacing || text.addParaTableSpacing ? 0 : previousAfter));
      previousAfter = 0;
    }
    if (image) {
      if (image.pagePosition?.verticalRelativeFrom === "paragraph") throw new Error("Unsupported DOCX floating picture: paragraph-relative PDF export");
      if (image.pagePosition?.horizontalRelativeFrom === "margin") throw new Error("Unsupported DOCX floating picture: margin-relative PDF export");
      if (measuring && stories?.balanceColumns) await balanceDisabled.set(BigInt(sectionIndex), 1n);
      if (measuring || image.pagePosition?.pageNumber !== undefined) continue;
      const margins = image.margins;
      if (!image.pagePosition && !imageAdvance) imageParagraphTop = paragraphPaintTop;
      const boxWidth = image.width + (margins?.left ?? 0) + (margins?.right ?? 0);
      // Writer adds proportional leading from the paragraph font's text height,
      // even when an inline picture supplies the entire line ascent.
      const lineSpacing = !image.pagePosition ? await text.lineSpacing?.(snapshot, block) : undefined;
      const font = !image.pagePosition ? await text.paragraphFont?.(snapshot, block) : undefined;
      const fontHeight = docxFontHeight(font?.size ?? 11, font?.bold, font?.italic, docxRunFont(font?.sourceFontFamily));
      const leading = lineSpacing?.rule === "auto" ? docxLineAdvance(fontHeight, lineSpacing) - fontHeight : 0;
      const naturalHeight = image.height + (margins?.top ?? 0) + (margins?.bottom ?? 0);
      const fixedHeight = lineSpacing?.rule === "exact" ? lineSpacing.line / 20 : undefined;
      if (!image.pagePosition) {
        if (imageAdvance && imageAdvance + boxWidth > contentWidth) {
          y -= imageLineHeight; imageAdvance = 0;
        }
        if (!imageAdvance) {
          // Measure only the pictures that fit this line before painting any of
          // them. Retained metadata keeps the scan bounded without buffering pixels.
          let lineHeight = naturalHeight, lineWidth = boxWidth, continues = image.continues;
          for (let next = block + 1; continues && next < snapshot.count; next++) {
            await yieldTurn(signal);
            const candidate = await text.image?.(snapshot, next);
            if (!candidate || candidate.pagePosition) break;
            const candidateWidth = candidate.width + (candidate.margins?.left ?? 0) + (candidate.margins?.right ?? 0);
            if (lineWidth + candidateWidth > contentWidth) break;
            lineWidth += candidateWidth;
            lineHeight = Math.max(lineHeight, candidate.height + (candidate.margins?.top ?? 0) + (candidate.margins?.bottom ?? 0));
            continues = candidate.continues;
          }
          const alignment = await text.alignment?.(snapshot, block);
          imageLineOffset = alignment === "center" || alignment === "right" ? (contentWidth - lineWidth) / (alignment === "center" ? 2 : 1) : 0;
          imageLineHeight = fixedHeight ?? (lineSpacing?.rule === "atLeast" ? docxLineAdvance(lineHeight, lineSpacing) : lineHeight + leading);
          // Fixed lines use Writer's 80% ascent in integral twips. Minimum
          // spacing expands the shared ascent; proportional leading stays below it.
          imageLineAscent = fixedHeight === undefined ? imageLineHeight - leading : Math.floor(lineSpacing!.line * 4 / 5) / 20;
          // Empty text still contributes its effective font height to the line
          // advance, without raising the already positioned picture baseline.
          if (fixedHeight === undefined) imageLineHeight = Math.max(imageLineHeight, docxLineAdvance(fontHeight, lineSpacing));
          if (y - (imageLineHeight + 12) < bodyBottom()) {
            await finishPage();
            imageParagraphTop = y + (layout.baselineInset || docxParagraphAscent(11));
          }
        }
      }
      if (!image.pagePosition) { bodyBlock = block; bodyRow = -1; }
      // Recover the line-box top from the default text baseline, then place
      // every inline picture above the same measured line baseline.
      const imageLeft = image.pagePosition?.x ?? columnLeft() + imageLineOffset + imageAdvance + (margins?.left ?? 0), imageTop = image.pagePosition ? height - image.pagePosition.y : y + (layout.baselineInset || docxParagraphAscent(11)) - (margins?.top ?? 0) + naturalHeight - imageLineAscent;
      if (image.pagePosition) {
        if (image.pagePosition.wrapTopAndBottom || image.pagePosition.wrapBothSides || image.pagePosition.wrapLeft || image.pagePosition.wrapRight || image.pagePosition.wrapDynamic) {
          pageImages ??= new IntegerTable(storage);
          nextPageImage ??= new IntegerTable(storage);
          await nextPageImage.set(BigInt(block), await pageImages.get(BigInt(page)) ?? 0n);
          await pageImages.set(BigInt(page), BigInt(block + 1));
          continue;
        }
        await retainFloatingPicture(image, imageLeft, imageTop);
        continue;
      }
      // Fly pictures use the paragraph paint area, including its upper spacing,
      // rather than text's per-line clip. Keep original pixels and transforms.
      const clipImage = fixedHeight !== undefined && imageLineAscent < naturalHeight;
      if (clipImage) {
        const clipHeight = Math.max(0, Math.min(imageTop, imageParagraphTop) - (imageTop - image.height));
        await pdf.append(`q\n${imageLeft} ${imageTop - image.height} ${image.width} ${clipHeight} re W n\n`);
      }
      await paintImage(image, imageLeft, imageTop);
      if (clipImage) await pdf.append("Q\n");
      if (!image.pagePosition) {
        imageAdvance += boxWidth;
        if (!image.continues) {
          previousAfter = spacing?.after ?? 12;
          y -= imageLineHeight + previousAfter;
          imageAdvance = 0; imageLineHeight = 0;
        }
      }
      continue;
    }
    const table = await text.table?.(snapshot, block);
    if (table) {
      if (measuring && stories?.balanceColumns) await balanceDisabled.set(BigInt(sectionIndex), 1n);
      if (measuring) continue;
      const flowY = y, flowLeft = left;
      if (frame) { left = frame.x; y = height - frame.y - layout.baselineInset; }
      const tableWidth = table.columnWidths?.reduce((sum, width) => sum + width, 0) ?? contentWidth;
      const width = tableWidth / table.columns;
      const headerRows = table.headerRows ?? 0;
      const rowHeights = new IntegerTable(storage), cellHeights = new IntegerTable(storage);
      const mergeEnds = new IntegerTable(storage), groupHeights = new IntegerTable(storage);
      let tableHeight = 0;
      let hasRowSpans = false;
      for (let row = 0; row < table.rows; row++) {
        signal.throwIfAborted();
        const exact = await table.exactRowHeight?.(row);
        let height = await table.minimumRowHeight?.(row) ?? 0;
        for (let cell = 0, column = 0, count = await table.cells(row); cell < count; cell++) {
          const colSpan = await table.colSpan?.(row, cell) ?? 1;
          const cellWidth = table.columnWidths?.slice(column, column + colSpan).reduce((sum, width) => sum + width, 0) ?? width * colSpan;
          column += colSpan;
          const rowSpan = await table.rowSpan?.(row, cell) ?? 1;
          hasRowSpans ||= rowSpan > 1;
          if (rowSpan > 1) await mergeEnds.set(BigInt(row), BigInt(Math.max(Number(await mergeEnds.get(BigInt(row)) ?? 0n), Math.min(table.rows, row + rowSpan))));
          if (!rowSpan) continue;
          let contentHeight = table.cellLineMetrics ? 0 : 10, hasParagraphs = false;
          if (table.paragraphs) for await (const paragraph of table.paragraphs(row, cell, cellWidth)) {
            contentHeight = Math.max(hasParagraphs ? contentHeight : 0, paragraph.top + (paragraph.height ?? 10));
            hasParagraphs = true;
          }
          let imageHeight = 0, previousText = 0;
          const vertical = await table.vertical?.(row, cell);
          const sharedBottom = await table.sharedBottomMargin?.(row);
          if (vertical && sharedBottom !== undefined) vertical.bottom = sharedBottom;
          const sharedTop = await table.sharedTopMargin?.(row);
          if (vertical && sharedTop !== undefined && !await table.direction?.(row, cell)) vertical.top = sharedTop;
          if (table.images) for await (const image of table.images(row, cell)) {
            imageHeight += image.height * Math.min(1, Math.max(1, cellWidth - 12) / image.width) + (image.textOffset > previousText ? 16 : 0);
            previousText = image.textOffset;
          }
          if (imageHeight) contentHeight = Math.max(contentHeight, imageHeight + 10);
          if (await table.direction?.(row, cell)) {
            const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
            const styles = table.styles?.(row, cell)[Symbol.asyncIterator]();
            let style = await styles?.next(), position = 0, length = 0;
            for await (const bytes of table.streamCell(row, cell)) {
              signal.throwIfAborted();
              let offset = 0;
              while (offset < bytes.length) {
                while (style && !style.done && style.value.start + style.value.length <= position) style = await styles!.next();
                const next = style && !style.done ? style.value : undefined;
                const active = next && next.start <= position ? next : undefined;
                const count = Math.min(bytes.length - offset, (active ? active.start + active.length : next?.start ?? Infinity) - position);
                for (const character of decoder.decode(bytes.subarray(offset, offset + count), {stream: true})) {
                  const display = active?.smallCaps && !active.pageField ? docxDisplayUppercase(character, active.turkishCase) : character;
                  const size = (active?.size ?? 10) * (display !== character ? 0.8 : 1);
                  length += docxRunWidth(display, size, !!active?.bold, !!active?.italic, active?.fontFamily, false, active?.characterSpacing);
                }
                offset += count; position += count;
              }
              await yieldTurn(signal);
            }
            for (const character of decoder.decode()) length += docxRunWidth(character, 10, false, false);
            contentHeight = Math.max(contentHeight, length);
          } else if (!hasParagraphs) {
            const lines = await retainCellLines(storage, table.streamCell(row, cell), table.styles?.(row, cell), Math.max(1, cellWidth - (vertical?.left ?? 6) - (vertical?.right ?? 6)), signal, table.cellLineMetrics ?? (table.cellBorderModel ? "writer" : !!frame));
            contentHeight = Math.max(contentHeight, lines.height + imageHeight);
          }
          await cellHeights.set(BigInt(row * table.columns + cell), BigInt(Math.ceil(contentHeight * 1000)));
          if (rowSpan === 1) height = Math.max(height, contentHeight + (vertical?.top ?? 6) + (vertical?.bottom ?? 6));
        }
        tableHeight += exact ?? height;
        await rowHeights.set(BigInt(row), BigInt(Math.ceil((exact ?? height) * 1000)));
        await yieldTurn(signal);
      }
      // A merged cell consumes the combined row heights. Grow only its final row
      // when that space is insufficient, leaving unrelated first-row cells in place.
      for (let row = 0; hasRowSpans && row < table.rows; row++) {
        for (let cell = 0, count = await table.cells(row); cell < count; cell++) {
          signal.throwIfAborted();
          const span = Math.min(await table.rowSpan?.(row, cell) ?? 1, table.rows - row);
          if (span <= 1) continue;
          let available = 0;
          for (let covered = row; covered < row + span; covered++) {
            signal.throwIfAborted();
            available += Number(await rowHeights.get(BigInt(covered)));
          }
          const vertical = await table.vertical?.(row, cell);
          const sharedBottom = await table.sharedBottomMargin?.(row);
          if (vertical && sharedBottom !== undefined) vertical.bottom = sharedBottom;
          const sharedTop = await table.sharedTopMargin?.(row);
          if (vertical && sharedTop !== undefined && !await table.direction?.(row, cell)) vertical.top = sharedTop;
          const needed = Number(await cellHeights.get(BigInt(row * table.columns + cell))) + Math.ceil(((vertical?.top ?? 6) + (vertical?.bottom ?? 6)) * 1000);
          if (needed > available) {
            const last = BigInt(row + span - 1);
            await rowHeights.set(last, (await rowHeights.get(last) ?? 0n) + BigInt(needed - available));
            tableHeight += (needed - available) / 1000;
          }
        }
      }
      if (!frame && stories?.columnGap !== undefined && (tableWidth > contentWidth + 0.001 || y - tableHeight - 6 < bodyBottom()))
        throw new Error("Unsupported DOCX columns: table does not fit in the current column");
      // Impress distributes unused frame height evenly, but lets content enlarge the table.
      const extra = frame && table.rows ? Math.max(0, frame.height - tableHeight) / table.rows : 0;
      const rowHeight = async (row: number) => Number(await rowHeights.get(BigInt(row))) / 1000 + extra;
      for (let row = 0; hasRowSpans && row < table.rows;) {
        const first = row;
        let end = row + 1, height = 0;
        while (row < end) {
          signal.throwIfAborted();
          end = Math.max(end, Number(await mergeEnds.get(BigInt(row)) ?? 0n));
          height += await rowHeight(row++);
        }
        if (end > first + 1) await groupHeights.set(BigInt(first), BigInt(Math.ceil(height * 1000)));
      }
      const cellHeight = async (row: number, cell: number) => {
        const span = Math.min(await table.rowSpan?.(row, cell) ?? 1, table.rows - row);
        let height = 0;
        for (let covered = row; covered < row + span; covered++) {
          signal.throwIfAborted();
          height += await rowHeight(covered);
        }
        return height;
      };
      let headerHeight = 0;
      for (let header = 0; header < headerRows; header++) headerHeight += await rowHeight(header);
      const neededHeight = async (row: number) => {
        const group = Number(await groupHeights.get(BigInt(row)) ?? 0n) / 1000;
        return (group && group + 6 + headerHeight <= layout.top - layout.bottom ? group : await rowHeight(row)) + 6;
      };
      if (headerRows) {
        const needed = headerHeight + (headerRows < table.rows ? await rowHeight(headerRows) : 0) + 6;
        if (layout.top - needed < layout.bottom) throw new Error("Unsupported table headers: do not fit on page with a data row");
        if (y - needed < bodyBottom()) await finishPage();
      }
      const cellBorderLines = table.cellBorders && !table.borders ? new OdpTableBorderLines(table, signal) : undefined;
      let taggedPage = 0, tableTag = 0;
      const borderOrigins: number[] = [];
      const drawRow = async (row: number, first: boolean, last: boolean) => {
        if (!frame) { bodyBlock = block; bodyRow = row; }
        if (pdf.tags && taggedPage !== page) { tableTag = await pdf.tags.structure("Table"); taggedPage = page; }
        const rowTag = await pdf.tags?.structure("TR", tableTag);
        signal.throwIfAborted();
        const exactHeight = await table.exactRowHeight?.(row), height = await rowHeight(row);
        // Flow uses a paragraph baseline; cell layout measures from the row top.
        const top = y + layout.baselineInset, bottom = top - height;
        const cells = await table.cells(row);
        const tableLeft = (frame ? left : columnLeft()) + (table.alignment === "center" ? (contentWidth - tableWidth) / 2 :
          table.alignment === "right" ? contentWidth - tableWidth : table.indent ?? 0);
        let fillX = tableLeft + (table.bidiVisual ? tableWidth : 0);
        for (let cell = 0, column = 0; cell < cells; cell++) {
          signal.throwIfAborted();
          const colSpan = await table.colSpan?.(row, cell) ?? 1;
          const cellWidth = table.columnWidths?.slice(column, column + colSpan).reduce((sum, width) => sum + width, 0) ?? width * colSpan;
          column += colSpan;
          if (table.bidiVisual) fillX -= cellWidth;
          const fill = await table.fill?.(row, cell);
          if (fill) {
            const height = await cellHeight(row, cell);
            await pdf.append(`q\n${[0, 2, 4].map(offset => Number.parseInt(fill.slice(offset, offset + 2), 16) / 255).join(" ")} rg\n${fillX} ${top - height} ${cellWidth} ${height} re\nf\nQ\n`);
          }
          if (!table.bidiVisual) fillX += cellWidth;
        }
        if (table.borders) {
          const bordersForRow = async (index: number) => {
            const result = [];
            if (table.cellBorders && index >= 0) for (let cell = 0; cell < await table.cells(index); cell++) {
              signal.throwIfAborted();
              const borders = await table.cellBorders(index, cell), span = await table.colSpan?.(index, cell) ?? 1;
              for (let offset = 0; offset < span; offset++) result.push({...borders,
                ...((table.bidiVisual ? offset + 1 < span : offset > 0) ? {left: null} : {}), ...((table.bidiVisual ? offset > 0 : offset + 1 < span) ? {right: null} : {})});
            }
            return result;
          };
          const cellBorders = await bordersForRow(row), above = first ? undefined : await bordersForRow(row - 1);
          for (const line of docxTableBorderLines(table.borders, tableLeft, top, tableWidth, height, table.columns, first, last, table.columnWidths, borderOrigins, cellBorders, above, table.bidiVisual, table.borders.rowExceptions && !last ? await bordersForRow(row + 1) : undefined)) {
            signal.throwIfAborted();
            await pdf.append(`q\n${line.stroke.r} ${line.stroke.g} ${line.stroke.b} RG\n${line.strokeWidth} w\n0 J\n[${line.dashArray.join(" ")}] ${line.dashPhase} d\n${line.x1} ${line.y1} m\n${line.x2} ${line.y2} l\nS\nQ\n`);
          }
        } else if (!cellBorderLines) await pdf.append(row === 0 ? `q\n0.5 0.55 0.62 RG\n0.75 w\n${tableLeft} ${bottom} ${tableWidth} ${height} re\nS\nQ\n` : `q\n0.7 0.72 0.75 RG\n0.5 w\n${tableLeft} ${bottom} ${tableWidth} ${height} re\nS\nQ\n`);
        let x = tableLeft + (table.bidiVisual ? tableWidth : 0);
        for (let cell = 0, column = 0; cell < cells; cell++) {
          const colSpan = await table.colSpan?.(row, cell) ?? 1;
          const cellWidth = table.columnWidths?.slice(column, column + colSpan).reduce((sum, width) => sum + width, 0) ?? width * colSpan;
          column += colSpan;
          if (table.bidiVisual) x -= cellWidth;
          if ((await table.rowSpan?.(row, cell) ?? 1) === 0) { if (!table.bidiVisual) x += cellWidth; continue; }
          const height = await cellHeight(row, cell);
          if (cell && !table.borders && !cellBorderLines) await pdf.append(`q\n0.7 0.72 0.75 RG\n0.5 w\n${x} ${bottom} m\n${x} ${top} l\nS\nQ\n`);
          const cellTag = await pdf.tags?.structure("TD", rowTag, colSpan);
          const direction = await table.direction?.(row, cell);
          const vertical = await table.vertical?.(row, cell);
          const sharedBottom = await table.sharedBottomMargin?.(row);
          if (vertical && sharedBottom !== undefined) vertical.bottom = sharedBottom;
          const sharedTop = await table.sharedTopMargin?.(row);
          if (vertical && sharedTop !== undefined && !direction) vertical.top = sharedTop;
          let textAscent = 0, textDescent = 0;
          if (table.styles) for await (const style of table.styles(row, cell)) {
            signal.throwIfAborted();
            const size = style.size ?? 10;
            const ascent = docxParagraphAscent(size, !!style.bold, !!style.italic, style.fontFamily);
            textAscent = Math.max(textAscent, ascent);
            textDescent = Math.max(textDescent, docxFontHeight(size, !!style.bold, !!style.italic, style.fontFamily) - ascent);
          }
          const contentHeight = Number(await cellHeights.get(BigInt(row * table.columns + cell))) / 1000;
          // Exact rows clip undersized text frames, not ink extending beyond a
          // fitting line box (for example, emphasis marks above the ascent).
          const clip = exactHeight !== undefined && (direction || contentHeight > Math.max(0, height - (vertical?.top ?? 6) - (vertical?.bottom ?? 6)));
          const offsetY = vertical && !direction ? docxCellVerticalOffset(vertical, height, contentHeight) : 0;
          const images = table.images?.(row, cell)[Symbol.asyncIterator]();
          let nextImage = await images?.next(), textY = top - 16 - offsetY, previousText = 0;
          async function* contents() {
            let nested = false;
            if (table!.paragraphs) for await (const paragraph of table!.paragraphs(row, cell, cellWidth)) { nested = true; yield paragraph; }
            if (!nested) yield {tabWidth: undefined, tabStops: undefined, defaultTabStop: undefined, tabOffset: undefined, shaped: undefined, left: 0, top: undefined, minimumCellHeight: undefined, continuation: false, inset: undefined, text: table!.streamCell(row, cell), styles: table!.styles?.(row, cell)};
          }
          for await (const paragraph of contents()) {
          if (exactHeight !== undefined && !direction && paragraph.minimumCellHeight !== undefined &&
            Math.round((height - (vertical?.top ?? 6) - (vertical?.bottom ?? 6)) * 20) <= Math.round(paragraph.minimumCellHeight * 20)) continue;
          const cellLines = paragraph.top === undefined ? await retainCellLines(storage, table.streamCell(row, cell), table.styles?.(row, cell), Math.max(1, direction ? height - (vertical?.top ?? 6) - (vertical?.bottom ?? 6) : cellWidth - (vertical?.left ?? 6) - (vertical?.right ?? 6)), signal, direction ? "writer" : odtGlyphOriginOffset !== undefined ? "odt" : table.cellLineMetrics ?? (table.cellBorderModel ? "writer" : !!frame), table.alignments?.(row, cell)) : undefined;
          const offsetX = direction && vertical && cellLines ? docxCellVerticalOffset(vertical, cellWidth, cellLines.height, direction) + Number(await cellLines.baselines.get(0n)) / 1000 - 10 : 0;
          if (cellLines) textY -= Number(await cellLines.baselines.get(0n)) / 1000 - 10;
          if (pdf.tags && !paragraph.continuation) await pdf.append(pdf.tags.end());
          if (pdf.tags) await pdf.append(await pdf.tags.begin(0, undefined, cellTag));
          const textOriginOffset = !direction && (!("direction" in paragraph) || paragraph.direction !== "rtl") ? text.bodyTextOriginOffset ?? odtGlyphOriginOffset ?? 0 : 0;
          const overflow = direction ? 0 : Math.min(0, paragraph.inset ?? 0);
          const docxComments = (exportNotes || notesInMargin) && "comments" in paragraph ? paragraph.comments?.[Symbol.asyncIterator]() : undefined;
          let docxComment = await docxComments?.next();
          const emitDocxComments = async (end: number, anchor: (offset: number, shapedX?: number) => number, size = 10, bold = false, italic = false, family?: DocxFontFamily) => {
            while (docxComment && !docxComment.done && docxComment.value.offset <= end) {
              const comment = docxComment.value;
              const left = Math.round(anchor(comment.offset, comment.x) * 20) / 20;
              const baseline = top - 16 - (paragraph.top ?? 0) - offsetY;
              const lineTop = Math.round((baseline + docxParagraphAscent(size, bold, italic, family)) * 20) / 20;
              if (notesInMargin) await pdf.noteMargin([left, lineTop - docxFontHeight(size, bold, italic, family), left + 0.05, lineTop]);
              await pdf.comment(comment, [left, lineTop - docxFontHeight(size, bold, italic, family), left + 0.05, lineTop]);
              docxComment = await docxComments!.next();
            }
          };
          if (paragraph.shaped) {
            await pdf.append("q\n");
            if (clip) await pdf.append(`${x + overflow} ${bottom + (vertical?.bottom ?? 0)} ${cellWidth - overflow} ${Math.max(0, height - (vertical?.top ?? 0) - (vertical?.bottom ?? 0))} re W n\n`);
            await pdf.append("BT\n");
            let glyph = paragraph.shaped.glyphs[0];
            for await (const segment of "segments" in paragraph.shaped ? paragraph.shaped.segments() : [{line: paragraph.shaped, left: 0}]) {
              await pdf.shapedLine(segment.line, x + (paragraph.inset ?? 6) + segment.left, top - 16 - paragraph.top! - offsetY, textOriginOffset);
              glyph ??= segment.line.glyphs[0];
            }
            await emitDocxComments(Infinity, (_offset, shapedX) => x + (paragraph.inset ?? 6) + (shapedX ?? 0), glyph?.size, glyph?.style?.bold, glyph?.style?.italic, glyph?.style?.fontFamily);
            await pdf.append("ET\nQ\n");
            continue;
          }
          let line = 0, characterPosition = 0;
          let baseline = cellLines ? Number(await cellLines.baselines.get(0n)) / 1000 : 10;
          let nextLine = paragraph.top === undefined && cellLines?.count ? Number(await cellLines.starts.get(0n)) : Infinity;
          const alignments = paragraph.top === undefined && cellLines && !direction ? table.alignments?.(row, cell)[Symbol.asyncIterator]() : undefined;
          let alignment = await alignments?.next(), factor = 0;
          const lineOffset = async () => {
            while (alignment && !alignment.done && alignment.value.start <= characterPosition) {
              factor = alignment.value.factor;
              alignment = await alignments!.next();
            }
            if (!factor) return 0;
            const available = cellWidth - (vertical?.left ?? 6) - (vertical?.right ?? 6);
            const measured = Number(await cellLines!.widths.get(BigInt(line))) / 1_000_000;
            // ODT Writer aligns the measured width inside an inclusive twip interval.
            return odtGlyphOriginOffset !== undefined
              ? Math.floor((Math.round(available * 20) + 1 - Math.round(measured * 20)) * factor) / 20
              : (available - measured) * factor;
          };
          let integerPaintWidths = !!text.bodyTextOriginOffset;
          let runX = await lineOffset(), runY = 0, textPaint = "0 0 0", previousSpacing = 0;
          let portionWidth = 0, portionFit = 0, commentFit = 0, commentCorrection = 0;
          let paintedX: number | undefined, paintedSize = 0;
          let trackedGlyphs: ReturnType<typeof docxTrackedGlyphs> | undefined, trackedSize = 0, trackedX = 0;
          let previousCharacter = "";
          const spaceTwips = "spaceTwips" in paragraph ? paragraph.spaceTwips ?? 0 : 0;
          let justifiedSpaces: ReturnType<typeof docxJustifiedSpaces> | undefined, justifiedCharacters = 0;
          let commentFont: {size: number; bold: boolean; italic: boolean; family?: DocxFontFamily | undefined} = {size: 10, bold: false, italic: false};
          const comments = exportNotes || notesInMargin ? table.comments?.(row, cell)[Symbol.asyncIterator]() : undefined;
          let comment = await comments?.next();
          const emitComments = async (offset: number, size: number) => {
            while (comment && !comment.done && comment.value.offset <= offset) {
              const [a, b, c, d, e, f] = transform;
              const left = a! * runX + c! * (runY + size) + e!, top = b! * runX + d! * (runY + size) + f!;
              if (notesInMargin) await pdf.noteMargin([left, top - 16, left + 16, top]);
              await pdf.comment(comment.value, [left, top - 16, left + 16, top]);
              comment = await comments!.next();
            }
          };
          let runBox: {border: DocxRunBorder; left: number; right: number; top: number; bottom: number} | undefined;
          const finishCellBorder = async () => {
            if (!runBox) return;
            const {border, left, right, top, bottom} = runBox;
            runX += border.width + border.space;
            const color = [0, 2, 4].map(i => parseInt(border.color.slice(i, i + 2), 16) / 255).join(" ");
            await pdf.append(`ET\nq\n${matrix} cm\n${color} RG\n${border.style === "double" ? border.width / 3 : border.width} w\n`);
            if (border.style === "dotted") await pdf.append("[0.5 1] 0 d\n0 J\n");
            if (border.style === "dashed") await pdf.append("[8 2.5] 0 d\n0 J\n");
            for (const [x1, y1, x2, y2] of runBorderLines(border, left, right + border.width + border.space, top, bottom))
              await pdf.append(`${x1} ${y1} m\n${x2} ${y2} l S\n`);
            await pdf.append(`Q\nBT\n${textMatrix} Tm\n${runX} ${runY} Td\n`);
            runBox = undefined;
          };
          let isolatedUnderline = false, uniformUnderline = false, hardUnderlinePortion = false, commonUnderline = false;
          let localUnderline: {x: number; y: number; width: number; size: number; bold: boolean; italic: boolean; family: DocxFontFamily | undefined; kind: number; paint: string; deviceSpan: boolean; physicalWidth: number | undefined} | undefined;
          const finishLocalUnderline = async () => {
            if (!localUnderline) return;
            const {x, y, width, size, bold, italic, family, kind, paint, deviceSpan, physicalWidth} = localUnderline;
            const single = kind === 1 ? docxSingleUnderline(size, bold, italic, family) : undefined;
            const metrics = single ? {width: single.width, offsets: [-single.offset]} : docxDoubleUnderline(size, bold, italic, family);
            // Keep the painted extent until the selection is known to contain no hard blanks.
            const deviceWidth = deviceSpan ? width : !hardUnderlinePortion || commonUnderline ? physicalWidth : undefined;
            // A common hard-blank selection completes each text/blank portion in
            // twips before device conversion, unlike an isolated physical span.
            const span = commonUnderline && !deviceSpan && deviceWidth !== undefined ? Math.trunc(Math.round(deviceWidth * 20) / 2) / 10
              : deviceWidth !== undefined ? Math.trunc(Math.round(deviceWidth * 120) / 12) / 10 : width;
            const logical = !deviceSpan && hardUnderlinePortion && !commonUnderline;
            // Use one text-local transform, including the table translation.
            // Nested absolute coordinates lose precision at high resolution.
            await pdf.append(`ET\nq\n${logical ? matrix : `1 0 0 1 ${transform[4]! + x + (commonUnderline && !deviceSpan ? 0 : textOriginOffset)} ${transform[5]! + y}`} cm\n${paint} RG\n${metrics.width} w\n`);
            for (const offset of metrics.offsets) await pdf.append(`${logical ? x : 0} ${(logical ? y : 0) + offset} m\n${(logical ? x : 0) + span} ${(logical ? y : 0) + offset} l S\n`);
            await pdf.append(`Q\nBT\n${textMatrix} Tm\n${runX} ${runY} Td\n`);
            localUnderline = undefined;
          };
          const paint = async (value: string, bold: boolean, italic = false, size = 10, family?: DocxFontFamily, highlighted: boolean | string = false, math?: DocxMathBox, underline = 0, strike: boolean | "double" | "bold" | "/" | "X" = false, underlineColor?: string, characterSpacing = 0, horizontalScale = 100, outlined = false, emphasis = 0, rise = 0, shadow = false, color?: string, emboss = false, imprint = false, border?: DocxRunBorder, smallCaps = false, escapementSize?: number, turkishCase = false, position?: number, image?: RetainedImage, strikeWords = false) => {
            // ODT retains the authored family separately from its layout font.
            // Reuse the physical faces only for these authored table selections.
            if (odtGlyphOriginOffset !== undefined) {
              family = family === "Helvetica" && ["arial", "helvetica", "liberation sans"].includes(previousStyle?.sourceFontFamily?.toLowerCase() ?? "") ? "Arial"
                : family === "Times-Roman" && previousStyle?.sourceFontFamily?.toLowerCase() === "times new roman" ? "Times New Roman" : family;
              integerPaintWidths = family === "Arial" || family === "Times New Roman";
            }
            // Writer keeps exact layout height but emits the integer device height.
            // Reuse the body glyph adjustment path without changing cell line fitting.
            const deviceSize = text.roundBodyFontHeight && !direction && !position && !rise && !smallCaps
              && escapementSize === undefined && !characterSpacing && horizontalScale === 100
              && !previousStyle?.autoKerning && !previousStyle?.rotation
              ? Math.round(size * 10) / 10 : undefined;
            const fractionalHeight = deviceSize !== undefined && deviceSize !== size;
            integerPaintWidths ||= fractionalHeight;
            const scale = horizontalScale / 100, originalSize = size;
            const hardBlankPortions = integerPaintWidths && (characterSpacing <= 0 || !underline)
              && !border && !position && !smallCaps && !escapementSize && horizontalScale === 100
              && !previousStyle?.autoKerning && !previousStyle?.rotation && !previousStyle?.pageField;
            commentFont = {size, bold, italic, family};
            await pdf.append(`${horizontalScale} Tz\n`);
            let chunk = "";
            const flush = async () => {
              if (!chunk) return;
              if (!sameRunBorder(runBox?.border, border)) await finishCellBorder();
              if (border) {
                const clearance = border.width + border.space;
                const portionSize = escapementSize ?? originalSize;
                const positioned = position === undefined ? undefined : docxPosition(position, portionSize, bold, italic, family);
                const portionRise = positioned || escapementSize !== undefined ? 0 : rise;
                const ascent = positioned?.ascent ?? docxParagraphAscent(portionSize, bold, italic, family);
                const descent = positioned?.descent ?? docxFontHeight(portionSize, bold, italic, family) - ascent;
                const top = runY + portionRise + ascent + clearance, bottom = runY + portionRise - descent - clearance;
                if (!runBox) {
                  runBox = {border, left: runX, right: runX + clearance, top, bottom};
                  runX += clearance;
                  await pdf.append(`${textMatrix} Tm\n${runX} ${runY} Td\n`);
                } else { runBox.top = Math.max(runBox.top, top); runBox.bottom = Math.min(runBox.bottom, bottom); }
              }
              const spacing = docxCharacterSpacing(characterSpacing, size);
              const autoKerning = integerPaintWidths && !!previousStyle?.autoKerning && !smallCaps && !previousStyle?.rotation && !escapementSize && !previousStyle?.pageField;
              const leadingPair = autoKerning ? runKerning(previousCharacter, chunk[0]!, bold, italic, family) * size * scale : 0;
              const leadingTracking = spacing < 0 && previousSpacing === characterSpacing ? docxPortionTracking(previousCharacter, chunk[0]!, spacing) : 0;
              let expansion = 0;
              if (spaceTwips) for (const character of chunk) if (character === " ") expansion += spaceTwips / 20;
              const width = docxRunWidth(chunk, size, bold, italic, family, autoKerning) * scale + docxTextTracking(chunk, spacing) + leadingPair + leadingTracking + expansion;
              if (highlighted) {
                // Backgrounds cover the full portion around its unshifted baseline.
                const portionSize = escapementSize ?? size;
                const {ascent, descent} = position ? docxPosition(position, portionSize, bold, italic, family)
                  : docxHighlightMetrics(portionSize, bold, italic, family);
                await pdf.append(`ET\nq\n${matrix} cm\n${typeof highlighted === "string" ? [0, 2, 4].map(i => parseInt(highlighted.slice(i, i + 2), 16) / 255).join(" ") : "1 1 0"} rg\n${runX} ${runY - descent} ${width} ${ascent + descent} re f\nQ\nBT\n${textMatrix} Tm\n${runX} ${runY} Td\n`);
              }
              const startX = runX;
              const paintStartX = integerPaintWidths && !characterSpacing && paintedSize === size ? paintedX ?? startX : startX;
              // Reuse Writer's device advances without moving the layout cursor.
              // Cache this bounded chunk's origins once for both relief and ink.
              let paintOrigins: number[] | undefined;
              if (integerPaintWidths && (characterSpacing || autoKerning || fractionalHeight)) {
                if (!trackedGlyphs || trackedSize !== size) {
                  trackedGlyphs = hardBlankPortions && underline && characterSpacing < 0
                    ? docxHardBlankGlyphs(size, bold, italic, family, characterSpacing, blankMappings)
                    : docxTrackedGlyphs(size, bold, italic, family, characterSpacing, undefined, blankMappings,
                      fractionalHeight ? transform[4]! + textOriginOffset + runX : undefined, deviceSize);
                  trackedSize = size; trackedX = runX;
                }
                let previous = previousCharacter, priorSpacing = previousSpacing;
                paintOrigins = [];
                for (const character of chunk) {
                  const tracking = docxPortionTracking(previous, character, spacing);
                  if (tracking < 0 && priorSpacing === characterSpacing) trackedX += tracking;
                  const pair = autoKerning ? runKerning(previous, character, bold, italic, family) * size : 0;
                  trackedX += pair * scale;
                  paintOrigins.push(trackedX + trackedGlyphs(character, pair) * scale);
                  trackedX += docxRunWidth(character, size, bold, italic, family, false, 0, true) * scale + Math.max(0, tracking);
                  previous = character; priorSpacing = characterSpacing;
                }
              }
              let justifiedEnd: number | undefined;
              if (spaceTwips) {
                justifiedSpaces ??= docxJustifiedSpaces(size, bold, italic, family,
                  family === "Arial" || family === "Times New Roman" ? transform[4]! + textOriginOffset + paintStartX : undefined);
                let cursor = paintStartX, unexpanded = paintStartX, index = 0;
                const trackedOrigins = paintOrigins;
                paintOrigins = [];
                for (const character of chunk) {
                  const endsPortion = index === chunk.length - 1 && previousStyle && characterPosition === previousStyle.start + previousStyle.length
                    && !sameDocxRunProperties(previousStyle, followingStyle && !followingStyle.done ? followingStyle.value : undefined);
                  const beforeTwips = !justifiedCharacters || underline === 3 ? 0 : endsPortion ? spaceTwips : Math.floor(spaceTwips / 2);
                  const [before, after] = character === " " ? justifiedSpaces.space(beforeTwips, spaceTwips - beforeTwips) : [0, 0];
                  if (character !== " ") justifiedSpaces.append(character);
                  cursor += before;
                  paintOrigins.push(cursor + (trackedOrigins ? trackedOrigins[index]! - unexpanded : 0));
                  const advance = docxRunWidth(character, size, bold, italic, family, false, 0, true) * scale;
                  cursor += advance + after;
                  unexpanded += advance;
                  index++; justifiedCharacters++;
                }
                justifiedEnd = cursor;
              }
              const paintText = async (relief = false) => {
                if (runX !== paintStartX) {
                  await pdf.append(`[${formatPdfNumber((runX - paintStartX) / size / scale * 1000)}] TJ\n`);
                  runX = paintStartX;
                }
                if (characterSpacing || emphasis || autoKerning || fractionalHeight || spaceTwips) {
                  let index = 0;
                  for (const character of chunk) {
                    const tracking = docxPortionTracking(previousCharacter, character, spacing);
                    if (tracking < 0 && previousSpacing === characterSpacing) {
                      await pdf.append(`[${formatPdfNumber(-tracking / size / scale * 1000)}] TJ\n`);
                      runX += tracking;
                    }
                    const paintX = paintOrigins?.[index++];
                    if (paintX !== undefined && paintX !== runX) {
                      await pdf.append(`[${formatPdfNumber((runX - paintX) / size / scale * 1000)}] TJ\n`);
                      runX = paintX;
                    }
                    if (emphasis && !relief) {
                      const segments = docxEmphasisPath(character, emphasis, runX, runY + rise, size, bold, italic, family, scale);
                      if (segments.length) {
                        let path = "";
                        for (const segment of segments) {
                          if (segment.kind === "move") path += `${segment.x} ${segment.y} m\n`;
                          else if (segment.kind === "line") path += `${segment.x} ${segment.y} l\n`;
                          else if (segment.kind === "cubic") path += `${segment.x1} ${segment.y1} ${segment.x2} ${segment.y2} ${segment.x} ${segment.y} c\n`;
                          else if (segment.kind === "close") path += "h\n";
                        }
                        await pdf.append(`ET\nq\n${matrix} cm\n${textPaint} rg\n${path}f*\nQ\nBT\n${textMatrix} Tm\n${runX} ${runY} Td\n`);
                      }
                    }
                    runX += await pdf.text(character, bold, size, italic, family, 0, undefined, integerPaintWidths, deviceSize) * scale;
                    if (tracking > 0) {
                      await pdf.append(`[${formatPdfNumber(-tracking / size / scale * 1000)}] TJ\n`);
                      runX += tracking;
                    }
                    previousSpacing = characterSpacing;
                    previousCharacter = character;
                  }
                } else { runX += await pdf.text(chunk, bold, size, italic, family, 0, undefined, integerPaintWidths, deviceSize) * scale; previousSpacing = 0; previousCharacter = chunk.at(-1)!; }
              };
              if (shadow || emboss || imprint) {
                const ordinaryShadow = shadow && !emboss && !imprint;
                const offset = ordinaryShadow ? docxShadowOffset(size, bold, italic, family) : imprint ? -0.3 : 0.3;
                const gray = docxShadowColor(color ?? "000000");
                const relief = ordinaryShadow ? `${gray} ${gray} ${gray}` : textPaint === "0 0 0" || textPaint === "1 1 1" ? "0 0 0" : "0.7529411764705882 0.7529411764705882 0.7529411764705882";
                const [a, b, c, d, e, f] = transform;
                const reliefMatrix = [a, b, c, d, e! + textOriginOffset + (a! - c!) * offset, f! + (b! - d!) * offset].join(" ");
                const savedSpacing = previousSpacing, savedCharacter = previousCharacter;
                await pdf.append(`ET\n/Artifact << /ActualText <> >> BDC\nq\n${relief} rg\nBT\n${reliefMatrix} Tm\n${runX} ${runY} Td\n`);
                await paintText(true);
                runX = startX; previousSpacing = savedSpacing; previousCharacter = savedCharacter;
                await pdf.append(`ET\nQ\nEMC\nBT\n${textMatrix} Tm\n${runX} ${runY} Td\n${!ordinaryShadow && textPaint === "0 0 0" ? "1 1 1" : textPaint} rg\n`);
              }
              if (outlined && !emboss && !imprint) await pdf.append(`2 Tr\n0.25 w\n${textPaint} RG\n1 1 1 rg\n`);
              await paintText();
              // XML runs and storage chunks do not complete a formatting portion.
              // Keep its painted endpoint separately from the decoration/layout grid.
              if (justifiedEnd !== undefined) runX = justifiedEnd;
              paintedX = runX; paintedSize = size;
              const layoutX = startX + width;
              // Keep the physical annotation cursor independent of glyph painting.
              commentFit += docxComments && !characterSpacing && !border && !position && !smallCaps && !escapementSize && horizontalScale === 100
                && !previousStyle?.autoKerning && !previousStyle?.rotation && !previousStyle?.pageField && !image && !math
                ? docxCursorWidth(chunk, size, bold, italic, family) + expansion : NaN;
              portionWidth += width;
              // Completed text uses layout tracking, not quantized PDF TJ advances.
              // SwBlankPortion owns its width; negative kern adds nothing beside it.
              // Positive SwKernPortion keeps the final tracking width. Completing
              // both boundaries also restarts the following text's device paint.
              portionFit += (characterSpacing <= 0 || hardBlankPortions) && !border && !position && !smallCaps && !escapementSize && horizontalScale === 100
                ? docxFitWidth(chunk, size, bold, italic, family)
                  + docxTextTracking(chunk, docxFitSpacing(characterSpacing, size))
                  + (leadingTracking < 0 ? docxFitSpacing(characterSpacing, size) : 0)
                  + (autoKerning ? width - docxRunWidth(chunk, size, bold, italic, family) : expansion) : NaN;
              if (integerPaintWidths && runX !== layoutX) {
                runX = layoutX;
                await pdf.append(`${textMatrix} Tm\n${runX} ${runY} Td\n`);
              }
              if (outlined && !emboss && !imprint) await pdf.append(`0 Tr\n${textPaint} rg\n`);
              if (emboss || imprint) await pdf.append(`${textPaint} rg\n`);
              if (isolatedUnderline || uniformUnderline) {
                localUnderline ??= {x: isolatedUnderline ? paintStartX : startX + leadingTracking, y: runY, width: 0, size, bold, italic, family, kind: underline, deviceSpan: isolatedUnderline, physicalWidth: uniformUnderline && !autoKerning ? 0 : undefined,
                  paint: underlineColor ? [0, 2, 4].map(i => parseInt(underlineColor.slice(i, i + 2), 16) / 255).join(" ") : textPaint};
                localUnderline.width += isolatedUnderline ? docxFitWidth(chunk, size, bold, italic, family) : runX - startX - leadingTracking;
                if (localUnderline.physicalWidth !== undefined) localUnderline.physicalWidth += docxFitWidth(chunk, size, bold, italic, family) + expansion;
              } else if (underline === 1 || underline === 2 || underline === 3) {
                const underlineLeft = startX + leadingTracking;
                // Hard-blank portions retain their existing full decoration extent.
                const underlineRight = runX + (chunk.includes("\u00a0") ? 0 : Math.min(0, spacing));
                const single = underline !== 2 ? docxSingleUnderline(size, bold, italic, family) : undefined;
                const metrics = single ? {width: single.width, offsets: [-single.offset]} : docxDoubleUnderline(size, bold, italic, family);
                const ranges = underline === 3 ? wordUnderlineRanges(chunk, value => docxRunWidth(value, size, bold, italic, family, autoKerning) * scale + docxTextTracking(value, spacing)) : [[0, underlineRight - underlineLeft]];
                const linePaint = underlineColor ? [0, 2, 4].map(i => parseInt(underlineColor.slice(i, i + 2), 16) / 255).join(" ") : textPaint;
                await pdf.append(`ET\nq\n${matrix} cm\n`);
                for (const [left, right] of ranges) for (const offset of metrics.offsets) {
                  const underlineY = runY + (underline === 2 ? rise : 0) + offset;
                  if (underline === 1 && (emboss || imprint)) {
                    await pdf.append(serializeContentAst([docxReliefUnderline(underlineLeft, underlineRight, underlineY, metrics.width, color, underlineColor, imprint ? -0.3 : 0.3)]));
                    await pdf.append("\n");
                  }
                  // Each word ends with its own negative kern, without shifting the next word.
                  else await pdf.append(`${linePaint} RG\n${metrics.width} w\n${underlineLeft + left!} ${underlineY} m\n${underlineLeft + right! + (underline === 3 ? Math.min(0, spacing) : 0)} ${underlineY} l S\n`);
                }
                await pdf.append(`Q\nBT\n${textMatrix} Tm\n${runX} ${runY} Td\n`);
              }
              if (strike) {
                const single = strike === "double" ? undefined : docxSingleStrike(size, bold, italic, family, undefined, strike === "bold");
                const metrics = single ? {width: single.width, offsets: [single.offset]} : docxDoubleStrike(size, bold, italic, family);
                await pdf.append(`ET\nq\n${matrix} cm\n${textPaint} RG\n${metrics.width} w\n`);
                // Untracked table strikes share the physical text origin and 720dpi span.
                const strikeWidth = textOriginOffset && !characterSpacing && horizontalScale === 100 && !smallCaps && escapementSize === undefined && !autoKerning
                  ? Math.trunc(Math.round(docxFitWidth(chunk, size, bold, italic, family) * 120) / 12) / 10 : runX - startX;
                const ranges = strikeWords ? wordUnderlineRanges(chunk, value => docxRunWidth(value, size, bold, italic, family, autoKerning) * scale + docxTextTracking(value, spacing)) : [[0, strikeWidth]];
                for (const [left, right] of ranges) for (const offset of metrics.offsets) await pdf.append(`${startX + textOriginOffset + left!} ${runY + rise + offset} m\n${startX + textOriginOffset + right!} ${runY + rise + offset} l S\n`);
                await pdf.append(`Q\nBT\n${textMatrix} Tm\n${runX} ${runY} Td\n`);
              }
              if (runBox) runBox.right = runX - docxCharacterSpacing(Math.max(0, characterSpacing), size);
              chunk = "";
            };
            const finishHardPortion = async () => {
              await flush();
              // A hard blank keeps the entire selection on the logical grid,
              // including text buffered before a storage chunk boundary.
              hardUnderlinePortion = true;
              commonUnderline ||= uniformUnderline;
              await finishLocalUnderline();
              uniformUnderline = commonUnderline;
              if (Number.isFinite(portionFit)) {
                if (Number.isFinite(commentFit)) commentCorrection += (Math.round(commentFit * 20 + 1e-9) - Math.round(portionFit * 20 + 1e-9)) / 20;
                runX += Math.round(portionFit * 20 + 1e-9) / 20 - portionWidth;
                await pdf.append(`${textMatrix} Tm\n${runX} ${runY} Td\n`);
              }
              portionFit = portionWidth = commentFit = 0; trackedGlyphs = undefined; paintedX = undefined;
            };
            for (const character of value) {
              if (characterPosition === nextLine) {
                await flush();
                await finishLocalUnderline();
                await finishCellBorder();
                const nextBaseline = Number(await cellLines!.baselines.get(BigInt(line + 1))) / 1000;
                nextLine = ++line < cellLines!.count ? Number(await cellLines!.starts.get(BigInt(line))) : Infinity;
                runX = await lineOffset(); runY += baseline - nextBaseline; previousSpacing = 0; previousCharacter = "";
                portionFit = portionWidth = commentFit = commentCorrection = 0; trackedGlyphs = undefined; paintedX = undefined;
                await pdf.append(`${textMatrix} Tm\n${runX} ${runY} Td\n`);
                baseline = nextBaseline;
              }
              if (docxComment && !docxComment.done && docxComment.value.offset <= characterPosition) {
                const spacing = docxCharacterSpacing(characterSpacing, size);
                const kerning = integerPaintWidths && !!previousStyle?.autoKerning && !smallCaps && !previousStyle?.rotation && !escapementSize && !previousStyle?.pageField;
                const prefix = docxRunWidth(chunk, size, bold, italic, family, kerning) * scale + docxTextTracking(chunk, spacing)
                  + (chunk && kerning ? runKerning(previousCharacter, chunk[0]!, bold, italic, family) * size * scale : 0)
                  + (chunk && spacing < 0 && previousSpacing === characterSpacing ? docxPortionTracking(previousCharacter, chunk[0]!, spacing) : 0);
                const physical = Number.isFinite(commentFit) && !characterSpacing && !border && !position && !smallCaps && !escapementSize
                  && horizontalScale === 100 && !kerning && !previousStyle?.rotation && !previousStyle?.pageField && !image && !math;
                await emitDocxComments(characterPosition, () => transform[4]! + runX + commentCorrection + (physical
                  ? commentFit - portionWidth + docxCursorWidth(chunk, size, bold, italic, family) : prefix), size, bold, italic, family);
              }
              if (comment && !comment.done && comment.value.offset <= characterPosition) {
                await flush(); await emitComments(characterPosition, size);
              }
              if (image) {
                await flush();
                await finishCellBorder();
                const retained = await retainPdfImage(storage, image, signal, losslessImages, imageQuality, maxImageResolution);
                if (!retained) throw new Error("Invalid referenced DOCX image");
                if (retained.jpeg && retained.position === image.position) await decodeJpegToStorage({size: retained.size, read: (offset, length) => storage.read(retained.position + offset, length)}, storage, signal);
                const imageLeft = runX + (image.margins?.left ?? 0), imageBottom = runY + (image.margins?.bottom ?? 0);
                await pdf.append(`ET\nq\n${matrix} cm\n`);
                if (text instanceof RetainedRtfText && !image.crop?.some(value => value !== 0)) {
                  const clip = rtfPictureFrame(imageLeft + transform[4]!, imageBottom + transform[5]!, image.width, image.height, currentSize.height);
                  await pdf.append(`${clip.x - transform[4]!} ${clip.y - transform[5]!} ${clip.width} ${clip.height} re\nW n\n`);
                }
                if (pdf.tags) { await pdf.append(pdf.tags.end()); await pdf.append(await pdf.tags.begin("Figure", image.alt, cellTag)); }
                await pdf.image(retained, {
                  x: imageLeft + (image.flipHorizontal ? image.width : 0),
                  y: imageBottom + (image.flipVertical ? image.height : 0),
                  width: image.flipHorizontal ? -image.width : image.width,
                  height: image.flipVertical ? -image.height : image.height,
                  rotation: image.rotation ?? 0
                }, docxImagePdfCrop(image), image.opacity, image.frameBorders, image.frameShadow, image.framePadding, image.drawShadow, image.drawGlow);
                if (pdf.tags) { await pdf.append(pdf.tags.end()); await pdf.append(await pdf.tags.begin(0, undefined, cellTag)); }
                runX += image.width + (image.margins?.left ?? 0) + (image.margins?.right ?? 0);
                previousSpacing = 0; previousCharacter = ""; trackedGlyphs = undefined; paintedX = undefined;
                await pdf.append(`Q\nBT\n${textMatrix} Tm\n${runX} ${runY} Td\n`);
              } else if (math) {
                await flush();
                await pdf.append(`ET\nq\n${matrix} cm\n`);
                await paintMath(math, runX, runY + docxMathRise(math, textAscent, textDescent), textPaint);
                runX += math.width * docxMathSize; paintedX = undefined;
                await pdf.append(`Q\nBT\n${textMatrix} Tm\n${runX} ${runY} Td\n`);
              } else if (character === "\t" && paragraph.defaultTabStop !== undefined) {
                await flush();
                hardUnderlinePortion = true;
                await finishLocalUnderline();
                uniformUnderline = false;
                await finishCellBorder();
                const origin = paragraph.tabOffset ?? 0;
                const measured = await paragraph.tabWidth?.(characterPosition);
                // Complete the layout position so paint rounding cannot reuse the previous stop.
                runX = nextDocxTab(paragraph.tabStops ?? [], Math.round((origin + runX) * 20) / 20, Infinity, measured?.width, measured?.decimal, paragraph.defaultTabStop) - origin;
                previousSpacing = 0; previousCharacter = "";
                portionWidth = portionFit = commentFit = commentCorrection = 0; trackedGlyphs = undefined; paintedX = undefined;
                await pdf.append(`${textMatrix} Tm\n${runX} ${runY} Td\n`);
              } else if (character !== "\n") {
                const uppercase = smallCaps ? docxDisplayUppercase(character, turkishCase) : character;
                const paintSize = originalSize * (uppercase !== character ? 0.8 : 1);
                // SwBlankPortion paints '-' for logical U+2011 in the current face.
                const display = integerPaintWidths && character === "\u2011" ? "-" : uppercase;
                if (paintSize !== size) { await flush(); size = paintSize; }
                // Writer completes the text and each hard portion separately, across
                // storage chunks and equivalent XML runs, using original hmtx widths.
                // Negative underlines retain their selection extent; their glyph
                // cursor completes the hard blanks inside the unsplit chunk.
                const hardPortion = hardBlankPortions && (!characterSpacing || !underline)
                  && (character === "\u00a0" || character === "\u2011" && !characterSpacing);
                if (!hardBlankPortions && uniformUnderline && (character === "\u00a0" || character === "\u2011")) {
                  // Kerning bypasses hard-blank splitting, but its selection
                  // still keeps the logical underline origin, across chunks.
                  hardUnderlinePortion = true;
                  await finishLocalUnderline();
                  uniformUnderline = false;
                }
                if (hardPortion) await finishHardPortion();
                chunk += display;
                if (hardPortion) await finishHardPortion();
              }
              const point = character.codePointAt(0)!;
              characterPosition += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
            }
            await flush();
          };
          const transform = paragraph.top !== undefined ? [1, 0, 0, 1, x + (paragraph.inset ?? 6 + paragraph.left * (cellWidth - 12)), top - 16 - paragraph.top - offsetY] : direction === "tbRl" ? [0, -1, 1, 0, x + cellWidth - 16 - offsetX, top - (vertical?.top ?? 6)]
            : direction === "btLr" ? [0, 1, -1, 0, x + 16 + offsetX, bottom + (vertical?.bottom ?? 6)]
            : [1, 0, 0, 1, x + (vertical?.left ?? 6), textY];
          // Keep layout, backgrounds and decorations on the original transform.
          const matrix = transform.join(" ");
          const textMatrix = [...transform.slice(0, 4), transform[4]! + textOriginOffset, transform[5]!].join(" ");
          const clipBottom = bottom + (exactHeight === undefined ? 0 : vertical?.bottom ?? 0);
          const clipHeight = exactHeight === undefined ? height : Math.max(0, height - (vertical?.top ?? 0) - (vertical?.bottom ?? 0));
          await pdf.append(`q\n${!clip && !direction ? "" : `${x + overflow} ${clipBottom} ${cellWidth - overflow} ${clipHeight} re\nW n\n`}0 0 0 rg\nBT\n/Body 10 Tf\n${textMatrix} Tm\n${runX ? `${runX} 0 Td\n` : ""}`);
          const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
          const styles = paragraph.styles?.[Symbol.asyncIterator]();
          let style = await styles?.next(), followingStyle = await styles?.next(), position = 0;
          let precedingStyle: typeof previousStyle;
          let previousStyle = style && !style.done ? style.value : undefined;
          for await (const bytes of paragraph.text) {
            let offset = 0;
            while (offset < bytes.length) {
              signal.throwIfAborted();
              while (style && !style.done && style.value.start + style.value.length <= position) {
                await finishLocalUnderline();
                precedingStyle = style.value;
                style = followingStyle;
                followingStyle = await styles!.next();
              }
              const next = style && !style.done ? style.value : undefined;
              const active = next && next.start <= position ? next : undefined;
              const following = followingStyle && !followingStyle.done ? followingStyle.value : undefined;
              const ordinaryUnderline = !!textOriginOffset && paragraph.top !== undefined && !!active
                && (active.underline === 1 || active.underline === 2)
                && !active.characterSpacing && !active.verticalAlign && !active.baselineRise && !active.position
                && !active.smallCaps && !active.emphasis && !active.rotation && !active.outline && !active.shadow && !active.emboss && !active.imprint
                && !active.border && !active.image && !active.math && !active.pageField && active.escapementSize === undefined
                && (active.horizontalScale ?? 100) === 100;
              // Physical device spans require unkerned text. Uniform selections
              // retain the text origin even when their width uses shaped advances.
              isolatedUnderline = ordinaryUnderline && !!active && !active.autoKerning
                && !!(precedingStyle && !precedingStyle.underline && precedingStyle.start + precedingStyle.length === active.start
                  || following && !following.underline && active.start + active.length === following.start)
                && !(precedingStyle && precedingStyle.underline === active.underline && precedingStyle.start + precedingStyle.length === active.start)
                && !(following && following.underline === active.underline && active.start + active.length === following.start);
              uniformUnderline = ordinaryUnderline && active?.start === 0 && !precedingStyle && !following && (!hardUnderlinePortion || commonUnderline);
              while (nextImage && !nextImage.done && nextImage.value.textOffset <= position) {
                const image = nextImage.value;
                textY -= image.height * Math.min(1, Math.max(1, cellWidth - 12) / image.width) + (image.textOffset > previousText ? 16 : 0);
                previousText = image.textOffset;
                await pdf.append(`1 0 0 1 ${x + (vertical?.left ?? 6) + textOriginOffset} ${textY} Tm\n`);
                nextImage = await images!.next();
              }
              const length = Math.min(bytes.length - offset, nextImage && !nextImage.done ? nextImage.value.textOffset - position : Infinity, (active ? active.start + active.length : next?.start ?? Infinity) - position);
              const value = decoder.decode(bytes.subarray(offset, offset + length), {stream: true});
              if (value) {
                if (!sameDocxRunProperties(previousStyle, active)) {
                  if (integerPaintWidths && !previousStyle?.characterSpacing && Number.isFinite(portionFit) && !previousStyle?.rotation
                    && !previousStyle?.pageField && !previousStyle?.image && !previousStyle?.math) {
                    // Complete formatting and field portions in Writer layout units.
                    // Accumulate across equivalent XML runs and bounded storage chunks,
                    // keeping the painted glyph advances within each portion unchanged.
                    if (Number.isFinite(commentFit)) commentCorrection += (Math.round(commentFit * 20 + 1e-9) - Math.round(portionFit * 20 + 1e-9)) / 20;
                    runX += Math.round(portionFit * 20 + 1e-9) / 20 - portionWidth;
                    await pdf.append(`${textMatrix} Tm\n${runX} ${runY} Td\n`);
                  }
                  portionFit = portionWidth = commentFit = 0; trackedGlyphs = undefined; paintedX = undefined; justifiedSpaces = undefined; justifiedCharacters = 0;
                  previousCharacter = "";
                }
                previousStyle = active;
              }
              const color = active?.color;
              const nextPaint = color ? [0, 2, 4].map(start => parseInt(color.slice(start, start + 2), 16) / 255).join(" ") : "0 0 0";
              if (value && textPaint !== nextPaint) {
                await pdf.append(`${nextPaint} rg\n`);
                textPaint = nextPaint;
              }
              hasPageFields ||= !!active?.pageField;
              if (fieldValues && value && active?.pageFieldSource !== undefined) await retainField(active.pageFieldSource, active.pageField === "NUMPAGES" ? formatCounter(storyPageCount, active.pageFieldFormat ?? pageNumberFormat) : formatPageField(pageNumber, active.pageFieldFormat, active.odtPageField));
              if (value) await pdf.append(`${active?.baselineRise ?? 0} Ts\n`);
              if (value) await paint(active?.pageField ? (active.pageField === "NUMPAGES" ? formatCounter(storyPageCount, active.pageFieldFormat ?? pageNumberFormat) : formatPageField(pageNumber, active.pageFieldFormat, active.odtPageField)) : value, !!active?.bold, active?.italic, active?.size, active?.fontFamily, active?.highlight, active?.math, active?.underline, active?.strike, active?.underlineColor, active?.characterSpacing, active?.horizontalScale, active?.outline, active?.emphasis, active?.baselineRise, active?.shadow, active?.color, active?.emboss, active?.imprint, active?.border, active?.smallCaps && !active.pageField, active?.escapementSize, active?.turkishCase, active?.position, active?.image, active?.strikeWords);
              offset += length; position += length;
            }
          }
          await pdf.append("0 Ts\n");
          const tail = decoder.decode();
          if (tail) await paint(tail, false);
          await finishLocalUnderline();
          await finishCellBorder();
          await emitComments(Infinity, 10);
          await emitDocxComments(Infinity, () => transform[4]! + runX + commentCorrection + (Number.isFinite(commentFit) ? commentFit - portionWidth : 0), commentFont.size, commentFont.bold, commentFont.italic, commentFont.family);
          await pdf.append("ET\nQ\n");
          }
          if (pdf.tags) await pdf.append(pdf.tags.end());
          let imageTop = top - 6 - offsetY;
          previousText = 0;
          if (table.images) for await (const image of table.images(row, cell)) {
            signal.throwIfAborted();
            if (image.textOffset > previousText) imageTop -= 16;
            previousText = image.textOffset;
            const scale = Math.min(1, Math.max(1, cellWidth - 12) / image.width);
            const imageWidth = image.width * scale, imageHeight = image.height * scale;
            const retained = await retainPdfImage(storage, {...image, width: imageWidth, height: imageHeight}, signal, losslessImages, imageQuality, maxImageResolution);
            if (!retained) throw new Error("Invalid referenced DOCX image");
            if (retained.jpeg && retained.position === image.position) await decodeJpegToStorage({size: retained.size, read: (offset, length) => storage.read(retained.position + offset, length)}, storage, signal);
            await pdf.append(`q\n${x} ${bottom} ${cellWidth} ${height} re\nW n\n`);
            await pdf.image(retained, {
              x: x + 6 + (image.margins?.left ?? 0) + (image.flipHorizontal ? imageWidth : 0),
              y: image.flipVertical ? imageTop : imageTop - imageHeight,
              width: image.flipHorizontal ? -imageWidth : imageWidth,
              height: image.flipVertical ? -imageHeight : imageHeight,
              rotation: image.rotation ?? 0
            }, docxImagePdfCrop(image), image.opacity, image.frameBorders, image.frameShadow, image.framePadding, image.drawShadow, image.drawGlow);
            await pdf.append("Q\n");
            imageTop -= imageHeight;
          }
          if (!table.bidiVisual) x += cellWidth;
        }
        if (cellBorderLines) for await (const line of cellBorderLines.rowLines(row, tableLeft, top, bottom, width, first, last)) {
          signal.throwIfAborted();
          const {color, width} = line.border;
          await pdf.append(`q\n${[0, 2, 4].map(offset => parseInt(color.slice(offset, offset + 2), 16) / 255).join(" ")} RG\n${width} w\n${line.x1} ${line.y1} m\n${line.x2} ${line.y2} l\nS\nQ\n`);
        }
        y = bottom - layout.baselineInset; await yieldTurn(signal);
      };
      for (let row = 0; row < table.rows; row++) {
        signal.throwIfAborted();
        const needed = await neededHeight(row);
        if (!frame && layout.top - needed - (row >= headerRows ? headerHeight : 0) < layout.bottom)
          throw new Error("Unsupported DOCX row height: row and repeated headers do not fit on page");
        const newPage = !frame && y - needed < bodyBottom();
        if (newPage) {
          await finishPage();
          for (let header = 0; header < headerRows; header++) await drawRow(header, header === 0, false);
        }
        await drawRow(row, row === 0 || newPage && !headerRows, row === table.rows - 1 || !frame && y - await rowHeight(row) - await neededHeight(row + 1) < bodyBottom());
      }
      if (frame) { y = flowY; left = flowLeft; }
      else if (table.cellBorderModel) {
        // Writer's collapsed bottom edge extends beyond the final row box.
        let border = 0;
        if (table.cellBorderModel === "collapsing" && table.cellBorders && table.rows)
          for (let cell = 0; cell < await table.cells(table.rows - 1); cell++) {
            signal.throwIfAborted();
            border = Math.max(border, (await table.cellBorders(table.rows - 1, cell)).bottom?.width ?? 0);
          }
        previousAfter = spacing?.after ?? 0;
        y -= border + previousAfter;
      }
      // Inline note frames include the bottom border in their occupied height.
      else if (endnoteSeparator !== undefined) y -= table.borders?.bottom?.width ?? 0;
      // Page-margin layouts already reserve the following paragraph ascent.
      else if (!layout.baselineInset && !(text instanceof RetainedRtfText)) y -= 14;
      continue;
    }
    const flowY = y, flowAfter = previousAfter, flowLeading = previousLeading;
    if (frame?.anchor !== undefined && !measuring) {
      frame.x += Number(await frameAnchors.get(BigInt(frame.anchor * 2))) / 1_000_000;
      frame.y += Number(await frameAnchors.get(BigInt(frame.anchor * 2 + 1))) / 1_000_000;
    }
    let frameTransform: number[] | undefined;
    if (frame?.rotation) {
      const cos = Math.cos(frame.rotation), sin = Math.sin(frame.rotation), top = height - frame.y;
      // Keep wrapping in the frame's unrotated coordinates; rotate around its inset origin.
      frameTransform = [cos, sin, -sin, cos, frame.x - cos * frame.x + sin * top, top - sin * frame.x - cos * top];
      if (!measuring) await pdf.append(`q\n${frameTransform.map(formatPdfNumber).join(" ")} cm\n`);
    }
    if (frame) {
      left = frame.x; contentWidth = frame.width;
      let top = height - frame.y;
      if (frame.word?.anchor === "inline") {
        left += Number(await frameAnchors.get(BigInt(frame.word.id * 2)) ?? 0n) / 1_000_000;
        top = Number(await frameAnchors.get(BigInt(frame.word.id * 2 + 1)) ?? 0n) / 1_000_000 - frame.y;
      }
      if (frame.word) {
        left += frame.word.insets.left;
        top -= frame.word.insets.top;
        contentWidth -= frame.word.insets.left + frame.word.insets.right;
      }
      y = frame.first ? top : frameY;
      if (!measuring && frame.first && alignedFrame) {
        const free = Math.max(0, frame.height - Number(await frameHeights.get(BigInt(block))) / 1_000_000);
        y -= frame.verticalAlign === "middle" ? free / 2 : free;
      }
    }
    const heading = await text.isHeading(snapshot, block), columns = stories?.columnGap !== undefined;
    const paragraphFont = await text.paragraphFont?.(snapshot, block);
    const bodyFit = (!frame || !!frame.word) && endnoteSeparator === undefined;
    const dropCap = bodyFit ? await text.dropCap?.(snapshot, block) : undefined;
    let drop: Awaited<ReturnType<typeof retainDropCap>>, dropLine = 0, dropBytes = 0;
    if (dropCap) for await (const part of dropCapCharacters(text, snapshot, block, dropCap, signal)) dropBytes += part.length;
    let rtfLigatures = bodyFit && text instanceof RetainedRtfText;
    if (rtfLigatures) {
      for await (const style of text.styles!(snapshot, block)) {
        if (style.uri || style.image || style.textFrame || style.math || style.pageField || style.baselineRise || style.underline || style.strike || style.highlight) {rtfLigatures = false; break;}
      }
      if (rtfLigatures) for await (const bytes of text.streamBlock(snapshot, block)) {
        signal.throwIfAborted();
        if (bytes.some(byte => byte > 126 || byte < 32 && byte !== 10 && byte !== 13)) {rtfLigatures = false; break;}
      }
    }
    const bidi = dropCap ? undefined : await docxBidiParagraph(() => text.streamBlock(snapshot, block), text.styles ? () => text.styles!(snapshot, block) : undefined, heading, signal, await text.direction?.(snapshot, block), {...paragraphFont, fontFamily: docxRunFont(paragraphFont?.sourceFontFamily)}, bodyFit && !!text.bodyTextOriginOffset)
      ?? ((!frame || !!frame.word) && text instanceof RetainedOfficeBlocks && !!text.bodyTextOriginOffset && text.bodyGlyphOriginOffset === undefined || rtfLigatures
        ? await docxLigatureParagraph(range => text.streamBlock(snapshot, block, range), rtfLigatures ? () => (text as RetainedRtfText).styles(snapshot, block, true) : text.styles ? () => text.styles!(snapshot, block) : undefined, heading, signal, {...paragraphFont, fontFamily: docxRunFont(paragraphFont?.sourceFontFamily)}) : undefined);
    const outline = await text.outline?.(snapshot, block);
    const bodyPaint = bodyFit && !bidi;
    const odtBodyPaint = bodyPaint && odtGlyphOriginOffset !== undefined;
    const addExternalLeading = !text.roundBodyFontHeight || text.addExternalLeading !== false;
    const endnotePaint = endnoteSeparator !== undefined && !bidi;
    const discretionaryHyphens = bodyPaint && !(text instanceof RetainedPlainText);
    const retainLeadingGap = (bodyFit || endnotePaint) && retainGaps;
    const measureFit = bodyFit ? docxCursorWidth : docxRunWidth;
    const measureSpacing = bodyFit ? docxFitSpacing : docxCharacterSpacing;
    const textAlignment = await text.textAlignment?.(snapshot, block);
    const alignment = await text.alignment?.(snapshot, block), unitScale = bodyFit || alignment ? 1_000_000 : 1000;
    const centerLastLine = alignment === "both" && await text.centerLastLine?.(snapshot, block);
    let shrinkLines = !!text.justifyLinesWithShrinking && bodyFit && (alignment === "both" || alignment === "distribute") && !bidi;
    const tabStops = await text.tabStops?.(snapshot, block, contentWidth) ?? [];
    const tabLayout = !!tabStops.length || text.defaultTabStop !== undefined;
    const tabCompatibility = text.alignTabStopPosition !== false;
    const rotations = new IntegerTable(storage);
    let hasInlineImages = false, hasEscapement = false, hasRunBorders = false, hasPreservedSpaces = false;
    let underlineStyle: typeof paragraphStyle, uniformUnderline = true, uniformUnderlineFont = true, hasControlUnderline = false, underlineEnd = 0;
    const isolatedUnderlines = new IntegerTable(storage);
    const commonUnderlines = new IntegerTable(storage);
    let isolatedCount = 0, commonCount = 0, selectionStyle: typeof paragraphStyle, selectionEnd = 0, selectionUniform = true, selectionRetainedPortions = false, selectionPaintOnly = true, selectionBaselineOnly = true, selectionSuperscriptOnly = true;
    const finishUnderlineSelection = async () => {
      if (selectionStyle && selectionUniform && !selectionRetainedPortions) {
        await isolatedUnderlines.set(BigInt(isolatedCount * 2), BigInt(selectionStyle.start));
        await isolatedUnderlines.set(BigInt(isolatedCount * 2 + 1), BigInt(selectionEnd));
        isolatedCount++;
      } else if (bodyPaint && selectionStyle && (!odtBodyPaint || selectionStyle.underline === 1
        && (selectionStyle.fontFamily === "Helvetica" && ["arial", "helvetica", "liberation sans"].includes(selectionStyle.sourceFontFamily?.toLowerCase() ?? "")
          || selectionRetainedPortions && selectionUniform && (selectionStyle.fontFamily === "Times-Roman" && selectionStyle.sourceFontFamily?.toLowerCase() === "times new roman"
            || selectionStyle.fontFamily === "Courier"))
        && !selectionStyle.verticalAlign && !selectionStyle.revision && (selectionStyle.horizontalScale ?? 100) === 100)
        && (selectionStyle.underline === 1 || selectionStyle.underline === 2) && (selectionStyle.underline === 1 && selectionPaintOnly || (selectionBaselineOnly || selectionSuperscriptOnly && (selectionStyle.underline === 1 || selectionStyle.underline === 2))
        && !selectionStyle.rotation && !selectionStyle.outline && !selectionStyle.emboss && !selectionStyle.imprint
        && !selectionStyle.characterSpacing && !selectionStyle.autoKerning && !selectionStyle.verticalAlign && !selectionStyle.position
        && !selectionStyle.smallCaps && !selectionStyle.emphasis && (selectionStyle.horizontalScale ?? 100) === 100)) {
        await commonUnderlines.set(BigInt(commonCount * 3), BigInt(selectionStyle.start));
        await commonUnderlines.set(BigInt(commonCount * 3 + 1), BigInt(selectionEnd));
        await commonUnderlines.set(BigInt(commonCount * 3 + 2), BigInt(selectionSuperscriptOnly && (selectionStyle.underline === 1 || selectionStyle.underline === 2) ? Math.round((selectionStyle.size ?? size) * 20) : 0));
        commonCount++;
      }
      selectionStyle = undefined;
      selectionRetainedPortions = false;
      selectionUniform = selectionPaintOnly = selectionBaselineOnly = selectionSuperscriptOnly = true;
    };
    // Resolved document defaults need font measurements even without explicit run properties.
    let sized = text.defaultFont !== undefined || !!frame || !!bidi || !!tabStops.length || !!stories || alignment !== undefined;
    if (text.styles) for await (const style of text.styles(snapshot, block)) {
      // GetNextAttrImpl visits authored starts/ends even when effective properties
      // match. CheckSpecialUnderline counts those portions in the selection.
      let underlineBreak = false;
      let retainedUnderlinePortion = odtBodyPaint && style.underline === 1 && style.portionStart === style.start && style.start > 0;
      if (discretionaryHyphens && !odtBodyPaint && !bidi && style.underline === 1) {
        // SwControlCharPortion has zero width, but CheckSpecialUnderline still
        // counts it alongside the text portion when choosing a common underline.
        const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
        for await (const bytes of text.streamBlock(snapshot, block, style)) {
          await yieldTurn(signal);
          const value = decoder.decode(bytes, {stream: true});
          underlineBreak ||= style.length === 1 && (value === "\n" || value === "\r");
          if (value.includes("\u2060") || value.includes("\u200b") || value.includes("\ufeff")) { retainedUnderlinePortion = hasControlUnderline = true; break; }
        }
      }
      if (underlineBreak) {
        // Manual breaks end a decoration selection without contributing run properties.
        await finishUnderlineSelection();
        underlineEnd = style.start + style.length;
      } else {
        if (odtBodyPaint && retainedUnderlinePortion) uniformUnderline = false;
        if (style.start !== underlineEnd || underlineStyle && !sameDocxRunProperties(underlineStyle, style)) uniformUnderline = false;
        if (style.start !== underlineEnd || underlineStyle && !sameDocxRunProperties({...underlineStyle, color: style.color, underlineColor: style.underlineColor}, style)) uniformUnderlineFont = false;
        underlineEnd = style.start + style.length;
        underlineStyle ??= style;
        // Off portions and automatic subscripts end the common single selection
        // (Writer's IsUnderlineBreak). Subscripts retain their local underline.
        if (selectionStyle && ((endnotePaint ? !style.underline : style.underline !== selectionStyle.underline) || style.start !== selectionEnd
          || selectionStyle.underline === 1 && (style.verticalAlign === "subscript" || selectionStyle.verticalAlign === "subscript"))) await finishUnderlineSelection();
        if ((bodyPaint || endnotePaint) && typeof style.underline === "number" && style.underline > 0) {
          if (selectionStyle) {
            selectionUniform &&= sameDocxRunProperties(selectionStyle, style);
            // Writer's IsUnderlineBreak does not break on weight or posture changes.
            // Keep the same layout size; only ordinary ODT single lines opt in.
            selectionPaintOnly &&= sameDocxRunProperties({...selectionStyle, color: style.color, underlineColor: style.underlineColor,
              italic: odtBodyPaint && selectionStyle.underline === 1 ? style.italic : selectionStyle.italic,
              bold: odtBodyPaint && selectionStyle.underline === 1 ? style.bold : selectionStyle.bold}, style);
            selectionBaselineOnly &&= sameDocxRunProperties({...selectionStyle, baselineReset: style.baselineReset}, style);
            // Positive escapement contributes no height to CheckSpecialUnderline.
            // Eligible ordinary portions still share one full-size font.
            selectionSuperscriptOnly &&= !selectionStyle.verticalAlign && style.verticalAlign !== "subscript"
              && sameDocxRunProperties({...selectionStyle, verticalAlign: style.verticalAlign, size: selectionStyle.underline === 1 && style.verticalAlign === "superscript" ? style.size : selectionStyle.size}, style);
          }
          selectionRetainedPortions ||= retainedUnderlinePortion && (!!selectionStyle || !odtBodyPaint);
          selectionStyle ??= style;
          selectionEnd = style.start + style.length;
          // Do not move ordinary-space continuations or Unicode control portions.
          if (endnotePaint) for await (const bytes of text.streamBlock(snapshot, block, {start: style.start, length: style.length})) {
            await yieldTurn(signal);
            if (bytes.some(byte => byte <= 32 || byte > 126)) { selectionUniform = false; break; }
          }
        }
      }
      if (style.rotation) {
        const decoder = new TextDecoder(); let advance = 0;
        for await (const bytes of text.streamBlock(snapshot, block, {start: style.start, length: style.length})) {
          signal.throwIfAborted(); advance += docxRotationAdvance(decoder.decode(bytes, {stream: true}), style);
        }
        advance += docxRotationAdvance(decoder.decode(), style);
        await rotations.set(BigInt(style.start), BigInt(Math.round(advance * 1_000_000)));
      }
      hasPreservedSpaces ||= !!style.preserveSpace;
      hasRunBorders ||= !!style.border;
      hasInlineImages ||= !!style.image || !!style.textFrame;
      hasEscapement ||= style.escapementSize !== undefined;
      if (style.rotation || style.border || style.emphasis || style.horizontalScale || style.characterSpacing || style.image || style.textFrame || style.math || style.pageField || style.smallCaps || style.size !== undefined || style.fontFamily !== undefined) sized = true;
    }
    await finishUnderlineSelection();
    // text:s imports ordinary U+0020. Internal counted blanks are breakable;
    // keep the final suffix on the existing ExtraBlankWidth fitting path.
    let blankSuffix = 0;
    if (odtBodyPaint && hasPreservedSpaces) {
      let offset = 0;
      for await (const bytes of text.streamBlock(snapshot, block)) {
        for (const byte of bytes) { if (byte !== 32) blankSuffix = offset + 1; offset++; }
        await yieldTurn(signal);
      }
    }
    if (!sized && text.defaultTabStop !== undefined) for await (const bytes of text.streamBlock(snapshot, block)) {
      signal.throwIfAborted();
      if (bytes.includes(9)) { sized = true; break; }
    }
    const maximum = columns || sized ? Math.floor(contentWidth * unitScale) : Math.max(1, Math.floor(contentWidth * (heading ? 48 : 84) / 504));
    const indent = await text.indent?.(snapshot, block);
    const tabOverMargin = odtBodyPaint && !frame && text instanceof RetainedOfficeBlocks && text.tabOverMargin === true;
    const tabOverSpacing = odtBodyPaint && !frame && text instanceof RetainedOfficeBlocks && text.tabOverSpacing === true;
    // Later non-left stops act as right stops at the paragraph edge.
    // TabOverMargin takes precedence and keeps their extended anchor.
    // This is PDF layout state; authored stops remain intact for saved formats.
    if (tabOverMargin || tabOverSpacing) for (const [index, stop] of tabStops.entries()) {
      if (index > 0 && stop.position > contentWidth - (indent?.right ?? 0) && stop.alignment !== "left") {
        stop.alignment = "right";
        if (!tabOverMargin) stop.position = contentWidth - (indent?.right ?? 0);
      }
    }
    // Writer exposes the paragraph edge as an implicit left stop inside an
    // ordinary hanging indent. Nearer authored stops still win; list tabs
    // have separate compatibility rules. Keep the stop local to PDF layout.
    if (odtBodyPaint && !frame && indent && indent.firstLine < 0 && text instanceof RetainedOfficeBlocks
      && !await text.odtList(snapshot, block) && !tabStops.some(stop => stop.position === indent.left))
      tabStops.push({position: indent.left, alignment: "left"});
    const rtl = await text.direction?.(snapshot, block) === "rtl";
    // Apply the PDF device's glyph origin separately from layout and decoration.
    const bodyTextOriginOffset = (!frame || !!frame.word) && !rtl ? text.bodyTextOriginOffset ?? 0 : 0;
    const bodyGlyphOriginOffset = bodyTextOriginOffset + (!rtl && (text instanceof RetainedRtfText
      ? bodyFit && !alignment && (!bidi || rtfLigatures) : bodyPaint) ? text.bodyGlyphOriginOffset ?? 0 : 0);
    const paragraphFill = await text.paragraphFill?.(snapshot, block);
    const paragraphBox = await text.paragraphBox?.(snapshot, block);
    const joinsNext = async () => {
      if (!paragraphBox?.joinBorder || !Object.values(paragraphBox.borders).some(Boolean) || frame || block + 1 >= snapshot.count
        || await text.pageBreak?.(snapshot, block + 1) || await text.pageBreakBefore?.(snapshot, block + 1)
        || await text.textFrame?.(snapshot, block + 1)) return false;
      const next = await text.paragraphBox?.(snapshot, block + 1);
      if (!next) return false;
      const nextIndent = await text.indent?.(snapshot, block + 1);
      for (const side of ["left", "right"] as const) {
        if ((indent?.[side] ?? 0) !== (nextIndent?.[side] ?? 0)
          || (paragraphBox.padding[side] ?? 0) !== (next.padding[side] ?? 0)) return false;
      }
      return (["top", "right", "bottom", "left"] as const).every(side => {
        const a = paragraphBox.borders[side], b = next.borders[side];
        return a?.width === b?.width && a?.style === b?.style && a?.color === b?.color;
      });
    };
    const joinNext = await joinsNext();
    let joinPrevious = !!pendingParagraphBorder;
    // Retain only two side runs so dashes stay continuous across text lines.
    const dashedSides = new Map<"left" | "right", number>();
    const paintParagraphBorder = async (edge: "top" | "right" | "bottom" | "left", fromX: number, fromY: number, toX: number, toY: number) => {
      const border = paragraphBox!.borders[edge]!;
      const color = [0, 2, 4].map(offset => parseInt(border.color.slice(offset, offset + 2), 16) / 255).join(" ");
      // Writer uses fixed point lengths, with bottom/left starting at the far end.
      const dashed = border.style === "dashed" || border.style === "dotted";
      if (dashed && (edge === "bottom" || edge === "left")) {
        [fromX, toX] = [toX, fromX]; [fromY, toY] = [toY, fromY];
      }
      await pdf.append(`q\n${border.style === "dotted" ? "[0.5 1] 0 d\n0 J\n" : dashed ? "[8 2.5] 0 d\n" : ""}${color} RG\n${border.width} w\n${fromX} ${fromY} m\n${toX} ${toY} l\nS\nQ\n`);
    };
    const inset = (side: "top" | "right" | "bottom" | "left") => (paragraphBox?.padding[side] ?? 0) + paragraphBorderWidth(paragraphBox?.borders[side]);
    let lineSpan: {left: number; right: number} | undefined;
    const lineIndent = (first: boolean, line = dropLine) => lineSpan?.left ?? inset("left") + (indent?.left ?? 0) + (first ? indent?.firstLine ?? 0 : 0)
      + (drop && line < dropCap!.lines ? drop.width : 0);
    const lineWidth = (first: boolean, line = dropLine) => lineSpan ? lineSpan.right - lineSpan.left : contentWidth - lineIndent(first, line) - (indent?.right ?? 0) - inset("right");
    if (lineWidth(true) <= 0 || lineWidth(false) <= 0) throw new Error("Unsupported DOCX paragraph indent: no text width");
    const lineMaximum = (first: boolean, line = dropLine) => Math.max(1, Math.floor(columns || sized ? lineWidth(first, line) * unitScale : maximum * lineWidth(first, line) / contentWidth));
    const space = columns ? docxColumnTextWidth(" ", heading) : 1, decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    const size = heading ? 18 : 11;
    // The page cursor reserves the body-font inset, regardless of heading size.
    // Frames instead reserve their own font size before painting the first line.
    const baselineInset = frame ? size : layout.baselineInset || 11;
    const ascentOffset = !frame && !layout.baselineInset ? baselineInset - docxParagraphAscent(baselineInset, undefined, undefined, undefined, undefined, addExternalLeading) : 0;
    let textAscent = bidi?.textAscent ?? 0, textDescent = bidi?.textDescent ?? 0;
    if (!textAscent && text.styles) for await (const style of text.styles(snapshot, block)) {
      if (style.presentationMarker || dropCap && style.start + style.length <= dropBytes) continue;
      const surroundingSize = style.size ?? size;
      const a = docxParagraphAscent(surroundingSize, style.bold ?? heading, !!style.italic, style.fontFamily, undefined, addExternalLeading);
      textAscent = Math.max(textAscent, a);
      textDescent = Math.max(textDescent, docxFontHeight(surroundingSize, style.bold ?? heading, !!style.italic, style.fontFamily, undefined, addExternalLeading) - a);
    }
    const mathAscent = bidi?.textAscent ? bidi.mathAscent : textAscent;
    const mathDescent = bidi?.textAscent ? bidi.mathDescent : textDescent;
    const authoredSpacing = await text.lineSpacing?.(snapshot, block);
    const grid = !frame && await text.snapToGrid?.(snapshot, block) !== false ? currentSize.lineGrid : undefined;
    const characterGrid = bodyFit && !frame && !bidi ? grid?.character : undefined;
    const gridPositions = characterGrid ? new IntegerTable(storage) : undefined;
    if (characterGrid) {
      const cursor = new DocxCharacterGrid(characterGrid), decoder = new TextDecoder();
      const styles = text.styles?.(snapshot, block)[Symbol.asyncIterator]();
      let style = await styles?.next(), offset = 0;
      const finish = async (portion: ReturnType<DocxCharacterGrid["finish"]>) => {
        if (!portion) return;
        await gridPositions!.set(BigInt(portion.first * 6 + 4), BigInt(Math.round(portion.leading * 1_000_000)));
        await gridPositions!.set(BigInt(portion.last * 6 + 5), BigInt(Math.round(portion.padding * 1_000_000)) + 1_000_000n);
      };
      for await (const bytes of text.streamBlock(snapshot, block)) {
        signal.throwIfAborted();
        for (const character of decoder.decode(bytes, {stream: true})) {
          while (style && !style.done && style.value.start + style.value.length <= offset) style = await styles!.next();
          const active = style && !style.done && style.value.start <= offset ? style.value : undefined;
          const {glyph, finished} = cursor.append(character, offset, active, heading);
          await finish(finished);
          for (const [index, value] of [glyph.layout, glyph.paint, glyph.width, glyph.portion].entries())
            await gridPositions!.set(BigInt(offset * 6 + index), BigInt(Math.round(value * 1_000_000)));
          const cp = character.codePointAt(0)!;
          offset += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
        }
      }
      await finish(cursor.finish());
    }
    const gridGlyph = async (offset: number): Promise<GridGlyph> => {
      const values: number[] = [];
      for (let index = 0; index < 4; index++) values.push(Number(await gridPositions!.get(BigInt(offset * 6 + index))) / 1_000_000);
      return {layout: values[0]!, paint: values[1]!, width: values[2]!, portion: values[3]!};
    };
    const spacingRule = grid ? undefined : authoredSpacing;
    const lineSpacing = spacingRule?.rule === "auto" ? spacingRule.line / 240 : 1;
    const measurementStyles = text.styles?.(snapshot, block)[Symbol.asyncIterator]();
    let measurementStyle = await measurementStyles?.next();
    let paragraphStyle = measurementStyle && !measurementStyle.done ? measurementStyle.value : undefined;
    if (dropCap && text.styles) for await (const style of text.styles(snapshot, block)) {
      if (style.start + style.length > dropBytes) {paragraphStyle = style; break;}
    }
    if (dropCap && !frame && !bidi) {
      const natural = docxFontHeight(paragraphStyle?.size ?? size, paragraphStyle?.bold, paragraphStyle?.italic, paragraphStyle?.fontFamily, undefined, addExternalLeading);
      drop = await retainDropCap(text, snapshot, block, dropCap,
        docxLineAdvance(natural, spacingRule) * (dropCap.lines - 1) + textAscent, lineWidth(true), signal);
    }
    const markerTab = paragraphStyle?.presentationMarker ? paragraphStyle.start + paragraphStyle.length - 1 : -1;
    if (paragraphStyle?.presentationMarker && text.styles) {
      for await (const style of text.styles(snapshot, block)) if (!style.presentationMarker) { paragraphStyle = style; break; }
    }
    let position = 0, start = 0, wordBytes = 0, wordUnits = 0, count = 0, ascent = 0, descent = 0, natural = 0, hasImage = false;
    // Keep the normal word bands for wrapped and hard-break continuations.
    // Only explicit compatibility settings select the first-line bands.
    const firstLineMetrics = bodyFit && !bidi && text.ignoreTabsAndBlanksForLineCalculation ? new IntegerTable(storage) : undefined;
    let firstAscent = 0, firstDescent = 0, firstNatural = 0;
    let wordPaintAdjustment = 0, gapPaintAdjustment = 0, terminalKern = 0;
    let terminalWord: {index: number; length: number; units: number; adjustment: number; kern: number} | undefined;
    let hasDiscretionaryBreaks = false;
    const joinedGaps = new IntegerTable(storage);
    let hasJoinedGaps = false, joinedWordUnits = 0;
    let joinedWordMaximum: number | undefined;
    let pendingBreak: number | undefined;
    let pendingIdeograph = false;
    let forcedSpaceUnits: number | undefined;
    let lastForcedSpaceUnits = 0, lastForcedSpaceAdjustment = 0;
    let gapUnits = 0, gapPosition = 0, whitespace = false;
    let leadingBlanks = odtBodyPaint && blankSuffix > 0;
    let tab = -1, spanUnits = 0, decimalUnits: number | undefined, wordDecimal: number | undefined;
    // The selected stop is known only when lines are laid out. Measure each
    // distinct ODT delimiter once per field, bounded by the 64 authored stops.
    const tabDecimals = [...new Set(tabStops.flatMap(stop => stop.alignment === "decimal" && stop.decimalCharacter && stop.decimalCharacter !== "." ? [stop.decimalCharacter] : []))]
      .map(character => ({character, width: undefined as number | undefined}));
    const decimalWidths = tabDecimals.length ? new IntegerTable(storage) : undefined;
    let tabNumber = false, markerUnderlineEnd = 0;
    const finishTab = async () => {
      if (tab < 0) return;
      // Tab records reuse the otherwise unused ascent/descent slots for span metrics.
      await words.set(BigInt(tab * 9 + 3), BigInt(Math.round(spanUnits)));
      await words.set(BigInt(tab * 9 + 4), BigInt(Math.round(decimalUnits ?? spanUnits)));
      for (const [index, decimal] of tabDecimals.entries()) {
        await decimalWidths!.set(BigInt(tab * tabDecimals.length + index), BigInt(Math.round(decimal.width ?? spanUnits)));
        decimal.width = undefined;
      }
      tab = -1; spanUnits = 0; decimalUnits = undefined; tabNumber = false;
    };
    const tabPosition = async (word: number, position: number) => {
      // Impress labels create their own space; only authored body tabs advance
      // to the next stop when the label reaches or exceeds its reserved width.
      if (markerTab >= 0 && Number(await words.get(BigInt(word * 9))) === markerTab)
        return Math.max(lineIndent(false), position);
      let next: typeof tabStops[number] | undefined;
      for (const stop of tabStops) if (stop.position > position + 0.001 && (!next || stop.position < next.position)) next = stop;
      let decimal = Number(await words.get(BigInt(word * 9 + 4))) / unitScale;
      if (decimalWidths) {
        const index = tabDecimals.findIndex(value => value.character === next?.decimalCharacter);
        if (index >= 0) decimal = Number(await decimalWidths.get(BigInt(word * tabDecimals.length + index))) / unitScale;
      }
      // Writer admits the first stored stop beyond the paragraph edge, then
      // caps a right tab's anchor before subtracting the whole field width.
      // Keep the authored stop for selection and leave overflow modes alone.
      const right = odtBodyPaint && !frame && next?.alignment === "right" && text instanceof RetainedOfficeBlocks
        && text.tabOverSpacing === false && text.tabOverMargin === false
        ? lineIndent(false) + lineWidth(false) : tabOverMargin ? Infinity : contentWidth;
      const width = Number(await words.get(BigInt(word * 9 + 3))) / unitScale;
      const start = nextDocxTab(tabStops, position, right, width,
        decimal, text.defaultTabStop, !!text.writerPageGeometry && bodyFit, text.alignTabStopPosition);
      // Writer gives a centered field only the space remaining to the right
      // of its anchor, moving the rest to the left without passing prior text.
      if (odtBodyPaint && !frame && next?.alignment === "center" && text instanceof RetainedOfficeBlocks
        && text.tabOverSpacing === false && text.tabOverMargin === false)
        return Math.max(position, Math.min(start, lineIndent(false) + lineWidth(false) - width));
      return start;
    };
    let wordBorder: DocxRunBorder | undefined, firstBorder: DocxRunBorder | undefined, gapBorder = 0n;
    const finishWord = async (hyphenWidth = 0) => {
      if (!wordBytes) return;
      wordUnits += (wordBorder ? wordBorder.width + wordBorder.space : 0) * unitScale;
      if (hasRunBorders) {
        await wordBorders.set(BigInt(count * 3), packRunBorder(firstBorder));
        await wordBorders.set(BigInt(count * 3 + 1), packRunBorder(wordBorder));
        await wordBorders.set(BigInt(count * 3 + 2), gapBorder);
      }
      wordBorder = undefined; firstBorder = undefined;
      await words.set(BigInt(count * 9), BigInt(start)); await words.set(BigInt(count * 9 + 1), BigInt(wordBytes));
      // Paint keeps its existing PDF advances after fitting with the original font.
      if (bodyFit && alignment) for (const [field, value] of [wordPaintAdjustment, gapPaintAdjustment].entries()) {
        const rounded = Math.round(value);
        await paintAdjustments.set(BigInt(count * 3 + field), BigInt(rounded < 0 ? -rounded * 2 - 1 : rounded * 2));
      }
      if (bodyFit && alignment) await paintAdjustments.set(BigInt(count * 3 + 2), BigInt(Math.round(terminalKern * 20)));
      wordPaintAdjustment = 0; terminalKern = 0;
      // Quantize only completed words for the bounded integer table, at micro-point precision.
      await words.set(BigInt(count * 9 + 2), BigInt(Math.round(wordUnits)));
      await words.set(BigInt(count * 9 + 3), BigInt(Math.ceil(ascent * 1000)));
      await words.set(BigInt(count * 9 + 4), BigInt(Math.ceil(descent * 1000)));
      if (firstLineMetrics) {
        await firstLineMetrics.set(BigInt(count * 3), BigInt(Math.ceil(firstAscent * 1000)));
        await firstLineMetrics.set(BigInt(count * 3 + 1), BigInt(Math.ceil(firstDescent * 1000)));
        await firstLineMetrics.set(BigInt(count * 3 + 2), BigInt(Math.round(firstNatural * 1_000_000)));
        firstAscent = 0; firstDescent = 0; firstNatural = 0;
      }
      // Condensation can make the gap negative; zigzag keeps the integer table unsigned.
      await words.set(BigInt(count * 9 + 5), Math.round(gapUnits) < 0 ? BigInt(-Math.round(gapUnits)) * 2n - 1n : BigInt(Math.round(gapUnits)) * 2n);
      await words.set(BigInt(count * 9 + 6), BigInt(gapPosition));
      // Kinds above 2 encode a discretionary ending: 3 + its visible hyphen width.
      await words.set(BigInt(count * 9 + 7), hyphenWidth ? BigInt(3 + Math.round(hyphenWidth)) : hasImage ? 2n : 0n);
      await words.set(BigInt(count * 9 + 8), BigInt(Math.round(natural * 1_000_000)));
      if (tab >= 0) {
        if (spanUnits) spanUnits += gapUnits;
        if (decimalUnits === undefined && wordDecimal !== undefined) decimalUnits = spanUnits + wordDecimal;
        spanUnits += wordUnits;
      }
      joinedWordUnits = 0; joinedWordMaximum = undefined;
      count++; wordBytes = 0; wordUnits = 0; wordDecimal = undefined; ascent = 0; descent = 0; natural = 0; hasImage = false;
    };
    let previousCharacter = "", previousStyle = paragraphStyle, previousPaintSize = size, previousFitSize = size;
    let previousSourceCharacter = "", pendingSpace = "", hasHardBlank = false, simpleUnderlineText = true;
    const scan = async (value: string, final = false) => {
      value = pendingSpace + value;
      // Retain at most one trailing space so its neighbor is known even when
      // the stream splits immediately after WJ + space.
      pendingSpace = !final && value.endsWith(" ") ? " " : "";
      const limit = value.length - pendingSpace.length;
      let offset = 0;
      for (const character of value) {
        if (offset === limit) break;
        const point = character.codePointAt(0)!;
        const ideograph = point >= 0x3400 && point <= 0x9fff || point >= 0xf900 && point <= 0xfaff || point >= 0x20000 && point <= 0x2fa1f;
        const closingPunctuation = discretionaryHyphens && "、。，！？：；）」》".includes(character);
        // Keep an ideograph and its closing punctuation in one fitted token.
        // This state survives both retained stream and style boundaries.
        if (pendingIdeograph && !closingPunctuation && !"\u00a0\u202f\u2011\u2060\ufeff".includes(character)) {
          await finishWord();
          gapUnits = 0; gapPaintAdjustment = 0; gapPosition = position;
        }
        pendingIdeograph = false;
        const joinedSpace = discretionaryHyphens && !bidi && character === " " && previousSourceCharacter === "\u2060" && value[offset + 1] !== " ";
        const startsBlankSuffix = character === " " && previousSourceCharacter !== " ";
        previousSourceCharacter = character;
        hasHardBlank ||= character === "\u00a0";
        simpleUnderlineText &&= character.length === 1 && (character >= " " && character <= "~" || character === "\u00a0");
        if (character !== " ") terminalWord = undefined;
        offset += character.length;
        // Unicode B2 permits breaks on either side of an em-dash group,
        // while BA permits only a break after an en-dash group. Neither splits
        // adjacent matching dashes, including across stream chunks.
        if (discretionaryHyphens && !bidi && wordBytes
          && character !== "–" && character !== "\u2060" && character !== "\ufeff"
          && (character === "—" && previousCharacter !== "—" && previousCharacter !== "\u2060" && previousCharacter !== "\ufeff"
            || previousCharacter === "—" && character !== "—"
            || previousCharacter === "–")) {
          await finishWord();
          gapUnits = 0; gapPaintAdjustment = 0; gapPosition = position;
        }
        if (pendingBreak !== undefined) {
          // Keep the candidate in the current word until its next source character
          // is known, including across retained stream and style boundaries.
          // Adjacent ordinary hyphens belong to the same unbroken group.
          // A word joiner suppresses ordinary boundaries, but retains a soft-hyphen break.
          if ((character !== "\u2060" || pendingBreak > 0) && character !== "\ufeff"
            && !((previousCharacter === "-" || previousCharacter === "\u2010") && (character === "-" || character === "\u2010"))) {
            await finishWord(pendingBreak);
            gapUnits = 0; gapPaintAdjustment = 0; gapPosition = position;
          }
          pendingBreak = undefined;
        }
        const bytes = point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
        while (measurementStyle && !measurementStyle.done && measurementStyle.value.start + measurementStyle.value.length <= position) measurementStyle = await measurementStyles!.next();
        if (drop && position < drop.length) {position += bytes; start = gapPosition = position; continue;}
        const active = measurementStyle && !measurementStyle.done && measurementStyle.value.start <= position ? measurementStyle.value : undefined;
        if (leadingBlanks && (character !== " " || !active?.preserveSpace)) {
          // Writer keeps the consumed leading blank portion when the first word
          // moves to the next line. Give that portion its own source and metrics.
          await finishWord();
          leadingBlanks = false; gapUnits = 0; gapPaintAdjustment = 0; gapPosition = position;
        }
        const rotation = active?.rotation ? docxRotationMetrics(Number(await rotations.get(BigInt(active.start))) / 1_000_000, active) : undefined;
        const measuredBorder = bidi ? undefined : active?.border;
        hasPageFields ||= !!active?.pageField;
        // Writer TXT fallback glyphs keep the authored Courier line metrics.
        const bidiFont = text instanceof RetainedPlainText && text.stories ? undefined : await bidi?.fontAt(position);
        // Writer line bands use the resolved primary face, independently of glyph fallback.
        const metricFont = (!frame ? bidiFont?.primaryFont : undefined) ?? bidiFont?.font;
        const runSize = active?.math ? docxMathSize : bidiFont?.size ?? active?.size ?? (character === "\n" && !frame ? paragraphFont?.size : undefined) ?? size;
        const lineSize = bidiFont?.citationSize ?? active?.citationSize ?? (active?.smallCaps && !bidiFont?.complexScript ? active.size ?? size : runSize);
        const frameMetrics = frame && !frame.word && !frame.writer ? odpFontMetrics(runSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily) : undefined;
        // Impress line boxes exclude external font leading.
        const runHeight = frameMetrics
          ? frameMetrics.height
          : docxFontHeight(lineSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily, metricFont, addExternalLeading);
        const softHyphen = (discretionaryHyphens || endnotePaint) && character === "\u00ad";
        const zeroWidthBreak = (discretionaryHyphens || endnotePaint) && character === "\u200b";
        const invisible = softHyphen || zeroWidthBreak || (discretionaryHyphens || endnotePaint) && (character === "\u00ad" || character === "\u2060" || character === "\ufeff");
        let display = invisible || active?.checkbox !== undefined ? "" : active?.pageField ? (active.pageField === "NUMPAGES" ? formatCounter(storyPageCount, active.pageFieldFormat ?? pageNumberFormat) : formatPageField(pageNumber + storyPageCount - 1, active.pageFieldFormat, active.odtPageField)) : active?.smallCaps ? docxDisplayUppercase(character, active.turkishCase) : character;
        const script = docxScript(runSize, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis);
        const paintSize = script.size * (!active?.pageField && active?.smallCaps && display !== character ? 0.8 : 1);
        const measureScript = !frame && active?.verticalAlign ? docxFitWidth : measureFit;
        const fitSize = (!frame && !active?.math ? script.layoutSize : script.size) * (!active?.pageField && active?.smallCaps && display !== character ? 0.8 : 1);
        // Measure the painted hyphen without changing the logical no-break character.
        if ((discretionaryHyphens || endnotePaint) && character === "\u2011") display = "-";
        const kern = !invisible && continuesRunKerning(previousStyle, active) && active && !active.math && !active.image && !active.pageField
          && !previousStyle?.math && !previousStyle?.image && !previousStyle?.pageField
          && active.verticalAlign === previousStyle?.verticalAlign && active.smallCaps === previousStyle?.smallCaps && !bidi
          ? runKerning(previousCharacter, display, previousStyle?.bold ?? heading, !!previousStyle?.italic, previousStyle?.fontFamily) * previousFitSize * (previousStyle?.horizontalScale ?? 100) / 100 : 0;
        const tracking = measureSpacing(active?.characterSpacing, fitSize);
        // Spacing belongs between glyphs. A line's final positive tracking must
        // not force the last word to wrap; the next gap owns that advance.
        const trackingAdvance = !invisible && previousCharacter && !bidi ? Math.max(0, measureSpacing(previousStyle?.characterSpacing, previousFitSize))
          + (tracking < 0 && sameDocxRunProperties(previousStyle, active) ? docxPortionTracking(previousCharacter, character, tracking) : 0) : 0;
        const markerAdvance = active && position + bytes === active.start + active.length ? active.markerAdvance ?? 0 : 0;
        const kernUnits = markerAdvance * unitScale + (bodyFit ? (kern + trackingAdvance) * unitScale : Math.round((kern + trackingAdvance) * unitScale));
        const paintTracking = docxCharacterSpacing(active?.characterSpacing, paintSize);
        const trackingAdjustment = bodyFit && alignment && alignment !== "center" && alignment !== "right" && !invisible && previousCharacter && !bidi ? (Math.max(0, docxCharacterSpacing(previousStyle?.characterSpacing, previousPaintSize))
          + (paintTracking < 0 && sameDocxRunProperties(previousStyle, active) ? docxPortionTracking(previousCharacter, character, paintTracking) : 0) - trackingAdvance) * unitScale : 0;
        // ODT Arial, Helvetica and Times keep standard metrics for fitting, but Writer allocates
        // justified glue and alignment from physical layout advances. A
        // font-metric difference can cross a twip boundary before alignment.
        const odtPhysicalAlignment = odtBodyPaint && (alignment === "both" || alignment === "center" || alignment === "right")
          && (active?.fontFamily === "Times-Roman" && active.sourceFontFamily?.toLowerCase() === "times new roman"
            || active?.fontFamily === "Helvetica" && ["arial", "helvetica", "liberation sans"].includes(active.sourceFontFamily?.toLowerCase() ?? ""))
          && !active.characterSpacing && !active.autoKerning
          && !active.smallCaps && !active.rotation && !active.pageField && (active.horizontalScale ?? 100) === 100;
        // Keep established expansion metrics independent of integer body PDF widths.
        const glyphAdjustment = bodyFit && alignment && (alignment !== "center" && alignment !== "right" || odtPhysicalAlignment) && !bidi && !active?.verticalAlign && !active?.image && !active?.math ? ((odtPhysicalAlignment ? docxFitWidth(display, paintSize, active.bold ?? heading, !!active.italic, active.fontFamily === "Helvetica" ? "Arial" : "Times New Roman") : docxRunWidth(display, paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily, false, 0, bodyPaint && shrinkLines))
          - measureScript(display, fitSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily)) * ((active?.horizontalScale ?? 100) / 100) * unitScale : 0;
        previousStyle = active;
        previousPaintSize = paintSize; previousFitSize = fitSize;
        previousCharacter = character === "\n" || character === "\t" ? "" : display;
        if (character === "\t" || character === "\u00ad") shrinkLines = false;
        const breakableSpace = !leadingBlanks && (!active?.preserveSpace || odtBodyPaint && character === " " && position < blankSuffix);
        // BreakCut consumes only an oversized first glyph. Its following spaces
        // form a real text portion on the next line; discard only its overflow.
        if (character !== " ") forcedSpaceUnits = undefined;
        else if (bodyPaint && retainGaps && !rotation && !active?.combine && !active?.ruby && breakableSpace
          && wordBytes && wordUnits > lineMaximum(count === 0)) {
          await finishWord();
          gapUnits = 0; gapPaintAdjustment = 0; gapPosition = position;
          forcedSpaceUnits = 0;
        }
        let forcedSpace = false;
        if (forcedSpaceUnits !== undefined) {
          const previousSpaceUnits = forcedSpaceUnits;
          forcedSpaceUnits += measureScript(" ", fitSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily) * ((active?.horizontalScale ?? 100) / 100) * unitScale + kernUnits;
          forcedSpace = forcedSpaceUnits <= lineMaximum(false);
          // An overflowing blank group leaves its last fitting blank in the hole.
          if (!forcedSpace && previousSpaceUnits <= lineMaximum(false) && wordBytes > 1) {
            wordBytes--; wordUnits -= lastForcedSpaceUnits;
            wordPaintAdjustment -= lastForcedSpaceAdjustment;
            await finishWord();
            gapPosition = position - 1; gapUnits = lastForcedSpaceUnits;
            gapPaintAdjustment = lastForcedSpaceAdjustment; whitespace = true;
          }
          lastForcedSpaceUnits = forcedSpaceUnits - previousSpaceUnits;
          lastForcedSpaceAdjustment = glyphAdjustment + trackingAdjustment;
        }
        if (!forcedSpace && !rotation && !invisible && !docxTypographicSpaces.has(character) && (character === "\t" && tabLayout || character !== "\u00a0" && !character.trim() && breakableSpace && (!active?.combine && !active?.ruby || character === "\n" || character === "\t"))) {
          if (tabCompatibility && tabNumber && wordDecimal === undefined) wordDecimal = wordUnits;
          if (tabCompatibility && tabNumber) for (const decimal of tabDecimals) decimal.width ??= spanUnits + (spanUnits ? gapUnits : 0) + wordUnits;
          const joinedPrefix = joinedSpace ? joinedWordUnits + wordUnits : 0;
          const joinedMaximum = joinedWordMaximum ?? lineMaximum(count === 0);
          if (odtBodyPaint && active?.preserveSpace && character === " ") {
            const above = docxParagraphAscent(lineSize, active.bold, active.italic, active.fontFamily, metricFont, addExternalLeading);
            ascent = Math.max(ascent, above + ascentOffset);
            descent = Math.max(descent, Math.round(runHeight * 20) / 20 - above);
            natural = Math.max(natural, runHeight);
          }
          await finishWord();
          if (joinedSpace) {
            hasJoinedGaps = true;
            await joinedGaps.set(BigInt(count), 1n);
            joinedWordUnits = joinedPrefix; joinedWordMaximum = joinedMaximum;
          }
          if (character === "\t" && tabLayout) {
            // A generated label owns its suffix tab; authored tabs have their own style.
            if (active?.start === 0 && !active.underlineTab && active.length === position + 1) markerUnderlineEnd = active.length;
            if (whitespace && gapUnits && position > gapPosition) {
              start = gapPosition; wordBytes = position - gapPosition; wordUnits = gapUnits;
              gapUnits = 0; wordPaintAdjustment = gapPaintAdjustment;
              await finishWord();
            }
            await finishTab(); tab = count;
            // Keep the authored font band apart from the tab's following-field
            // widths and resolved advance, which reuse the word metric slots.
            if (!frame) {
              const above = docxParagraphAscent(lineSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily, metricFont, addExternalLeading);
              for (const [field, value] of [above + ascentOffset, Math.round(runHeight * 20) / 20 - above, runHeight].entries())
                await tabMetrics.set(BigInt(count * 3 + field), BigInt(Math.round(value * 1_000_000)));
            }
            for (const [field, value] of [position, 1, 0, size * 1000, size * 250, 0, position, 1].entries())
              await words.set(BigInt(count * 9 + field), BigInt(value));
            count++; gapUnits = 0; gapPaintAdjustment = 0; whitespace = false; position += bytes; gapPosition = position; continue;
          }
          if (!whitespace) { gapPosition = position; gapUnits = 0; gapPaintAdjustment = 0; gapBorder = packRunBorder(measuredBorder); }
          else if (gapBorder !== packRunBorder(measuredBorder)) gapBorder = 0n;
          if (!whitespace || retainGaps) {
            const advance = sized ? (bidi ? bidi.widthAt(position) : measureScript(" ", fitSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily) * ((active?.horizontalScale ?? 100) / 100)) * unitScale : space;
            gapUnits += bodyFit || !frame && active?.verticalAlign ? advance : Math.ceil(advance);
            gapPaintAdjustment += glyphAdjustment;
          }
          gapPaintAdjustment += trackingAdjustment;
          gapUnits += kernUnits + Math.round((active?.spaceExpansion ?? 0) * unitScale);
          whitespace = true;
          if (character === "\n") {
            await finishTab();
            // A zero-length word marks a forced line boundary, including blank lines.
            await words.set(BigInt(count * 9), BigInt(position));
            await words.set(BigInt(count * 9 + 1), 0n);
            await words.set(BigInt(count * 9 + 2), 0n);
            if (!frame) {
              const above = docxParagraphAscent(lineSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily, metricFont, addExternalLeading);
              await words.set(BigInt(count * 9 + 3), BigInt(Math.ceil((above + ascentOffset) * 1000)));
              await words.set(BigInt(count * 9 + 4), BigInt(Math.ceil((Math.round(runHeight * 20) / 20 - above) * 1000)));
            }
            if (odtBodyPaint) await words.set(BigInt(count * 9 + 6), BigInt(gapPosition));
            await words.set(BigInt(count * 9 + 8), BigInt(Math.round(runHeight * 1_000_000)));
            await words.set(BigInt(count * 9 + 7), 0n); count++;
            if (tabLayout || retainLeadingGap) { gapUnits = 0; gapPaintAdjustment = 0; gapPosition = position + bytes; whitespace = false; }
          }
        }
        else {
          const afterSpace = whitespace;
          if (afterSpace) {
            gapUnits += kernUnits; gapPaintAdjustment += trackingAdjustment;
            if (joinedWordUnits) joinedWordUnits += gapUnits;
          }
          whitespace = false;
          const math = active?.start === position ? active.math : undefined;
          const image = active?.start === position ? active.image : undefined;
          const textFrame = active?.start === position ? active.textFrame : undefined;
          if (textFrame && wordBytes) { await finishWord(); gapUnits = 0; gapPaintAdjustment = 0; gapPosition = position; }
          if (image && !image.characterPosition && wordBytes) { await finishWord(); gapUnits = 0; gapPaintAdjustment = 0; gapPosition = position; }
          let units = invisible ? 0 : active?.checkbox !== undefined ? runHeight * unitScale : rotation ? (position === active!.start ? rotation.width * unitScale : 0) : textFrame ? Math.ceil(textFrame.width * unitScale) : image?.characterPosition ? 0 : image ? Math.ceil((image.width + (image.margins?.left ?? 0) + (image.margins?.right ?? 0)) * unitScale) : bidi ? Math.ceil(bidi.widthAt(position) * unitScale) : math ? Math.ceil(math.width * runSize * (columns || sized ? unitScale : maximum / contentWidth)) : sized ? (measureScript(display, fitSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily) * ((active?.horizontalScale ?? 100) / 100) * unitScale) : columns ? docxColumnTextWidth(character, heading) : character.length;
          if (gridPositions) units = Number((await gridPositions.get(BigInt(position * 6 + 2)) ?? 0n) + (await gridPositions.get(BigInt(position * 6 + 5)) ?? 1_000_000n) - 1_000_000n) / 1_000_000 * unitScale;
          if (!bodyFit && (frame || !active?.verticalAlign)) units = Math.ceil(units);
          if (!afterSpace) units += kernUnits;
          if (active?.ruby && units > maximum) throw new Error("Unsupported DOCX ruby: wider than the text column");
          if (math && units > maximum) throw new Error("Unsupported DOCX equation: wider than the text column");
          const clearance = measuredBorder ? measuredBorder.width + measuredBorder.space : 0;
          const transition = sameRunBorder(wordBorder, measuredBorder) ? 0 : (wordBorder ? wordBorder.width + wordBorder.space : 0) + clearance;
          // The initial fragment occupies the first line. Later words must be
          // able to wrap to a continuation line, as in the buffered renderer.
          const wordMaximum = joinedWordMaximum ?? lineMaximum(count === 0);
          if (odtBodyPaint && !bidi && startsBlankSuffix && active?.preserveSpace
            && !rotation && !active.combine && !active.ruby && wordBytes && !terminalWord) {
            terminalWord = {index: count, length: wordBytes, units: wordUnits + (wordBorder ? wordBorder.width + wordBorder.space : 0) * unitScale,
              adjustment: wordPaintAdjustment, kern: Math.round(terminalKern * 20) / 20};
          }
          // GetTextSize rounds a complete font portion to twips. GetTextBreak
          // compares raw advances when cutting a longer word; do not round prefixes.
          const wholeCourierPortion = bodyFit && !bidi && active?.fontFamily === "Courier"
            && active.start <= start && position + bytes === active.start + active.length;
          const wordFit = joinedWordUnits + wordUnits + units + (transition + clearance) * unitScale;
          // The original joined word may force a character cut immediately
          // after its blank. Start the following token with a fresh full width.
          if (joinedWordUnits && !wordBytes && wordFit > wordMaximum) {
            joinedWordUnits = 0; joinedWordMaximum = undefined;
            await joinedGaps.set(BigInt(count), 0n);
          }
          if (!closingPunctuation && !leadingBlanks && (columns || sized) && wordBytes && (wholeCourierPortion ? Math.round(wordFit / unitScale * 20) / 20 * unitScale : wordFit) > wordMaximum) {
            await finishWord(); gapUnits = 0; gapPaintAdjustment = 0; gapPosition = position;
            if (!afterSpace) units -= kernUnits;
          }
          if (!wordBytes) firstBorder = measuredBorder;
          if (!sameRunBorder(wordBorder, measuredBorder)) {
            units += ((wordBorder ? wordBorder.width + wordBorder.space : 0) + (measuredBorder ? measuredBorder.width + measuredBorder.space : 0)) * unitScale;
          }
          wordBorder = measuredBorder;
          const borderClearance = active?.border ? active.border.width + active.border.space : 0;
          const previousAscent = ascent, previousDescent = descent, previousNatural = natural;
          if (firstLineMetrics) { ascent = 0; descent = 0; natural = 0; }
          // Impress paints list labels against the body line without enlarging it.
          if (!active?.presentationMarker) {
            // FEFF contributes CTL metrics while remaining unpainted and zero-width.
            if (textFrame) {
              // Writer baseline-anchored frames extend below the line with one twip of clearance.
              descent = Math.max(descent, textFrame.height + 1 / 20);
              natural = Math.max(natural, textAscent + descent);
              ascent = Math.max(ascent, textAscent + ascentOffset);
            } else if (discretionaryHyphens && character === "\ufeff") {
              const csSize = active?.sizeCs ?? active?.size ?? size;
              const family = docxRunFont(active?.fontFamilyCs) ?? "DejaVu Sans";
              const a = docxParagraphAscent(csSize, active?.boldCs, active?.italicCs, family, undefined, addExternalLeading);
              const h = docxFontHeight(csSize, active?.boldCs, active?.italicCs, family, undefined, addExternalLeading);
              ascent = Math.max(ascent, a + ascentOffset);
              descent = Math.max(descent, h - a);
              natural = Math.max(natural, h);
            } else if (bidiFont?.rotationMetrics) {
              ascent = Math.max(ascent, bidiFont.rotationMetrics.ascent + ascentOffset);
              descent = Math.max(descent, bidiFont.rotationMetrics.descent);
              natural = Math.max(natural, bidiFont.rotationMetrics.ascent + bidiFont.rotationMetrics.descent);
            } else if (rotation) {
              ascent = Math.max(ascent, rotation.ascent + ascentOffset);
              descent = Math.max(descent, rotation.descent);
              natural = Math.max(natural, rotation.ascent + rotation.descent);
            } else if (bidiFont?.rubyMetrics) {
              ascent = Math.max(ascent, bidiFont.rubyMetrics.ascent + ascentOffset);
              descent = Math.max(descent, bidiFont.rubyMetrics.descent);
              natural = Math.max(natural, bidiFont.rubyMetrics.textHeight);
            } else if (bidiFont?.combineMetrics) {
              ascent = Math.max(ascent, bidiFont.combineMetrics.ascent + ascentOffset);
              descent = Math.max(descent, bidiFont.combineMetrics.descent);
              natural = Math.max(natural, bidiFont.combineMetrics.ascent + bidiFont.combineMetrics.descent);
            } else if (active?.border && !math && !image) {
              const positioned = active.position === undefined ? undefined : docxPosition(active.position, runSize, active.bold ?? heading, !!active.italic, active.fontFamily);
              const a = positioned?.ascent ?? docxParagraphAscent(lineSize, active.bold ?? heading, !!active.italic, active.fontFamily, metricFont, addExternalLeading);
              const d = positioned?.descent ?? runHeight - a;
              ascent = Math.max(ascent, a + borderClearance + ascentOffset);
              descent = Math.max(descent, d + borderClearance);
              natural = Math.max(natural, a + d + 2 * borderClearance);
            } else if (active?.emphasis && !math && !image) {
              const bounds = docxEmphasisMetrics(active.emphasis, lineSize, active.bold ?? heading, !!active.italic, active.fontFamily, metricFont);
              ascent = Math.max(ascent, bounds.ascent + ascentOffset);
              descent = Math.max(descent, bounds.descent);
              natural = Math.max(natural, bounds.height);
            } else if (active?.position !== undefined && !math && !image) {
              const offset = docxPosition(active.position, runSize, active.bold ?? heading, !!active.italic, active.fontFamily);
              ascent = Math.max(ascent, offset.ascent + ascentOffset);
              descent = Math.max(descent, offset.descent);
              natural = Math.max(natural, offset.ascent + offset.descent);
            } else if (hasEscapement && !math && !image) {
              const base = active?.escapementSize ?? lineSize;
              const bold = active?.bold ?? heading, italic = !!active?.italic, face = active?.fontFamily;
              const rise = active?.escapementSize === undefined ? 0 : active.baselineRise ?? 0;
              // Escapement shifts the complete ascent band, rounded once to twips.
              const a = Math.max(docxParagraphAscent(base, bold, italic, face, undefined, addExternalLeading),
                Math.round((docxFontHeight(runSize, bold, italic, face, undefined, addExternalLeading) - docxFontDescent(runSize, bold, italic, face)) * 20) / 20 + rise);
              const d = Math.max(Math.round(docxFontDescent(base, bold, italic, face) * 20) / 20,
                Math.round(docxFontDescent(runSize, bold, italic, face) * 20) / 20 - rise);
              ascent = Math.max(ascent, a + ascentOffset);
              descent = Math.max(descent, d);
              natural = Math.max(natural, a + d);
            } else {
              // Ordinary text keeps its rounded total height; retain the band below
              // its baseline so another face can contribute a taller ascent.
              descent = Math.max(descent, frameMetrics ? frameMetrics.descent : math ? Math.max(textDescent, math.descent * runSize - docxMathRise(math, mathAscent, mathDescent)) : Math.round(runHeight * 20) / 20 - docxParagraphAscent(lineSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily, metricFont, addExternalLeading));
              natural = Math.max(natural, runHeight, image && !image.characterPosition ? image.height + (image.margins?.top ?? 0) + (image.margins?.bottom ?? 0) + descent : 0, math ? Math.max(textAscent + textDescent, (math.ascent + math.descent) * runSize) : 0);
              ascent = Math.max(ascent, image && !image.characterPosition ? image.height + (image.margins?.top ?? 0) + (image.margins?.bottom ?? 0) : frameMetrics ? frameMetrics.ascent
                : math ? Math.max(textAscent + ascentOffset, math.ascent * runSize + docxMathRise(math, mathAscent, mathDescent)) : docxParagraphAscent(lineSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily, metricFont, addExternalLeading) + ascentOffset);
            }
          }
          if (firstLineMetrics) {
            // Writer's blank set excludes NBSP. Glyphs and advances still use
            // the authored style; only their first-line metric admission differs.
            if (!" \u2002\u2003\u2005\u3000".includes(character) || image || math) {
              firstAscent = Math.max(firstAscent, ascent);
              firstDescent = Math.max(firstDescent, descent);
              firstNatural = Math.max(firstNatural, natural);
            }
            ascent = Math.max(previousAscent, ascent);
            descent = Math.max(previousDescent, descent);
            natural = Math.max(previousNatural, natural);
          }
          if (!wordBytes) start = position;
          // Word decimal tabs anchor the first non-digit after a number,
          // allowing comma/apostrophe grouping across run and stream boundaries.
          const digit = character >= "0" && character <= "9";
          // Writer checks the authored delimiter first, then numeric suffixes
          // unless ODT explicitly disables AlignTabStopPosition compatibility.
          // Comma decimals use dot grouping; other delimiters keep comma/apostrophe.
          if (tab >= 0) for (const decimal of tabDecimals) {
            const grouping = decimal.character === "," ? character === "." : character === "," || character === "'";
            if (decimal.width === undefined && (character === decimal.character || tabCompatibility && tabNumber && !digit && !grouping))
              decimal.width = spanUnits + (spanUnits ? gapUnits : 0) + wordUnits;
          }
          if (wordDecimal === undefined && (character === "." || tabCompatibility && tabNumber && !digit && character !== "," && character !== "'")) wordDecimal = wordUnits;
          if (tab >= 0 && digit) tabNumber = true;
          wordBytes += bytes; wordUnits += units;
          terminalKern = invisible || image || math || rotation ? 0 : Math.max(0, -tracking);
          wordPaintAdjustment += glyphAdjustment + (afterSpace ? 0 : trackingAdjustment);
          if (softHyphen && !bidi && wordUnits > 0) {
            hasDiscretionaryBreaks = true;
            pendingBreak = measureScript("-", fitSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily) * ((active?.horizontalScale ?? 100) / 100) * unitScale;
          }
          if (!bidi && (zeroWidthBreak || endnotePaint && character === "-" || discretionaryHyphens && (character === "-" || character === "\u2010" || docxTypographicSpaces.has(character) && character !== "\u202f" && character !== "\u2007"))) {
            // These boundaries need no extra glyph when a line wraps here.
            pendingBreak = 0;
          }
          pendingIdeograph = discretionaryHyphens && !rotation && !active?.combine && !active?.ruby
            && (closingPunctuation || ideograph);
          if (image && !image.characterPosition) { hasImage = true; await finishWord(); gapUnits = 0; gapPaintAdjustment = 0; gapPosition = position + bytes; }
        }
        position += bytes;
      }
    };
    for await (const bytes of text.streamBlock(snapshot, block)) { await scan(decoder.decode(bytes, {stream: true})); await yieldTurn(signal); }
    await scan(decoder.decode(), true); await finishWord(); await finishTab();
    // A suffix wider than the whole column may already have split into blank
    // tokens. Consume those with the final word instead of creating blank lines.
    const splitTerminalBlanks = terminalWord !== undefined && terminalWord.index < count - 1;
    if (splitTerminalBlanks) count = terminalWord!.index + 1;
    // A lone authored space paints a text portion but keeps the empty paragraph band.
    const singleSpace = retainLeadingGap && count === 0 && position === 1 && previousCharacter === " ";
    if (singleSpace) {
      start = 0; wordBytes = 1; wordUnits = gapUnits; gapUnits = 0;
      wordPaintAdjustment = gapPaintAdjustment; gapPaintAdjustment = 0;
      await finishWord();
    }
    const notes = await text.footnotes?.(snapshot, block) ?? [];
    if (measuring && stories?.balanceColumns && notes.length) await balanceDisabled.set(BigInt(sectionIndex), 1n);
    const balanceFirst = balanceCount + 1;
    const precedingSpacing = measuring && stories?.balanceColumns && block > 0 && (await text.pageSizeAt?.(snapshot, block - 1))?.sectionIndex === sectionIndex
      ? await paragraphSpacing(block - 1) : undefined;
    const balanceBefore = Math.max(0, (spacing?.before ?? 0) - (text.addParaTableSpacing ? 0 : precedingSpacing?.after ?? 0));

    if (!measuring && (keepNext || keepLines)) {
      const needed = Number(await keeps.get(BigInt(block))) / 1_000_000;
      if (needed <= layout.top - layout.bottom && y - needed < bodyBottom()) await nextColumn();
    }
    if (!measuring && notes.length) {
      let lines = 1, units = 0, mathHeight = 0, tabMaximum = 0;
      for (let word = 0; word < count; word++) {
        const next = Number(await words.get(BigInt(word * 9 + 2)));
        const encodedGap = Number(await words.get(BigInt(word * 9 + 5)));
        const space = encodedGap % 2 ? -(encodedGap + 1) / 2 : encodedGap / 2;
        if (next) mathHeight += Math.max(0, Number(await words.get(BigInt(word * 9 + 3))) / 1000 - size) + Math.max(0, Number(await words.get(BigInt(word * 9 + 4))) / 1000 - size * 0.25);
        if (await words.get(BigInt(word * 9 + 7)) === 1n) {
          units = (await tabPosition(word, lineIndent(lines === 1) + units / unitScale) - lineIndent(lines === 1)) * unitScale;
          if (tabOverMargin) tabMaximum = units + Number(await words.get(BigInt(word * 9 + 3)));
          else if (tabOverSpacing && units > lineMaximum(lines === 1) && units < (contentWidth - lineIndent(lines === 1)) * unitScale)
            tabMaximum = (contentWidth - lineIndent(lines === 1)) * unitScale;
        }
        else if (!next) { lines++; units = 0; tabMaximum = 0; }
        else if (units && units + space + next > Math.max(lineMaximum(lines === 1), tabMaximum)) { lines++; units = next; tabMaximum = 0; }
        else units += (units || word === 0 && retainLeadingGap ? space : 0) + next;
      }
      const needed = lines * docxLineAdvance(docxFontHeight(size, heading, undefined, undefined, undefined, addExternalLeading), spacingRule) + (spacingRule?.rule === "exact" ? 0 : mathHeight * lineSpacing) + 11 + footnoteHeight(notes) + 10;
      if (layout.top - needed < layout.bottom) throw new Error("Unsupported DOCX footnote paragraph: does not fit on page");
      if (y - needed < bodyBottom()) await nextColumn();
      for (const note of notes) if (typeof note !== "string" && footnoteNumbers) {
        if (note.numbering) {
          const number = note.numbering.start + pageFootnoteCount++;
          await footnoteNumbers.set(BigInt(note.numbering.source * 3), BigInt(number));
          changedFootnotes ||= note.numbering.value !== number;
        }
        if (note.pageField) {
          await footnoteNumbers.set(BigInt(note.pageField.source * 3 + 1), BigInt(pageNumber));
          await footnoteNumbers.set(BigInt(note.pageField.source * 3 + 2), BigInt(Math.max(0, docxPageNumberFormats.indexOf(pageNumberFormat))));
          changedFootnotes ||= note.pageField.value !== pageNumber || note.pageField.format !== pageNumberFormat;
        }
      }
      pageNotes.push(...notes);
    }
    const comments = !measuring && (exportNotes || notesInMargin || bodyPaint && !odtBodyPaint) ? text.comments?.(snapshot, block)[Symbol.asyncIterator]() : undefined;
    let comment = await comments?.next(), commentOffset = -1;
    const bookmarks = !measuring ? text.bookmarks?.(snapshot, block)[Symbol.asyncIterator]() : undefined;
    let bookmark = await bookmarks?.next();
    const portions = endnotePaint ? text.bookmarkRanges?.(snapshot, block)[Symbol.asyncIterator]() : undefined;
    let portion = await portions?.next();
    const styles = text.styles?.(snapshot, block)[Symbol.asyncIterator]();
    // Measure wrapped blanks with a forward style cursor, independently of the
    // line-fit gap which includes kerning into the following word.
    const gapStyles = !alignment && bodyPaint && !frame && retainGaps ? text.styles?.(snapshot, block)[Symbol.asyncIterator]() : undefined;
    let gapStyle = await gapStyles?.next();
    let isolatedIndex = 0, isolatedStart = 0, isolatedEnd = 0;
    let commonIndex = 0, commonStart = 0, commonEnd = 0, commonFontSize = 0;
    let style = await styles?.next(), followingStyle = await styles?.next();
    // One forward lookahead survives visual-line boundaries; no style rescan.
    const rtfUnderlineStyles = text instanceof RetainedRtfText && bodyGlyphOriginOffset
      ? text.styles?.(snapshot, block)[Symbol.asyncIterator]() : undefined;
    let rtfUnderlineStyle = await rtfUnderlineStyles?.next();
    let precedingStyle: typeof paragraphStyle;
    const nextSize = measuring && block + 1 < snapshot.count ? await text.pageSizeAt?.(snapshot, block + 1) : undefined;
    const nextNeeded = measuring && (!nextSize || sameDocxPageSize(nextSize, currentSize)) ? Number(await keeps.get(BigInt(block + 1))) / 1_000_000 : 0;
    const measuredLines = !!text.pageSize || !!text.pageSizeAt || !!spacingRule || !!frame || columns;
    let fragmentStart = 0;
    const measureLine = async (first: number, firstLine: boolean, minimum?: {ascent: number; descent: number; natural: number; blankHeight: number; hasImage: boolean}, lineIndex = dropLine) => {
      const leadingGap = retainLeadingGap && (first === 0 || await words.get(BigInt((first - 1) * 9 + 1)) === 0n);
      let lineLimit = lineMaximum(firstLine, lineIndex);
      let end = first, paintAdjustment = 0, shrinkAllowance: number | undefined;
      let terminalLength: number | undefined;
      let units = 0, ascent = 0, descent = 0, natural = 0, blankHeight = 0, gaps = 0, hasTab = false, hasImage = false;
      let boundary: {end: number; units: number; ascent: number; descent: number; natural: number; blankHeight: number; gaps: number; hasTab: boolean; hasImage: boolean; paintAdjustment: number; hyphen: boolean} | undefined;
      let tabBoundary: typeof boundary;
      let portionFirst = first;
      let hyphen = false;
      while (end < count) {
        if ((hasDiscretionaryBreaks || hasJoinedGaps) && end > first) {
          const previousKind = Number(await words.get(BigInt((end - 1) * 9 + 7)));
          const separated = Number(await words.get(BigInt(end * 9))) > Number(await words.get(BigInt(end * 9 + 6)));
          const width = previousKind > 2 && !separated ? previousKind - 3 : 0;
          const joined = await joinedGaps.get(BigInt(end));
          const gap = Number(await words.get(BigInt(end * 9 + 5)));
          // AdjustCutPos accepts an overflowing blank without consulting WJ.
          // If the blank fits, retain the preceding ordinary legal boundary.
          if ((!joined || units + (gap % 2 ? -(gap + 1) / 2 : gap / 2) > lineLimit)
            && (!width || units + width <= lineLimit))
            boundary = {end, units: units + width, ascent, descent, natural, blankHeight, gaps, hasTab, hasImage, paintAdjustment, hyphen: width > 0};
        }
        const kind = await words.get(BigInt(end * 9 + 7));
        if (kind === 1n) {
          // A tab whose field cannot start here must be selected again on the
          // next line. Keep the preceding line's metrics before consuming it.
          tabBoundary = odtBodyPaint && end > first
            ? {end, units, ascent, descent, natural, blankHeight, gaps, hasTab, hasImage, paintAdjustment, hyphen: false} : undefined;
          portionFirst = end + 1;
          hasTab = true; paintAdjustment = 0;
          units = (await tabPosition(end, lineIndent(firstLine, lineIndex) + units / unitScale) - lineIndent(firstLine, lineIndex)) * unitScale;
          // Reserve only this measured field's overflow, without changing the
          // paragraph's indentation or ordinary text before its first tab.
          if (tabOverMargin) lineLimit = Math.max(lineMaximum(firstLine, lineIndex), units + Number(await words.get(BigInt(end * 9 + 3))));
          // Spacing permits a left stop past the paragraph indent, but never
          // extends its field beyond the page text frame.
          else if (tabOverSpacing && units > lineMaximum(firstLine, lineIndex) && units < (contentWidth - lineIndent(firstLine, lineIndex)) * unitScale)
            lineLimit = (contentWidth - lineIndent(firstLine, lineIndex)) * unitScale;
          // Tabs reuse the natural-height slot for their measured line-relative position.
          await words.set(BigInt(end * 9 + 8), BigInt(Math.round(units)));
          // Writer excludes ordinary tabs from the paragraph's first visual
          // line height, but includes their own font on continuation lines.
          if (!frame && !firstLine) {
            ascent = Math.max(ascent, Number(await tabMetrics.get(BigInt(end * 3))) / 1_000_000);
            descent = Math.max(descent, Number(await tabMetrics.get(BigInt(end * 3 + 1))) / 1_000_000);
            natural = Math.max(natural, Number(await tabMetrics.get(BigInt(end * 3 + 2))) / 1_000_000);
          }
          end++; continue;
        }
        let next = Number(await words.get(BigInt(end * 9 + 2)));
        const encodedGap = Number(await words.get(BigInt(end * 9 + 5)));
        let space = encodedGap % 2 ? -(encodedGap + 1) / 2 : encodedGap / 2;
        const currentBorder = hasRunBorders ? await wordBorders.get(BigInt(end * 3)) : undefined;
        if (end > first && currentBorder && currentBorder === await wordBorders.get(BigInt((end - 1) * 3 + 1)) && currentBorder === await wordBorders.get(BigInt(end * 3 + 2))) {
          const border = unpackRunBorder(currentBorder)!;
          space -= 2 * (border.width + border.space) * unitScale;
        }
        if (next === 0 && !Number(await words.get(BigInt(end * 9 + 1)))) {
          if (!natural) {
            natural = Number(await words.get(BigInt(end * 9 + 8))) / 1_000_000;
            if (!frame) {
              ascent = Number(await words.get(BigInt(end * 9 + 3))) / 1000;
              descent = Number(await words.get(BigInt(end * 9 + 4))) / 1000;
            }
          }
          break;
        }
        // Writer fits the text separately from ExtraBlankWidth. Only suppress
        // the final blank suffix when it overflows; a fitting suffix still paints.
        if (end === count - 1 && terminalWord?.index === end
          && (splitTerminalBlanks || units + (end > first || leadingGap ? space : 0) + next > lineLimit)) {
          next = Math.round(terminalWord.units);
          terminalLength = terminalWord.length;
        }
        let wholeCourierPortionFits = false;
        if (bodyFit && !bidi && units + space + next > lineLimit
          && Math.round((units + space + next) / unitScale * 20) <= Math.round(lineWidth(firstLine, lineIndex) * 20)) {
          // An authored tab separates font portions, even with the same style.
          const start = Number(await words.get(BigInt((odtBodyPaint ? portionFirst : first) * 9)));
          const last = Number(await words.get(BigInt(end * 9))) + Number(await words.get(BigInt(end * 9 + 1)));
          // Only a complete selected portion takes the GetTextSize shortcut.
          // A word boundary inside a longer portion keeps GetTextBreak precision.
          let selected: typeof paragraphStyle, portionEnd = 0;
          for await (const portion of text.styles?.(snapshot, block) ?? []) {
            signal.throwIfAborted();
            if (odtBodyPaint) {
              // Counted blanks and equivalent XML spans do not end a font portion.
              if (portion.start <= start) selected = portion;
              else if (!selected || portion.start !== portionEnd || !sameDocxRunProperties(selected, portion)) break;
              portionEnd = portion.start + portion.length;
              if (portionEnd > last) break;
              continue;
            }
            if (portion.start > start) break;
            if (portion.fontFamily === "Courier" && portion.start + portion.length === last) {
              wholeCourierPortionFits = true; break;
            }
          }
          // A manual break completes the text portion even when its style continues.
          // Require the forced-line marker immediately after the selected text.
          if (odtBodyPaint) wholeCourierPortionFits = selected?.fontFamily === "Courier"
            && (portionEnd === last || portionEnd > last && end + 1 < count
              && await words.get(BigInt((end + 1) * 9 + 1)) === 0n
              && await words.get(BigInt((end + 1) * 9)) === BigInt(last));
        }
        if (end > first && units + space + next > lineLimit && !wholeCourierPortionFits) {
          if (shrinkAllowance === undefined) {
            shrinkAllowance = 0;
            if (shrinkLines && space > 0) {
              const start = Number(await words.get(BigInt(first * 9)));
              const wordStart = Number(await words.get(BigInt(end * 9)));
              const gapLength = wordStart - Number(await words.get(BigInt(end * 9 + 6)));
              let spaces = 0;
              // Retry with a fixed allowance from the original break, including
              // the next gap. NBSP bytes never contribute a break or shrinkage.
              for await (const bytes of text.streamBlock(snapshot, block, {start, length: wordStart - start})) {
                signal.throwIfAborted();
                for (const byte of bytes) if (byte === 32) spaces++;
              }
              if (gapLength > 0) shrinkAllowance = Math.floor(spaces * (space / gapLength / 0.8 - space / gapLength) / unitScale * 20) / 20 * unitScale;
            }
          }
          if (units + space + next > lineLimit + shrinkAllowance) {
            if (tabBoundary) boundary = tabBoundary;
            if (boundary) ({end, units, ascent, descent, natural, blankHeight, gaps, hasTab, hasImage, paintAdjustment, hyphen} = boundary);
            // A tab already at line start occupies this line once. Consuming
            // it guarantees progress when its field still cannot fit.
            if (odtBodyPaint && end === first + 1 && await words.get(BigInt(first * 9 + 7)) === 1n) {
              units = lineMaximum(firstLine, lineIndex);
              await words.set(BigInt(first * 9 + 8), BigInt(Math.round(units)));
            }
            break;
          }
        }
        // Separators can select a different complex-script face or size from
        // either word. Endnotes include these portions even on the first line;
        // retain the body compatibility exclusion for first-line blanks.
        if (bidi && (!firstLine || endnoteSeparator !== undefined) && end > first) {
          const gapStart = Number(await words.get(BigInt(end * 9 + 6)));
          const wordStart = Number(await words.get(BigInt(end * 9)));
          for (let byte = gapStart; byte < wordStart; byte++) {
            const selected = await bidi.fontAt(byte);
            if (!selected?.font) continue;
            const {size, font, style} = selected;
            const height = docxFontHeight(size, style?.bold ?? heading, !!style?.italic, style?.fontFamily, font, addExternalLeading);
            // Note blanks contribute proportional leading, while visible
            // portions retain the ascent/descent band and first baseline.
            if (endnoteSeparator !== undefined) { blankHeight = Math.max(blankHeight, height); continue; }
            const above = docxParagraphAscent(size, style?.bold ?? heading, !!style?.italic, style?.fontFamily, font, addExternalLeading);
            ascent = Math.max(ascent, above + ascentOffset);
            descent = Math.max(descent, Math.round(height * 20) / 20 - above);
            natural = Math.max(natural, height);
          }
        }
        hasImage ||= kind === 2n;
        if (firstLine && firstLineMetrics) {
          natural = Math.max(natural, Number(await firstLineMetrics.get(BigInt(end * 3 + 2))) / 1_000_000);
          ascent = Math.max(ascent, Number(await firstLineMetrics.get(BigInt(end * 3))) / 1000);
          descent = Math.max(descent, Number(await firstLineMetrics.get(BigInt(end * 3 + 1))) / 1000);
        } else {
          natural = Math.max(natural, Number(await words.get(BigInt(end * 9 + 8))) / 1_000_000);
          ascent = Math.max(ascent, Number(await words.get(BigInt(end * 9 + 3))) / 1000);
          descent = Math.max(descent, Number(await words.get(BigInt(end * 9 + 4))) / 1000);
        }
        if ((end > first || leadingGap) && space) gaps++;
        if (bodyFit && alignment) for (let field = 0; field < (end > first || leadingGap ? 2 : 1); field++) {
          const value = Number(await paintAdjustments.get(BigInt(end * 3 + field)) ?? 0n);
          paintAdjustment += terminalLength !== undefined && field === 0 ? Math.round(terminalWord!.adjustment) : value % 2 ? -(value + 1) / 2 : value / 2;
        }
        // Paragraph starts and manual continuations own their gaps; automatic wraps drop theirs.
        tabBoundary = undefined;
        units += (end > first || leadingGap ? space : 0) + next; end++;
      }
      const shapedTabs = bidi && hasTab ? new Map<number, number>() : undefined;
      if (shapedTabs) for (let word = first; word < end; word++) {
        if (await words.get(BigInt(word * 9 + 7)) === 1n)
          shapedTabs.set(Number(await words.get(BigInt(word * 9))), Number(await words.get(BigInt(word * 9 + 8))) / unitScale);
      }
      let shaped = bidi && end > first ? await bidi.line(Number(await words.get(BigInt(first * 9 + (leadingGap ? 6 : 0)))),
        Number(await words.get(BigInt((end - 1) * 9))) + Number(await words.get(BigInt((end - 1) * 9 + 1))), lineWidth(firstLine, lineIndex), shapedTabs) : undefined;
      if (rtfLigatures && shaped && gaps && !hasTab && (alignment === "distribute" || alignment === "both" && end < count)) {
        shaped = await bidi!.line(Number(await words.get(BigInt(first * 9 + (leadingGap ? 6 : 0)))),
          Number(await words.get(BigInt((end - 1) * 9))) + Number(await words.get(BigInt((end - 1) * 9 + 1))),
          lineWidth(firstLine, lineIndex), shapedTabs, Math.max(0, lineWidth(firstLine, lineIndex) - shaped.width) / gaps);
      }
      // RTF's plain painter retains a fitting soft-wrap separator. Keep its
      // source glyph while leaving the line's fit and alignment width intact.
      if (rtfLigatures && shaped && !alignment && end < count && await words.get(BigInt(end * 9 + 1)) !== 0n && await words.get(BigInt(end * 9 + 5))) {
        const painted = await bidi!.line(Number(await words.get(BigInt(first * 9 + (leadingGap ? 6 : 0)))),
          Number(await words.get(BigInt(end * 9))), lineWidth(firstLine, lineIndex), shapedTabs);
        if (painted.width <= lineWidth(firstLine, lineIndex)) shaped = {...painted, width: shaped.width};
      }
      for (const glyph of shaped?.glyphs ?? []) if (glyph.style?.noteLabel && glyph.combineMetrics) {
        ascent = Math.max(ascent, glyph.combineMetrics.ascent + ascentOffset);
        descent = Math.max(descent, glyph.combineMetrics.descent);
        natural = Math.max(natural, glyph.combineMetrics.ascent + glyph.combineMetrics.descent);
      }
      const paintWidth = (units + (alignment === "center" || alignment === "right" ? 0 : paintAdjustment)) / unitScale;
      // SwTextGuess::Guess / SwFntObj::GetTextSize measure physical advances
      // across the complete font portion before integer-twip alignment. Include
      // ordinary internal and terminal spaces, keeping standard metrics for fitting.
      const alignmentAdjustment = alignment === "center" || alignment === "right" ? paintAdjustment / unitScale : 0;
      // SwKernPortion::FormatEOL gives a negative terminal kern its absolute
      // layout width; it does not alter the painted glyph advances.
      const alignmentWidth = paintWidth + alignmentAdjustment + (bodyPaint && alignment && end > first && await words.get(BigInt((end - 1) * 9 + 7)) !== 1n
        ? (terminalLength !== undefined && end === count ? terminalWord!.kern : Number(await paintAdjustments.get(BigInt((end - 1) * 3 + 2)) ?? 0n) / 20) : 0);
      let justificationWidth = paintWidth;
      if ((endnoteSeparator !== undefined || bodyPaint && !odtBodyPaint && text.writerPageGeometry && paintWidth <= lineWidth(firstLine, lineIndex)) && (alignment === "both" || alignment === "distribute") && end > first) {
        gaps = 0;
        const start = Number(await words.get(BigInt(first * 9)));
        const last = Number(await words.get(BigInt((end - 1) * 9))) + Number(await words.get(BigInt((end - 1) * 9 + 1)));
        // Round complete styled portions, including blanks, before expansion.
        const portions = text.styles?.(snapshot, block)[Symbol.asyncIterator]();
        let portion = await portions?.next(), offset = start, portionWidth = 0, layoutWidth = 0;
        const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
        for await (const bytes of text.streamBlock(snapshot, block, {start, length: last - start})) {
          signal.throwIfAborted();
          for (const character of decoder.decode(bytes, {stream: true})) {
            while (portion && !portion.done && portion.value.start + portion.value.length <= offset) {
              const previous = portion.value;
              portion = await portions!.next();
              if (!bodyPaint || odtBodyPaint || !previous.length || !portion || portion.done || portion.value.start !== previous.start + previous.length
                || !sameDocxRunProperties(previous, portion.value)) {
                justificationWidth += Math.round(layoutWidth * 20) / 20 - portionWidth;
                portionWidth = layoutWidth = 0;
              }
            }
            const active = portion && !portion.done && portion.value.start <= offset ? portion.value : undefined;
            const paintSize = docxScript(active?.size ?? size, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis).size;
            portionWidth += docxRunWidth(character, paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily, false, 0, bodyPaint && shrinkLines);
            layoutWidth += docxCursorWidth(character, paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily);
            if (character === " ") gaps++;
            const point = character.codePointAt(0)!;
            offset += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
          }
        }
        justificationWidth = Math.round((justificationWidth - portionWidth) * 20) / 20 + Math.round(layoutWidth * 20) / 20;
        await portions?.return?.();
      }
      // Writer normally inherits the final break's font. Disabling text-attribute
      // inheritance leaves the empty line to the paragraph-font branch below.
      const terminalFont = odtBodyPaint && text.applyTextAttrToEmptyLineAtEndOfParagraph !== false
        && first === count && previousSourceCharacter === "\n" ? previousStyle : undefined;
      if (terminalFont) {
        natural = docxFontHeight(terminalFont.size ?? size, terminalFont.bold, terminalFont.italic, terminalFont.fontFamily, undefined, addExternalLeading);
        ascent = docxParagraphAscent(terminalFont.size ?? size, terminalFont.bold, terminalFont.italic, terminalFont.fontFamily, undefined, addExternalLeading) + ascentOffset;
        descent = Math.round(natural * 20) / 20 - ascent + ascentOffset;
      } else if (firstLine && firstLineMetrics && !ascent || singleSpace || bodyFit && position === 0 && (paragraphFont?.size !== undefined || paragraphFont?.sourceFontFamily !== undefined)
        || !frame && first === count && count > 0 && await words.get(BigInt((count - 1) * 9 + 1)) === 0n) {
        // An empty body paragraph has no run metrics, but retains its resolved mark size.
        if (paragraphFont) {
          const family = docxRunFont(paragraphFont.sourceFontFamily);
          natural = docxFontHeight(paragraphFont.size ?? size, paragraphFont.bold, paragraphFont.italic, family, undefined, addExternalLeading);
          ascent = docxParagraphAscent(paragraphFont.size ?? size, paragraphFont.bold, paragraphFont.italic, family, undefined, addExternalLeading) + ascentOffset;
        }
      }
      if (frame && !frame.word && !frame.writer) {
        if (!ascent) {
          const fallback = odpFontMetrics(paragraphStyle?.size ?? size, paragraphStyle?.bold ?? heading, !!paragraphStyle?.italic, paragraphStyle?.fontFamily);
          ascent = fallback.ascent; descent = fallback.descent; natural = Math.max(natural, fallback.height);
        }
        natural = Math.round(Math.max(natural, ascent + descent) * 2540 / 72) * 72 / 2540;
        ascent = Math.round(ascent * 2540 / 72) * 72 / 2540;
      } else natural ||= docxFontHeight(paragraphStyle?.size ?? size, paragraphStyle?.bold ?? heading, !!paragraphStyle?.italic, paragraphStyle?.fontFamily, undefined, addExternalLeading);
      if (!ascent && !frame) ascent = docxParagraphAscent(paragraphStyle?.size ?? size, paragraphStyle?.bold ?? heading, !!paragraphStyle?.italic, paragraphStyle?.fontFamily, undefined, addExternalLeading) + ascentOffset;
      if (minimum) {
        ascent = Math.max(ascent, minimum.ascent); descent = Math.max(descent, minimum.descent);
        natural = Math.max(natural, minimum.natural); blankHeight = Math.max(blankHeight, minimum.blankHeight);
        hasImage ||= minimum.hasImage;
      }
      const fontMetrics = {ascent, descent, natural, blankHeight, hasImage};
      // Combine portions after wrapping: the tallest ascent and deepest descent
      // can belong to different fonts or images on the same line.
      const textHeight = natural;
      if (!frame) natural = Math.max(natural, ascent - ascentOffset + descent);
      if ((ascent !== baselineInset || descent !== size * 0.25) && ascent + descent > layout.top + layout.baselineInset - layout.bottom) throw new Error("Unsupported DOCX equation: taller than the text column");
      const leadingHeight = Math.max(bodyFit && !hasImage ? textHeight : natural, blankHeight);
      const gridLine = grid ? docxGridLine(natural, ascent, grid, authoredSpacing, firstLine) : undefined;
      if (gridLine) {
        natural = gridLine.height; ascent = gridLine.ascent; descent = natural - ascent + ascentOffset;
      }
      const compressed = (text.writerPageGeometry || text.propLineSpacingShrinksFirstLine) && bodyFit ? docxCompressedLineMetrics(natural, leadingHeight, spacingRule, firstLine) : undefined;
      if (compressed) {
        natural = compressed.height;
        ascent = compressed.ascent ?? ascent;
        descent = natural - ascent;
      }
      const extraAbove = ascent - baselineInset;
      const leading = gridLine ? gridLine.advance - natural : spacingRule?.rule === "leading" ? spacingRule.line / 20 : !compressed && spacingRule?.rule === "auto" ? docxLineAdvance(leadingHeight, spacingRule) - docxLineAdvance(leadingHeight, undefined) : 0;
      // Writer's inter-line leading uses the tallest portion, while spacing to
      // the next paragraph still uses the final line's combined font box.
      const advance = gridLine ? gridLine.advance : compressed ? compressed.height : spacingRule?.rule === "auto" && (end < count || blankHeight > 0) ? docxLineAdvance(natural, undefined) + leading
        : frame && !spacingRule ? natural : docxLineAdvance(natural, spacingRule);
      if (spacingRule && advance > layout.top + layout.baselineInset - layout.bottom) throw new Error("Unsupported DOCX line spacing: taller than the text column");
      const border = end === count ? bottomBorder : undefined;
      const borderHeight = border ? border.space + border.width : 0;
      const topInset = (firstLine ? !joinPrevious : first === fragmentStart) ? inset("top") : 0;
      const bottomInset = end === count && !joinNext ? inset("bottom") : 0;
      const baselineOffset = spacingRule?.rule === "atLeast" ? advance - docxLineAdvance(natural, undefined)
        : spacingRule?.rule === "exact" ? advance * 4 / 5 - ascent : 0;
      // y is the default-font baseline, not the top of the line box. Reserve
      // the painted descent after shifting to this line's actual baseline.
      // Small fonts can end above that cursor, so the requirement may be negative.
      // Exact spacing also reserves the complete authored line box.
      // A bottom border extends the painted descent, not the next line advance.
      // Unmeasured plain-text layouts retain their fixed-grid pagination.
      // Any body line may end its page fragment. Reserve its closing inset,
      // but consume it only at the fragment or unjoined paragraph boundary.
      const lineNeeded = Math.max(measuredLines ? extraAbove + baselineOffset + descent : advance + (heading ? 2 : 1), paragraphBox || spacingRule?.rule === "exact" ? advance - baselineInset : -Infinity) + borderHeight + topInset + (!frame || end === count ? inset("bottom") : 0);
      if (paragraphBox && lineNeeded > layout.top - layout.bottom) throw new Error("Unsupported ODT paragraph box: does not fit on page with its line");
      if (border && lineNeeded > layout.top - layout.bottom) throw new Error("Unsupported DOCX paragraph border: does not fit on page with its final line");
      if (!frame && measuredLines && lineNeeded > layout.top - layout.bottom) throw new Error("Unsupported DOCX line: taller than the text column");
      // A forced oversized text portion ends its line before the authored
      // break. Writer tests the whole portion rounded to twips, so an exact
      // rounded fit still consumes the break on this line.
      const forced = bodyPaint && !hasImage && !hasTab && end === first + 1
        && Math.round(units / unitScale * 20) / 20 > lineMaximum(firstLine, lineIndex) / unitScale;
      const next = !forced && end < count && await words.get(BigInt(end * 9 + 1)) === 0n ? end + 1 : end;
      return {end, next, fontMetrics, leadingGap, terminalLength: end === count ? terminalLength : undefined, hyphen, shaped, paintWidth, alignmentWidth, justificationWidth, ascent, descent, natural, leading, gaps, hasTab, extraAbove, advance, border, borderHeight, baselineOffset, lineNeeded, topInset, bottomInset};
    };
    const widowControl = !frame && await text.widowControl?.(snapshot, block);
    const suppressLineNumbers = dimensions?.lineNumbering && await text.suppressLineNumbers?.(snapshot, block);
    let fillRegion: {page: number; column: number; left: number; right: number; upper: number; lower: number; extend: (bottom: number) => Promise<void>} | undefined;
    // Annotation-only native range identity stays outside font portions. This
    // independent forward cursor retains one style, not a paragraph of runs.
    const linkSources = !measuring && bodyFit && text instanceof RetainedOfficeBlocks && !!text.bodyTextOriginOffset
      && text.bodyGlyphOriginOffset === undefined && !rtl && !frame ? text.styles?.(snapshot, block)[Symbol.asyncIterator]() : undefined;
    let linkSource = await linkSources?.next(), previousLinkSource: number | undefined;
    const linkSourceAt = async (offset: number) => {
      while (linkSource && !linkSource.done && linkSource.value.start + linkSource.value.length <= offset) {
        signal.throwIfAborted();
        linkSource = await linkSources!.next();
      }
      return linkSource && !linkSource.done && linkSource.value.start <= offset ? linkSource.value.uri?.source : undefined;
    };
    let joinedLink: {tag?: number | undefined; source: number; uri: {position: number; size: number}; rect: [number, number, number, number]} | undefined;
    const finishJoinedLink = async () => {
      if (joinedLink) await pdf.link(joinedLink.uri, joinedLink.rect, joinedLink.tag);
      joinedLink = undefined;
    };
    let first = 0, firstLine = true, measuredHeight = 0, measuredNeed = 0;
    const wrapSpans = new IntegerTable(storage);
    let wrappedRow: {count: number; index: number; left: number; y: number; metrics: NonNullable<Parameters<typeof measureLine>[2]>} | undefined;
    const readWrapSpan = async (index: number) => ({
      left: wrappedRow!.left + Number(await wrapSpans.get(BigInt(index * 2))) / 1_000_000,
      right: wrappedRow!.left + Number(await wrapSpans.get(BigInt(index * 2 + 1))) / 1_000_000
    });
    const measureWrappedRow = async (initial: Awaited<ReturnType<typeof measureLine>>) => {
      const left = lineIndent(firstLine), right = contentWidth - (indent?.right ?? 0) - inset("right");
      let band = initial.topInset + initial.advance + initial.bottomInset;
      // Scan one free interval at a time. Neither pictures nor the paragraph's
      // segments accumulate in memory; only their coordinates use paged storage.
      for (;;) {
        let cursor = left, word = first, segments = 0, below = -Infinity, touched = false;
        const metrics = {ascent: 0, descent: 0, natural: 0, blankHeight: 0, hasImage: false};
        let neededBand = band;
        while (cursor < right) {
          let start = cursor, end = right, previous: number;
          do {
            previous = start; end = right;
            for (let entry = await pageImages?.get(BigInt(page)); entry; entry = await nextPageImage!.get(entry - 1n)) {
              await yieldTurn(signal);
              const picture = (await text.image!(snapshot, Number(entry - 1n)))!;
              const position = picture.pagePosition!, margins = picture.margins;
              if (!position.wrapBothSides && !position.wrapTopAndBottom && !position.wrapLeft && !position.wrapRight && !position.wrapDynamic) continue;
              const top = height - position.y + (margins?.top ?? 0);
              const bottom = height - position.y - picture.height - (margins?.bottom ?? 0);
              if (y + baselineInset <= bottom || y + baselineInset - band >= top) continue;
              let intervals: [number, number][] = [[0, picture.width]];
              if (position.contour) {
                const bandTop = height - position.y - y - baselineInset - (margins?.bottom ?? 0);
                const bandBottom = bandTop + band + (margins?.top ?? 0) + (margins?.bottom ?? 0);
                intervals = pictureContourIntervals(position.contour, bandTop, bandBottom, !!position.fullContour);
              }
              for (const [min, max] of intervals) {
                const pictureLeft = position.x + min - (margins?.left ?? 0) - columnLeft();
                const pictureRight = position.x + max + (margins?.right ?? 0) - columnLeft();
                if (pictureLeft >= right || pictureRight <= left) continue;
                // One-sided wrapping also excludes the opposite side of the row.
                let from = position.wrapRight ? left : pictureLeft;
                let to = position.wrapLeft ? right : pictureRight;
                if (position.wrapDynamic) {
                  let leftSpace = Math.round((pictureLeft - left) * 20), rightSpace = Math.round((right - pictureRight) * 20);
                  // Writer's optimal wrap permits both sides through 850 twips,
                  // including margins, then keeps the larger side (left on ties).
                  // Each remaining side needs at least 1134 twips of text space.
                  if (Math.round((pictureRight - pictureLeft) * 20) > 850) {
                    if (leftSpace < rightSpace) leftSpace = 0;
                    else rightSpace = 0;
                  }
                  if (leftSpace < 1134) from = left;
                  if (rightSpace < 1134) to = right;
                }
                touched = true; below = Math.max(below, bottom);
                if (position.wrapTopAndBottom) {start = right; break;}
                if (from <= start && to > start) start = to;
                else if (from > start) end = Math.min(end, from);
              }
              if (start >= right) break;
            }
          } while (start > previous && start < right);
          if (!touched) return undefined;
          if (start >= right) break;
          lineSpan = {left: start, right: end};
          const measured = await measureLine(word, firstLine && word === first);
          // A word that cannot fit beside the picture tries the next free area.
          // An oversized word still uses the ordinary full-width fallback below it.
          if (measured.paintWidth <= end - start || start === left && end === right) {
            await wrapSpans.set(BigInt(segments * 2), BigInt(Math.round((start - left) * 1_000_000)));
            await wrapSpans.set(BigInt(segments * 2 + 1), BigInt(Math.round((end - left) * 1_000_000)));
            segments++;
            for (const key of ["ascent", "descent", "natural", "blankHeight"] as const) metrics[key] = Math.max(metrics[key], measured.fontMetrics[key]);
            metrics.hasImage ||= measured.fontMetrics.hasImage;
            neededBand = Math.max(neededBand, measured.topInset + measured.advance + measured.bottomInset);
            word = measured.next;
            if (measured.end === count || measured.next > measured.end) break;
          }
          cursor = end;
        }
        lineSpan = undefined;
        if (segments) {
          // A taller portion on either side changes the exclusion band for both.
          const combined = await measureLine(first, firstLine, metrics);
          neededBand = Math.max(neededBand, combined.topInset + combined.advance + combined.bottomInset);
          if (neededBand > band) {band = neededBand; continue;}
          return {count: segments, index: 0, left, y, metrics};
        }
        y = below - baselineInset;
        if (y - initial.lineNeeded < bodyBottom()) await nextColumn();
      }
    };
    let currentLine: Awaited<ReturnType<typeof measureLine>> | undefined = await measureLine(first, firstLine);
    while (currentLine) {
      if (hasSideWrappingPictures && !frame && !measuring && !wrappedRow) {
        wrappedRow = await measureWrappedRow(currentLine);
        if (wrappedRow) {
          lineSpan = await readWrapSpan(0);
          currentLine = await measureLine(first, firstLine, wrappedRow.metrics);
        }
      }
      const {end, leadingGap, terminalLength, hyphen, shaped, paintWidth, alignmentWidth, justificationWidth, ascent, descent, natural: lineNatural, gaps, hasTab, extraAbove, advance, border, borderHeight, baselineOffset, lineNeeded, topInset, bottomInset}: Awaited<ReturnType<typeof measureLine>> = currentLine;
      const textRise = (style: typeof paragraphStyle) => docxTextAlignmentRise(textAlignment, ascent - ascentOffset, descent,
        style?.size ?? size, style?.bold ?? heading, !!style?.italic, style?.fontFamily, addExternalLeading);
      const sameRow = wrappedRow && wrappedRow.index + 1 < wrappedRow.count;
      const currentSpan = lineSpan;
      if (wrappedRow) lineSpan = sameRow ? await readWrapSpan(wrappedRow.index + 1) : undefined;
      const following: Awaited<ReturnType<typeof measureLine>> | undefined = end < count ? await measureLine(currentLine.next, false, sameRow ? wrappedRow!.metrics : undefined, dropLine + (sameRow ? 0 : 1)) : undefined;
      lineSpan = currentSpan;
      const leading = currentLine.leading;
      // Added leading between paragraphs uses the larger adjoining value.
      // Subsequent lines take proportional leading from their own font height.
      const leadingChange = wrappedRow && wrappedRow.index > 0 ? 0 : firstLine
        ? spacingRule?.rule === "leading" && followsParagraph ? Math.max(0, spacingRule.line / 20 - precedingLeading) : 0
        : leading - previousLeading;
      let protectedNeed = firstLine && drop ? Math.max(lineNeeded, (dropCap!.lines - 1) * advance + lineNeeded) : lineNeeded;
      if (widowControl && !sameRow && following && (firstLine || following.end === count)) {
        protectedNeed = Math.max(protectedNeed, advance + borderHeight + topInset + bottomInset + following.lineNeeded);
        // Three lines cannot split without leaving either a widow or an orphan.
        if (firstLine && following.end < count) {
          const third = await measureLine(following.next, false, undefined, dropLine + 2);
          if (third.end === count) protectedNeed = Math.max(protectedNeed, advance + borderHeight + topInset + bottomInset + following.advance + following.borderHeight + following.topInset + following.bottomInset + third.lineNeeded);
        }
        if (protectedNeed > layout.top - bodyBottom()) protectedNeed = lineNeeded;
      }
      if (measuring) {
        if (stories?.balanceColumns) {
          const before = firstLine ? balanceBefore : 0;
          const after = end === count ? spacing?.after ?? (heading ? 4 : 5) : 0;
          await balanceLines.set(BigInt(++balanceCount * 2), BigInt(Math.round((advance + leadingChange + borderHeight + topInset + bottomInset + before + after) * 1_000_000)));
          await balanceLines.set(BigInt(balanceCount * 2 + 1), BigInt(balanceCount + 1));
        }
        if (keepLines || keepNext && nextNeeded || firstLine) measuredNeed = Math.max(measuredNeed, measuredHeight + leadingChange + protectedNeed);
        measuredHeight += advance + leadingChange + borderHeight + topInset + bottomInset;
        previousLeading = leading;
        first = currentLine.next;
        firstLine = false;
        dropLine++;
        currentLine = following;
        await yieldTurn(signal);
        continue;
      }
      if (balanceHeight !== undefined && balanceCursor > 0) {
        const at = BigInt(balanceCursor * 2), step = Number(await balanceLines.get(at)) / 1_000_000;
        if (balanceUsed && balanceUsed + step > balanceHeight + 0.000001) { await finishJoinedLink(); previousLinkSource = undefined; await nextColumn(); balanceUsed = 0; }
        balanceUsed += step;
        balanceCursor = Number(await balanceLines.get(at + 1n));
      }
      y -= leadingChange;
      const previousWidth = contentWidth;
      const previousPage = page, previousColumn = column, previousY = y;
      while (!frame) {
        if (hasTopAndBottomPictures) {
          // A top-and-bottom picture excludes the complete line, including
          // its wrap margins. Revisit earlier pictures when moving below one
          // exposes another band; all placements remain in paged storage.
          let previousY: number;
          do {
            previousY = y;
            for (let entry = await pageImages?.get(BigInt(page)); entry; entry = await nextPageImage!.get(entry - 1n)) {
              await yieldTurn(signal);
              const picture = (await text.image!(snapshot, Number(entry - 1n)))!;
              if (!picture.pagePosition?.wrapTopAndBottom) continue;
              const position = picture.pagePosition, margins = picture.margins;
              if (position.x + picture.width + (margins?.right ?? 0) <= columnLeft() + lineIndent(firstLine)
                || position.x - (margins?.left ?? 0) >= columnLeft() + contentWidth - (indent?.right ?? 0) - inset("right")) continue;
              const top = height - position.y + (margins?.top ?? 0);
              const bottom = height - position.y - picture.height - (margins?.bottom ?? 0);
              const lineTop = y + baselineInset;
              if (lineTop > bottom && lineTop - topInset - advance - bottomInset < top) y = bottom - baselineInset;
            }
          } while (y < previousY);
        }
        const remaining = y - protectedNeed - bodyBottom();
        if ((measuredLines ? Math.round(remaining * 1_000_000) : remaining) >= 0) break;
        await finishJoinedLink(); previousLinkSource = undefined;
        await nextColumn();
        if (!hasTopAndBottomPictures || contentWidth !== previousWidth) break;
      }
      if (firstLine && joinPrevious && !pendingParagraphBorder) {
        joinPrevious = false;
        currentLine = await measureLine(first, firstLine);
        continue;
      }
      if (paragraphBox && !frame && !firstLine && !pendingParagraphBorder && fragmentStart !== first) {
        fragmentStart = first;
        wrappedRow = undefined; lineSpan = undefined;
        currentLine = await measureLine(first, firstLine);
        continue;
      }
      if (contentWidth !== previousWidth || hasSideWrappingPictures && !frame && (page !== previousPage || column !== previousColumn || y !== previousY)) {
        if (page === previousPage && column === previousColumn) y += leadingChange;
        wrappedRow = undefined; lineSpan = undefined;
        currentLine = await measureLine(first, firstLine);
        continue;
      }
      if (!frame) { bodyBlock = block; bodyRow = -1; await currentReferences?.place(block); }
      if (frame && firstLine) y -= size;
      const boxTop = y + baselineInset, boxBottom = boxTop - topInset - advance - bottomInset;
      if (firstLine && endnoteSeparator) {
        const rule = docxNoteSeparator(columnLeft(), contentWidth, boxTop + (spacing?.before ?? 0), endnoteSeparator);
        await pdf.append(`q\n0 g 0 G 0.1 w\n${rule.x} ${rule.y} ${rule.width} ${rule.height} re B\nQ\n`);
      }
      y -= topInset;
      if (wrappedRow?.index === 0) wrappedRow.y = y;
      if (paragraphFill) {
        const x = Math.max(0, columnLeft() + (indent?.left ?? 0));
        const top = Math.min(height, boxTop), bottom = Math.max(layout.bottom, boxBottom);
        const color = [0, 2, 4].map(offset => Number.parseInt(paragraphFill.slice(offset, offset + 2), 16) / 255).join(" ");
        const right = Math.max(x, Math.min(width, columnLeft() + contentWidth - (indent?.right ?? 0)));
        if (odtBodyPaint || text instanceof RetainedRtfText) {
          // Writer's SwAlignRect fits inclusive twip bounds to the 720-DPI
          // PDF device (two twips/pixel). DrawFillAttributes expands by
          // 0.55px horizontally / 0.70px vertically; DrawPolyPolygon records
          // integer twips in the metafile. Both expansions round to one twip.
          // Thus minima ceil to a pixel then lose one twip; inclusive maxima
          // floor to a pixel then gain one. For exclusive layout edges these
          // are the same operation. Quantize to twips first to avoid FP ties.
          const [left, upper, end, lower] = [x, height - top, right, height - Math.min(top, bottom)]
            .map(edge => (2 * Math.ceil(Math.round(edge * 20) / 2) - 1) / 20);
          const y1 = (height - upper!).toFixed(2), y2 = (height - lower!).toFixed(2);
          // Absolute vertices preserve the PDF paint edges without adding a
          // rounded rectangle width/height in the consumer's coordinate type.
          // Merge only adjoining boxes in this paragraph and page/column.
          // Patching the first polygon keeps borders, images and glyphs above
          // the whole fill without retaining any additional paragraph content.
          if (fillRegion && fillRegion.page === page && fillRegion.column === column
            && fillRegion.left === left && fillRegion.right === end
            && upper! >= fillRegion.upper && upper! <= fillRegion.lower) {
            fillRegion.lower = Math.max(fillRegion.lower, lower!);
            await fillRegion.extend(height - fillRegion.lower);
          } else if (following) {
            fillRegion = {page, column, left: left!, right: end!, upper: upper!, lower: lower!,
              extend: await pdf.paragraphBackground(left!, height - upper!, end!, height - lower!, color)};
          } else {
            await pdf.append(`q\n${color} rg\n${left} ${y1} m\n${end} ${y1} l\n${end} ${y2} l\n${left} ${y2} l\nh\nf\nQ\n`);
          }
        } else {
          await pdf.append(`q\n${color} rg\n${x} ${bottom} ${right - x} ${Math.max(0, top - bottom)} re\nf\nQ\n`);
        }
      }
      const joinedTop = firstLine && joinPrevious ? pendingParagraphBorder?.bottom : undefined;
      if (pendingParagraphBorder) {
        await pendingParagraphBorder.finish(true);
        pendingParagraphBorder = undefined;
      }
      if (paragraphBox) {
        const x1 = columnLeft() + (indent?.left ?? 0), x2 = columnLeft() + contentWidth - (indent?.right ?? 0);
        // Retain one line's box until the next line/paragraph is placed.
        // A page/column break closes it; continuation drops its clearance.
        const paintFirst = firstLine ? !joinPrevious : first === fragmentStart;
        const paintBox = async (joined: boolean) => {
          const paintLast = !joined && (!frame || end === count);
          const bottom = boxBottom - (paintLast && !bottomInset ? inset("bottom") : 0);
          const top = joinedTop ?? boxTop;
          for (const [edge, fromX, fromY, toX, toY] of [
            ["top", x1, boxTop - paragraphBorderWidth(paragraphBox.borders.top) / 2, x2, boxTop - paragraphBorderWidth(paragraphBox.borders.top) / 2],
            ["right", x2 - paragraphBorderWidth(paragraphBox.borders.right) / 2, top, x2 - paragraphBorderWidth(paragraphBox.borders.right) / 2, bottom],
            ["bottom", x1, bottom + paragraphBorderWidth(paragraphBox.borders.bottom) / 2, x2, bottom + paragraphBorderWidth(paragraphBox.borders.bottom) / 2],
            ["left", x1 + paragraphBorderWidth(paragraphBox.borders.left) / 2, top, x1 + paragraphBorderWidth(paragraphBox.borders.left) / 2, bottom]
          ] as const) {
            const border = paragraphBox.borders[edge];
            if (!border || edge === "top" && !paintFirst || edge === "bottom" && !paintLast) continue;
            if (border.style === "inset" || border.style === "outset" || border.style === "groove" || border.style === "ridge") {
              for (const line of paragraphBeveledBorderLines(paragraphBox.borders, edge,
                {x1: fromX, y1: fromY, x2: toX, y2: toY}, paintFirst, paintLast, height)) {
                await pdf.append(`q\n${line.color} RG\n${line.strokeWidth} w\n${line.x1} ${line.y1} m\n${line.x2} ${line.y2} l\nS\nQ\n`);
              }
            } else if (border.style === "double") {
              const color = [0, 2, 4].map(offset => parseInt(border.color.slice(offset, offset + 2), 16) / 255).join(" ");
              for (const line of paragraphDoubleBorderLines(paragraphBox.borders, edge,
                {x1: fromX, y1: fromY, x2: toX, y2: toY}, paintFirst, paintLast, height)) {
                await pdf.append(`q\n${color} RG\n${line.strokeWidth} w\n${line.x1} ${line.y1} m\n${line.x2} ${line.y2} l\nS\nQ\n`);
              }
            } else if ((border.style === "dashed" || border.style === "dotted") && (edge === "left" || edge === "right")) {
              const top = dashedSides.get(edge) ?? fromY;
              if (following && !paintLast) dashedSides.set(edge, top);
              else {
                await paintParagraphBorder(edge, fromX, top, toX, toY);
                dashedSides.delete(edge);
              }
            } else await paintParagraphBorder(edge, fromX, fromY, toX, toY);
          }
        };
        if (!frame && following || joinNext && end === count) pendingParagraphBorder = {bottom: boxBottom, finish: paintBox};
        else await paintBox(false);
      }
      // Minimum leading belongs above the natural line; exact lines use a
      // four-fifths ascent. Restore this displacement after painting so the
      // next line/paragraph still starts at the line-box advance.
      y -= extraAbove + baselineOffset;
      if (!frame && !suppressLineNumbers && dimensions?.lineNumbering && ++lineNumber % dimensions.lineNumbering.interval === 0) {
        const label = String(lineNumber);
        const x = columnLeft() - dimensions.lineNumbering.distance - Math.round(docxRunWidth(label, 12, false, false, "Arial") * 20) / 20;
        await pdf.append(`q\n0 0 0 rg\nBT\n1 0 0 1 ${x + bodyTextOriginOffset} ${y} Tm\n`);
        await pdf.text(label, false, 12, false, "Arial");
        await pdf.append("ET\nQ\n");
      }
      // Anchor above the painted first line, after pagination, padding and leading.
      if (firstLine && paragraphPictures >= 0) {
        for (let at = paragraphPictures; at < block; at++) {
          await yieldTurn(signal);
          const picture = await text.image?.(snapshot, at);
          if (picture?.pagePosition?.horizontalRelativeFrom === "paragraph")
            await paintImage(picture, columnLeft() + (indent?.left ?? 0) + picture.pagePosition.x, boxTop - picture.pagePosition.y);
        }
        paragraphPictures = -1;
      }
      if (firstLine && outline) await pdf.outline(outline.level, outline.title, y + ascent - ascentOffset);
      // Imported Writer headings have no implicit palette; authored run colors still win.
      const defaultPaint = heading && !text.writerPageGeometry ? "0.1 0.15 0.28" : "0 0 0";
      let paint = defaultPaint;
      let hasRevision = !!shaped?.glyphs.some(glyph => glyph.style?.revision);
      // Rotated character runs retain their separate local paint coordinates.
      let textOriginOffset = text instanceof RetainedRtfText && !count ? 0 : bodyGlyphOriginOffset;
      let decorationOriginOffset = bodyTextOriginOffset;
      let rtfUnderlineEnd = 0, rtfUnderlineOrigin = 0;
      const lineSourceStart = rtfUnderlineStyles && first < end ? Number(await words.get(BigInt(first * 9))) : 0;
      const lineSourceEnd = rtfUnderlineStyles && first < end ? Number(await words.get(BigInt((end - 1) * 9))) + Number(await words.get(BigInt((end - 1) * 9 + 1))) : 0;
      const rtfUnderlineOffset = async (active: NonNullable<typeof paragraphStyle>) => {
        if (!rtfUnderlineStyles || !textOriginOffset) return 0;
        if (active.underline !== 1 && active.underline !== 2 && active.underline !== 4) return textOriginOffset;
        const from = Math.max(lineSourceStart, active.start);
        if (from < rtfUnderlineEnd) return rtfUnderlineOrigin;
        while (rtfUnderlineStyle && !rtfUnderlineStyle.done && rtfUnderlineStyle.value.start + rtfUnderlineStyle.value.length <= from) {
          await yieldTurn(signal);
          rtfUnderlineStyle = await rtfUnderlineStyles.next();
        }
        if (!rtfUnderlineStyle || rtfUnderlineStyle.done) return textOriginOffset;
        rtfUnderlineEnd = Math.min(lineSourceEnd, rtfUnderlineStyle.value.start + rtfUnderlineStyle.value.length);
        while (rtfUnderlineEnd < lineSourceEnd) {
          await yieldTurn(signal);
          rtfUnderlineStyle = await rtfUnderlineStyles.next();
          if (rtfUnderlineStyle.done || rtfUnderlineStyle.value.start !== rtfUnderlineEnd
            || !sameDocxRunProperties(active, rtfUnderlineStyle.value)) break;
          rtfUnderlineEnd = Math.min(lineSourceEnd, rtfUnderlineStyle.value.start + rtfUnderlineStyle.value.length);
        }
        rtfUnderlineOrigin = textOriginOffset;
        const decoder = new TextDecoder();
        for await (const bytes of text.streamBlock(snapshot, block, {start: from, length: rtfUnderlineEnd - from})) {
          await yieldTurn(signal);
          if (decoder.decode(bytes, {stream: true}).includes("\u00a0")) {rtfUnderlineOrigin = 0; break;}
        }
        return rtfUnderlineOrigin;
      };
      // DOCX start/end indentation follows paragraph direction; justification stays physical.
      // Writer aligns the integer layout width inside an inclusive twip boundary.
      const lineAlignment = centerLastLine && end === count ? "center" : alignment;
      const alignmentOffset = lineAlignment === "center" || lineAlignment === "right"
        ? bodyPaint || bodyFit && !!text.bodyTextOriginOffset && !!shaped ? Math.floor((Math.round(lineWidth(firstLine) * 20) + 1 - Math.round((shaped?.width ?? alignmentWidth) * 20)) / (lineAlignment === "center" ? 2 : 1)) / 20
          : (lineWidth(firstLine) - (shaped?.width ?? paintWidth)) / (lineAlignment === "center" ? 2 : 1)
        : 0;
      const lineLeft = columnLeft() + (rtl ? (indent?.right ?? 0) + inset("left") : lineIndent(firstLine)) + alignmentOffset;
      if (firstLine && drop && dropCap) {
        let capX = columnLeft() + inset("left") + (indent?.left ?? 0) + (indent?.firstLine ?? 0) + bodyGlyphOriginOffset;
        const capY = y - advance * (dropCap.lines - 1) + drop.descent;
        let capStyle: {size: number; bold: boolean; italic: boolean; family: DocxFontFamily; color: string} | undefined;
        let capOffsets: ReturnType<typeof docxTrackedGlyphs> | undefined;
        if (pdf.tags) await pdf.append(await pdf.tags.begin(outline?.level ?? (heading ? 1 : 0)));
        for await (const part of dropCapCharacters(text, snapshot, block, dropCap, signal)) {
          const layoutSize = Math.floor(drop.factor * Math.round(part.size * 20) / 1000) / 20;
          const capSize = Math.round(layoutSize * 10) / 10;
          if (!capStyle || capStyle.size !== part.size || capStyle.bold !== part.bold || capStyle.italic !== part.italic || capStyle.family !== part.family || capStyle.color !== part.color) {
            capOffsets = docxTrackedGlyphs(layoutSize, part.bold, part.italic, part.family, 0, undefined, undefined, capX, capSize);
            capStyle = part;
          }
          const color = [0, 2, 4].map(i => parseInt(part.color.slice(i, i + 2), 16) / 255).join(" ");
          await pdf.append(`q\n${color} rg\nBT\n1 0 0 1 ${capX + capOffsets!(part.character)} ${capY} Tm\n`);
          await pdf.text(part.character, part.bold, capSize, part.italic, part.family, 0, undefined, true);
          await pdf.append("ET\nQ\n");
          capX += docxRunWidth(part.character, layoutSize, part.bold, part.italic, part.family, false, 0, true);
        }
        if (pdf.tags) await pdf.append(pdf.tags.end());
      }
      if (pdf.tags && !hasInlineImages) await pdf.append(await pdf.tags.begin(outline?.level ?? (heading ? 1 : 0)));
      await pdf.append(`q\n${paint} rg\nBT\n/${heading ? "Heading" : "Body"} ${heading ? 18 : 11} Tf\n1 0 0 1 ${lineLeft + textOriginOffset} ${y} Tm\n`);
      const bodySelection = bodyFit && text instanceof RetainedOfficeBlocks && !!text.bodyTextOriginOffset
        && text.bodyGlyphOriginOffset === undefined && !rtl && !hasTab
        && (!shaped || !shaped.glyphs.some(glyph => glyph.rotation || (glyph.style?.horizontalScale ?? 100) !== 100)) && !hasInlineImages;
      const manualBreak = end < count && await words.get(BigInt(end * 9 + 1)) === 0n;
      let interiorSource: number | undefined, emptyLinkUri: NonNullable<typeof paragraphStyle>["uri"];
      if (linkSources && bodySelection && (end > first || manualBreak)) {
        const firstSource = await linkSourceAt(Number(await words.get(BigInt(first * 9))));
        if (first === end && firstSource !== undefined && linkSource && !linkSource.done) emptyLinkUri = linkSource.value.uri;
        const lastSource = first === end ? firstSource
          : await linkSourceAt(Number(await words.get(BigInt((end - 1) * 9))) + Number(await words.get(BigInt((end - 1) * 9 + 1))) - 1);
        const nextSource = following ? await linkSourceAt(Number(await words.get(BigInt(currentLine.next * 9)))) : undefined;
        if (firstSource !== undefined && firstSource === previousLinkSource && firstSource === lastSource && firstSource === nextSource) interiorSource = firstSource;
        previousLinkSource = lastSource;
      } else previousLinkSource = undefined;
      if (interiorSource === undefined) await finishJoinedLink();
      // SwTextMargin::GetLineWidth includes the right endpoint; CalcNewBlock
      // distributes integer glue after rounding each complete layout portion.
      // Leave negative fitting allowances and non-Word layout unchanged.
      const spacingWidth = text.writerPageGeometry && text.bodyGlyphOriginOffset === undefined && !bidi && !frame && paintWidth <= lineWidth(firstLine) && justificationWidth <= lineWidth(firstLine)
        ? (Math.round(lineWidth(firstLine) * 20) + 1 - Math.round(justificationWidth * 20)) / 20
        : lineWidth(firstLine) - justificationWidth;
      const wordSpacing = (alignment === "distribute" || alignment === "both" && end < count || shrinkLines && spacingWidth < 0) && gaps && !hasTab && !shaped && !(manualBreak && text.doNotExpandShiftReturn)
        ? (shrinkLines ? spacingWidth : Math.max(0, spacingWidth)) / gaps : 0;
      // Paint positive body expansion on Writer's twip grid. Keep line fitting
      // and negative space fitting independent of this PDF advance rounding.
      const roundBodySpaces = bodyFit && wordSpacing > 0;
      // Keep layout advances for portion origins and background coverage,
      // independently of the integer widths emitted in the PDF font.
      let layoutLoss = 0, commentLayoutLoss = 0, spacingLoss = 0, afterTab = false;
      let odtDecorationLoss = 0, odtFontLoss = 0;
      let trackedGlyphs: ReturnType<typeof docxTrackedGlyphs> | undefined;
      let endnotePaintLoss = 0;
      let justifiedSpaces: ReturnType<typeof docxJustifiedSpaces> | undefined;
      const firstGridGlyph = gridPositions ? await gridGlyph(Number(await words.get(BigInt(first * 9 + (leadingGap ? 6 : 0))))) : undefined;
      let x = lineLeft, link: {uri: {position: number; size: number; source?: number | undefined}; left: number; right: number; bottom: number; top: number} | undefined;
      let portionLeft = x, scriptWordLayout = 0, commentPortionStart = 0;
      let rtfWordStyle: NonNullable<typeof paragraphStyle> | undefined, rtfWordOffset = 0;
      let runBox: {border: DocxRunBorder; left: number; right: number; ascent: number; descent: number} | undefined;
      const finishRunBorder = async () => {
        if (!runBox) return;
        const {border, left, right, ascent, descent} = runBox;
        x += border.width + border.space;
        const color = [0, 2, 4].map(i => parseInt(border.color.slice(i, i + 2), 16) / 255).join(" ");
        await pdf.append(`ET\nq\n${border.style === "dashed" ? "0 J\n[8 2.5] 0 d\n" : ""}${color} RG\n${border.style === "double" ? border.width / 3 : border.width} w\n`);
        if (border.style === "dotDash") await pdf.append("[8 2.5 2.5 2.5] 0 d\n0 J\n");
        if (border.style === "dotted") await pdf.append("[0.5 1] 0 d\n0 J\n");
        if (border.style === "dotDotDash") await pdf.append("[8 2.5 2.5 2.5 2.5 2.5] 0 d\n0 J\n");
        for (const [x1, y1, x2, y2] of runBorderLines(border, left, right + border.width + border.space, y + ascent, y - descent))
          await pdf.append(`${x1} ${y1} m ${x2} ${y2} l S\n`);
        await pdf.append(`Q\nBT\n1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
        runBox = undefined;
      };
      const changeRunBorder = async (active: typeof paragraphStyle) => {
        if (!sameRunBorder(runBox?.border, active?.border)) await finishRunBorder();
        if (!active?.border) return;
        const border = active.border, clearance = border.width + border.space;
        const positioned = active.position === undefined ? undefined : docxPosition(active.position, active.size ?? size, active.bold ?? heading, !!active.italic, active.fontFamily);
        const a = (positioned?.ascent ?? docxParagraphAscent(active.size ?? size, active.bold ?? heading, !!active.italic, active.fontFamily)) + clearance;
        const d = positioned ? positioned.descent + clearance : docxFontHeight(active.size ?? size, active.bold ?? heading, !!active.italic, active.fontFamily) + 2 * clearance - a;
        if (!runBox) {
          runBox = {border, left: x, right: x + clearance, ascent: a, descent: d};
          x += clearance;
          await pdf.append(`1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
        } else { runBox.ascent = Math.max(runBox.ascent, a); runBox.descent = Math.max(runBox.descent, d); }
      };
      const emitBookmarks = async (offset: number) => {
        while (bookmark && !bookmark.done && bookmark.value.offset <= offset) {
          const lineTop = y + ascent - ascentOffset;
          const left = frameTransform ? frameTransform[0]! * x + frameTransform[2]! * lineTop + frameTransform[4]! : x;
          const top = frameTransform ? frameTransform[1]! * x + frameTransform[3]! * lineTop + frameTransform[5]! : lineTop;
          await pdf.bookmark(bookmark.value.name, left, top);
          await text.recordBookmarkPage?.(bookmark.value.name, pageNumber, formatPageField(pageNumber, undefined));
          bookmark = await bookmarks!.next();
        }
      };
      const emitComments = async (offset: number) => {
        while (comment && !comment.done && comment.value.offset <= offset) {
          commentOffset = comment.value.offset;
          if (!exportNotes && !notesInMargin) { comment = await comments!.next(); continue; }
          const paintX = x + textOriginOffset;
          const left = frameTransform ? frameTransform[0]! * paintX + frameTransform[2]! * y + frameTransform[4]! : paintX;
          const top = frameTransform ? frameTransform[1]! * paintX + frameTransform[3]! * y + frameTransform[5]! : y;
          if (notesInMargin) await pdf.noteMargin([lineLeft, y + ascent - lineNatural, odtBodyPaint ? lineLeft + paintWidth : x + layoutLoss + commentLayoutLoss, y + ascent]);
          // GetCharRect/CalcAscentAndHeight includes proportional leading in
          // both the real line height and ascent, except on the first line.
          // Keep the twip cursor independent of PDF glyph origins.
          if (text.writerPageGeometry && bodyFit) {
            const cursorLeading = firstLine ? 0 : leading;
            const anchor = Math.round((x + layoutLoss + commentLayoutLoss) * 20) / 20, lineTop = Math.round((y + ascent) * 20) / 20;
            await pdf.comment(comment.value, [anchor, Math.round((lineTop - lineNatural) * 20) / 20, anchor + 0.05, Math.round((lineTop + cursorLeading) * 20) / 20]);
          } else await pdf.comment(comment.value, [left, top + ascent - 16, left + 16, top + ascent]);
          comment = await comments!.next();
        }
      };
      let selectionUri: number | undefined, selectionLoss = 0;
      const finishLink = async () => {
        if (link) {
          if (bodySelection && (!shaped || spacingRule)) {
            // Authored spacing selects the logical line box. The first auto
            // line excludes leading; subsequent lines include it above paint.
            const lineBox = emptyLinkUri || spacingRule;
            const top = y + ascent + (lineBox ? baselineOffset + (firstLine ? 0 : leading) : 0);
            link.bottom = Math.round((lineBox ? top - advance + (firstLine ? leading : 0) : y - descent) * 20) / 20;
            link.top = Math.round(top * 20) / 20;
            if (!shaped) {
              link.left = Math.round(link.left * 20) / 20 - 0.007;
              link.right = Math.round(link.right * 20) / 20 + 0.057;
            }
          }
          const corners = [[link.left, link.bottom], [link.right, link.bottom], [link.right, link.top], [link.left, link.top]]
            .map(([x, y]) => frameTransform ? [frameTransform[0]! * x! + frameTransform[2]! * y! + frameTransform[4]!,
              frameTransform[1]! * x! + frameTransform[3]! * y! + frameTransform[5]!] : [x!, y!]);
          const rect: [number, number, number, number] = [Math.min(...corners.map(p => p[0]!)), Math.min(...corners.map(p => p[1]!)),
            Math.max(...corners.map(p => p[0]!)), Math.max(...corners.map(p => p[1]!))];
          const full = interiorSource !== undefined && link.uri.source === interiorSource
            && rect[0] === Math.round(columnLeft() * 20) / 20 - 0.007
            && rect[2] === Math.round((columnLeft() + contentWidth) * 20) / 20 + 0.057;
          if (joinedLink && (!full || joinedLink.source !== interiorSource || joinedLink.uri.position !== link.uri.position
            || joinedLink.uri.size !== link.uri.size || joinedLink.rect[0] !== rect[0] || joinedLink.rect[2] !== rect[2]
            || joinedLink.rect[1] !== rect[3])) await finishJoinedLink();
          if (!full) await pdf.link(link.uri, rect, pdf.tags?.link);
          else if (joinedLink) joinedLink.rect[1] = rect[1];
          else joinedLink = {source: interiorSource!, uri: link.uri, rect, tag: pdf.tags?.link};
        }
        if (pdf.tags) await pdf.append(await pdf.tags.endLink());
        link = undefined;
      };
      let background: {active: NonNullable<typeof paragraphStyle>; paintedLeft: number; left: number; right: number; bottom: number; height: number; extend: (width: number) => Promise<void>} | undefined;
      const fillBackground = async (left: number, bottom: number, width: number, height: number, active: NonNullable<typeof paragraphStyle>, portionSize: number, terminalItalic = false) => {
        const snap = bodyPaint && !frame && active.position === undefined && !active.verticalAlign && active.escapementSize === undefined && !active.rotation;
        // Writer reserves one twelfth of the formatted height at a terminal italic portion.
        if (snap && terminalItalic) width += Math.floor(Math.round(docxFontHeight(portionSize, active.bold ?? heading, true, active.fontFamily) * 20) / 12) / 20;
        const right = left + width;
        if (snap) {
          // Keep the portion top and text baseline; only its background uses
          // the formatted font height and inward-aligned inclusive paint edges.
          const band = docxHighlightBounds(currentSize.height - bottom - height, singleSpace ? lineNatural : docxFontHeight(portionSize, active.bold ?? heading, !!active.italic, active.fontFamily));
          height = band.width;
          bottom = currentSize.height - band.left - height;
        }
        if (background && sameDocxRunProperties(background.active, active) && background.bottom === bottom && background.height === height
          && width >= 0 && background.right >= background.left && left >= background.left && left <= background.right + 1e-9) {
          // Kerning can overlap adjacent painted words. Keep one background
          // across that overlap and snap from the original portion origin.
          const bounds = snap ? docxHighlightBounds(background.left, Math.max(background.right, right) - background.left) : {left: background.left, width: Math.max(background.right, right) - background.left};
          await background.extend(bounds.left + bounds.width - background.paintedLeft);
          background.active = active;
          background.right = Math.max(background.right, right);
        } else {
          const bounds = snap ? docxHighlightBounds(left, width) : {left, width};
          const extend = await pdf.textBackground(bounds.left, bottom, bounds.width, height, active.highlight!);
          background = {active, paintedLeft: bounds.left, left, right, bottom, height, extend};
        }
      };
      const highlight = async (width: number, active: NonNullable<typeof paragraphStyle>, paintSize: number, rise: number, terminalItalic = false) => {
        // Automatic scripts retain the original font band; explicit positions expand
        // the portion around the baseline. Inclusive paint bounds omit the last twip.
        const portionSize = active.escapementSize ?? (active.verticalAlign ? active.size ?? size : paintSize);
        if (active.position !== undefined || active.escapementSize !== undefined || active.verticalAlign) rise = 0;
        const {ascent, descent: portionDescent} = singleSpace ? docxHighlightMetrics(paragraphFont?.size ?? size, paragraphFont?.bold ?? heading, !!paragraphFont?.italic, docxRunFont(paragraphFont?.sourceFontFamily)) : active.position === undefined ? docxHighlightMetrics(portionSize, active.bold ?? heading, !!active.italic, active.fontFamily)
          : docxPosition(active.position, portionSize, active.bold ?? heading, !!active.italic, active.fontFamily);
        const descent = portionDescent - (active.position === undefined ? 0 : 0.05);
        await pdf.append("ET\n");
        await fillBackground(x + layoutLoss, y + rise - descent, width, ascent + descent, active, portionSize, terminalItalic);
        await pdf.append(`BT\n${(active.horizontalScale ?? 100) / 100} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
      };
      // Uniform text layouts attach decorations to the device paint origin.
      // Uninterrupted mixed portions retain a separate common underline origin.
      const uniformUnderlineLayout = bodyPaint && !!decorationOriginOffset && !hasTab && uniformUnderlineFont && underlineEnd === position
        && !hasInlineImages && !hasEscapement && !hasRunBorders && !underlineStyle?.rotation
        && !underlineStyle?.outline && !underlineStyle?.emboss && !underlineStyle?.imprint;
      let controlUnderline = false;
      if (hasControlUnderline && bodyPaint && !!decorationOriginOffset && !hasTab
        && !hasInlineImages && !hasEscapement && !hasRunBorders && end > first) {
        // CheckSpecialUnderline clips the selection at GetEnd(): a control on
        // the next line must not change this line's ordinary text underline.
        const start = Number(await words.get(BigInt(first * 9)));
        const last = Number(await words.get(BigInt((end - 1) * 9))) + Number(await words.get(BigInt((end - 1) * 9 + 1)));
        const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
        for await (const bytes of text.streamBlock(snapshot, block, {start, length: last - start})) {
          await yieldTurn(signal);
          const value = decoder.decode(bytes, {stream: true});
          if (value.includes("\u2060") || value.includes("\u200b") || value.includes("\ufeff")) { controlUnderline = true; break; }
        }
      }
      const localUnderline = uniformUnderlineLayout && uniformUnderline && !controlUnderline;
      const commonUnderline = !localUnderline && bodyPaint && (!!decorationOriginOffset || odtBodyPaint) && !hasTab
        && !hasInlineImages && !hasEscapement && !hasRunBorders;
      // Color changes keep the common font, but each NBSP owns its paint portion.
      const hardBlankUnderline = uniformUnderlineLayout && !odtBodyPaint && hasHardBlank
        && (!underlineStyle?.autoKerning || simpleUnderlineText)
        && (underlineStyle?.underline === 1 || underlineStyle?.underline === 2)
        && !underlineStyle.characterSpacing && !underlineStyle.verticalAlign
        && !underlineStyle.smallCaps && !underlineStyle.emphasis && !wordSpacing && !underlineStyle.position && !underlineStyle.revision
        && !underlineStyle.math && !underlineStyle.pageField && (underlineStyle.horizontalScale ?? 100) === 100;
      // Ordinary untracked body decorations use the PDF1 integer device span,
      // independently of glyph paint and line-fitting advances.
      const deviceUnderline = hardBlankUnderline || localUnderline && (underlineStyle?.underline === 1 || underlineStyle?.underline === 2 || underlineStyle?.underline === 3 || underlineStyle?.underline === 5 || underlineStyle?.underline === 6)
        && !underlineStyle?.characterSpacing && (!underlineStyle?.autoKerning || underlineStyle.underline === 1 || underlineStyle.underline === 5)
        && (!underlineStyle?.verticalAlign || underlineStyle.underline === 3) && !underlineStyle?.smallCaps && !underlineStyle?.emphasis && !wordSpacing;
      let feffUnderline = false;
      let underlineFontStart = -1;
      let underlineFont: ReturnType<typeof docxEmbeddedFont> | undefined;
      let joinedUnderline: {active: NonNullable<typeof paragraphStyle>; left: number; right: number; width: number; rise: number; size: number; offset: number; thickness: number; paint: string; local: boolean; origin: number} | undefined;
      const finishJoinedUnderline = async () => {
        if (!joinedUnderline) return;
        const {active, left, right, width, rise, size, offset, thickness, paint, local, origin} = joinedUnderline;
        const bottom = (local ? 0 : y + rise) + offset;
        await pdf.append("ET\n");
        await pdf.append("q\n");
        if (origin) await pdf.append(`1 0 0 1 ${origin} 0 cm\n`);
        if (active.emboss || active.imprint) {
          await pdf.append(serializeContentAst([docxReliefUnderline(left, right, bottom, thickness, active.color ?? (heading ? "1A2647" : "000000"), active.underlineColor, active.imprint ? -0.3 : 0.3)]));
          await pdf.append("\n");
        }
        else {
          // Common underlines use the logical origin; uniform and isolated ones
          // use the text paint origin. Both serialize relative to the baseline.
          await pdf.append(`1 0 0 1 ${left + (local && !hardBlankUnderline ? decorationOriginOffset : 0)} ${y + rise} cm\n`);
          // Writer stretches a common portion to its rounded twip width before
          // truncating to the PDF device span; glyph paint keeps its own advances.
          const common = !local && commonUnderline && (controlUnderline || active.start >= commonStart && active.start + active.length <= commonEnd)
            && !active.characterSpacing && !active.autoKerning && (!active.verticalAlign || commonFontSize) && !active.position
            && !active.smallCaps && !active.emphasis && !wordSpacing && (active.horizontalScale ?? 100) === 100;
          // DrawStretchText uses two blanks; GenericSalLayout::Justify cannot
          // shrink their common font span below one blank.
          // Round the cumulative layout on the 8640dpi grid before truncating
          // to 720dpi. Isolated scripts use their unrounded layout-size span.
          // Zero-width FEFF text portions retain DrawText_'s two blanks;
          // this decoration has no corresponding glyph or layout advance.
          const span = common && controlUnderline && width === 0 ? Math.trunc((underlineFont
            ? 2 * underlineFont.getAdvanceWidthUnits(underlineFont.getGlyphId(32)) * size / underlineFont.unitsPerEm
            : docxFitWidth("  ", size, active.bold ?? heading, !!active.italic, active.fontFamily)) * 10) / 10
            : active.noteLabel || local && !localUnderline && active.verticalAlign ? Math.trunc(width * 10 + 1e-9) / 10 : common || hardBlankUnderline ? Math.trunc(Math.max(Math.round(width * 20) / 2, commonFontSize ? docxFitWidth(" ", size, active.bold ?? heading, !!active.italic, active.fontFamily) * 10 : 0)) / 10
            : local && (deviceUnderline || !localUnderline && !active.verticalAlign) ? Math.trunc(Math.round(width * 120) / 12) / 10 : right - left;
          if (active.shadow) {
            await pdf.append(serializeContentAst(docxUnderlineShadow(active, 0, span, 0, size, heading ? "1A2647" : "000000")));
            await pdf.append("\n");
          }
          const double = active.underline === 2 ? docxDoubleUnderline(size, active.bold ?? heading, !!active.italic, active.fontFamily) : undefined;
          for (const lineOffset of double?.offsets ?? [offset])
            await pdf.append(`${paint} RG\n${thickness} w\n0 ${lineOffset} m\n${span} ${lineOffset} l\nS\n`);
        }
        await pdf.append(`Q\nBT\n1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
        joinedUnderline = undefined;
      };
      let patternUnderline: {active: NonNullable<typeof paragraphStyle>; left: number; right: number; portionLeft: number; width: number; rise: number; paint: string; local: boolean; origin: number} | undefined;
      const finishPatternUnderline = async () => {
        if (!patternUnderline) return;
        const {active, left, right, width, rise, paint, local, origin} = patternUnderline;
        const color = active.underlineColor ? [0, 2, 4].map(i => parseInt(active.underlineColor!.slice(i, i + 2), 16) / 255).join(" ") : paint;
        await pdf.append(`ET\nq\n${color} RG\n`);
        if (!local && active.underline === 4 && active.characterSpacing) await pdf.append(`1 0 0 1 ${textOriginOffset} 0 cm\n`);
        if (origin) await pdf.append(`1 0 0 1 ${origin} 0 cm\n`);
        if (local) await pdf.append(`1 0 0 1 ${left + decorationOriginOffset} ${y + rise} cm\n`);
        await pdf.patternUnderline(active.underline!, local ? 0 : left, active.noteLabel ? (local ? 0 : left) + Math.trunc(width * 10 + 1e-9) / 10 : local ? deviceUnderline ? Math.trunc(width * 10 + 1e-9) / 10 : right - left : right, local ? 0 : y + rise, docxScript(active.size ?? size, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis).size, active.bold ?? heading, !!active.italic, active.fontFamily);
        await pdf.append(`Q\nBT\n1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
        patternUnderline = undefined;
      };
      const addPatternUnderline = async (active: NonNullable<typeof paragraphStyle>, left: number, right: number, rise: number, paint: string, width = right - left) => {
        // Endnote glyph endpoints and space origins use different width grids.
        // Keep the dash phase while the existing layout portion remains open;
        // hard blanks and other explicit boundaries still finish it below.
        if (patternUnderline && ((deviceUnderline && active.autoKerning ? !sameDocxRunProperties(patternUnderline.active, active) : patternUnderline.active !== active) || patternUnderline.rise !== rise || patternUnderline.paint !== paint || (patternUnderline.portionLeft !== portionLeft || !endnotePaint) && Math.abs(patternUnderline.right - left) > 0.001)) await finishPatternUnderline();
        if (patternUnderline) { patternUnderline.right = right; patternUnderline.width += width; }
        // Capture eligibility before a later straight underline advances the selection cursor.
        else patternUnderline = {active, left, right, portionLeft, width, rise, paint, local: localUnderline || await isolatedUnderline(active), origin: await rtfUnderlineOffset(active)};
      };
      // Paint the complete text portion before its continuous strike.
      let joinedStrike: {active: NonNullable<typeof paragraphStyle>; left: number; right: number; width: number; rise: number; offsets: readonly number[]; thickness: number; paint: string; physical: boolean} | undefined;
      const finishStrike = async () => {
        if (!joinedStrike) return;
        const {active, left, width, rise, offsets, thickness, paint, physical} = joinedStrike;
        if (active.strike === "/" || active.strike === "X") {
          const paintSize = active.size ?? size;
          const bold = active.bold ?? heading, italic = !!active.italic, family = active.fontFamily;
          const span = Math.trunc(Math.round(width * 120) / 12) / 10;
          const ascent = Math.round(docxFontAscent(paintSize, bold, italic, family) * 10) / 10;
          const descent = Math.round(docxFontDescent(paintSize, bold, italic, family) * 10) / 10;
          const count = Math.ceil(span / (Math.round(docxFitWidth(active.strike, paintSize, bold, italic, family) * 20) / 20));
          await pdf.append(`ET\nq\n${left + decorationOriginOffset} ${y + rise - descent} ${span} ${ascent + descent} re W n\nBT\n${paint} rg\n0 Tc\n100 Tz\n1 0 0 1 ${left + decorationOriginOffset} ${y + rise} Tm\n`);
          await pdf.text(active.strike.repeat(count), bold, paintSize, italic, docxEmbeddedFont(bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular", family, true));
          await pdf.append(`ET\nQ\nBT\n1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
          joinedStrike = undefined;
          return;
        }
        // Writer retains six subunits per twip (8640dpi) in cumulative
        // physical advances before PDFWriter truncates the layout at 720dpi.
        const lines = offsets.map(offset => `0 ${offset} m\n${Math.trunc(Math.round(width * 120) / 12) / 10} ${offset} l\nS\n`).join("");
        await pdf.append(`ET\nq\n1 0 0 1 ${left + (physical ? textOriginOffset : decorationOriginOffset)} ${y + rise} cm\n${paint} RG\n${thickness} w\n${lines}`);
        await pdf.append(`Q\nBT\n1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
        joinedStrike = undefined;
      };
      // Tracked insertions use the same ODT device span as authored underlines.
      const isolatedUnderline = async (active: NonNullable<typeof paragraphStyle>) => {
        if (!localUnderline && typeof active.underline === "number" && active.underline > 0 && (bodyPaint || endnotePaint)
          && (!endnotePaint || (active.underline === 1 || active.underline === 5 || active.underline === 6)
            && !hasTab && !active.noteLabel && !active.autoKerning && !active.verticalAlign && !active.baselineRise
            && (active.horizontalScale ?? 100) === 100)
          && (!!decorationOriginOffset || odtBodyPaint && active.underline === 1
            && (active.fontFamily === "Helvetica" && ["arial", "helvetica", "liberation sans"].includes(active.sourceFontFamily?.toLowerCase() ?? "")
              || active.fontFamily === "Courier"
              || active.fontFamily === "Times-Roman" && active.sourceFontFamily?.toLowerCase() === "times new roman")
            && !active.verticalAlign && (active.horizontalScale ?? 100) === 100)
          && (!hasTab || active.underline <= 3 && active.start === 0 && active.length === markerUnderlineEnd)
          && !hasInlineImages && !hasEscapement && !hasRunBorders && !active.rotation
          && !active.outline && !active.emboss && !active.imprint
          && !active.characterSpacing && (!active.autoKerning || !odtBodyPaint
            && (simpleUnderlineText || active.start === 0 && active.length === markerUnderlineEnd)
            && !hasHardBlank && (active.underline === 1 || active.underline === 2 || active.underline === 3)
            && !active.verticalAlign && !active.baselineRise && (active.horizontalScale ?? 100) === 100)
          && (!active.verticalAlign || active.verticalAlign === "superscript" || active.underline === 1 || active.underline === 3) && !active.position
          && !active.smallCaps && !active.emphasis && !wordSpacing) {
          if (active.start === 0 && active.length === markerUnderlineEnd) return true;
          while (active.start >= isolatedEnd && isolatedIndex < isolatedCount) {
            isolatedStart = Number(await isolatedUnderlines.get(BigInt(isolatedIndex * 2)));
            isolatedEnd = Number(await isolatedUnderlines.get(BigInt(isolatedIndex * 2 + 1)));
            isolatedIndex++;
          }
          return active.start >= isolatedStart && active.start + active.length <= isolatedEnd
            && (!endnotePaint || isolatedStart > 0 && isolatedEnd < position);
        }
        return false;
      };
      const paintOverline = async (active: NonNullable<typeof paragraphStyle>, runLeft: number, runRight: number, paintSize: number, rise: number, paint: string) => {
        const overline = docxSingleOverline(paintSize, active.bold ?? heading, !!active.italic, active.fontFamily, undefined, active.overline === "bold");
        const double = active.overline === "double" ? docxDoubleOverline(paintSize, active.bold ?? heading, !!active.italic, active.fontFamily) : undefined;
        const color = active.overlineColor ? [0, 2, 4].map(i => parseInt(active.overlineColor!.slice(i, i + 2), 16) / 255).join(" ") : paint;
        if (active.overline === "wave" || active.overline === "double-wave") {
          await pdf.append(`ET\nq\n${color} RG\n`);
          await pdf.patternUnderline(active.overline === "double-wave" ? "double-overline" : "overline", runLeft + decorationOriginOffset, runRight + decorationOriginOffset, y + rise, paintSize, active.bold ?? heading, !!active.italic, active.fontFamily);
          await pdf.append(`Q\nBT\n1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
        } else for (const offset of double?.offsets ?? [overline.offset]) {
          const lineY = y + rise + offset;
          await pdf.append(`ET\nq\n${color} RG\n${double?.width ?? overline.width} w\n${active.overline === "dotted" ? `[${overline.width}] 0 d\n` : active.overline === "dot-dot-dash" ? `[${4 * overline.width} ${2 * overline.width} ${overline.width} ${2 * overline.width} ${overline.width} ${2 * overline.width}] 0 d\n` : active.overline === "dot-dash" ? `[${4 * overline.width} ${2 * overline.width} ${overline.width} ${2 * overline.width}] 0 d\n` : active.overline === "dash" || active.overline === "long-dash" ? `[${(active.overline === "long-dash" ? 8 : 4) * overline.width} ${2 * overline.width}] 0 d\n` : ""}${runLeft + decorationOriginOffset} ${lineY} m ${runRight + decorationOriginOffset} ${lineY} l S\nQ\nBT\n1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
        }
      };
      let joinedOverline: {active: NonNullable<typeof paragraphStyle>; left: number; right: number; size: number; rise: number; paint: string} | undefined;
      const finishOverline = async () => {
        if (!joinedOverline) return;
        const {active, left, right, size, rise, paint} = joinedOverline;
        await paintOverline(active, left, right, size, rise, paint);
        joinedOverline = undefined;
      };
      const decorate = async (active: NonNullable<typeof paragraphStyle>, runLeft: number, runRight: number, rise: number, paint: string, space = false, underlineLeft = runLeft, hardBlank = false, width = runRight - runLeft, physicalStrikeWidth?: number, strikeLeft = runLeft, underlineFontLoss = 0) => {
        if (joinedUnderline && !hardBlankUnderline && !sameDocxRunProperties(joinedUnderline.active, active)) await finishJoinedUnderline();
        while (active.start >= commonEnd && commonIndex < commonCount) {
          commonStart = Number(await commonUnderlines.get(BigInt(commonIndex * 3)));
          commonEnd = Number(await commonUnderlines.get(BigInt(commonIndex * 3 + 1)));
          commonFontSize = Number(await commonUnderlines.get(BigInt(commonIndex * 3 + 2))) / 20;
          commonIndex++;
        }
        const common = commonUnderline && active.start >= commonStart && active.start + active.length <= commonEnd
          && !active.characterSpacing && !active.autoKerning && (!active.verticalAlign || commonFontSize) && !active.position
          && !active.smallCaps && !active.emphasis && !wordSpacing && (active.horizontalScale ?? 100) === 100;
        const runSize = active.size ?? size;
        const paintSize = docxScript(runSize, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis).size;
        if (joinedOverline && (!sameDocxRunProperties(joinedOverline.active, active) || joinedOverline.rise !== rise || joinedOverline.paint !== paint || Math.abs(joinedOverline.right - runLeft) > 0.001)) await finishOverline();
        if ((active.overline === "wave" || active.overline === "double-wave" || active.overline === "dash" || active.overline === "long-dash" || active.overline === "dot-dash" || active.overline === "dot-dot-dash") && !active.overlineWords && !active.rotation) {
          if (joinedOverline) joinedOverline.right = runRight;
          else joinedOverline = {active, left: runLeft, right: runRight, size: paintSize, rise, paint};
        } else if (active.overline && !active.overlineWords) await paintOverline(active, runLeft, runRight, paintSize, rise, paint);
        const isolated = await isolatedUnderline(active);
        if ((typeof active.underline === "number" && (active.underline >= 4 || active.underline === 1 && active.outline)) && space) {
          const tracking = hardBlank ? 0 : Math.min(0, docxCharacterSpacing(active.characterSpacing, paintSize));
          await addPatternUnderline(active, runLeft, runRight + tracking, rise, paint, width + tracking);
        }
        const joinUnderline = bodyPaint && !frame && (active.underline === 1 || active.underline === 2 && (common || deviceUnderline || isolated)) && !active.outline && !active.rotation;
        if (active.shadow && active.underline === 1 && !joinUnderline) {
          await pdf.append("ET\n");
          await pdf.append(serializeContentAst(docxUnderlineShadow(active, underlineLeft + (endnotePaint && isolated ? decorationOriginOffset : 0), runRight + (endnotePaint && isolated ? decorationOriginOffset : 0) + (hardBlank ? 0 : Math.min(0, docxCharacterSpacing(active.characterSpacing, paintSize))), y + rise, paintSize, heading ? "1A2647" : "000000")));
          await pdf.append(`\nBT\n1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
        }
        const doubleStrike = active.strike === "double" ? docxDoubleStrike(paintSize, active.bold ?? heading, !!active.italic, active.fontFamily) : undefined;
        let selectedUnderlineFont: typeof underlineFont;
        if (bodyPaint && !odtBodyPaint && active.underline === 1 && (localUnderline || isolated || common)) {
          const start = Math.max(Number(await words.get(BigInt(first * 9))),
            localUnderline ? underlineStyle!.start : common ? commonStart : isolatedStart);
          if (start !== underlineFontStart) {
            underlineFontStart = start;
            underlineFont = undefined;
            const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
            let character = "";
            for await (const bytes of text.streamBlock(snapshot, block, {start, length: Math.min(3, position - start)})) {
              signal.throwIfAborted();
              character += decoder.decode(bytes, {stream: true});
            }
            // CheckSpecialUnderline clones the starting physical font. A leading
            // FEFF selects the CTL face; a later FEFF cannot replace that font.
            if (character === "\ufeff") underlineFont = docxEmbeddedFont(
              active.boldCs ? active.italicCs ? "BoldItalic" : "Bold" : active.italicCs ? "Italic" : "Regular",
              docxRunFont(active.fontFamilyCs) ?? "DejaVu Sans");
          }
          selectedUnderlineFont = underlineFont;
        }
        const underlineSize = common && commonFontSize ? commonFontSize : paintSize;
        const underlineRise = common && commonFontSize ? 0 : rise;
        // Ordinary ODT single underlines use the selected 720dpi font height.
        // Keep authored layout sizes and other decoration metrics independent.
        const underline = (active.underline === 1 || active.underline === 3) && active.underlineOffset === undefined ? docxSingleUnderline(
          odtBodyPaint && active.underline === 1 && !active.verticalAlign && active.escapementSize === undefined && !active.smallCaps
            ? Math.round(underlineSize * 10) / 10 : underlineSize, active.bold ?? heading, !!active.italic, active.fontFamily, selectedUnderlineFont) : undefined;
        // Writer draws bold ODT body strikes from the local text baseline with
        // GetBoldStrikeoutOffset/Size, integer half-thickness and HCONV. Reuse
        // the physical device metrics rather than the raw OS/2 strike position.
        const strike = active.fontStrike || active.strike === true ? (active.fontStrike && !(odtBodyPaint && active.strike === "bold") ? docxFontStrike : docxSingleStrike)(paintSize, active.bold ?? heading, !!active.italic, active.fontFamily, undefined, active.strike === "bold") : undefined;
        const doubleUnderline = active.underline === 2 && (!hardBlankUnderline || space) ? docxDoubleUnderline(underlineSize, active.bold ?? heading, !!active.italic, active.fontFamily) : undefined;
        const joinStrike = physicalStrikeWidth !== undefined || active.strike === "/" || active.strike === "X" || active.strike && bodyPaint && !frame && !!decorationOriginOffset && !active.revision
          && !active.characterSpacing && !active.rotation && !active.verticalAlign
          && !active.smallCaps && !active.emphasis && !wordSpacing;
        if (joinedStrike && (!joinStrike || joinedStrike.physical !== (physicalStrikeWidth !== undefined)
          || !sameDocxRunProperties(joinedStrike.active, active) || joinedStrike.rise !== rise || joinedStrike.paint !== paint || Math.abs(joinedStrike.right - runLeft) > 0.001)) await finishStrike();
        if (joinStrike) {
          if (joinedStrike) { joinedStrike.right = runRight; joinedStrike.width += physicalStrikeWidth ?? width; }
          else joinedStrike = {active, left: physicalStrikeWidth === undefined ? runLeft : strikeLeft, right: runRight, width: physicalStrikeWidth ?? width, rise, paint, physical: physicalStrikeWidth !== undefined,
            offsets: doubleStrike?.offsets ?? [strike ? Math.round(strike.offset * 20) / 20 : paintSize * 0.3],
            thickness: strike ? Math.round(strike.width * 20) / 20 : doubleStrike?.width ?? paintSize * 0.05};
        }
        for (const offset of [...(doubleUnderline ? doubleUnderline.offsets.slice(0, joinUnderline ? 1 : 2) : active.underline && (!(hardBlankUnderline || controlUnderline && common) || space) && active.underline < 4 && !(active.underline === 1 && active.outline) && !(space && active.underline === 3) ? [underline ? -underline.offset : (active.underlineOffset ?? -0.1) * paintSize] : []), ...(joinStrike ? [] : doubleStrike?.offsets ?? (active.strike ? [paintSize * 0.3] : []))]) {
          const local = offset < 0 ? localUnderline || isolated
            : active.noteLabel && active.strike === true || bodyPaint && !!(text instanceof RetainedRtfText ? bodyTextOriginOffset : textOriginOffset) && !active.characterSpacing && !active.rotation;
          // Untracked body strikes use the full layout span in integer 720dpi units.
          // The supplied width includes layout loss; glyph paint advances stay unchanged.
          const deviceStrike = offset > 0 && local && (active.noteLabel && active.strike === true || bodyPaint && !!decorationOriginOffset && (!active.verticalAlign || active.citationSize !== undefined && active.strike === true)
            && !active.smallCaps && !active.emphasis && !wordSpacing);
          const lineY = (local ? 0 : y + rise) + (offset > 0 && strike ? Math.round(strike.offset * 20) / 20 : offset);
          const linePaint = offset < 0 && active.underlineColor ? [0, 2, 4].map(i => parseInt(active.underlineColor!.slice(i, i + 2), 16) / 255).join(" ") : paint;
          const thickness = offset < 0 && underline ? underline.width : offset < 0 && doubleUnderline ? doubleUnderline.width : offset > 0 && strike ? Math.round(strike.width * 20) / 20 : offset > 0 && doubleStrike ? doubleStrike.width : paintSize * 0.05;
          // Keep strike-through and layout widths independent of the underline kern.
          let lineRight = runRight + (singleSpace && !local ? decorationOriginOffset : 0) + (offset < 0 && !hardBlank ? Math.min(0, docxCharacterSpacing(active.characterSpacing, paintSize)) : 0);
          const lineLeft = (offset < 0 && !common ? underlineLeft : runLeft) + (singleSpace && !local ? decorationOriginOffset : 0);
          if (offset < 0 && active.noteLabel) lineRight = lineLeft + Math.trunc(width * 10 + 1e-9) / 10;
          if (offset < 0 && joinUnderline) {
            // The incoming pair positions an isolated selection; its advance
            // belongs to the preceding text, not the selection's device span.
            // GetTextWidth measures the selected physical face, not its Standard 14
            // fit font. Keep that loss out of strikes and the joining endpoint.
            const underlineWidth = (isolated || common) && odtBodyPaint && active.underline === 1
              && (active.fontFamily === "Times-Roman" && active.sourceFontFamily?.toLowerCase() === "times new roman"
                || active.fontFamily === "Helvetica" && ["arial", "helvetica", "liberation sans"].includes(active.sourceFontFamily?.toLowerCase() ?? "")) ? width + underlineFontLoss
              : isolated && active.autoKerning ? width - (underlineLeft - runLeft) : width;
            if (joinedUnderline && (!sameDocxRunProperties(joinedUnderline.active, active) || joinedUnderline.rise !== underlineRise || joinedUnderline.size !== underlineSize || joinedUnderline.offset !== offset || joinedUnderline.thickness !== thickness || joinedUnderline.paint !== linePaint || joinedUnderline.local !== local || Math.abs(joinedUnderline.right - lineLeft) > 0.001)) await finishJoinedUnderline();
            if (joinedUnderline) { joinedUnderline.right = lineRight; joinedUnderline.width += underlineWidth; }
            else {
              // Writer positions completed portions on the twip grid, then paints
              // the single underline from the device origin. Keep the continuous
              // layout endpoint for joining; glyphs and other decorations stay put.
              const left = local && odtBodyPaint
                ? Math.round((lineLeft - odtDecorationLoss) * 20 + 1e-9) / 20 + textOriginOffset
                : isolated && active.autoKerning ? Math.round(lineLeft * 20) / 20 : lineLeft;
              joinedUnderline = {active, left, right: lineRight, width: underlineWidth, rise: underlineRise, size: underlineSize, offset, thickness, paint: linePaint, local, origin: await rtfUnderlineOffset(active)};
            }
            continue;
          }
          await pdf.append("ET\nq\n");
          const origin = offset < 0 ? await rtfUnderlineOffset(active) : text instanceof RetainedRtfText ? textOriginOffset : 0;
          if (origin) await pdf.append(`1 0 0 1 ${origin} 0 cm\n`);
          if (offset < 0 && (active.emboss || active.imprint) && active.underline === 1) {
            await pdf.append(serializeContentAst([docxReliefUnderline(lineLeft, lineRight, lineY, thickness, active.color ?? (heading ? "1A2647" : "000000"), active.underlineColor, active.imprint ? -0.3 : 0.3)]));
            await pdf.append("\n");
          }
          else {
            // drawLayout/GetDrawPosition feeds the physical text origin to
            // drawTextLine. Underline rounding must not move ordinary strikes.
            if (local) await pdf.append(`1 0 0 1 ${offset > 0 ? strikeLeft + textOriginOffset : lineLeft + decorationOriginOffset} ${y + rise} cm\n`);
            await pdf.append(`${linePaint} RG\n${thickness} w\n${local ? 0 : lineLeft} ${lineY} m\n${local ? offset > 0 && physicalStrikeWidth !== undefined ? Math.trunc(physicalStrikeWidth * 10 + 1e-9) / 10 : deviceStrike || offset < 0 && isolated && bodyPaint ? Math.trunc(Math.round(width * 120) / 12) / 10 : offset < 0 && deviceUnderline ? Math.trunc(width * 10 + 1e-9) / 10 : lineRight - lineLeft : lineRight} ${lineY} l\nS\n`);
          }
          await pdf.append(`Q\nBT\n1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
        }
      };
      // Share the existing body-line selection across bounded shaping windows.
      // Only one pending rectangle survives; URI gaps finish it immediately.
      const selection = shaped && (bodyFit || endnoteSeparator !== undefined) && text instanceof RetainedOfficeBlocks && !!text.bodyTextOriginOffset && text.bodyGlyphOriginOffset === undefined
        ? async (uri: {position: number; size: number} | undefined, rect: readonly number[]) => {
          if (link?.uri.position !== uri?.position || link?.uri.size !== uri?.size) await finishLink();
          if (!uri) return;
          if (!link) link = {uri, left: rect[0]!, bottom: rect[1]!, right: rect[2]!, top: rect[3]!};
          else {
            link.left = Math.min(link.left, rect[0]!); link.bottom = Math.min(link.bottom, rect[1]!);
            link.right = Math.max(link.right, rect[2]!); link.top = Math.max(link.top, rect[3]!);
          }
        } : undefined;
      if (shaped) for await (const segment of "segments" in shaped ? shaped.segments() : [{line: shaped, left: 0,
        end: Number(await words.get(BigInt((end - 1) * 9))) + Number(await words.get(BigInt((end - 1) * 9 + 1)))}]) {
        const shaped = segment.line, shapedLeft = lineLeft + segment.left;
        if (textAlignment) shaped.glyphs = shaped.glyphs.map(glyph => ({...glyph, baselineRise: textRise(glyph.style) + (glyph.baselineRise ?? glyph.style?.baselineRise ?? docxScript(glyph.style?.size ?? size, glyph.style?.verticalAlign, glyph.style?.bold, glyph.style?.italic, glyph.style?.fontFamily, glyph.style?.emphasis).baselineRise)}));
        await pdf.shapedLine(shaped, shapedLeft, y, textOriginOffset, bodyFit && !!text.bodyTextOriginOffset, selection, bodySelection && !shaped.images.length && !shaped.equations.length
          && shaped.glyphs.every(glyph => !glyph.rotation && !glyph.cluster && glyph.paintIndex === undefined && (glyph.style?.horizontalScale ?? 100) === 100)
          ? {bottom: Math.round((y - descent) * 20) / 20, top: Math.round((y + ascent) * 20) / 20} : undefined);
        for (const checkbox of shaped.checkboxes) {
          await paintCheckbox(shapedLeft + checkbox.x, y, checkbox.checked, checkbox.size, checkbox.style.bold ?? heading, !!checkbox.style.italic, checkbox.style.fontFamily);
        }
        if (shaped.images.length) {
          await pdf.append("ET\n");
          for (const {image, x} of shaped.images) {
            signal.throwIfAborted();
            if (image.characterPosition) {
              await retainFloatingPicture(image, shapedLeft + x + image.characterPosition.x, y + ascent - ascentOffset - lineNatural + image.characterPosition.y);
              continue;
            }
            if (image.textFrame !== undefined) {
              await frameAnchors.set(BigInt(image.textFrame * 2), BigInt(Math.round((shapedLeft + x) * 1_000_000)));
              await frameAnchors.set(BigInt(image.textFrame * 2 + 1), BigInt(Math.round((y + image.height) * 1_000_000)));
              continue;
            }
            const retained = await retainPdfImage(storage, image, signal, losslessImages, imageQuality, maxImageResolution);
            if (!retained) throw new Error("Invalid referenced DOCX image");
            if (retained.jpeg && retained.position === image.position) await decodeJpegToStorage({size: retained.size, read: (offset, length) => storage.read(retained.position + offset, length)}, storage, signal);
            const left = shapedLeft + x + (image.margins?.left ?? 0), bottom = y + (image.margins?.bottom ?? 0);
            if (pdf.tags) await pdf.append(await pdf.tags.begin("Figure", image.alt));
            await pdf.image(retained, {
              x: left + (image.flipHorizontal ? image.width : 0), y: bottom + (image.flipVertical ? image.height : 0),
              width: image.flipHorizontal ? -image.width : image.width, height: image.flipVertical ? -image.height : image.height,
              rotation: image.rotation ?? 0
            }, docxImagePdfCrop(image), image.opacity, image.frameBorders, image.frameShadow, image.framePadding, image.drawShadow, image.drawGlow);
            if (image.uri) await pdf.link(image.uri, [left, bottom, left + image.width, bottom + image.height]);
            if (pdf.tags) await pdf.append(pdf.tags.end());
          }
          await pdf.append("BT\n");
        }
        if (shaped.equations.length) {
          await pdf.append("ET\n");
          for (const {math, x} of shaped.equations) {
            await paintMath(math, shapedLeft + x, y + docxMathRise(math, mathAscent, mathDescent), defaultPaint);
          }
          await pdf.append("BT\n");
        }
        const last = segment.end;
        while (bookmark && !bookmark.done && bookmark.value.offset <= last) {
          x = shapedLeft + shaped.anchor(bookmark.value.offset);
          await emitBookmarks(bookmark.value.offset);
        }
        while (comment && !comment.done && comment.value.offset <= last) {
          x = shapedLeft + shaped.anchor(comment.value.offset);
          await emitComments(comment.value.offset);
        }
      }
      const shadowLastWord = end - 1;
      let shadowLineEnd: number | undefined;
      let shadowEnd = 0, shadowScanEnd = 0, continuousShadow = false;
      let paintedCharacter = "", paintedStyle: typeof paragraphStyle, paintedSize = size;
      // A blank manual continuation owns the gap before its forced-line marker.
      // Paint its source bytes with their styles, leaving the empty line's metrics intact.
      const blankManualGap = odtBodyPaint && first > 0 && leadingGap && end === first && end < count
        && Number(await words.get(BigInt(end * 9 + 6))) < Number(await words.get(BigInt(end * 9)));
      for (let word = first; !shaped && word < end + (blankManualGap ? 1 : 0); word++) {
        const terminalWord = word === end - 1 && (manualBreak || end === count);
        const lastWord = word === end - 1 && (manualBreak || end < count);
        if (await words.get(BigInt(word * 9 + 7)) === 1n) {
          background = undefined;
          paintedCharacter = "";
          await finishJoinedUnderline();
          await finishStrike();
          await finishOverline();
          await finishLink();
          const next = lineLeft + Number(await words.get(BigInt(word * 9 + 8))) / unitScale;
          const offset = Number(await words.get(BigInt(word * 9)));
          while (style && !style.done && style.value.start + style.value.length <= offset) {
            precedingStyle = style.value; style = followingStyle; followingStyle = await styles!.next();
          }
          const active = style && !style.done && style.value.start <= offset ? style.value : undefined;
          // ODT normalizes Times New Roman to Times-Roman; both use layout twips.
          const layoutTabs = bodyPaint && (active?.fontFamily === "Arial" || active?.fontFamily === "Times New Roman" || active?.fontFamily === "Carlito" || active?.fontFamily === "Times-Roman");
          // Tab portions use whole layout twips, not the preceding Tj endpoint.
          x = layoutTabs ? Math.round((x + layoutLoss) * 20) / 20 : x + layoutLoss;
          layoutLoss = 0;
          if (layoutTabs) await pdf.append(`1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
          // Close a bordered label before moving to its suffix tab stop.
          if (active && active.start + active.length === offset + 1) await finishRunBorder();
          hasRevision ||= !!active?.revision;
          const runSize = active?.math ? docxMathSize : active?.size ?? size, paintSize = docxScript(runSize, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis).size;
          const rise = textRise(active) + (active?.baselineRise ?? docxScript(runSize, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis).baselineRise);
          const paintFamily = odtBodyPaint && active?.fontFamily === "Times-Roman" && active.sourceFontFamily?.toLowerCase() === "times new roman"
            ? "Times New Roman" : active?.fontFamily;
          const leader = docxTabLeader(tabStops, x - columnLeft(), next - columnLeft(), character => (layoutTabs || character === "·" ? docxFitWidth : docxRunWidth)(character, paintSize, active?.bold ?? heading, !!active?.italic, paintFamily));
          if (active?.tabShading) await highlight(next - x, {...active, highlight: active.tabShading}, paintSize, rise);
          const generatedTab = bodyPaint && !odtBodyPaint && active?.start === 0 && active.length === markerUnderlineEnd;
          const underlineWidth = generatedTab ? docxNumberingTabUnderlineWidth(next - x, docxFitWidth(" ", paintSize, active.bold ?? heading, !!active.italic, active.fontFamily)) : next - x;
          const underlineEnd = generatedTab ? x + underlineWidth : next;
          if (active && (active.underlineTab || generatedTab && underlineEnd > x && active.underline === 1 && active.outline) && (typeof active.underline === "number" && (active.underline >= 4 || active.underline === 1 && active.outline))) {
            await finishPatternUnderline();
            const color = active.underlineColor ?? active.color;
            const rgb = color ? [0, 2, 4].map(start => parseInt(color.slice(start, start + 2), 16) / 255).join(" ") : defaultPaint;
            await addPatternUnderline(active, x, underlineEnd, rise, rgb);
            await finishPatternUnderline();
          }
          if (active && (active.underlineTab || generatedTab && underlineEnd > x) && (active.underline === 1 && !active.outline || active.underline === 2)) {
            const color = active.color;
            const rgb = color ? [0, 2, 4].map(start => parseInt(color.slice(start, start + 2), 16) / 255).join(" ") : defaultPaint;
            if (generatedTab && !active.shadow && !active.emboss && !active.imprint && !active.overline) {
              const single = active.underline === 1 ? docxSingleUnderline(paintSize, active.bold ?? heading, !!active.italic, active.fontFamily) : undefined;
              const metrics = single ? {width: single.width, offsets: [-single.offset]} : docxDoubleUnderline(paintSize, active.bold ?? heading, !!active.italic, active.fontFamily);
              const paint = active.underlineColor ? [0, 2, 4].map(start => parseInt(active.underlineColor!.slice(start, start + 2), 16) / 255).join(" ") : rgb;
              // Keep the suffix's own local baseline: absolute PDF coordinates
              // round differently from Writer's translated textline at high DPI.
              await pdf.append(`ET\nq\n1 0 0 1 ${x} ${y + rise} cm\n${paint} RG\n${metrics.width} w\n`);
              for (const offset of metrics.offsets) await pdf.append(`0 ${offset} m\n${underlineWidth} ${offset} l\nS\n`);
              await pdf.append(`Q\nBT\n1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
            } else if (endnoteSeparator !== undefined && active.underline === 1 && !active.shadow && !active.emboss && !active.imprint && !active.overline) {
              const single = active.underlineOffset === undefined ? docxSingleUnderline(paintSize, active.bold ?? heading, !!active.italic, active.fontFamily) : undefined;
              const offset = single ? -single.offset : active.underlineOffset! * paintSize;
              const paint = active.underlineColor ? [0, 2, 4].map(start => parseInt(active.underlineColor!.slice(start, start + 2), 16) / 255).join(" ") : rgb;
              const right = next + Math.min(0, docxCharacterSpacing(active.characterSpacing, paintSize));
              // Only the note tab's vertical stroke origin changes; retain its
              // horizontal span and restore the existing text matrix afterward.
              await pdf.append(`ET\nq\n1 0 0 1 0 ${y + rise} cm\n${paint} RG\n${single?.width ?? paintSize * 0.05} w\n${x} ${offset} m\n${right} ${offset} l\nS\nQ\nBT\n1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
            } else {
              // The suffix is a separate tab portion: it keeps the logical tab
              // origin while the preceding marker keeps its local glyph origin.
              await decorate({...active, ...(generatedTab ? {start: offset, length: 1} : {}), strike: false}, x, underlineEnd, rise, rgb);
              await finishJoinedUnderline();
            }
          }
          if (!active?.strikeWords && (active?.strike === "double" || (active?.strike && active.underline !== 3))) {
            const color = active.color;
            const rgb = color ? [0, 2, 4].map(start => parseInt(color.slice(start, start + 2), 16) / 255).join(" ") : defaultPaint;
            await decorate({...active, underline: 0}, x, next, rise, rgb);
            await finishStrike();
          }
          if (leader) {
            const color = active?.color;
            const nextPaint = color ? [0, 2, 4].map(start => Number.parseInt(color.slice(start, start + 2), 16) / 255).join(" ") : defaultPaint;
            if (paint !== nextPaint) { await pdf.append(`${nextPaint} rg\n`); paint = nextPaint; }
            if (rise) await pdf.append(`${rise} Ts\n`);
            if (leader.length > 1) await pdf.append(`${formatPdfNumber(docxTabLeaderSpacing(leader.length, layoutTabs ? Math.round((next - x) * 20) / 20 : next - x, paintSize,
              docxRunWidth(leader[0]!, paintSize, active?.bold ?? heading, !!active?.italic, paintFamily, false, 0, bodyPaint),
              docxFitWidth(leader[0]!, paintSize, active?.bold ?? heading, !!active?.italic, paintFamily)))} Tc\n`);
            await pdf.text(leader, active?.bold ?? heading, paintSize, active?.italic, paintFamily, 0, undefined, bodyPaint);
            if (leader.length > 1) await pdf.append("0 Tc\n");
            if (rise) await pdf.append("0 Ts\n");
          }
          await emitBookmarks(offset);
          await emitComments(offset);
          x = next; commentLayoutLoss = 0; portionLeft = x; odtFontLoss = 0; scriptWordLayout = 0; commentPortionStart = commentLayoutLoss; afterTab = true; trackedGlyphs = undefined; odtDecorationLoss = 0;
          await emitComments(offset + 1);
          await pdf.append(`1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
          continue;
        }
        const ranges = [{ start: Number(await words.get(BigInt(word * 9))), length: word === count - 1 && terminalLength !== undefined ? terminalLength : Number(await words.get(BigInt(word * 9 + 1))), space: singleSpace }];
        if (blankManualGap || (word > first || leadingGap) && Number(await words.get(BigInt(word * 9 + 5)))) ranges.unshift({start: Number(await words.get(BigInt(word * 9 + 6))), length: retainGaps ? ranges[0]!.start - Number(await words.get(BigInt(word * 9 + 6))) : 1, space: true});
        for (const range of ranges) {
          if (afterTab && !range.space) {
            x += layoutLoss; layoutLoss = 0; afterTab = false;
            await pdf.append(`1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
          }
          let offset = range.start;
          const limit = range.start + range.length;
          while (offset < limit) {
            let emptyFieldBoundary = false;
            while (style && !style.done && style.value.start + style.value.length <= offset) {
              // Empty sequence and hidden assignment fields still separate text portions.
              if (style.value.start === offset && style.value.length === 0 && (style.value.documentField?.name === "sequence" || style.value.documentField?.name === "variable-set" || style.value.documentField?.name === "variable-input")) emptyFieldBoundary = true;
              precedingStyle = style.value; style = followingStyle; followingStyle = await styles!.next();
            }
            const active = style && !style.done && style.value.start <= offset ? style.value : undefined;
            if (active?.underline !== 3) rtfWordStyle = undefined;
            while (controlUnderline && active && active.start >= commonEnd && commonIndex < commonCount) {
              commonStart = Number(await commonUnderlines.get(BigInt(commonIndex * 3)));
              commonEnd = Number(await commonUnderlines.get(BigInt(commonIndex * 3 + 1)));
              commonFontSize = Number(await commonUnderlines.get(BigInt(commonIndex * 3 + 2))) / 20;
              commonIndex++;
            }
            const controlPortion = controlUnderline && active?.underline === 1
              && active.start >= commonStart && active.start + active.length <= commonEnd;
            // ODT keeps standard layout metrics and the authored face separately.
            // Select the existing embedded/integer font only for ordinary body paint.
            const paintFamily = odtBodyPaint && active?.fontFamily === "Helvetica" && ["arial", "helvetica", "liberation sans"].includes(active.sourceFontFamily?.toLowerCase() ?? "")
              ? "Arial" : odtBodyPaint && active?.fontFamily === "Times-Roman" && active.sourceFontFamily?.toLowerCase() === "times new roman"
              ? "Times New Roman" : active?.fontFamily;
            if (joinedStrike && !sameDocxRunProperties(joinedStrike.active, active)) await finishStrike();
            if (joinedUnderline && (!sameDocxRunProperties(joinedUnderline.active, active) || joinedUnderline.active.underline === 3 && range.space)) {
              // The preceding selection owns the pair advance to the next glyph.
              // Peek one UTF-8 character with at most four bytes; keep both cursors.
              if (!localUnderline && !hardBlankUnderline && joinedUnderline.local && joinedUnderline.active.autoKerning
                && continuesRunKerning(joinedUnderline.active, active) && !active?.math && !active?.image && !active?.pageField
                && !active?.verticalAlign && !active?.smallCaps) {
                const decoder = new TextDecoder();
                for await (const bytes of text.streamBlock(snapshot, block, {start: offset, length: Math.min(4, limit - offset)})) {
                  signal.throwIfAborted();
                  const [character] = decoder.decode(bytes, {stream: true});
                  if (!character) continue;
                  joinedUnderline.width += runKerning(paintedCharacter, character, joinedUnderline.active.bold ?? heading,
                    !!joinedUnderline.active.italic, joinedUnderline.active.fontFamily) * paintedSize;
                  break;
                }
              }
              await finishJoinedUnderline();
            }
            const preciseTracking = bodyPaint && !wordSpacing && (!active?.verticalAlign || !active.characterSpacing) && !active?.rotation;
            const preciseLayout = bodyPaint && wordSpacing >= 0 && !active?.verticalAlign && !active?.rotation && (paintFamily !== active?.fontFamily || active?.fontFamily === "Arial" || active?.fontFamily === "Times New Roman"
              || active?.fontFamily === "Carlito" && !wordSpacing && !active.characterSpacing && (!active.autoKerning || text instanceof RetainedRtfText)
              && !active.smallCaps && !active.image && !active.math && !active.pageField && (active.horizontalScale ?? 100) === 100);
            // SwTextCursor::GetCharRect_ uses SwFntObj::GetTextSize, not PDF widths.
            // Courier paints through Standard 14 but its cursor uses physical hmtx.
            const commentFont = text.writerPageGeometry && bodyFit && (comment && !comment.done || bodySelection) && !wordSpacing
              && active?.fontFamily === "Courier" && !active.verticalAlign && !active.rotation && !active.smallCaps
              ? docxEmbeddedFont((active.bold ?? heading) ? active.italic ? "BoldItalic" : "Bold" : active.italic ? "Italic" : "Regular", active.fontFamily) : undefined;
            const endnoteLayout = endnotePaint && wordSpacing >= 0 && !active?.verticalAlign && !active?.rotation
              && !active?.characterSpacing && !active?.autoKerning && !active?.smallCaps && !active?.image && !active?.math && !active?.pageField
              && (active?.horizontalScale ?? 100) === 100 && (active?.fontFamily === "Arial" || active?.fontFamily === "Times New Roman");
            const fractionalBodyHeight = text.roundBodyFontHeight && preciseTracking && !active?.verticalAlign && !active?.characterSpacing
              && active?.escapementSize === undefined && Math.round((active?.size ?? size) * 10) / 10 !== (active?.size ?? size);
            const quantizedTracking = preciseTracking && active && (fractionalBodyHeight || active?.characterSpacing || active?.fontFamily === "Arial" || active?.fontFamily === "Times New Roman" || active?.fontFamily === "Carlito" || active?.fontFamily === "Caladea" || active?.fontFamily === "NotoSerif" || active?.fontFamily === "Courier" || active?.fontFamily === "DejaVu Sans" || active?.fontFamily === "Noto Sans") && !active.autoKerning && !active.smallCaps && (active.horizontalScale ?? 100) === 100;
            const quantizedKerning = (preciseTracking && (!!bodyTextOriginOffset || text instanceof RetainedRtfText)
              || endnotePaint && !!bodyTextOriginOffset && text.bodyGlyphOriginOffset === undefined && !wordSpacing && !active?.rotation && !active?.noteLabel) && active?.autoKerning && !active.characterSpacing && !active.spaceExpansion
              && !active.verticalAlign && !active.smallCaps && (active.horizontalScale ?? 100) === 100
              && (active.fontFamily === "Arial" || active.fontFamily === "Times New Roman" || active.fontFamily === "Courier" || active.fontFamily === "Carlito");
            const rtfKerning = quantizedKerning && text instanceof RetainedRtfText;
            if (!(quantizedTracking || quantizedKerning) || !sameDocxRunProperties(paintedStyle, active)) { trackedGlyphs = undefined; endnotePaintLoss = 0; }
            // SpaceDistribution adjusts the cumulative glyph array inside each portion;
            // endnotes use the same grid as body text, with their own fit budget.
            const gridSpaces = wordSpacing > 0 && (endnoteLayout || (bodyFit || endnotePaint) && active?.fontFamily === "Courier" || roundBodySpaces && (odtBodyPaint ? alignment === "both" && currentLine.end < count : text.writerPageGeometry && bodyPaint) && (paintFamily === "Arial" || paintFamily === "Times New Roman")) && !active?.characterSpacing && !active?.autoKerning && !active?.smallCaps
              && !active?.verticalAlign && !active?.rotation && !active?.image && !active?.math && !active?.pageField
              && (active?.horizontalScale ?? 100) === 100;
            if (!gridSpaces || !sameDocxRunProperties(paintedStyle, active)) justifiedSpaces = undefined;
            if (gridSpaces) justifiedSpaces ??= docxJustifiedSpaces(active?.size ?? size, active?.bold ?? heading, !!active?.italic, paintFamily, (paintFamily === "Arial" || paintFamily === "Times New Roman") ? x + textOriginOffset : undefined);
            let underlineGap = 0;
            while (portion && !portion.done && portion.value.offset < offset) portion = await portions!.next();
            const bookmarkBoundary = portion && !portion.done && portion.value.offset === offset;
            while (portion && !portion.done && portion.value.offset === offset) portion = await portions!.next();
            const odtHintBoundary = odtBodyPaint && active?.portionStart === offset;
            // SwPostItsPortion has zero print width, but ends the authored text
            // portion even when PDF annotation export is disabled.
            const commentBoundary = bodyPaint && !odtBodyPaint && commentOffset === offset;
            if (commentBoundary || odtHintBoundary) { trackedGlyphs = undefined; paintedCharacter = ""; }
            if (odtHintBoundary) {
              await finishStrike();
              if (active?.underline === 1) await finishJoinedUnderline();
            }
            if (paintedStyle !== active || bookmarkBoundary || emptyFieldBoundary || odtHintBoundary || commentBoundary) {
              // RTF links and sequence fields complete a layout portion without
              // changing glyph paint properties.
              const rtfPortionBoundary = text instanceof RetainedRtfText && (paintedStyle?.uri?.position !== active?.uri?.position
                || (paintedStyle?.documentField?.name === "sequence" || active?.documentField?.name === "sequence")
                && paintedStyle?.documentField?.id !== active?.documentField?.id);
              if (rtfPortionBoundary) trackedGlyphs = undefined;
              const sameProperties = !bookmarkBoundary && !emptyFieldBoundary && !odtHintBoundary && !commentBoundary && !rtfPortionBoundary && sameDocxRunProperties(paintedStyle, active);
              // Named style, authored font, size and text/underline colors end Writer portions;
              // decoration selections do not. Keep script, bidi and tracking guards.
              const kernedPortionBoundary = !odtBodyPaint && simpleUnderlineText && quantizedKerning && paintedStyle?.autoKerning
                && (paintedStyle.fontFamily !== active?.fontFamily || paintedStyle.sourceFontFamily !== active?.sourceFontFamily
                  || paintedStyle.characterStyle !== active?.characterStyle
                  || paintedSize !== (active?.size ?? size)
                  || (paintedStyle.color ?? "000000") !== (active?.color ?? "000000")
                  || paintedStyle.underline && active?.underline
                  && (paintedStyle.underlineColor ?? paintedStyle.color ?? "000000") !== (active?.underlineColor ?? active?.color ?? "000000"))
                && !paintedStyle.verticalAlign && !paintedStyle.spaceExpansion
                && !active?.math && !active?.image && !active?.pageField && !paintedStyle.pageField;
              let boundaryKerning = 0;
              const courierComment = commentBoundary && paintedStyle?.fontFamily === "Courier";
              // Complete the painted portion when the effective single underline
              // turns on or off. Equivalent imported declarations stay continuous.
              const odtUnderlineBoundary = odtBodyPaint && (paintedStyle?.fontFamily === "Helvetica"
                && ["arial", "helvetica", "liberation sans"].includes(paintedStyle.sourceFontFamily?.toLowerCase() ?? "") && paintFamily === "Arial"
                || paintedStyle?.fontFamily === "Times-Roman" && paintedStyle.sourceFontFamily?.toLowerCase() === "times new roman" && paintFamily === "Times New Roman")
                && !wordSpacing && !paintedStyle.characterSpacing && !paintedStyle.autoKerning && !paintedStyle.smallCaps
                && !paintedStyle.verticalAlign && !paintedStyle.rotation && !paintedStyle.image && !paintedStyle.math
                && !paintedStyle.revision && !active?.revision
                && (paintedStyle.horizontalScale ?? 100) === 100
                && (paintedStyle.underline === 1 && !active?.underline || !paintedStyle.underline && active?.underline === 1);
              const odtStrikeBoundary = odtBodyPaint && paintedStyle && active
                && paintedStyle.strike !== active.strike
                && [false, true, "double", "bold"].includes(paintedStyle.strike ?? false)
                && [false, true, "double", "bold"].includes(active.strike ?? false);
              // SwAttrIter::GetNextAttr and SwTextFormatter::NewTextPortion keep
              // character-style hints even when the effective strike is unchanged.
              // Times single-underline boundaries complete the selected physical
              // font width too; keep the established Sans completion unchanged.
              const odtPhysicalBoundary = odtBodyPaint && (odtStrikeBoundary || odtHintBoundary || odtUnderlineBoundary && paintedStyle?.fontFamily === "Times-Roman")
                && paintFamily !== active?.fontFamily;
              // Effective weight or posture changes complete a layout portion;
              // equivalent declarations keep the current portion's glyph advances.
              const odtPortionBoundary = paintedStyle && (odtHintBoundary || paintedStyle.color !== active?.color
                || !!paintedStyle.bold !== !!active?.bold || !!paintedStyle.italic !== !!active?.italic || odtUnderlineBoundary || odtStrikeBoundary);
              const continuousOdtPaint = paintFamily !== active?.fontFamily && ["arial", "helvetica", "liberation sans"].includes(paintedStyle?.sourceFontFamily?.toLowerCase() ?? "")
                && !odtPortionBoundary;
              // Round the completed layout width, including automatic scripts whose
              // glyph paint and fit sizes stay distinct. Body page fields complete a
              // portion too; equivalent XML runs share one without rounding glyphs.
              // ODT's authored Arial and Helvetica use standard layout metrics and
              // qualified Sans glyphs; complete the portion before moving the cursor.
              if (!sameProperties && (bodyPaint || endnotePaint && !paintedStyle?.verticalAlign) && (!wordSpacing || endnoteLayout) && paintedStyle
                && (courierComment || odtPhysicalBoundary || paintedStyle.verticalAlign || odtBodyPaint && paintedStyle.fontFamily === "Helvetica" && ["arial", "helvetica", "liberation sans"].includes(paintedStyle.sourceFontFamily?.toLowerCase() ?? "") && odtPortionBoundary
                  || paintedStyle.fontFamily === "Arial" || paintedStyle.fontFamily === "Times New Roman" || bodyPaint && paintedStyle.fontFamily === "Carlito" && !paintedStyle.pageField)
                && !paintedStyle.characterSpacing && (!paintedStyle.autoKerning || kernedPortionBoundary || rtfPortionBoundary) && !paintedStyle.smallCaps
                && !paintedStyle.rotation && !paintedStyle.image && !paintedStyle.math && (!paintedStyle.pageField || bodyPaint)
                && (paintedStyle.horizontalScale ?? 100) === 100) {
                if (kernedPortionBoundary && continuesRunKerning(paintedStyle, active)) {
                  // The preceding portion owns this pair, including space-to-text.
                  // Read one UTF-8 character without consuming either style cursor.
                  const decoder = new TextDecoder();
                  for await (const bytes of text.streamBlock(snapshot, block, {start: offset, length: Math.min(4, limit - offset)})) {
                    signal.throwIfAborted();
                    const [character] = decoder.decode(bytes, {stream: true});
                    if (!character) continue;
                    if (character !== "\u00a0") boundaryKerning = runKerning(paintedCharacter, character,
                      paintedStyle.bold ?? heading, !!paintedStyle.italic, paintedStyle.fontFamily) * paintedSize;
                    break;
                  }
                }
                const width = x + layoutLoss + (endnoteLayout ? spacingLoss : 0) + boundaryKerning - portionLeft;
                // GetTextSize completes the physical font's advance array in twips;
                // SwLinePortion::Move advances by that width, not PDF /Widths.
                // Courier comments keep their independent annotation cursor.
                // Admitted color/face portions use the same accumulated physical
                // advances, including spaces, before completing their twip width.
                const physicalLoss = odtPhysicalBoundary || odtBodyPaint && (paintedStyle.color !== active?.color
                  || !!paintedStyle.bold !== !!active?.bold || !!paintedStyle.italic !== !!active?.italic)
                  ? odtFontLoss : courierComment ? commentLayoutLoss - commentPortionStart : 0;
                // GetTextSize uses KernArray's default one subunit per twip.
                const rounding = Math.round((width + physicalLoss) * 20 + 1e-9) / 20 - width;
                layoutLoss += rounding;
                if (courierComment) commentLayoutLoss -= rounding;
                // Keep other decorations on their existing cursor. Eligible single
                // underlines resolve the completed portion origin when painted.
                if (odtUnderlineBoundary && paintFamily !== active?.fontFamily) odtDecorationLoss -= rounding;
              }
              // Equivalent DOCX runs also retain the portion's cumulative gap loss.
              const finishSpacing = (!bodyPaint || !sameProperties || !gridSpaces || odtBodyPaint) && (endnoteSeparator !== undefined || roundBodySpaces);
              const adjustment = (sameProperties || continuousOdtPaint ? 0 : layoutLoss) + (finishSpacing ? spacingLoss : 0);
              // Bridge baseline resets, but keep Writer physical portions on their own origins.
              if (!sameProperties && !odtPhysicalBoundary && paintedStyle && active && (active.underline === 1 || active.underline === 2)
                && (paintedStyle.baselineRise ?? 0) === (active.baselineRise ?? 0)
                && sameDocxRunProperties({...paintedStyle, baselineRise: active.baselineRise, baselineReset: active.baselineReset}, active)) underlineGap = layoutLoss;
              if (!sameProperties && !continuousOdtPaint) layoutLoss = 0;
              if (finishSpacing) spacingLoss = 0;
              if (adjustment) {
                x += adjustment;
                await pdf.append(`${(active?.horizontalScale ?? 100) / 100} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
              }
              if (!sameProperties && !continuousOdtPaint) { portionLeft = x + boundaryKerning; odtFontLoss = 0; scriptWordLayout = 0; commentPortionStart = commentLayoutLoss; }
            }
            hasRevision ||= !!active?.revision;
            if (hasRunBorders) await changeRunBorder(active);
            await emitBookmarks(offset);
            await emitComments(offset);
            const end = Math.min(limit, portion && !portion.done ? portion.value.offset : limit, bookmark && !bookmark.done ? bookmark.value.offset : limit, comment && !comment.done ? comment.value.offset : limit, active ? active.start + active.length : style && !style.done ? style.value.start : limit);
            if (active?.contentControl && pdf.exportFormFields) {
              // Editable controls keep current-text layout; the widget owns its appearance.
              // Keep the original retained bytes and character formatting for layout.
              await finishOverline();
              await finishPatternUnderline();
              await finishLink();
              const script = docxScript(active.size ?? size, active.verticalAlign, active.bold ?? heading, active.italic, active.fontFamily, active.emphasis);
              const decoder = new TextDecoder(), left = x;
              let previous = "";
              for await (const bytes of text.streamBlock(snapshot, block, {start: offset, length: end - offset})) {
                signal.throwIfAborted();
                for (const character of decoder.decode(bytes, {stream: true})) {
                  const display = active.smallCaps ? docxDisplayUppercase(character, active.turkishCase) : character;
                  const fontSize = script.size * (display !== character ? 0.8 : 1);
                  x += ((bodyFit ? Math.round(docxCursorWidth(display, fontSize, active.bold ?? heading, active.italic, active.fontFamily) * 20) / 20 + docxFitSpacing(active.characterSpacing, fontSize) : docxRunWidth(display, fontSize, active.bold ?? heading, active.italic, active.fontFamily, false, active.characterSpacing))
                    + (active.autoKerning ? runKerning(previous, display, active.bold ?? heading, active.italic, active.fontFamily) * fontSize : 0)) * (active.horizontalScale ?? 100) / 100;
                  previous = display;
                }
              }
              if (range.space) x += wordSpacing * (end - offset);
              const ascent = docxParagraphAscent(script.size, active.bold ?? heading, active.italic, active.fontFamily);
              const height = docxFontHeight(script.size, active.bold ?? heading, active.italic, active.fontFamily);
              await pdf.formField(active.contentControl, [left, y + ascent - height, x, y + ascent], script.size, active.bold ?? heading, active.italic, active.fontFamily);
              paintedCharacter = ""; paintedStyle = undefined; trackedGlyphs = undefined;
              await pdf.append(`1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
              offset = end;
              continue;
            }
            let placeholderCursor: {x: number; layoutLoss: number; spacingLoss: number} | undefined;
            if (active?.placeholder || active?.textControl && pdf.exportFormFields) {
              // Writer always lays out prompts; ExportPlaceholders controls their paint.
              // Keep the original retained bytes and character formatting for layout.
              await finishOverline();
              await finishPatternUnderline();
              await finishLink();
              const script = docxScript(active.size ?? size, active.verticalAlign, active.bold ?? heading, active.italic, active.fontFamily, active.emphasis);
              const decoder = new TextDecoder();
              let previous = "", cursor = x;
              for await (const bytes of text.streamBlock(snapshot, block, {start: offset, length: end - offset})) {
                signal.throwIfAborted();
                for (const character of decoder.decode(bytes, {stream: true})) {
                  const display = active.smallCaps ? docxDisplayUppercase(character, active.turkishCase) : character;
                  const fontSize = script.size * (display !== character ? 0.8 : 1);
                  cursor += ((active.textControl ? docxCursorWidth(display, fontSize, active.bold ?? heading, active.italic, active.fontFamily) + docxCharacterSpacing(active.characterSpacing, fontSize) : docxRunWidth(display, fontSize, active.bold ?? heading, active.italic, active.fontFamily, false, active.characterSpacing, bodyPaint))
                    + (active.autoKerning ? runKerning(previous, display, active.bold ?? heading, active.italic, active.fontFamily) * fontSize : 0)) * (active.horizontalScale ?? 100) / 100;
                  previous = display;
                }
              }
              if (range.space) cursor += wordSpacing * (end - offset);
              if (active.textControl) cursor = x + Math.round((cursor - x) * 20) / 20;
              if (pdf.exportFormFields && (active.placeholderField || active.textControl)) {
                const ascent = docxParagraphAscent(script.size, active.bold ?? heading, active.italic, active.fontFamily);
                const height = docxFontHeight(script.size, active.bold ?? heading, active.italic, active.fontFamily);
                await pdf.formField((active.textControl ?? active.placeholderField)!, [x, y + ascent - height, cursor + (active.textControl ? 1 / 20 : 0), y + ascent], active.textControl ? script.size : 8, active.bold ?? heading, active.italic, active.fontFamily, active.textControl ? active : undefined);
              }
              if (pdf.exportFormFields || !pdf.exportPlaceholders) {
                x = cursor;
                paintedCharacter = ""; paintedStyle = undefined; trackedGlyphs = undefined;
                await pdf.append(`1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
                offset = end;
                continue;
              }
              placeholderCursor = {x: cursor, layoutLoss, spacingLoss};
            }
            // Set color outside the saved rotation state so Q agrees with the paint cache.
            const color = active?.color;
            const nextPaint = color ? [0, 2, 4].map(start => Number.parseInt(color.slice(start, start + 2), 16) / 255).join(" ") : defaultPaint;
            if (paint !== nextPaint) { await pdf.append(`${nextPaint} rg\n`); paint = nextPaint; }
            const rotation = active?.rotation ? docxRotationMetrics(Number(await rotations.get(BigInt(active.start))) / 1_000_000, active) : undefined;
            const rotationOrigin = rotation ? x : undefined;
            if (rotation) {
              await finishOverline();
              textOriginOffset = decorationOriginOffset = 0;
              const downward = active?.rotation === 270;
              const transform = downward
                ? `0 -1 1 0 ${x + rotation.width - rotation.fontAscent - y} ${y + rotation.ascent + x}`
                : `0 1 -1 0 ${x + rotation.fontAscent + y} ${y - rotation.descent - x}`;
              await pdf.append(`ET\nq\n${transform} cm\nBT\n1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
            }
            if (active?.outline && !active.emboss && !active.imprint) await pdf.append(`2 Tr\n0.25 w\n${paint} RG\n1 1 1 rg\n`);
            if (bodySelection && selectionUri !== active?.uri?.position) {
              const cursor = x + layoutLoss + commentLayoutLoss + selectionLoss;
              selectionLoss += Math.round(cursor * 20) / 20 - cursor;
              selectionUri = active?.uri?.position;
            }
            if (link?.uri.position !== active?.uri?.position) await finishLink();
            // Selection retains the logical cursor independently of the glyph device offset.
            if (active?.uri && !link) link = {uri: active.uri, left: bodySelection ? x + layoutLoss + commentLayoutLoss + selectionLoss : x + (text instanceof RetainedRtfText ? bodyTextOriginOffset : textOriginOffset), right: x, bottom: y - descent, top: y + ascent};
            if (link && pdf.tags && !active?.image) await pdf.append(await pdf.tags.beginLink(
              interiorSource !== undefined && joinedLink && joinedLink.source === active?.uri?.source ? joinedLink.tag : undefined));
            const runSize = active?.math ? docxMathSize : active?.size ?? size;
            if (link && !bodySelection) {
              const font = docxEmbeddedFont((active?.bold ?? heading) ? active?.italic ? "BoldItalic" : "Bold" : active?.italic ? "Italic" : "Regular", paintFamily);
              link.bottom = Math.min(link.bottom, y + Math.min(font.bbox[1], font.descender) * runSize / 1000);
              link.top = Math.max(link.top, y + Math.max(font.bbox[3], font.ascender) * runSize / 1000);
            }
            const deviceSize = text.roundBodyFontHeight && bodyPaint && !active?.verticalAlign && active?.escapementSize === undefined && !active?.smallCaps
              ? Math.round(runSize * 10) / 10 : undefined;
            const scale = (active?.horizontalScale ?? 100) / 100;
            if (scale !== 1) await pdf.append(`${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
            const isolatedKernedUnderline = !!active?.autoKerning && (active.underline === 1 || active.underline === 2) && await isolatedUnderline(active);
            let runLeft = x, underlineLeadingKern = 0, hardBlank = false, endnoteDecorationLoss = 0;
            // ODT keeps its fit font separate from the physical face. Single strikes
            // accumulate physical words and spaces until the real portion boundary;
            // other strike forms retain their complete in-word measurement scope.
            let physicalStrikeWidth = odtBodyPaint && !frame && active && (active.strike === true
              || !range.space && active.start >= range.start && active.start + active.length <= limit && (active.strike === "double" || active.strike === "bold"))
              && !active.strikeWords && !active.characterSpacing && !active.autoKerning && !active.rotation
              && !active.verticalAlign && !active.smallCaps && !active.emphasis && !wordSpacing ? 0 : undefined;
            const underlineLayoutLoss = layoutLoss, underlineFontLoss = odtFontLoss;
            if (pdf.tags && hasInlineImages && (range.space || !active?.image)) {
              const tag = await pdf.tags.begin(outline?.level ?? (heading ? 1 : 0));
              if (tag) await pdf.append(`ET\n${tag}BT\n/${heading ? "Heading" : "Body"} ${runSize} Tf\n${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
            }
            let kernEnabled = continuesRunKerning(paintedStyle, active) && !active?.math && !active?.image && !active?.pageField
              && !paintedStyle?.math && !paintedStyle?.image && !paintedStyle?.pageField
              && active?.verticalAlign === paintedStyle?.verticalAlign && active?.smallCaps === paintedStyle?.smallCaps;
            const previousPaintedStyle = paintedStyle;
            paintedStyle = active;
            if (range.space) {
              feffUnderline = false;
              const {size: paintSize, baselineRise, layoutSize} = docxScript(runSize, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis);
              const rise = textRise(active) + (active?.baselineRise ?? baselineRise);
              if (physicalStrikeWidth !== undefined)
                physicalStrikeWidth += docxFitWidth(" ", paintSize, active?.bold ?? heading, !!active?.italic, paintFamily) * scale * (retainGaps ? end - offset : 1);
              if (active?.underline === 3 && active.verticalAlign) scriptWordLayout += docxScriptUnderlineWidth(" ", layoutSize, active.bold ?? heading, !!active.italic, active.fontFamily) * scale * (end - offset);
              if (layoutLoss && active?.smallCaps && paintedSize !== paintSize) {
                x += layoutLoss; runLeft += layoutLoss; layoutLoss = 0;
                await pdf.append(`${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
              }
              if (rise) await pdf.append(`${rise} Ts\n`);
              const kern = kernEnabled ? runKerning(paintedCharacter, " ", previousPaintedStyle?.bold ?? heading, !!previousPaintedStyle?.italic, previousPaintedStyle?.fontFamily) * paintedSize * (previousPaintedStyle?.horizontalScale ?? 100) / 100 : 0;
              if (kern) { x += kern; await pdf.append(`${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`); }
              paintedCharacter = " "; paintedSize = paintSize;
              const tracking = docxCharacterSpacing(active?.characterSpacing, paintSize);
              const layoutTracking = preciseTracking ? docxFitSpacing(active?.characterSpacing, paintSize) : tracking;
              if (commentFont) commentLayoutLoss += (commentFont.getAdvanceWidthUnits(commentFont.getGlyphId(32)) * paintSize / commentFont.unitsPerEm
                - docxRunWidth(" ", paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily)) * scale * (retainGaps ? end - offset : 1);
              if (odtBodyPaint && paintFamily !== active?.fontFamily && !wordSpacing)
                odtFontLoss += (docxFitWidth(" ", paintSize, active?.bold ?? heading, !!active?.italic, paintFamily)
                  - docxFitWidth(" ", paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily)) * scale * (retainGaps ? end - offset : 1);
              const spaceLayoutLoss = preciseLayout && !wordSpacing || endnoteLayout
                ? (docxFitWidth(" ", paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily)
                  - docxRunWidth(" ", paintSize, active?.bold ?? heading, !!active?.italic, paintFamily, false, 0, bodyPaint || endnoteLayout)) * scale : 0;
              if ((typeof active?.underline === "number" && (active.underline >= 4 || active.underline === 1 && active.outline)) && tracking < 0 && sameDocxRunProperties(previousPaintedStyle, active)) runLeft += tracking;
              if (tracking || quantizedTracking || quantizedKerning) {
                // Ordinary gaps share the surrounding portion's cumulative glyph rounding.
                if (!trackedGlyphs) endnotePaintLoss = 0;
                if (quantizedTracking || quantizedKerning) trackedGlyphs ??= docxTrackedGlyphs(paintSize, active.bold ?? heading, !!active.italic, paintFamily, active.characterSpacing ?? 0, active.verticalAlign ? layoutSize : undefined, blankMappings, quantizedTracking && !active.characterSpacing && !active.verticalAlign ? x : undefined, fractionalBodyHeight ? deviceSize : undefined);
                let previous = previousPaintedStyle, pairKerning = quantizedKerning ? kern : 0;
                const drawSpaces = async (value: string) => {
                  // Retain the decoded tail's font selection even when it is empty.
                  if (rtfKerning && !value) await pdf.text(value, active?.bold ?? heading, paintSize, active?.italic, paintFamily, 0, undefined, bodyPaint || endnoteLayout, deviceSize);
                  let adjusted = false;
                  for (const character of value) {
                    const before = tracking < 0 && sameDocxRunProperties(previous, active) ? tracking : 0;
                    const trackingLoss = Math.max(0, layoutTracking) - Math.max(0, tracking)
                      + (tracking < 0 && sameDocxRunProperties(previous, active) ? layoutTracking - tracking : 0);
                    if (active?.highlight) await highlight((!frame && active.verticalAlign ? docxFitWidth(character, layoutSize, active.bold ?? heading, !!active.italic, active.fontFamily) : (preciseLayout || endnoteLayout ? docxFitWidth(character, paintSize, active.bold ?? heading, !!active.italic, active.fontFamily) : docxRunWidth(character, paintSize, active.bold ?? heading, !!active.italic, active.fontFamily, false, 0, bodyPaint))) * scale + before + Math.max(0, tracking) + trackingLoss, active, paintSize, rise);
                    const expansion = -Math.trunc(-(active?.spaceExpansion ?? 0) / paintSize * 1000 + 0.5) * paintSize / 1000;
                    x += before + expansion;
                    const paintOffset = trackedGlyphs ? trackedGlyphs(character, pairKerning) + endnotePaintLoss : 0;
                    if (endnotePaint && quantizedKerning) endnotePaintLoss += docxRunWidth(character, paintSize, active.bold ?? heading, !!active.italic, active.fontFamily, false, 0, true)
                      - docxRunWidth(character, paintSize, active.bold ?? heading, !!active.italic, active.fontFamily);
                    pairKerning = 0;
                    if (!rtfKerning || tracking || paintOffset) {
                      adjusted = true;
                      await pdf.append(`${scale} 0 0 1 ${x + textOriginOffset + paintOffset} ${y} Tm\n`);
                    }
                    x += (await pdf.text(character, active?.bold ?? heading, paintSize, active?.italic, paintFamily, 0, !frame && active?.verticalAlign ? layoutSize : undefined, bodyPaint || endnoteLayout, deviceSize)) * scale;
                    if (tracking > 0) x += tracking;
                    layoutLoss += spaceLayoutLoss + trackingLoss + (active?.spaceExpansion ?? 0) - expansion;
                    previous = active;
                  }
                  if (!rtfKerning || adjusted) await pdf.append(`${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
                };
                if (!retainGaps) await drawSpaces(" ");
                else {
                  const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
                  for await (const bytes of text.streamBlock(snapshot, block, {start: offset, length: end - offset})) await drawSpaces(decoder.decode(bytes, {stream: true}));
                  await drawSpaces(decoder.decode());
                }
              }
              else if (!retainGaps) {
                x += (await pdf.text(" ", active?.bold ?? heading, paintSize, active?.italic, paintFamily, 0, !frame && active?.verticalAlign ? layoutSize : undefined, bodyPaint || endnoteLayout, deviceSize)) * scale;
                layoutLoss += spaceLayoutLoss;
              }
              else {
                const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
                let spaceOffset = offset;
                for await (const bytes of text.streamBlock(snapshot, block, {start: offset, length: end - offset})) {
                  const value = decoder.decode(bytes, {stream: true});
                  if (active?.highlight && !((endnoteSeparator !== undefined || roundBodySpaces) && wordSpacing)) await highlight((!frame && active.verticalAlign ? docxFitWidth(value, layoutSize, active.bold ?? heading, !!active.italic, active.fontFamily) : (preciseLayout || endnoteLayout ? docxFitWidth(value, paintSize, active.bold ?? heading, !!active.italic, active.fontFamily) : docxRunWidth(value, paintSize, active.bold ?? heading, !!active.italic, active.fontFamily, false, 0, bodyPaint))) * scale, active, paintSize, rise);
                  if ((endnoteSeparator !== undefined || roundBodySpaces) && wordSpacing) {
                    for (const character of value) {
                      const point = character.codePointAt(0)!;
                      const length = point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
                      const spacing = character === " " ? wordSpacing : 0;
                      // CalcNewBlock uses the stored twip width inside Writer's
                      // inclusive line boundary; painting drops fractional twips.
                      const twips = justifiedSpaces && spacing
                        ? odtBodyPaint && (paintFamily === "Arial" || paintFamily === "Times New Roman" || paintFamily === "Courier") && alignment === "both"
                          ? Math.floor((Math.round(lineWidth(firstLine) * 20) + 1 - Math.round(justificationWidth * 20)) / gaps)
                          : Math.floor(Math.round(spacingWidth * unitScale) / (unitScale / 20 * gaps))
                        : Math.floor(spacing * 20);
                      // SpaceDistribution uses layout-portion edges, not equivalent
                      // XML run seams. Keep the authored runs and real field/style edges.
                      const following = followingStyle && !followingStyle.done ? followingStyle.value : undefined;
                      const continuousBefore = bodyPaint && !odtBodyPaint && !bookmarkBoundary && !emptyFieldBoundary && !commentBoundary
                        && precedingStyle && precedingStyle.length > 0 && precedingStyle.start + precedingStyle.length === spaceOffset
                        && sameDocxRunProperties(precedingStyle, active);
                      const continuousAfter = bodyPaint && !odtBodyPaint && following && following.length > 0 && following.start === spaceOffset + length
                        && !(portion && !portion.done && portion.value.offset === following.start)
                        && !(comment && !comment.done && comment.value.offset === following.start)
                        && sameDocxRunProperties(active, following);
                      const before = roundBodySpaces && active?.underline === 3 ? 0 : !active || active.start < spaceOffset || continuousBefore
                        ? !active || active.start + active.length > spaceOffset + length || continuousAfter ? Math.floor(twips / 2) : twips : 0;
                      let beforeSpace = -Math.trunc(-before / 20 / paintSize * 1000 + 0.5) * paintSize / 1000;
                      // PDF adjustments include the native glyph width minus its
                      // unrounded layout advance, not just the added spacing.
                      const spaceRounding = roundBodySpaces ? (docxRunWidth(character, paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily, false, 0, bodyPaint)
                        - docxFitWidth(character, paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily)) / paintSize * 1000 : 0;
                      let afterSpace = -Math.trunc(spaceRounding - (twips - before) / 20 / paintSize * 1000 + 0.5) * paintSize / 1000;
                      if (justifiedSpaces && character === " ") [beforeSpace, afterSpace] = justifiedSpaces.space(before, twips - before);
                      if (active?.highlight) await highlight((!frame && active.verticalAlign ? docxFitWidth(character, layoutSize, active.bold, !!active.italic, active.fontFamily) : docxRunWidth(character, paintSize, active.bold, !!active.italic, active.fontFamily, false, 0, bodyPaint)) * scale + beforeSpace + afterSpace, active, paintSize, rise);
                      x += beforeSpace;
                      await pdf.append(`${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
                      x += (await pdf.text(character, active?.bold ?? heading, paintSize, active?.italic, paintFamily, 0, !frame && active?.verticalAlign ? layoutSize : undefined, bodyPaint || endnoteLayout, deviceSize)) * scale;
                      x += afterSpace;
                      spacingLoss += (justifiedSpaces ? twips / 20 : spacing) - beforeSpace - afterSpace;
                      await pdf.append(`${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
                      spaceOffset += length;
                    }
                  } else if (active?.spaceExpansion) {
                    const adjustment = Math.trunc(-active.spaceExpansion / paintSize * 1000 + 0.5);
                    for (const character of value) {
                      await pdf.append(`[${adjustment}] TJ\n`);
                      x += -adjustment * paintSize / 1000 + (await pdf.text(character, active.bold ?? heading, paintSize, active.italic, paintFamily, 0, !frame && active.verticalAlign ? layoutSize : undefined, bodyPaint, deviceSize)) * scale;
                      layoutLoss += active.spaceExpansion + adjustment * paintSize / 1000;
                    }
                  } else x += (await pdf.text(value, active?.bold ?? heading, paintSize, active?.italic, paintFamily, 0, !frame && active?.verticalAlign ? layoutSize : undefined, bodyPaint || endnoteLayout, deviceSize)) * scale;
                  layoutLoss += spaceLayoutLoss * value.length;
                }
                x += (await pdf.text(decoder.decode(), active?.bold ?? heading, paintSize, active?.italic, paintFamily, 0, !frame && active?.verticalAlign ? layoutSize : undefined, bodyPaint || endnoteLayout, deviceSize)) * scale;
              }
              if (end === limit && wordSpacing && endnoteSeparator === undefined && (!roundBodySpaces || tracking || !retainGaps)) {
                if (active?.highlight) await highlight(wordSpacing, active, paintSize, rise);
                x += wordSpacing;
              }
              if (runBox) runBox.right = x + layoutLoss - Math.max(0, tracking);
              if (wordSpacing) await pdf.append(`${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
              if (rise) await pdf.append("0 Ts\n");
            }
            else if (active?.checkbox !== undefined) {
              x += await paintCheckbox(x, y, active.checkbox, runSize, active.bold ?? heading, !!active.italic, active.fontFamily);
              await pdf.append(`${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
            }
            else if (active?.image?.characterPosition) {
              const image = active.image;
              await retainFloatingPicture(image, x + image.characterPosition!.x, y + ascent - ascentOffset - lineNatural + image.characterPosition!.y);
            }
            else if (active?.image?.textFrame !== undefined) {
              await frameAnchors.set(BigInt(active.image.textFrame * 2), BigInt(Math.round(x * 1_000_000)));
              await frameAnchors.set(BigInt(active.image.textFrame * 2 + 1), BigInt(Math.round((y + active.image.height) * 1_000_000)));
              x += active.image.width;
            }
            else if (active?.textFrame) {
              const frame = active.textFrame;
              await frameAnchors.set(BigInt(frame.id * 2), BigInt(Math.round(x * 1_000_000)));
              await frameAnchors.set(BigInt(frame.id * 2 + 1), BigInt(Math.round((height - y) * 1_000_000)));
              x += frame.width;
              await pdf.append(`${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
            }
            else if (active?.image) {
              const image = active.image;
              const retained = await retainPdfImage(storage, image, signal, losslessImages, imageQuality, maxImageResolution);
              if (!retained) throw new Error("Invalid referenced DOCX image");
              if (retained.jpeg && retained.position === image.position) await decodeJpegToStorage({size: retained.size, read: (offset, length) => storage.read(retained.position + offset, length)}, storage, signal);
              const imageLeft = x + (image.margins?.left ?? 0), imageBottom = y + (image.margins?.bottom ?? 0);
              await pdf.append("ET\n");
              const frameClip = text instanceof RetainedRtfText && !image.crop?.some(value => value !== 0)
                ? rtfPictureFrame(imageLeft, imageBottom, image.width, image.height, height) : undefined;
              if (frameClip) await pdf.append(`q\n${frameClip.x} ${frameClip.y} ${frameClip.width} ${frameClip.height} re\nW n\n`);
              if (pdf.tags) {
                await pdf.append(pdf.tags.end());
                await pdf.append(await pdf.tags.begin("Figure", image.alt));
              }
              await pdf.image(retained, {
                x: imageLeft + (image.flipHorizontal ? image.width : 0),
                y: imageBottom + (image.flipVertical ? image.height : 0),
                width: image.flipHorizontal ? -image.width : image.width,
                height: image.flipVertical ? -image.height : image.height,
                rotation: image.rotation ?? 0
              }, docxImagePdfCrop(image), image.opacity, image.frameBorders, image.frameShadow, image.framePadding, image.drawShadow, image.drawGlow);
              if (image.uri) await pdf.link(image.uri, [imageLeft, imageBottom, imageLeft + image.width, imageBottom + image.height]);
              if (pdf.tags) await pdf.append(pdf.tags.end());
              if (frameClip) await pdf.append("Q\n");
              x += image.width + (image.margins?.left ?? 0) + (image.margins?.right ?? 0);
              await pdf.append(`BT\n/${heading ? "Heading" : "Body"} ${runSize} Tf\n${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
            }
            else if (active?.math) {
              const math = active.math, mathY = y + docxMathRise(active.math, mathAscent, mathDescent);
              if (math.display) x = lineLeft + (lineWidth(firstLine) - math.width * runSize) / 2;
              // Embedded body layout places inline objects on whole twips,
              // independently of the integer PDF glyph advances.
              if (preciseLayout) x = Math.round(x * 20) / 20;
              await pdf.append("ET\n");
              await paintMath(math, x, mathY, defaultPaint);
              x += preciseLayout ? Math.round(math.width * runSize * 20) / 20 : math.width * runSize;
              await pdf.append(`BT\n/${heading ? "Heading" : "Body"} ${runSize} Tf\n${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
            } else {
              const {size: paintSize, layoutSize} = docxScript(runSize, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis);
              const rise = textRise(active) + (active?.baselineRise ?? docxScript(runSize, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis).baselineRise);
              if (rise) await pdf.append(`${rise} Ts\n`);
              const scriptShadow = quantizedTracking && active?.verticalAlign && active.shadow && !active.emboss && !active.imprint;
              const paintText = async (value: string, fontSize: number, paintOffset = 0) => {
                const paintX = x + paintOffset + textOriginOffset;
                if (quantizedTracking || quantizedKerning && (!rtfKerning || paintOffset)) await pdf.append(`${scale} 0 0 1 ${paintX} ${y} Tm\n`);
                if (active?.shadow && !active.emboss && !active.imprint && !scriptShadow && value && offset >= shadowEnd) {
                  const shadowOffset = docxShadowOffset(fontSize, active.bold ?? heading, !!active.italic, active.fontFamily);
                  const shadow = docxShadowColor(active.color ?? (heading ? "1A2647" : "000000"));
                  // Reuse foreground encoding and font rasterization, but expose no
                  // additional semantic text. q/Q restores color and text state.
                  await pdf.append(`ET\n/Artifact << /ActualText <> >> BDC\nq\n${shadow} ${shadow} ${shadow} rg\nBT\n0 Tr\n${scale} 0 0 1 ${paintX + shadowOffset} ${y - shadowOffset} Tm\n`);
                  // Read the unchanged portion twice in bounded chunks: validate its
                  // controls first, then encode one continuous shadow text show.
                  const sourceStart = offset;
                  shadowLineEnd ??= Number(await words.get(BigInt(shadowLastWord * 9))) + Number(await words.get(BigInt(shadowLastWord * 9 + 1)));
                  const sourceEnd = Math.min(active.start + active.length, shadowLineEnd);
                  if (sourceStart >= shadowScanEnd) {
                    shadowScanEnd = sourceEnd;
                    continuousShadow = bodyPaint && retainGaps && !wordSpacing && !active.characterSpacing && !active.spaceExpansion
                      && !active.autoKerning && !active.verticalAlign && !active.smallCaps && !active.rotation
                      && !active.pageField && !active.highlight && !active.emphasis;
                    const advances = quantizedTracking ? docxTrackedGlyphs(fontSize, active.bold ?? heading, !!active.italic, active.fontFamily, 0, undefined, undefined, x) : undefined;
                    if (continuousShadow) for await (const bytes of text.streamBlock(snapshot, block, {start: sourceStart, length: sourceEnd - sourceStart})) {
                      // Retain explicit glyph adjustments and control/fallback portions.
                      if (bytes.some(byte => byte < 32 || byte >= 127 || (advances?.(String.fromCharCode(byte)) ?? 0) !== 0)) { continuousShadow = false; break; }
                    }
                  }
                  if (continuousShadow) {
                    shadowEnd = sourceEnd;
                    await pdf.text((async function* () {
                      const decoder = new TextDecoder();
                      for await (const bytes of text.streamBlock(snapshot, block, {start: sourceStart, length: sourceEnd - sourceStart}))
                        yield decoder.decode(bytes);
                    })(), active.bold ?? heading, fontSize, active.italic, paintFamily, 0, undefined, bodyPaint || endnotePaint, deviceSize);
                  } else await pdf.text(value, active.bold ?? heading, fontSize, active.italic, paintFamily, 0, !frame && active.verticalAlign ? layoutSize * fontSize / paintSize : undefined, bodyPaint || endnotePaint, deviceSize);
                  await pdf.append(`ET\nQ\nEMC\nBT\n${scale} 0 0 1 ${paintX} ${y} Tm\n`);
                }
                justifiedSpaces?.append(value);
                let painted = (active?.emboss || active?.imprint || scriptShadow) && value ? await pdf.reliefText(async () => {
                  await pdf.append(`${scale} 0 0 1 ${paintX} ${y} Tm\n`);
                  return pdf.text(value, active.bold ?? heading, fontSize, active.italic, paintFamily, 0, !frame && active.verticalAlign ? layoutSize * fontSize / paintSize : undefined, bodyPaint || endnotePaint, deviceSize);
                }, paint, scriptShadow ? docxShadowOffset(fontSize, active.bold ?? heading, !!active.italic, active.fontFamily) : active.imprint ? -0.3 : 0.3,
                undefined, scriptShadow ? docxShadowColor(active.color ?? (heading ? "1A2647" : "000000")) : undefined)
                  : await pdf.text(value, active?.bold ?? heading, fontSize, active?.italic, paintFamily, 0, !frame && active?.verticalAlign ? layoutSize * fontSize / paintSize : undefined, bodyPaint || endnotePaint, deviceSize);
                if (endnotePaint && !active?.verticalAlign) {
                  // Endnote portions keep continuous embedded glyph advances,
                  // including spaces. Other layout modes retain their legacy cursor.
                  let width = 0;
                  for (const character of value) width += docxRunWidth(character, fontSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily);
                  if (endnoteLayout) endnoteDecorationLoss += (width - painted) * scale;
                  else {
                    if (painted !== width) await pdf.append(`[${formatPdfNumber((painted - width) * 1000 / fontSize)}] TJ\n`);
                    painted = width;
                  }
                }
                if (commentFont) for (const character of value) {
                  const glyph = commentFont.getGlyphId(character.codePointAt(0)!);
                  if (glyph) commentLayoutLoss += (commentFont.getAdvanceWidthUnits(glyph) * fontSize / commentFont.unitsPerEm
                    - docxRunWidth(character, fontSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily)) * scale;
                }
                if (physicalStrikeWidth !== undefined)
                  physicalStrikeWidth += docxFitWidth(value, fontSize, active?.bold ?? heading, !!active?.italic, paintFamily) * scale;
                if (odtBodyPaint && paintFamily !== active?.fontFamily)
                  odtFontLoss += (docxFitWidth(value, fontSize, active?.bold ?? heading, !!active?.italic, paintFamily)
                    - docxFitWidth(value, fontSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily)) * scale;
                if (bodySelection && !preciseLayout && active?.fontFamily !== "Courier" && !active?.verticalAlign)
                  selectionLoss += (docxCursorWidth(value, fontSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily) - painted) * scale;
                if (preciseLayout || endnoteLayout)
                  layoutLoss += (docxFitWidth(value, fontSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily) - painted) * scale;
                return rotation ? docxRotationAdvance(value, {...active, size: fontSize, horizontalScale: 100, characterSpacing: 0}) : painted;
              };
              let firstCharacter = true, drawnOffset = offset, drawEnd = offset, gridOffset = offset;
              const draw = async (value: string) => {
                if (!value) return;
                if ((discretionaryHyphens || endnotePaint) && (value.includes("\u00ad") || value.includes("\u2060") || value.includes("\ufeff") || value.includes("\u200b"))) {
                  const parts = value.split(/([\u00ad\u2060\ufeff\u200b])/u);
                  for (const [index, part] of parts.entries()) {
                    if (part === "\u00ad" || part === "\u200b" || part === "\u2060" || part === "\ufeff") {
                      // The common font survives a control, but each text portion paints separately.
                      if (controlPortion) await finishJoinedUnderline();
                      // An invisible control ends a Writer layout portion.
                      // Keep its source bytes, but neither paint nor advance a glyph.
                      const width = x + layoutLoss - portionLeft;
                      x = portionLeft + Math.round(width * 20) / 20;
                      portionLeft = x; odtFontLoss = 0; scriptWordLayout = 0; commentPortionStart = commentLayoutLoss; layoutLoss = 0; trackedGlyphs = undefined;
                      paintedCharacter = ""; kernEnabled = false;
                      if (part === "\ufeff" && controlPortion && !feffUnderline) {
                        await decorate({...active, overline: false, strike: false}, x, x, rise, paint, true);
                        await finishJoinedUnderline();
                      }
                      feffUnderline = part === "\ufeff";
                      await pdf.append(`${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
                      if (part === "\u00ad" && hyphen && lastWord && index === parts.length - 2 && drawEnd === limit)
                        await draw("-");
                    } else await draw(part);
                  }
                  return;
                }
                feffUnderline = false;
                const boundary = (bodyPaint || endnoteLayout && !active?.underline) && value.includes("\u00a0") ? "\u00a0"
                  : (discretionaryHyphens || endnotePaint) && value.includes("\u2011") ? "\u2011" : undefined;
                if (boundary && value !== boundary) {
                  const parts = value.split(boundary);
                  for (const [index, part] of parts.entries()) {
                    if (index) await draw(boundary);
                    await draw(part);
                  }
                  return;
                }
                const hardPortion = boundary !== undefined;
                if (hardPortion) {
                  if (boundary === "\u00a0" && hardBlankUnderline) await finishJoinedUnderline();
                  // Hard blanks and nonbreaking hyphens have independent Writer layout widths.
                  x = portionLeft + Math.round((x + layoutLoss - portionLeft) * 20) / 20;
                  portionLeft = x; odtFontLoss = 0; scriptWordLayout = 0; commentPortionStart = commentLayoutLoss; layoutLoss = 0; trackedGlyphs = undefined;
                  paintedCharacter = ""; kernEnabled = false;
                  await pdf.append(`${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
                }
                hardBlank ||= value.includes("\u00a0");
                if (active?.highlight && active.italic) drawnOffset += new TextEncoder().encode(value).length;
                if (discretionaryHyphens || endnotePaint) value = value.replaceAll("\u2011", "-");
                const parts = active?.smallCaps ? [...docxSmallCaps(value, paintSize, active.turkishCase)] : [{text: value, size: paintSize}];
                for (const part of parts) {
                  signal.throwIfAborted();
                  // A small-caps size change starts a new layout portion.
                  if (layoutLoss && active?.smallCaps && paintedSize !== part.size) {
                    x += layoutLoss; layoutLoss = 0;
                    await pdf.append(`${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
                  }
                  const isolatedWords = active?.underline === 3 && await isolatedUnderline(active);
                  const rtfWords = bodyPaint && text instanceof RetainedRtfText && active?.underline === 3
                    && !active.verticalAlign && !active.characterSpacing && !active.smallCaps && !active.rotation && (active.horizontalScale ?? 100) === 100;
                  // Capture the positioned layout origin before painting advances the glyph cursor.
                  const scriptWords = active?.underline === 3 && active.verticalAlign && (deviceUnderline || isolatedWords);
                  const wordLeft = scriptWords ? portionLeft + Math.round(Math.round(scriptWordLayout * 120) / 6) / 20
                    : isolatedWords || deviceUnderline && active?.underline === 3 ? portionLeft + Math.round((x + layoutLoss - portionLeft) * 20) / 20 : x;
                  const underlineLeft = x + layoutLoss;
                  let wordLeadingKern = 0;
                  let patternLeft = x + (paintFamily !== active?.fontFamily ? layoutLoss + odtDecorationLoss : 0), firstWaveCharacter = true;
                  const tracking = docxCharacterSpacing(active?.characterSpacing, part.size);
                  const layoutTracking = preciseTracking ? docxFitSpacing(active?.characterSpacing, part.size) : tracking;
                  if (quantizedTracking) trackedGlyphs ??= docxTrackedGlyphs(part.size, active.bold ?? heading, !!active.italic, paintFamily, active.characterSpacing ?? 0, active.verticalAlign ? layoutSize * part.size / paintSize : undefined, blankMappings, active.characterSpacing || active.verticalAlign ? undefined : x, fractionalBodyHeight ? deviceSize : undefined);
                  if (active?.highlight) {
                    let width = 0;
                    let previous = paintedCharacter;
                    let enabled = kernEnabled;
                    let previousStyle = firstCharacter ? previousPaintedStyle : active, previousSize = paintedSize;
                    for (const character of part.text) {
                      width += (!frame && active.verticalAlign ? docxFitWidth(character, layoutSize * part.size / paintSize, active.bold ?? heading, !!active.italic, active.fontFamily) : (preciseLayout || endnoteLayout ? docxFitWidth(character, part.size, active.bold ?? heading, !!active.italic, active.fontFamily) : docxRunWidth(character, part.size, active.bold ?? heading, !!active.italic, active.fontFamily, false, 0, bodyPaint))) * scale;
                      if (enabled) width += runKerning(previous, character, previousStyle?.bold ?? heading, !!previousStyle?.italic, previousStyle?.fontFamily) * previousSize * (previousStyle?.horizontalScale ?? 100) / 100;
                      // Match the painted advance: contraction precedes a continued glyph;
                      // expansion follows every glyph, including the run's final one.
                      width += Math.max(0, layoutTracking) + (tracking < 0 && previous && sameDocxRunProperties(previousStyle, active) ? docxPortionTracking(previous, character, layoutTracking) : 0);
                      previous = character; enabled = !!active.autoKerning; previousStyle = active; previousSize = part.size;
                    }
                    // A line-ending portion excludes the advance to a following glyph.
                    if (lastWord && offset + new TextEncoder().encode(value).length === limit && tracking > 0
                      && (manualBreak || x + width + docxRunWidth(" ", part.size, active.bold ?? heading, !!active.italic, active.fontFamily, false, 0, bodyPaint) * scale > columnLeft() + lineIndent(firstLine) + lineWidth(firstLine))) width -= tracking;
                    await highlight(width, active, part.size, rise, !!active.italic && terminalWord && drawnOffset === limit && part === parts.at(-1) && part.text.trim().length > 0);
                  }
                  if (gridPositions) {
                    for (const character of part.text) {
                      const glyph = await gridGlyph(gridOffset);
                      const leading = Number(await gridPositions.get(BigInt(glyph.portion * 6 + 4))) / 1_000_000;
                      x = lineLeft + docxGridPaint(firstGridGlyph!, glyph, leading);
                      layoutLoss = 0; spacingLoss = 0; trackedGlyphs = undefined;
                      await pdf.append(`${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
                      x += (await paintText(character, part.size)) * scale;
                      const cp = character.codePointAt(0)!;
                      gridOffset += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
                      paintedCharacter = character; paintedSize = part.size; firstCharacter = false;
                    }
                  } else if (active && (rotation || active.emphasis || tracking || quantizedTracking || active.autoKerning || kernEnabled)) {
                    let run = "";
                    for (const character of part.text) {
                      const previousStyle = firstCharacter ? previousPaintedStyle : active;
                      const kern = (kernEnabled ? runKerning(paintedCharacter, character, previousStyle?.bold ?? heading, !!previousStyle?.italic, previousStyle?.fontFamily) * paintedSize * (previousStyle?.horizontalScale ?? 100) / 100 : 0)
                        + (tracking < 0 && paintedCharacter && sameDocxRunProperties(previousStyle, active) ? docxPortionTracking(paintedCharacter, character, tracking) : 0);
                      // Ordinary Latin pairs share the untracked glyph layout grid.
                      // Keep fallback glyphs and their following origin on the existing path.
                      if (quantizedKerning) {
                        if (!trackedGlyphs) endnotePaintLoss = 0;
                        if (character.length === 1 && character >= " " && character <= "~")
                          trackedGlyphs ??= docxTrackedGlyphs(part.size, active.bold ?? heading, !!active.italic, active.fontFamily, 0, undefined, blankMappings);
                        else trackedGlyphs = undefined;
                      }
                      const paintOffset = trackedGlyphs ? trackedGlyphs(character, quantizedKerning ? kern : 0) + endnotePaintLoss : 0;
                      // Endnotes retain their existing layout/decorations cursor. Only
                      // glyph paint follows the integer PDF widths used by the tracker.
                      if (endnotePaint && quantizedKerning) endnotePaintLoss += docxRunWidth(character, part.size, active.bold ?? heading, !!active.italic, active.fontFamily, false, 0, true)
                        - docxRunWidth(character, part.size, active.bold ?? heading, !!active.italic, active.fontFamily);
                      layoutLoss += Math.max(0, layoutTracking) - Math.max(0, tracking)
                        + (tracking < 0 && paintedCharacter && sameDocxRunProperties(previousStyle, active)
                          ? docxPortionTracking(paintedCharacter, character, layoutTracking) - docxPortionTracking(paintedCharacter, character, tracking) : 0);
                      kernEnabled = !!active.autoKerning;
                      if (firstCharacter && isolatedKernedUnderline && !sameDocxRunProperties(previousPaintedStyle, active)) underlineLeadingKern = kern;
                      if (firstCharacter && active.underline === 3) runLeft += kern;
                      if (firstWaveCharacter) {
                        wordLeadingKern = kern;
                        // A continued word moves the shared endpoint with its first glyph.
                        if (patternUnderline && (deviceUnderline && active.autoKerning ? sameDocxRunProperties(patternUnderline.active, active) : patternUnderline.active === active)
                          && !part.text.startsWith("\u00a0") && Math.abs(patternUnderline.right - patternLeft) < 0.001) {
                          patternUnderline.right += kern;
                          if (deviceUnderline) patternUnderline.width += kern;
                        }
                        patternLeft += kern;
                      }
                      firstWaveCharacter = false;
                      firstCharacter = false;
                      // Keep unchanged RTF text shows intact; only a nonzero
                      // device adjustment needs a separate glyph origin.
                      if (rtfKerning && paintOffset && run) {
                        x += (await paintText(run, part.size)) * scale;
                        run = "";
                      }
                      if (kern) {
                        if (run) x += (await paintText(run, part.size)) * scale;
                        // Position in points: the preceding font owns this advance,
                        // while text() selects the next run's PDF font and size.
                        x += kern;
                        if (!quantizedTracking) await pdf.append(`${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
                        run = "";
                      }
                      if (active.emphasis) {
                        // Emphasis follows layout positions independently of integer PDF glyph widths.
                        const segments = docxEmphasisPath(character, active.emphasis, x + layoutLoss, y + rise, part.size, active.bold ?? heading, !!active.italic, active.fontFamily, scale);
                        if (segments.length) {
                          let path = "";
                          for (const segment of segments) {
                            if (segment.kind === "move") path += `${segment.x} ${segment.y} m\n`;
                            else if (segment.kind === "line") path += `${segment.x} ${segment.y} l\n`;
                            else if (segment.kind === "cubic") path += `${segment.x1} ${segment.y1} ${segment.x2} ${segment.y2} ${segment.x} ${segment.y} c\n`;
                            else if (segment.kind === "close") path += "h\n";
                          }
                          await pdf.append(`ET\nq\n${paint} rg\n${path}f*\nQ\nBT\n${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
                        }
                      }
                      run += character; paintedCharacter = character; paintedSize = part.size;
                      if (rotation || tracking > 0 || active.emphasis || quantizedTracking || quantizedKerning && (!rtfKerning || paintOffset)) {
                        x += (await paintText(run, part.size, paintOffset)) * scale + Math.max(0, tracking);
                        if (!quantizedTracking) await pdf.append(`${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
                        run = "";
                      }
                    }
                    if (run) x += (await paintText(run, part.size)) * scale;
                    if (quantizedTracking) await pdf.append(`${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
                  } else {
                    x += (await paintText(part.text, part.size)) * scale;
                    paintedCharacter = part.text.slice(-1); paintedSize = part.size; firstCharacter = false;
                  }
                  if ((hardBlankUnderline || controlPortion) && active) {
                    if (joinedUnderline && !sameDocxRunProperties(joinedUnderline.active, active)) await finishJoinedUnderline();
                    // Accumulate the physical font width across streamed chunks,
                    // never truncated glyph advances. Ordinary spaces can extend
                    // this same text portion through decorate().
                    const width = controlPortion || active.autoKerning ? x + layoutLoss - underlineLeft
                      : docxFitWidth(part.text, part.size, active.bold ?? heading, !!active.italic, active.fontFamily);
                    if (joinedUnderline) { joinedUnderline.right = x; joinedUnderline.width += width; }
                    else {
                      const single = active.underline === 1 ? docxSingleUnderline(part.size, active.bold ?? heading, !!active.italic, active.fontFamily, controlPortion ? underlineFont : undefined) : undefined;
                      const double = active.underline === 2 ? docxDoubleUnderline(part.size, active.bold ?? heading, !!active.italic, active.fontFamily) : undefined;
                      joinedUnderline = {active, left: active.autoKerning ? underlineLeft : patternLeft, right: x, width, rise, size: part.size,
                        offset: single ? -single.offset : double!.offsets[0]!, thickness: single?.width ?? double!.width,
                        paint: active.underlineColor ? [0, 2, 4].map(i => parseInt(active.underlineColor!.slice(i, i + 2), 16) / 255).join(" ") : paint, local: !controlPortion, origin: await rtfUnderlineOffset(active)};
                    }
                  }
                  // Positive tracking advances the next glyph, but stays outside the border.
                  if (runBox && part.text) runBox.right = x + layoutLoss - Math.max(0, tracking);
                  if (active?.strike && active.strikeWords || active?.overline && active.overlineWords) {
                    for (const [left, right] of wordUnderlineRanges(part.text, value => docxRunWidth(value, part.size, active.bold ?? heading, !!active.italic, active.fontFamily, active.autoKerning, 0, bodyPaint) * scale + value.length * tracking)) {
                      if (active.overline && active.overlineWords) await paintOverline(active, patternLeft + left, patternLeft + right, part.size, rise, paint);
                      if (active.strike && active.strikeWords) await decorate({...active, size: part.size, underline: 0}, patternLeft + left, patternLeft + right, rise, paint);
                    }
                  }
                  if (active?.underline === 3) {
                    const metrics = docxSingleUnderline(part.size, active.bold ?? heading, !!active.italic, active.fontFamily);
                    const linePaint = active.underlineColor ? [0, 2, 4].map(i => parseInt(active.underlineColor!.slice(i, i + 2), 16) / 255).join(" ") : paint;
                    if (rtfWords || isolatedWords && active.autoKerning) {
                      // The shaped advance includes real pairs and layout loss. An
                      // incoming pair positions a new word but belongs to the
                      // preceding portion; outgoing pairs are added at its boundary.
                      const width = x + layoutLoss - underlineLeft;
                      let wordOrigin = underlineLeft + wordLeadingKern;
                      if (rtfWords) {
                        // Expanded legacy spaces suppress glyph-paint pairs. Their
                        // final ordinary space still owns the logical word-line pair.
                        const leading = previousPaintedStyle?.spaceExpansion && previousPaintedStyle.autoKerning
                          ? runKerning(" ", String.fromCodePoint(part.text.codePointAt(0)!), previousPaintedStyle.bold ?? heading, !!previousPaintedStyle.italic, previousPaintedStyle.fontFamily) * (previousPaintedStyle.size ?? size) : 0;
                        if (!sameDocxRunProperties(rtfWordStyle, active)) {
                          rtfWordOffset = Math.round((wordOrigin + leading) * 20) / 20 - wordOrigin;
                          rtfWordStyle = active;
                        } else rtfWordOffset += leading;
                        wordOrigin += rtfWordOffset;
                      }
                      if (joinedUnderline) { joinedUnderline.right = x; joinedUnderline.width += width; }
                      else joinedUnderline = {active,
                        left: Math.round(Math.round(wordOrigin * 120) / 6) / 20,
                        right: x, width: width - wordLeadingKern, rise, size: part.size,
                        offset: -metrics.offset, thickness: metrics.width, paint: linePaint, local: true, origin: text instanceof RetainedRtfText ? textOriginOffset : 0};
                    } else {
                      const widths = deviceUnderline || isolatedWords ? wordUnderlineRanges(part.text, value => (scriptWords ? docxScriptUnderlineWidth : docxFitWidth)(value, scriptWords ? layoutSize * part.size / paintSize : part.size, active.bold ?? heading, !!active.italic, active.fontFamily) * scale) : undefined;
                      if (scriptWords) scriptWordLayout += docxScriptUnderlineWidth(part.text, layoutSize * part.size / paintSize, active.bold ?? heading, !!active.italic, active.fontFamily) * scale;
                      for (const [left, right] of wordUnderlineRanges(part.text, value => (!frame && active.verticalAlign ? docxFitWidth(value, layoutSize * part.size / paintSize, active.bold ?? heading, !!active.italic, active.fontFamily) : docxRunWidth(value, part.size, active.bold ?? heading, !!active.italic, active.fontFamily, active.autoKerning, 0, bodyPaint)) * scale + value.length * tracking)) {
                        const measured = widths?.next().value;
                        const end = measured ? left + (isolatedWords ? Math.trunc(Math.round((measured[1] - measured[0]) * 120) / 12) / 10
                          : Math.trunc((measured[1] - measured[0]) * 10 + 1e-9) / 10) : right;
                        const local = localUnderline || isolatedWords;
                        const bottom = (local ? 0 : y + rise) - metrics.offset;
                        await pdf.append("ET\nq\n");
                        if (text instanceof RetainedRtfText && textOriginOffset) await pdf.append(`1 0 0 1 ${textOriginOffset} 0 cm\n`);
                        if (local) await pdf.append(`1 0 0 1 ${(isolatedWords || deviceUnderline ? wordLeft : patternLeft) + decorationOriginOffset} ${y + rise} cm\n`);
                        await pdf.append(`${linePaint} RG\n${metrics.width} w\n${(local ? 0 : patternLeft) + left} ${bottom} m ${(local ? 0 : patternLeft) + end} ${bottom} l S\nQ\nBT\n${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
                      }
                    }
                  }
                  if (typeof active?.underline === "number" && (active.underline >= 4 || active.underline === 1 && active.outline)) {
                    const widths = deviceUnderline ? patternUnderlineRanges(part.text, value => {
                      let width = docxFitWidth(value, part.size, active.bold ?? heading, !!active.italic, active.fontFamily);
                      if (active.autoKerning) {
                        let previous = "";
                        for (const character of value) {
                          width += runKerning(previous, character, active.bold ?? heading, !!active.italic, active.fontFamily) * part.size;
                          previous = character;
                        }
                      }
                      return width * scale;
                    }) : undefined;
                    for (const [left, right] of patternUnderlineRanges(part.text, value => (!frame && active.verticalAlign ? docxFitWidth(value, layoutSize * part.size / paintSize, active.bold ?? heading, !!active.italic, active.fontFamily) : docxRunWidth(value, part.size, active.bold ?? heading, !!active.italic, active.fontFamily, active.autoKerning, 0, bodyPaint)) * scale, tracking)) {
                      if (left || part.text.startsWith("\u00a0")) await finishPatternUnderline();
                      const measured = widths?.next().value;
                      await addPatternUnderline(active, patternLeft + left, patternLeft + right, rise, paint, measured ? measured[1] - measured[0] : right - left);
                    }
                    if (part.text.endsWith("\u00a0")) await finishPatternUnderline();
                  }
                }
                if (hardPortion) {
                  if (boundary === "\u00a0" && hardBlankUnderline) await finishJoinedUnderline();
                  x = portionLeft + Math.round((x + layoutLoss - portionLeft) * 20) / 20;
                  portionLeft = x; odtFontLoss = 0; scriptWordLayout = 0; commentPortionStart = commentLayoutLoss; layoutLoss = 0; trackedGlyphs = undefined;
                  paintedCharacter = ""; kernEnabled = false;
                  await pdf.append(`${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
                }
              };
              const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
              if (fieldValues && active?.pageFieldSource !== undefined) await retainField(active.pageFieldSource, active.pageField === "NUMPAGES" ? formatCounter(storyPageCount, active.pageFieldFormat ?? pageNumberFormat) : formatPageField(pageNumber, active.pageFieldFormat, active.odtPageField));
              if (active?.pageField) await draw((active.pageField === "NUMPAGES" ? formatCounter(storyPageCount, active.pageFieldFormat ?? pageNumberFormat) : formatPageField(pageNumber, active.pageFieldFormat, active.odtPageField)));
              else for await (const bytes of text.streamBlock(snapshot, block, {start: offset, length: end - offset})) {
                const value = decoder.decode(bytes, { stream: true });
                drawEnd += bytes.length;
                await draw(value);
              }
              const tail = decoder.decode();
              await draw(tail);
              if (active?.emboss || active?.imprint || scriptShadow) {
                // Only an equivalent adjacent run in this text portion can
                // share the relief pass. Keep real formatting and word boundaries.
                if ((active?.emboss || active?.imprint) && !rotation && end < limit && end === active.start + active.length) {
                  precedingStyle = active; style = followingStyle; followingStyle = await styles!.next();
                }
                if (scriptShadow || rotation || end === limit || !style || style.done || style.value.start !== end || !sameDocxRunProperties(active, style.value))
                  await pdf.flushReliefText();
                await pdf.append(`${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n${paint} rg\n`);
              }
              if (rise) {
                await pdf.append("0 Ts\n");
                await pdf.text("", active?.bold ?? heading, runSize, active?.italic, paintFamily, 0, undefined, bodyPaint, deviceSize);
              }
            }
            if (active?.outline && !active.emboss && !active.imprint) await pdf.append(`0 Tr\n${paint} rg\n`);
            if (scale !== 1) await pdf.append(`1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
            if ((active?.overline || active?.underline || active?.strike) && !active.math && !active.image) {
              const script = docxScript(runSize, active.verticalAlign, active.bold ?? heading, !!active.italic, active.fontFamily, active.emphasis);
              // Join continued underline fragments at their contracted endpoint;
              // strike-through retains the original uncontracted origin.
              const underlineLeft = runLeft + underlineLeadingKern - underlineGap + (previousPaintedStyle === active && (active.underline === 1 && !active.outline || active.underline === 2)
                ? Math.min(0, docxCharacterSpacing(active.characterSpacing, script.size)) : 0);
              await decorate(active.strikeWords ? {...active, strike: false} : active, runLeft + (paintFamily !== active.fontFamily ? underlineLayoutLoss + odtDecorationLoss : 0), x + endnoteDecorationLoss + (paintFamily !== active.fontFamily ? layoutLoss + odtDecorationLoss : 0), active.baselineRise ?? script.baselineRise, paint, range.space || active.underline === 3, underlineLeft + (paintFamily !== active.fontFamily ? underlineLayoutLoss + odtDecorationLoss : 0), hardBlank, x - runLeft + layoutLoss - underlineLayoutLoss, physicalStrikeWidth, odtBodyPaint ? runLeft + (paintFamily !== active.fontFamily ? underlineLayoutLoss : 0) : undefined, odtFontLoss - underlineFontLoss);
            }
            if (active?.markerAdvance && end === active.start + active.length) {
              x += active.markerAdvance;
              await pdf.append(`${scale} 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
            }
            if (rotation && rotationOrigin !== undefined) {
              await finishJoinedUnderline();
              await finishPatternUnderline();
              x = rotationOrigin + rotation.width;
              textOriginOffset = bodyGlyphOriginOffset;
              decorationOriginOffset = bodyTextOriginOffset;
              await pdf.append(`ET\nQ\nBT\n1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
              paintedCharacter = ""; paintedStyle = undefined;
            }
            if (link) link.right = bodySelection ? x + layoutLoss + commentLayoutLoss + selectionLoss : x + (rotation ? 0 : text instanceof RetainedRtfText ? bodyTextOriginOffset : textOriginOffset);
            if (placeholderCursor) {
              // Field paint owns its internal glyph rounding, never the next portion's origin.
              await finishOverline();
              await finishPatternUnderline();
              await finishLink();
              ({x, layoutLoss, spacingLoss} = placeholderCursor);
              paintedCharacter = ""; paintedStyle = undefined; trackedGlyphs = undefined;
              await pdf.append(`1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
            }
            offset = end;
            await emitComments(offset);
          }
        }
      }
      // Retained body spaces belong to the preceding line's decoration at a soft
      // wrap, without adding justification spacing or width to either line.
      let taggedSpaceX: number | undefined;
      if (!shaped && end > first && end < count && !manualBreak && await words.get(BigInt(end * 9 + 5))) {
        let offset = Number(await words.get(BigInt(end * 9 + 6)));
        const gapStart = offset;
        const limit = retainGaps && !frame ? Number(await words.get(BigInt(end * 9))) : offset + 1;
        const encodedGap = Number(await words.get(BigInt(end * 9 + 5)));
        let gapWidth = (encodedGap % 2 ? -(encodedGap + 1) / 2 : encodedGap / 2) / unitScale;
        if (!alignment && bodyPaint && !frame && retainGaps) {
          let physicalGapWidth = 0, lastGapStyle: typeof paragraphStyle;
          for (let position = offset; position < limit;) {
            while (gapStyle && !gapStyle.done && gapStyle.value.start + gapStyle.value.length <= position) {
              signal.throwIfAborted();
              gapStyle = await gapStyles!.next();
            }
            const active = gapStyle && !gapStyle.done && gapStyle.value.start <= position ? gapStyle.value : undefined;
            const next = Math.min(limit, active ? active.start + active.length : gapStyle && !gapStyle.done ? gapStyle.value.start : limit);
            const paintSize = docxScript(active?.size ?? size, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis).size;
            const width = active?.fontFamily === "Arial" || active?.fontFamily === "Times New Roman"
              ? docxFitWidth(" ", paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily)
              : docxRunWidth(" ", paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily, false, 0, bodyPaint);
            physicalGapWidth += Math.max(0, width * (active?.horizontalScale ?? 100) / 100 + Math.min(0, docxCharacterSpacing(active?.characterSpacing, paintSize))) * (next - position);
            lastGapStyle = active;
            position = next;
          }
          while (gapStyle && !gapStyle.done && gapStyle.value.start + gapStyle.value.length <= limit) {
            signal.throwIfAborted();
            gapStyle = await gapStyles!.next();
          }
          const following = gapStyle && !gapStyle.done && gapStyle.value.start <= limit ? gapStyle.value : undefined;
          // A continued portion keeps its measured pair into the following word.
          // A paint or URI boundary ends the blanks' own physical extent.
          if (!sameDocxRunProperties(lastGapStyle, following) || lastGapStyle?.uri?.position !== following?.uri?.position)
            gapWidth = physicalGapWidth;
        }
        const emitSpaces = !alignment && bodyPaint && !frame && retainGaps
          && x + layoutLoss + gapWidth <= columnLeft() + lineIndent(firstLine) + lineWidth(firstLine);
        let omitGap = false;
        if (!alignment && bodyPaint && !frame && retainGaps) {
          // Writer's terminal blank becomes an unpainted hole before a no-break
          // control. Inspect source bytes without consuming the next line/style.
          const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
          for await (const bytes of text.streamBlock(snapshot, block, {start: limit, length: 3})) {
            signal.throwIfAborted();
            const [character] = decoder.decode(bytes, {stream: true});
            if (!character) continue;
            omitGap = character === "\u2060" || character === "\ufeff";
            break;
          }
        }
        let left = x + (odtBodyPaint && paintedStyle?.fontFamily === "Helvetica" && ["arial", "helvetica", "liberation sans"].includes(paintedStyle.sourceFontFamily?.toLowerCase() ?? "") ? layoutLoss : 0), backgroundLeft = x + layoutLoss, spaceX = x, fitX = lineLeft + paintWidth;
        while ((!emitSpaces || !omitGap) && offset < limit) {
          while (style && !style.done && style.value.start + style.value.length <= offset) {
            precedingStyle = style.value; style = followingStyle; followingStyle = await styles!.next();
          }
          const active = style && !style.done && style.value.start <= offset ? style.value : undefined;
          const paintFamily = odtBodyPaint && active?.fontFamily === "Helvetica" && ["arial", "helvetica", "liberation sans"].includes(active.sourceFontFamily?.toLowerCase() ?? "")
            ? "Arial" : odtBodyPaint && active?.fontFamily === "Times-Roman" && active.sourceFontFamily?.toLowerCase() === "times new roman"
            ? "Times New Roman" : active?.fontFamily;
          let next = Math.min(limit, active ? active.start + active.length : style && !style.done ? style.value.start : limit);
          // Identical XML seams do not end a paint portion; URI changes do.
          while (next < limit && followingStyle && !followingStyle.done && followingStyle.value.start === next
            && sameDocxRunProperties(active, followingStyle.value) && active?.uri?.position === followingStyle.value.uri?.position) {
            precedingStyle = style && !style.done ? style.value : precedingStyle;
            style = followingStyle; followingStyle = await styles!.next();
            next = Math.min(limit, style.value.start + style.value.length);
          }
          const paintSize = docxScript(active?.size ?? size, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis).size;
          const width = docxRunWidth(" ", paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily, false, 0, bodyPaint) * (next - offset);
          const fitWidth = (bodyPaint && !wordSpacing && (active?.fontFamily === "Arial" || active?.fontFamily === "Times New Roman") ? docxFitWidth(" ", paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily) * (next - offset) : width) * (active?.horizontalScale ?? 100) / 100;
          const physicalWidth = Math.max(0, fitWidth + Math.min(0, docxCharacterSpacing(active?.characterSpacing, paintSize)) * (next - offset));
          // Complete the preceding character's kerned portion before the
          // wrapped gap; the following space's scale/tracking does not own it.
          const kern = continuesRunKerning(paintedStyle, active) && !active?.pageField
            && !paintedStyle?.math && !paintedStyle?.image && !paintedStyle?.pageField
            && active?.verticalAlign === paintedStyle?.verticalAlign && active?.smallCaps === paintedStyle?.smallCaps
            ? runKerning(paintedCharacter, " ", paintedStyle?.bold ?? heading, !!paintedStyle?.italic, paintedStyle?.fontFamily)
              * paintedSize * (paintedStyle?.horizontalScale ?? 100) / 100 : 0;
          const portionWidth = Math.max(0, fitWidth + Math.min(0, docxFitSpacing(active?.characterSpacing, paintSize)) * (next - offset - 1));
          if (!emitSpaces) fitX = Math.round((fitX + kern) * 20) / 20;
          if (offset === gapStart && pdf.tags && text instanceof RetainedOfficeBlocks && !odtBodyPaint
            && !alignment && bodyPaint && !frame && !emitSpaces && !omitGap) {
            // A continued portion with no retained blank ends at the visible
            // line's physical endpoint, before its pair with an omitted space.
            taggedSpaceX = sameDocxRunProperties(paintedStyle, active) && paintedStyle?.uri?.position === active?.uri?.position
              ? Math.round((lineLeft + paintWidth) * 20) / 20 : fitX;
          }
          const paintEnd = omitGap ? offset : emitSpaces ? next : !alignment && bodyPaint && !frame && retainGaps
            && (!sameDocxRunProperties(paintedStyle, active) || paintedStyle?.uri?.position !== active?.uri?.position)
            ? fitX + portionWidth <= columnLeft() + lineIndent(firstLine) + lineWidth(firstLine) ? next
              : fitX + fitWidth / (next - offset) <= columnLeft() + lineIndent(firstLine) + lineWidth(firstLine) ? offset + 1 : offset
            : offset;
          if (paintEnd > offset && !active?.math && !active?.image) {
            if (kern) spaceX = Math.round((spaceX + kern) * 20) / 20;
            const spaceLeft = spaceX;
            paintedCharacter = " ";
            const script = docxScript(active?.size ?? size, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis);
            const scale = (active?.horizontalScale ?? 100) / 100;
            const tracking = docxCharacterSpacing(active?.characterSpacing, paintSize);
            const color = active?.color ? [0, 2, 4].map(i => parseInt(active.color!.slice(i, i + 2), 16) / 255).join(" ") : defaultPaint;
            const rise = textRise(active) + (active?.baselineRise ?? script.baselineRise);
            if (bodySelection && selectionUri !== active?.uri?.position) {
              const cursor = spaceX + layoutLoss + commentLayoutLoss + selectionLoss;
              selectionLoss += Math.round(cursor * 20) / 20 - cursor;
              selectionUri = active?.uri?.position;
            }
            if (link?.uri.position !== active?.uri?.position) await finishLink();
            if (active?.uri && !link) link = {uri: active.uri, left: bodySelection ? spaceX + layoutLoss + commentLayoutLoss + selectionLoss : spaceX + (text instanceof RetainedRtfText ? bodyTextOriginOffset : textOriginOffset), right: spaceX, bottom: y - descent, top: y + ascent};
            if (link && pdf.tags) await pdf.append(await pdf.tags.beginLink(
              interiorSource !== undefined && joinedLink && joinedLink.source === active?.uri?.source ? joinedLink.tag : undefined));
            // Emit incrementally without allocating the authored gap.
            for (let position = offset; position < paintEnd; position++) {
              await pdf.append(`${scale} 0 0 1 ${spaceX + textOriginOffset} ${y + rise} Tm\n${color} rg\n`);
              const deviceSize = text.roundBodyFontHeight && !active?.verticalAlign && active?.escapementSize === undefined && !active?.smallCaps ? Math.round(paintSize * 10) / 10 : undefined;
              spaceX += await pdf.text(" ", active?.bold ?? heading, paintSize, active?.italic, paintFamily, 0, active?.verticalAlign ? script.layoutSize : undefined, bodyPaint, deviceSize) * scale + tracking;
            }
            // Negative tracking joins glyphs inside a portion, not the next
            // resolved style/URI. Equivalent XML seams keep their tracking.
            const following = active && style && !style.done && next < style.value.start + style.value.length ? active
              : active ? followingStyle && !followingStyle.done ? followingStyle.value : undefined
              : style && !style.done ? style.value : undefined;
            if (emitSpaces && tracking < 0 && (!sameDocxRunProperties(active, following) || active?.uri?.position !== following?.uri?.position))
              spaceX = spaceLeft + Math.round(portionWidth * 20) / 20;
            if (link) link.right = bodySelection ? spaceX + layoutLoss + commentLayoutLoss + selectionLoss : spaceX + (text instanceof RetainedRtfText ? bodyTextOriginOffset : textOriginOffset);
            await pdf.append(`1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
            if (!emitSpaces) {
              paintedStyle = active;
              fitX += paintEnd === next ? portionWidth : fitWidth / (next - offset);
              if (taggedSpaceX !== undefined) taggedSpaceX = fitX;
            }
          }
          if (!emitSpaces && paintEnd < next) omitGap = true;
          if (paintEnd === limit) taggedSpaceX = undefined;
          if (active?.highlight && !frame && retainGaps && !active.math && !active.image) {
            const portionSize = active.escapementSize ?? active.size ?? size;
            const rise = active.position !== undefined || active.escapementSize !== undefined || active.verticalAlign ? 0 : active.baselineRise ?? 0;
            const {ascent, descent: portionDescent} = active.position === undefined ? docxHighlightMetrics(portionSize, active.bold ?? heading, !!active.italic, active.fontFamily)
              : docxPosition(active.position, portionSize, active.bold ?? heading, !!active.italic, active.fontFamily);
            const descent = portionDescent - (active.position === undefined ? 0 : 0.05);
            if (backgroundLeft + physicalWidth <= columnLeft() + lineIndent(firstLine) + lineWidth(firstLine)) {
              await pdf.append("ET\n");
              await fillBackground(backgroundLeft, y + rise - descent, physicalWidth, ascent + descent, active, portionSize);
              await pdf.append(`BT\n1 0 0 1 ${x + textOriginOffset} ${y} Tm\n`);
            }
          }
          if (active && ((!frame && retainGaps) || active.revision) && (active.overline || active.underline || active.strike) && !active.math && !active.image) {
            hasRevision ||= !!active.revision;
            const color = active.color ? [0, 2, 4].map(i => parseInt(active.color!.slice(i, i + 2), 16) / 255).join(" ") : defaultPaint;
            const rise = textRise(active) + (active.baselineRise ?? docxScript(active.size ?? size, active.verticalAlign, active.bold ?? heading, !!active.italic, active.fontFamily, active.emphasis).baselineRise);
            const tracking = Math.min(0, docxCharacterSpacing(active.characterSpacing, paintSize));
            const patternLeft = left + ((typeof active.underline === "number" && (active.underline >= 4 || active.underline === 1 && active.outline)) ? tracking : 0);
            const underlineLeft = left + (paintedStyle === active && (active.underline === 1 || active.underline === 2) ? tracking : 0);
            const continuousStrike = joinedStrike?.physical && active.strike === true
              && sameDocxRunProperties(joinedStrike.active, active) && joinedStrike.rise === rise && joinedStrike.paint === color ? joinedStrike : undefined;
            // The blank is adjacent in text even when the preceding portion's
            // logical fit-font endpoint differs from its physical paint endpoint.
            if (continuousStrike) continuousStrike.right = patternLeft;
            // Writer keeps fitting blanks in the text portion; AdjustCutPos
            // moves an overflowing gap into an undecorated hole instead.
            const strikeWidth = continuousStrike ? emitSpaces
              ? docxFitWidth(" ", paintSize, active.bold ?? heading, !!active.italic, paintFamily) * (active.horizontalScale ?? 100) / 100 * (next - offset) : 0 : undefined;
            await decorate(active.strikeWords ? {...active, strike: false} : active, patternLeft, left + width, rise, color, true, underlineLeft, false, width, strikeWidth);
          }
          // A wrapped blank group is one hole: retain all of it or none,
          // including the final border clearance in the available extent.
          if (runBox && sameRunBorder(runBox.border, active?.border)
            && backgroundLeft + physicalWidth + runBox.border.width + runBox.border.space <= columnLeft() + lineIndent(firstLine) + lineWidth(firstLine)) {
            runBox.right = backgroundLeft + physicalWidth;
          }
          left += width;
          backgroundLeft += physicalWidth;
          offset = next;
        }
      }
      await finishRunBorder();
      await finishOverline();
      await finishStrike();
      await finishJoinedUnderline();
      await finishPatternUnderline();
      if (end >= count) { await emitBookmarks(Infinity); await emitComments(Infinity); }
      // Only the source-owned break continues this selection to the text frame.
      // A following equal URI across an unlinked gap is a different selection.
      if (link && end < count && bodyFit && text instanceof RetainedOfficeBlocks && !!text.bodyTextOriginOffset
        && text.bodyGlyphOriginOffset === undefined && !rtl && !hasTab && !hasInlineImages
        && (!shaped || (!("images" in shaped) || !shaped.images.length && !shaped.equations.length)
          && !shaped.glyphs.some(glyph => glyph.rotation || (glyph.style?.horizontalScale ?? 100) !== 100))) {
        const breakOffset = Number(await words.get(BigInt(end * 9 + (manualBreak ? 0 : 6))));
        // Shaping coalesces font portions across URI boundaries. Read the
        // original bounded style stream instead of the shaping font cache.
        if (shaped) while (style && !style.done && style.value.start + style.value.length <= breakOffset) {
          signal.throwIfAborted();
          precedingStyle = style.value; style = followingStyle; followingStyle = await styles!.next();
        }
        const owner = [precedingStyle, style && !style.done ? style.value : undefined, followingStyle && !followingStyle.done ? followingStyle.value : undefined]
          .find(active => active && active.start <= breakOffset && active.start + active.length > breakOffset);
        if (owner?.uri?.position === link.uri.position && owner.uri.size === link.uri.size)
          link.right = Math.round((columnLeft() + contentWidth) * 20) / 20 + (bodySelection && !shaped ? 0 : 0.057);
      }
      // An owned empty break selects the current line box without painting text.
      if (emptyLinkUri) link = {uri: emptyLinkUri, left: columnLeft(), right: columnLeft() + contentWidth, bottom: y - descent, top: y + ascent};
      await finishLink();
      if (taggedSpaceX !== undefined) {
        // Complete the retained physical portion; the synthetic blank must not
        // extend the source-owned annotation or inherit the omitted gap's paint.
        const active = paintedStyle;
        const script = docxScript(active?.size ?? size, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis);
        const spaceX = Math.round((taggedSpaceX - Math.min(0, docxFitSpacing(active?.characterSpacing, script.size))) * 20) / 20 + textOriginOffset;
        const color = active?.color ? [0, 2, 4].map(i => parseInt(active.color!.slice(i, i + 2), 16) / 255).join(" ") : defaultPaint;
        await pdf.append(`${(active?.horizontalScale ?? 100) / 100} 0 0 1 ${spaceX} ${y + textRise(active) + (active?.baselineRise ?? script.baselineRise)} Tm\n${color} rg\n`);
        await pdf.text(" ", active?.bold ?? heading, script.size, active?.italic, active?.fontFamily, 0, active?.verticalAlign ? script.layoutSize : undefined, bodyPaint);
      }
      if (first === end) await pdf.append("() Tj\n");
      await pdf.append("ET\nQ\n");
      if (hasRevision) {
        // Writer's review mark sits 141 twips outside the text frame and spans
        // the line box, independent of the changed run's size or indentation.
        const x = columnLeft() - 141 / 20, top = boxTop - topInset;
        await pdf.append(`q\n0 0 0 RG\n0.1 w\n${x} ${top} m\n${x} ${top - advance} l\nS\nQ\n`);
      }
      if (border) {
        // Align the inclusive outer bottom edge, then complete its center to twips.
        // Use semantic width for placement; mapped paint precision stays separate.
        const bottom = Math.round((height - y + descent + border.space + border.width) * 20);
        const alignedBottom = 2 * Math.floor((bottom - 1) / 2) + 1;
        const center = alignedBottom - border.width * 10;
        const borderY = !Number.isInteger(border.width * 20) || bottom === alignedBottom && Number.isInteger(center)
          ? y - descent - border.space - border.width / 2 : height - Math.round(center) / 20;
        // Align the paragraph's inclusive right edge inward on Writer's
        // two-twip device grid, after applying its signed right indent.
        const right = Math.round((columnLeft() + contentWidth - (indent?.right ?? 0)) * 20);
        const borderRight = (2 * Math.floor((right - 1) / 2) + 1) / 20;
        await pdf.append(`q\n${[0, 2, 4].map(offset => parseInt(border.color.slice(offset, offset + 2), 16) / 255).join(" ")} RG\n${border.strokeWidth} w\n${columnLeft() + (indent?.left ?? 0)} ${borderY} m\n${borderRight} ${borderY} l\nS\nQ\n`);
      }
      previousLeading = grid || spacingRule?.rule === "auto" || spacingRule?.rule === "leading" ? advance - docxLineAdvance(currentLine.natural, undefined) : 0;
      y -= advance - extraAbove - baselineOffset + borderHeight + bottomInset; first = currentLine.next;
      if (sameRow) {
        y = wrappedRow!.y;
        lineSpan = await readWrapSpan(++wrappedRow!.index);
      } else {wrappedRow = undefined; lineSpan = undefined;}
      currentLine = following;
      firstLine = false;
      if (!sameRow) dropLine++;
      await yieldTurn(signal);
      // A consumed boundary still starts a line, even at the end of the block.
    }
    await finishJoinedLink();
    await linkSources?.return?.();
    if (measuring) {
      if (stories?.balanceColumns && balanceCount >= balanceFirst && !await balanceDisabled.get(BigInt(sectionIndex))) {
        await balanceLines.set(BigInt(balanceCount * 2 + 1), await balanceHeads.get(BigInt(sectionIndex)) ?? 0n);
        await balanceHeads.set(BigInt(sectionIndex), BigInt(balanceFirst));
      }
      if (alignedFrame) {
        const next = block + 1 < snapshot.count ? await text.textFrame?.(snapshot, block + 1) : undefined;
        const following = next && !next.first ? await frameHeights.get(BigInt(block + 1)) ?? 0n : 0n;
        await frameHeights.set(BigInt(block), BigInt(Math.round(measuredHeight * 1_000_000)) + following);
      }
      if (keepNext && nextNeeded) {
        const following = await paragraphSpacing(block + 1);
        measuredNeed = Math.max(measuredNeed, measuredHeight + (text.addParaTableSpacing
          ? (spacing?.after ?? (heading ? 4 : 5)) + (following?.before ?? 0)
          : Math.max(spacing?.after ?? (heading ? 4 : 5), following?.before ?? 0)) + nextNeeded);
      }
      await keeps.set(BigInt(block), BigInt(Math.ceil((measuredNeed + (notes.length ? footnoteHeight(notes) + 10 : 0)) * 1_000_000)));
      continue;
    }
    if (pdf.tags) await pdf.append(pdf.tags.end());
    if (frame) {
      if (frameTransform) await pdf.append("Q\n");
      frameY = y + size;
      y = flowY; previousAfter = flowAfter; previousLeading = flowLeading;
      ({contentWidth, left} = layout);
      continue;
    }
    previousAfter = spacing?.after ?? (heading ? 4 : 5);
    y -= previousAfter;
  }
  }
  await finishPage();
  const layoutPageCount = pdf.pageCount + skippedEmptyPages;
  // Rebuild both citations and note lines: changed marker/field widths participate in
  // wrapping and pagination, rather than being replaced in the painted PDF.
  if ((changedFootnotes || layoutPageCount !== storyPageCount) && text.renumberFootnotes && footnoteNumbers) {
    signal.throwIfAborted();
    if (footnotePass >= 16) throw new Error("DOCX footnote numbering did not converge");
    const next = await text.renumberFootnotes(footnoteNumbers, layoutPageCount);
    return retainTextPdf(storage, next.text, next.snapshot, title, context, filterOptions, layoutPageCount, fieldValues, footnotePass + 1, sourceOdt, styleReferences, styleReferencePass);
  }
  // Re-measure fields with enough digits for the complete page span, including numbering restarts.
  if (hasPageFields && layoutPageCount > storyPageCount)
    return retainTextPdf(storage, text, snapshot, title, context, filterOptions, layoutPageCount, fieldValues, footnotePass, sourceOdt, styleReferences, styleReferencePass);
  // A larger final count can wrap a story; repeat pagination only if its bounds grow.
  for (let page = 1; stories && page <= pdf.pageCount; page++) {
    signal.throwIfAborted();
    const {width, height} = (await pdf.pageSize(page - 1))!;
    if (!await sectionPages.get(BigInt(page))) continue;
    const number = Number(await pageNumbers.get(BigInt(page)));
    const pageNumberFormat = docxPageNumberFormats[Number(await pageNumberFormats.get(BigInt(page)))]!;
    const size = snapshot.count ? await text.pageSizeAt?.(snapshot, Number(await pageBlocks.get(BigInt(page)))) : initialSize;
    const stories = text.sectionStories ? await text.sectionStories(size?.sectionIndex ?? 0) : text.stories;
    const sectionPage = Number(await sectionPages.get(BigInt(page)));
    const before = await storyLayout(width, height, stories, page, storyPageCount, number, size?.margins, sectionPage, pageNumberFormat, signal);
    const display = await currentReferences?.display(stories, page, sectionPage, width, height) ?? stories;
    const after = docxStoryLayout(width, height, display, page, layoutPageCount, number, size?.margins, sectionPage, pageNumberFormat, signal);
    if (after.top < before.top || after.bottom > before.bottom || currentReferences && (after.top !== before.top || after.bottom !== before.bottom)) {
      if (styleReferencePass >= 16) throw new Error("DOCX header/footer style references did not converge");
      return retainTextPdf(storage, text, snapshot, title, context, filterOptions, layoutPageCount, fieldValues, footnotePass, sourceOdt, currentReferences, styleReferencePass + 1);
    }
  }
  // Use only final placement, after keep/widow, column and page-field passes.
  // The block being attempted at a natural break belongs to the next page;
  // retain the last body content actually placed on this page separately.
  async function* bodyPages() {
    if (!bodyPageEnds) return;
    for (let page = 1; page <= pdf.pageCount; page++) {
      signal.throwIfAborted();
      const body = await bodyPageEnds.get(BigInt(page * 2));
      if (!body) continue;
      const size = await text.pageSizeAt?.(snapshot, Number(await pageBlocks.get(BigInt(page))));
      yield {block: Number(body) - 1, row: Number(await bodyPageEnds.get(BigInt(page * 2 + 1))) - 1,
        section: size?.sectionIndex ?? 0, sectionPage: Number(await sectionPages.get(BigInt(page))), page};
    }
  }
  const resolved = await text.resolveFooterSequences?.(bodyPages()) ?? await text.resolveBookmarkReferences?.();
  if (resolved) return retainTextPdf(storage, resolved.text, resolved.snapshot, title, context, filterOptions, layoutPageCount, fieldValues, footnotePass, sourceOdt, styleReferences, styleReferencePass);
  let imageSection: number | undefined;
  if (stories || text.pageBackground || text.pageBackgroundAt) await pdf.decoratePages(async (page) => {
    if (!await sectionPages.get(BigInt(page))) return;
    let {width, height} = (await pdf.pageSize(page - 1))!;
    const block = Number(await pageBlocks.get(BigInt(page)));
    if (snapshot.count && await text.notesPageSizeAt?.(snapshot, block)) {
      const slide = await text.pageSizeAt!(snapshot, block);
      // Impress's default notes master has a 16:9 page object. Its recorded
      // 612 x 792 layout is 42.009,60.18 through 569.934,357.137 points.
      // SdrPageObj fits the actual slide inside that rectangle, centered.
      const x = width * 42.009 / 612, top = height * 60.18 / 792;
      const previewWidth = width * 527.925 / 612, previewHeight = height * 296.957 / 792;
      const bottom = height - top - previewHeight;
      const scale = Math.min(previewWidth / slide.width, previewHeight / slide.height);
      const dx = x + (previewWidth - slide.width * scale) / 2;
      const dy = bottom + (previewHeight - slide.height * scale) / 2;
      await pdf.append(`q\n0.752941 0.752941 0.752941 RG\n0.1 w\n${[x, bottom, previewWidth, previewHeight].map(formatPdfNumber).join(" ")} re S\nQ\n${[dx, dy, slide.width * scale, slide.height * scale].map(formatPdfNumber).join(" ")} re W n\n${[scale, 0, 0, scale, dx, dy].map(formatPdfNumber).join(" ")} cm\n`);
      ({width, height} = slide);
    }
    const background = snapshot.count && text.pageBackgroundAt ? await text.pageBackgroundAt(snapshot, block) : text.pageBackground;
    if (background) {
      const color = [0, 2, 4].map(offset => Number.parseInt(background.slice(offset, offset + 2), 16) / 255).join(" ");
      // Writer aligns the full-page fill one twip (1/20pt) left and up.
      // PDF's bottom-left origin reverses y; page geometry and foreground stay put.
      const origin = text.writerPageGeometry ? "-0.05 0.05" : "0 0";
      await pdf.append(`q\n${color} rg\n${origin} ${width} ${height} re f\nQ\n`);
    }
    const size = snapshot.count ? await text.pageSizeAt?.(snapshot, block) : initialSize;
    const stories = text.sectionStories ? await text.sectionStories(size?.sectionIndex ?? 0) : text.stories;
    const sectionPage = Number(await sectionPages.get(BigInt(page)));
    if (imageSection !== size?.sectionIndex) {
      storyImages.clear(); imageSection = size?.sectionIndex;
    }
    const pageNumberFormat = docxPageNumberFormats[Number(await pageNumberFormats.get(BigInt(page)))]!;
    const display = await currentReferences?.display(stories, page, sectionPage, width, height) ?? stories;
    const finalLayout = docxStoryLayout(width, height, display, page, layoutPageCount, Number(await pageNumbers.get(BigInt(page))), size?.margins, sectionPage, pageNumberFormat, signal);
    const foregroundImages: Parameters<typeof pdf.image>[] = [];
    // Decorations precede the retained body stream. Paint story anchors before
    // story text too: wrapNone pictures are background for either behindDoc value.
    for (const part of finalLayout.floatingImages) {
      signal.throwIfAborted();
      const key = `${part.image.position}:${part.width}:${part.height}:${part.image.brightness ?? ""}:${part.image.contrast ?? ""}:${part.image.duotone?.join(",") ?? ""}:${part.image.colorReplacement?.join(",") ?? ""}`;
      let image = storyImages.get(key);
      if (!image) {
        const retained = await retainPdfImage(storage, {...part.image, width: part.width, height: part.height}, signal, losslessImages, imageQuality, maxImageResolution);
        if (!retained) throw new Error("Invalid referenced DOCX header/footer image");
        if (retained.jpeg && retained.position === part.image.position) await decodeJpegToStorage({size: retained.size, read: (offset, length) => storage.read(retained.position + offset, length)}, storage, signal);
        image = retained; storyImages.set(key, image);
      }
      // Writer places the picture top one twip above its authored page offset.
      await pdf.image(image, {x: part.pagePosition!.x, y: height - part.pagePosition!.y + 0.05 - part.height, width: part.width, height: part.height});
    }
    for (const kind of ["header", "footer"] as const) {
      let top = kind === "header" ? finalLayout.headerY : finalLayout.footerY;
      for (const line of finalLayout[kind]) {
        // Writer offsets LTR text by one 720dpi device pixel, after layout.
        const textOriginOffset = line.direction === "ltr" ? text.bodyTextOriginOffset ?? 0 : 0;
        // ODT footers retain standard layout metrics but paint physical Writer fonts.
        const odtFooterPaint = kind === "footer" && stories?.footerMinHeight !== undefined;
        const integerPaintWidths = odtFooterPaint || !!stories?.bodyFontMetrics || !!stories?.headerFontMetrics && line.direction === "ltr";
        const baseline = top - (line.ascent ?? line.height - 4);
        if (line.shaped) {
          await pdf.append("BT\n");
          // DOCX stories retain per-glyph origins independently of paragraph direction.
          await pdf.shapedLine(line.shaped, finalLayout.left, baseline, textOriginOffset, !!stories?.headerFontMetrics);
          await pdf.append("ET\n");
          top -= line.height;
          continue;
        }
        for (const border of docxStoryBorderLines(line, finalLayout.left, baseline)) {
          signal.throwIfAborted();
          await pdf.append(`q\n${border.stroke.r} ${border.stroke.g} ${border.stroke.b} RG\n${border.strokeWidth} w\n${border.style === "dashed" ? "[8 2.5] 0 d\n0 J\n" : border.style === "dotted" ? "[0.5 1] 0 d\n0 J\n" : ""}${border.x1} ${border.y1} m ${border.x2} ${border.y2} l S\nQ\n`);
        }
        let footerPaintEnd: number | undefined;
        let footerPortionStart = line.runs[0]?.x ?? 0, footerPortionRounding = 0;
        for (const [runIndex, run] of line.runs.entries()) {
          signal.throwIfAborted();
          if ("text" in run) {
            const baseline = top - (line.ascent ?? line.height - 4) + (run.baselineRise ?? 0);
            const color = run.color ?? "000000";
            const rgb = [0, 2, 4].map(offset => Number.parseInt(color.slice(offset, offset + 2), 16) / 255).join(" ");
            const scale = (run.horizontalScale ?? 100) / 100, size = run.size ?? 11;
            const paintFamily = odtFooterPaint && run.fontFamily === "Helvetica" ? "Arial"
              : odtFooterPaint && run.fontFamily === "Times-Roman" ? "Times New Roman" : run.fontFamily;
            const previous = line.runs[runIndex - 1];
            const sameFooterFont = odtFooterPaint && previous && "text" in previous
              && previous.fontFamily === run.fontFamily && previous.size === run.size
              && previous.bold === run.bold && previous.italic === run.italic;
            if (odtFooterPaint && previous && "text" in previous && previous.odtPaintPortion !== run.odtPaintPortion) {
              // Writer completes authored portions on its twip device. Keep this
              // rounding in paint; line fitting retains run.x.
              const width = run.x - footerPortionStart;
              footerPortionRounding = sameFooterFont ? footerPortionRounding + Math.round(width * 20 + 1e-9) / 20 - width : 0;
              footerPortionStart = run.x;
            }
            // Renderer-created splits continue painting within an authored ODT portion.
            // The carried position already includes the glyph-only device origin.
            const paintX = sameFooterFont && footerPaintEnd !== undefined && previous.odtPaintPortion === run.odtPaintPortion
              ? footerPaintEnd : finalLayout.left + run.x + footerPortionRounding + textOriginOffset + (line.direction === "ltr" ? odtGlyphOriginOffset ?? 0 : 0);
            if (run.highlight && run.text) {
              const portionSize = run.escapementSize ?? size;
              const {ascent, descent} = run.position ? docxPosition(run.position, portionSize, !!run.bold, !!run.italic, run.fontFamily)
                : docxHighlightMetrics(portionSize, !!run.bold, !!run.italic, run.fontFamily);
              const portionBaseline = baseline - (run.position || run.escapementSize !== undefined ? run.baselineRise ?? 0 : 0);
              const spacing = docxCharacterSpacing(run.characterSpacing, size);
              const width = docxRunWidth(run.text, run.layoutSize ?? size, !!run.bold, !!run.italic, run.fontFamily, run.autoKerning, 0, !!stories?.bodyFontMetrics) * scale
                + docxTextTracking(run.text, spacing);
              const highlight = run.highlight;
              const color = typeof highlight === "string" ? [0, 2, 4].map(i => parseInt(highlight.slice(i, i + 2), 16) / 255).join(" ") : "1 1 0";
              await pdf.append(`q\n${color} rg\n${finalLayout.left + run.x} ${portionBaseline - descent} ${width} ${ascent + descent} re f\nQ\n`);
            }
            await pdf.append(`q\n${(run.emboss || run.imprint) && rgb === "0 0 0" ? "1 1 1" : rgb} rg\nBT\n`);
            // Offset the text origin directly to retain PDF device rounding.
            const paintText = async (offset: number) => {
              await pdf.append(`${scale} 0 0 1 ${paintX + offset} ${baseline - offset} Tm\n`);
              let advance = 0, previous = "", segment = "";
              for (const char of run.text) {
                const kern = (run.autoKerning ? runKerning(previous, char, !!run.bold, !!run.italic, run.fontFamily) * (run.layoutSize ?? size) / size : 0)
                  + (previous ? docxPortionTracking(previous, char, docxCharacterSpacing(run.characterSpacing, size)) / size / scale
                    + docxRunWidth(previous, (run.layoutSize ?? size) - size, !!run.bold, !!run.italic, run.fontFamily, false, 0, !!stories?.bodyFontMetrics) / size : 0);
                if (kern) {
                  if (segment) advance += await pdf.text(segment, !!run.bold, size, run.italic, paintFamily, 0, undefined, integerPaintWidths);
                  await pdf.append(`[${formatPdfNumber(-kern * 1000)}] TJ\n`);
                  advance += kern * size; segment = "";
                }
                segment += char; previous = char;
              }
              if (segment) advance += await pdf.text(segment, !!run.bold, size, run.italic, paintFamily, 0, undefined, integerPaintWidths);
              advance += docxRunWidth(previous, (run.layoutSize ?? size) - size, !!run.bold, !!run.italic, run.fontFamily, false, 0, !!stories?.bodyFontMetrics);
              return advance;
            };
            if (run.shadow && !run.emboss && !run.imprint) {
              const shadow = docxShadowColor(color);
              await pdf.append(`ET\n/Artifact << /ActualText <> >> BDC\nq\n${shadow} ${shadow} ${shadow} rg\nBT\n`);
              await paintText(docxShadowOffset(size, !!run.bold, !!run.italic, run.fontFamily));
              await pdf.append("ET\nQ\nEMC\nBT\n");
            }
            if (run.emboss || run.imprint) {
              const relief = rgb === "0 0 0" || rgb === "1 1 1" ? "0 0 0" : "0.7529411764705882 0.7529411764705882 0.7529411764705882";
              await pdf.append(`ET\n/Artifact << /ActualText <> >> BDC\nq\n${relief} rg\nBT\n`);
              await paintText(run.imprint ? -0.3 : 0.3);
              await pdf.append("ET\nQ\nEMC\nBT\n");
            }
            if (run.outline && !run.emboss && !run.imprint) await pdf.append(`2 Tr\n0.25 w\n${rgb} RG\n1 1 1 rg\n`);
            let advance = await paintText(0);
            if (odtFooterPaint) footerPaintEnd = paintX + advance * scale;
            // Decorations retain their layout widths after the glyph-only correction.
            advance += docxRunWidth(run.text, size, !!run.bold, !!run.italic, run.fontFamily, false, 0, !!stories?.bodyFontMetrics)
              - docxRunWidth(run.text, size, !!run.bold, !!run.italic, paintFamily, false, 0, integerPaintWidths);
            advance *= scale;
            if (run.text) advance += Math.max(0, docxCharacterSpacing(run.characterSpacing, size));
            if (run.storyHref && run.text) {
              const {ascent, descent} = docxHighlightMetrics(size, !!run.bold, !!run.italic, run.fontFamily);
              await pdf.link(run.storyHref, [paintX, baseline - descent, paintX + advance, baseline + ascent]);
            }
            await pdf.append("ET\n");
            if (run.emphasis) {
              let x = finalLayout.left + run.x, previous = "";
              await pdf.append(`${rgb} rg\n`);
              for (const character of run.text) {
                signal.throwIfAborted();
                if (previous) x += (run.autoKerning ? runKerning(previous, character, !!run.bold, !!run.italic, run.fontFamily) * (run.layoutSize ?? size) * scale : 0)
                  + docxPortionTracking(previous, character, docxCharacterSpacing(run.characterSpacing, size));
                const segments = docxEmphasisPath(character, run.emphasis, x, baseline, size, !!run.bold, !!run.italic, run.fontFamily, scale);
                if (segments.length) {
                  let path = "";
                  for (const segment of segments) {
                    if (segment.kind === "move") path += `${segment.x} ${segment.y} m\n`;
                    else if (segment.kind === "line") path += `${segment.x} ${segment.y} l\n`;
                    else if (segment.kind === "cubic") path += `${segment.x1} ${segment.y1} ${segment.x2} ${segment.y2} ${segment.x} ${segment.y} c\n`;
                    else if (segment.kind === "close") path += "h\n";
                  }
                  await pdf.append(`${path}f*\n`);
                }
                x += docxRunWidth(character, run.layoutSize ?? size, !!run.bold, !!run.italic, run.fontFamily, false, 0, !!stories?.bodyFontMetrics) * scale;
                previous = character;
              }
            }
            // A whole line or a single/double range bounded by plain text uses
            // its own integer 720dpi span. Keep common and wrapped ranges separate.
            const odtFooterUnderline = odtFooterPaint && (run.underline === true || run.underline === 1) && !line.commonUnderline;
            const deviceUnderlineWidth = (odtFooterUnderline || textOriginOffset && (line.runs.length === 1
              || (run.underline === 1 || run.underline === 2)
                && [line.runs[runIndex - 1], line.runs[runIndex + 1]].every(adjacent => adjacent && "text" in adjacent && !adjacent.underline)))
              && (odtFooterUnderline || run.underline === 1 || run.underline === 2 || run.underline === 5) && !run.characterSpacing && !run.autoKerning
              && !run.baselineRise && !run.smallCaps && !run.emphasis && !run.escapementSize && !run.border
              && !run.outline && !run.shadow && !run.emboss && !run.imprint && !run.breakSpace
              && [...run.text].every(character => character >= " " && character <= "~")
              ? Math.trunc(docxFitWidth(run.text, run.layoutSize ?? size, !!run.bold, !!run.italic, odtFooterUnderline ? paintFamily : run.fontFamily) * scale * 10 + 1e-9) / 10 : undefined;
            const underlineAdvance = run.commonUnderlineWidth ?? deviceUnderlineWidth ?? advance + (run.breakSpace ?? 0)
              + ((run.underline === 2 || (run.underline === 1 || run.underline === true) && !run.outline) && !run.text.includes("\u00a0") ? Math.min(0, docxPortionTracking(run.text.at(-1) ?? "", "", docxCharacterSpacing(run.characterSpacing, size))) : 0);
            // PDFWriterImpl takes the layout draw position and truncates the physical
            // GetTextWidth() to a 720dpi pixel before drawing an ordinary line.
            // Keep this separate from both Standard-14 layout and rounded PDF glyph widths.
            const underlineOrigin = odtFooterUnderline && deviceUnderlineWidth !== undefined ? paintX
              : finalLayout.left + run.x + (line.commonUnderline ? 0 : textOriginOffset);
            const localUnderline = !!run.underline && (!!textOriginOffset || odtFooterUnderline && deviceUnderlineWidth !== undefined);
            const underlineX = localUnderline ? 0 : underlineOrigin;
            const underlineBaseline = localUnderline ? 0 : baseline;
            if (localUnderline) await pdf.append(`q\n1 0 0 1 ${underlineOrigin} ${baseline} cm\n`);
            if (run.shadow) {
              await pdf.append(serializeContentAst(docxUnderlineShadow(run, underlineX, underlineX + underlineAdvance, underlineBaseline, size)));
              await pdf.append("\n");
            }
            if (typeof run.underline === "number" && run.underline >= 4 || (run.underline === true || run.underline === 1) && run.outline) {
              await pdf.append(`${rgb} RG\n`);
              for (const [left, right] of patternUnderlineRanges(run.text, value => docxRunWidth(value, run.layoutSize ?? size, !!run.bold, !!run.italic, run.fontFamily, run.autoKerning, 0, !!stories?.bodyFontMetrics) * scale, docxCharacterSpacing(run.characterSpacing, size))) {
                const end = deviceUnderlineWidth ?? right + (Math.abs(right - advance) < 0.001 ? run.breakSpace ?? 0 : 0);
                await pdf.patternUnderline(run.underline === true ? 1 : run.underline!, underlineX + left, underlineX + end, underlineBaseline, size, !!run.bold, !!run.italic, run.fontFamily);
              }
            } else if (run.underline) {
              const size = run.size ?? 11, left = underlineX;
              const underlinePaint = run.underlineColor ? [0, 2, 4].map(i => parseInt(run.underlineColor!.slice(i, i + 2), 16) / 255).join(" ") : rgb;
              const single = run.underline === 2 ? undefined : docxSingleUnderline(size, !!run.bold, !!run.italic, run.fontFamily);
              const metrics = single ? {width: single.width, offsets: [-single.offset]} : docxDoubleUnderline(size, !!run.bold, !!run.italic, run.fontFamily);
              const ranges = run.underline === 3 ? wordUnderlineRanges(run.text, value => docxRunWidth(value, run.layoutSize ?? size, !!run.bold, !!run.italic, run.fontFamily, run.autoKerning, 0, !!stories?.bodyFontMetrics) * scale + value.length * docxCharacterSpacing(run.characterSpacing, size)) : [[0, underlineAdvance]];
              for (const [start, end] of ranges) for (const offset of metrics.offsets) {
                const bottom = underlineBaseline + offset;
                if ((run.emboss || run.imprint) && (run.underline === 1 || run.underline === true)) {
                  await pdf.append(serializeContentAst([docxReliefUnderline(left + start!, left + end!, bottom, metrics.width, run.color, run.underlineColor, run.imprint ? -0.3 : 0.3)]));
                  await pdf.append("\n");
                }
                else await pdf.append(`${underlinePaint} RG\n${metrics.width} w\n${left + start!} ${bottom} m ${left + end!} ${bottom} l S\n`);
              }
            }
            if (localUnderline) await pdf.append("Q\n");
            if (run.strike) {
              // PDFWriterImpl::drawLayout truncates physical GetTextWidth() to
              // integer 720dpi pixels; drawTextLine translates to the portion's
              // draw position before drawStrikeoutLine strokes from zero.
              const deviceStrikeWidth = odtFooterPaint && run.strike === true && !run.strikeWords
                && !run.characterSpacing && !run.autoKerning && !run.baselineRise && !run.smallCaps
                && !run.emphasis && !run.escapementSize && !run.border && !run.outline && !run.shadow
                && !run.emboss && !run.imprint && !run.breakSpace
                && [...run.text].every(character => character >= " " && character <= "~")
                ? Math.trunc(docxFitWidth(run.text, run.layoutSize ?? size, !!run.bold, !!run.italic, paintFamily) * scale * 10 + 1e-9) / 10 : undefined;
              const left = deviceStrikeWidth === undefined ? finalLayout.left + run.x : 0;
              if (deviceStrikeWidth !== undefined) await pdf.append(`q\n1 0 0 1 ${paintX} ${baseline} cm\n`);
              const single = run.strike === "double" ? undefined : docxSingleStrike(size, !!run.bold, !!run.italic, run.fontFamily);
              const metrics = single ? {width: single.width, offsets: [single.offset]} : docxDoubleStrike(size, !!run.bold, !!run.italic, run.fontFamily);
              for (const offset of metrics.offsets) {
                const y = (deviceStrikeWidth === undefined ? baseline : 0) + offset;
                await pdf.append(`${rgb} RG\n${metrics.width} w\n${left} ${y} m ${left + (deviceStrikeWidth ?? advance)} ${y} l S\n`);
              }
              if (deviceStrikeWidth !== undefined) await pdf.append("Q\n");
            }
            await pdf.append("Q\n");
          } else {
            const key = `${run.image.position}:${run.width}:${run.height}:${run.crop?.join(",") ?? ""}:${run.image.monochromeThreshold ?? ""}:${run.softEdgeRadius ?? ""}:${run.image.colorMode ?? ""}:${run.image.brightness ?? ""}:${run.image.contrast ?? ""}:${run.image.duotone?.join(",") ?? ""}:${run.image.colorReplacement?.join(",") ?? ""}`;
            let image = storyImages.get(key);
            if (!image) {
              const retained = await retainPdfImage(storage, {...run.image, width: run.width, height: run.height, ...(run.softEdgeRadius === undefined ? {} : {softEdgeRadius: run.softEdgeRadius}), ...(run.crop ? {crop: run.crop} : {})}, signal, losslessImages, imageQuality, maxImageResolution);
              if (!retained) throw new Error("Invalid referenced DOCX header/footer image");
              if (retained.jpeg && retained.position === run.image.position) await decodeJpegToStorage({size: retained.size, read: (offset, length) => storage.read(retained.position + offset, length)}, storage, signal);
              image = retained; storyImages.set(key, image);
            }
            const placement = {
              x: finalLayout.left + run.x + (run.flipHorizontal ? run.width : 0), y: baseline + (run.y ?? 0) + (run.flipVertical ? run.height : 0) + (run.shadow || run.softEdgeRadius !== undefined ? 0.05 : 0),
              width: run.flipHorizontal ? -run.width : run.width, height: run.flipVertical ? -run.height : run.height, ...(run.rotation ? {rotation: run.rotation} : {})
            };
            if (run.shadow?.opacity && (run.shadow.x || run.shadow.y)) {
              const key = `${image.position}:shadow:${run.shadow.color}:${run.shadow.opacity}`;
              let shadow = storyImages.get(key);
              if (!shadow) {
                shadow = await retainPdfImageShadow(storage, image, run.shadow.color, run.shadow.opacity, signal);
                storyImages.set(key, shadow);
              }
              // Drawing offsets round through twips. PDF bitmap origins sit a
              // twip above the drawing plane, so cancel it for the silhouette.
              await pdf.image(shadow, {...placement,
                x: placement.x + Math.round(run.shadow.x * 1440 / 25.4) / 20,
                y: placement.y - Math.round(run.shadow.y * 1440 / 25.4) / 20 - 0.05
              }, docxImagePdfCrop(run));
            }
            // Writer paints vertically reflected pictures over adjacent text.
            // Queue only descriptors; source pixels remain in retained storage.
            if (run.flipVertical) foregroundImages.push([image, placement, docxImagePdfCrop(run)]);
            else {
              // Writer converts BorderLine2 widths to twips before fitting the
              // bitmap inside its unchanged outer frame.
              const border = run.border ? {width: Math.round(run.border.width * 20) / 20, color: run.border.color.toString(16).padStart(6, "0")} : undefined;
              await pdf.image(image, placement, docxImagePdfCrop(run), undefined,
                border ? {top: border, right: border, bottom: border, left: border} : undefined);
            }
          }
        }
        top -= line.height;
      }
    }
    for (const image of foregroundImages) {
      signal.throwIfAborted();
      await pdf.image(...image);
    }
    await yieldTurn(signal);
  });
  return pdf.save({sourceOdt, inputPath: context.inputPath, writerPageGeometry: text.writerPageGeometry, width, height, title, subject: text.documentSubject, keywords: text.documentKeywords, author: text.documentAuthor, creator: "LibreOffice 24.8 (@poe-code/pdf-ast)", filterOptions, slidesAndNotes: text.slidesAndNotes});
}
