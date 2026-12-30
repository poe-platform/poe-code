import {htmlEditablePackage, editableFontFamily} from "./html-editable.js";
import {htmlOdtScripts} from "./html-odt-script.js";
import {docxStyleReferences} from "./docx-style-references.js";
import {resolveDocxLinkSync} from "./retained-docx-link.js";
import {DocxCharacterGrid, docxGridPaint, type GridGlyph} from "./docx-character-grid.js";
import {rtfDocxSection} from "./rtf-docx-section.js";
import {rtfColumns} from "./rtf-columns.js";
import {rtfDocxStyle, rtfDocxStylesPrefix, rtfDocxStyleMetadata, type RtfStyle} from "./rtf-styles.js";
import {docxNotePageCount} from "./docx-note-page-count.js";
import {footnoteTableRow, footnoteTableLines, type FootnoteCell} from "./docx-footnote-table.js";
import { docxGridBody, docxGridLine } from "./docx-line-grid.js";
import {rtfRevisionDate, rtfRevisionAttributes, type RtfRevision} from "./rtf-revisions.js";
import {rtfListDefinition, rtfListMetadata, type RtfList} from "./rtf-lists.js";
import {pdfNoteMargin} from "./pdf-note-margins.js";
import {RtfDocxComments} from "./rtf-docx-comments.js";
import {odtHtmlBlocks} from "./odt-html.js";
import {RtfPdfEndnote} from "./rtf-pdf-endnote.js";
import {RtfPdfFootnote} from "./rtf-pdf-footnote.js";
import {docxRubyMarkup} from "./rtf-ruby.js";
import {docxTextFrame} from "./docx-text-frame.js";
import {paintOdtPictureGlow} from "./odt-picture-glow.js";
import {paintOdtPictureDrawShadow} from "./odt-picture-draw-shadow.js";
import {paintOdtPictureFrame} from "./odt-picture-borders.js";
import {docxWord97Deletions} from "./docx-word97-deletions.js";
import {docxTableAboveSync} from "./docx-table-above-sync.js";
import {docxWord97Comment} from "./docx-word97-comment.js";
import {docxWord97Endnotes} from "./docx-word97-endnotes.js";
import { singlePageSheets } from "./pdf-single-page-sheets.js";
import { flatSpreadsheet, packagedSpreadsheet } from "./flat-spreadsheet.js";
import { encodedTextEncoder, textEncodings, localeTextEncoder } from "./encoded-text.js";
import { readOdpSlides, writeEditableSlides } from "./editable-presentation.js";
import {docxWord97Footnotes} from "./docx-word97-footnotes.js";
import { writeWord97 } from "./word97-writer.js";
import {docxWord97Story, type Word97Story} from "./docx-word97-story.js";
import { fontTables } from "#font-tables";
import { docxJustifiedSpaces } from "./docx-justified-spaces.js";
import { docxHardBlankGlyphs, docxTrackedGlyphs } from "./docx-tracked-glyphs.js";
import {docxColumnBalance, type ColumnBalanceLine} from "./docx-column-balance.js";
import {docxCellTabWidth} from "./docx-cell-tab-widths.js";
import { docxRubyAlignment, docxRubyNoteRuns, type DocxRuby } from "./docx-ruby.js";
import { docxRotationAdvance, docxRotationMetrics, sameRotatedRun } from "./docx-character-rotation.js";
import {docxBidiText} from "./docx-bidi.js";
import {docxLigatureText} from "./docx-ligatures.js";
import {drawDocxBidiLine} from "./docx-bidi-pdf.js";
import {rtfPictureFrame} from "./rtf-picture-frame.js";
import { docxCursorWidth, docxFitWidth, docxTypographicSpaces } from "./docx-pdf-font.js";
import { docxFitSpacing, sameDocxRunProperties } from "./docx-run-size.js";
import { noRunBorder, packRunBorder, unpackRunBorder, docxRunBorderXml, sameRunBorder, runBorderLines, docxStoryBorderLines } from "./docx-run-border.js";
import type { DocxRunBorder } from "./docx-run-border.js";
import { docxShadowColor, docxUnderlineShadow } from "./docx-shadow.js";
import {docxReliefUnderline} from "./docx-emboss.js";
import { drawOutlinedText } from "./docx-text-outline.js";
import { docxScript, docxPosition } from "./docx-font-height.js";
import type { DocxLineSpacing } from "./docx-line-spacing.js";
import { continuesRunKerning, runKerning } from "./pptx-kerning.js";
import { htmlTableWidths } from "./html-table-widths.js";
import { htmlTableBorderLines } from "./html-table-border.js";
import { createTrueTypeFontHandle } from "@poe-code/pdf-ast";
import { DocxStoryLines, type StoryBidiStyle } from "./docx-stories.js";
import type { FootnoteLine } from "./docx-footnotes.js";
import { docxMathSymbolFont } from "./docx-math-font.js";
import {docxTextAlignmentRise} from "./docx-text-alignment.js";
import { docxShadowOffset, docxEmphasisMetrics, docxEmphasisPath, docxFontAscent, docxFontDescent, docxHighlightMetrics, docxFontHeight, docxParagraphAscent, docxDoubleUnderline, docxDoubleStrike, docxSingleStrike, docxFontStrike, docxSingleOverline, docxDoubleOverline, docxSingleUnderline, rtfSuperscript, rtfSubscript } from "./docx-font-height.js";
import { docxCellDirection } from "./docx-cell-direction.js";
import { docxTableProperties } from "./docx-table-properties.js";
import { docxEmbeddedFont, docxPdfFont } from "./docx-pdf-font.js";
import {docxCellVerticalOffset, type DocxCellVertical} from "./docx-cell-vertical.js";
import {DocxCellLines, docxCellAlignmentOffset, docxCellMargin} from "./docx-cell-lines.js";
import { odtPdfBlocks } from "./odt-blocks.js";
import {odtTextAlignment} from "./odt-text-alignment.js";
import { docxCellParagraphs, DocxCellRows } from "./docx-cell.js";
import { type DocxDocumentField, DocxBodyFields, docxBodyField, docxStyleReferenceInstruction, docxConditionalInstruction, docxPageField, docxPageInstruction, docxArithmeticInstruction, docxAskInstruction, docxSetInstruction } from "./docx-body-fields.js";
import { formatCounter, formatDocxCounter } from "./retained-docx-numbering.js";
import { docxNumbering } from "./docx-numbering.js";
import { docxOutline } from "./docx-outline.js";
import { PdfOutline } from "./pdf-outline.js";
import { PdfParagraphTags, useTaggedPdf } from "./pdf-tags.js";
import { docxPageEdges, docxPageBorder, docxPageBorderMargins, docxPageBorderPaint, validateDocxPageBorders, type DocxPageBorders } from "./docx-page-borders.js";
import { docxParagraphBorder, docxParagraphBorderPaint } from "./docx-paragraph-borders.js";
import { docxTableBorder, docxTableBorderLines, resolveDocxTableBorder } from "./docx-table-borders.js";
import { DocxTableWidths } from "./docx-table-widths.js";
import { docxExactRowHeight } from "./docx-row-height.js";
import { isBinaryWordInput } from "./binary-word.js";
import { DocxRunFonts, docxRunFont, docxFontName, type DocxFontFamily } from "./docx-run-font.js";
import { docxParagraphProperties } from "./docx-paragraph-properties.js";
import { docxStyleFonts } from "./docx-style-fonts.js";
import { nextDocxTab, docxTabLeader, docxTabLeaderSpacing, docxNumberingTabUnderlineWidth, type DocxTabStop } from "./docx-tab-stops.js";
import { docxIndent } from "./docx-indent.js";
import { docxLineSpacing, docxLineAdvance, docxCompressedLineMetrics } from "./docx-line-spacing.js";
import { docxParagraphSpacing } from "./docx-paragraph-spacing.js";
import { docxRunUnderline, docxRunUnderlineColor, docxPatternUnderline, drawDocxPatternUnderline, patternUnderlineRanges, wordUnderlineRanges, docxScriptUnderlineWidth } from "./docx-underline.js";
import { docxDisplayUppercase, docxSmallCaps } from "./docx-small-caps.js";
import { docxPortionTracking, docxTextTracking, docxCharacterSpacing, docxRunSize, docxRunWidth, docxRunPosition } from "./docx-run-size.js";
import { docxColumnTextWidth, wrapDocxColumnText } from "./docx-columns.js";
import { docxMathBox, docxMathFont, docxMathSize, docxMathRise, type DocxMathBox } from "./docx-math.js";
import { docxHighlightBounds, docxRunHighlight, docxNoteHighlightColors } from "./docx-highlight.js";
import { docxRunStrike } from "./docx-strike.js";
import { docxRunColor, docxRunTextColor } from "./docx-color.js";
import { docxCellTextColor, docxShading } from "./docx-shading.js";
import {readFuseFile,writeFuseFile,mkdirFusePath,statFusePath} from "@poe-code/safe-fs/runtime-core";
import { applyPdfFilter } from "./pdf-filter.js";
import { decodeXlsxString } from "@poe-code/spreadsheet-engine/codecs/xlsx-strings";
import type { CellValue } from "@poe-code/spreadsheet-engine";
import { calculateMissingXlsxFormulas } from "./xlsx-formulas.js";
import { docxImageCropEdges, docxImagePdfCrop } from "./docx-image-crop.js";
import { docxImageAnchor } from "./docx-image-anchor.js";
import { docxImageFlip } from "./docx-image-flip.js";
import { docxDefaultInlineDistance, docxImageDimension } from "./docx-image-size.js";
import { docxImageRotation, docxImageRotationMatrix, docxInlineImageMargins } from "./docx-image-rotation.js";
import { pictureOpacity } from "./pdf-image-opacity.js";
import { docxImageOpacity } from "./docx-image-opacity.js";
import { docxNoteSymbol, type DocxNoteLabel, formatNoteCounter, docxNoteSeparator, docxFootnoteParagraph, footnoteHeight, footnoteBaselines, validateNoteComplexProperty, validateNoteSetting, validateNoteElement, validateNotePictureElement } from "./docx-footnotes.js";
import { DocxStoryContent, parseDocxStories, docxStoryMargin, docxStoryTarget, docxStoryLayout, type DocxStories } from "./docx-stories.js";
import { docxPageBackground } from "./docx-page-background.js";
import { docxPdfPageGeometry, sameDocxPageSize, docxPageSizeStartsPage, type DocxPageSize, docxPageDimension, docxPageSizes } from "./docx-page-size.js";
import {docxDuotoneImage} from "./docx-image-duotone.js";
import {docxColorReplacementImage} from "./docx-image-color-replacement.js";
import { decodeJpegImage, decodePngImage } from "@poe-code/image-ast";
import { csvFormulaCell, calculateCsvFormulas } from "./csv-formulas.js";
import { isCsvNumber } from "./csv-number.js";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { xlsxSheets, xlsxHtmlIndex, xlsxHtmlRows } from "./xlsx-sheets.js";
import { xlsxDisplayText, xlsxDateSerial } from "./xlsx-dates.js";
import { xlsxMetadata, xlsxDocumentPrefix, xlsxDocumentSuffix } from "./xlsx-parts.js";
import { docxMetadata, docxTabMetadata, docxRecordChanges, docxDocumentPrefix, docxDocumentSuffix, docxParagraphMark, docxInlinePicture, isWordPackage, wordMainContentTypes } from "./docx-parts.js";
import { rtfDocxStories } from "./rtf-docx-stories.js";
import { plainTextDecoder, plainTextTabStops, plainTextStories } from "./retained-plain.js";
import { tryRetainedTextConversion } from "./retained-conversion.js";
import { docxFontFamilies } from "./docx-run-font.js";
import { rtfPictureHex, rtfPictureSize } from "./rtf-picture.js";
import {rtfLanguages} from "./rtf-languages.js";
import {rtfParagraphBox, rtfParagraphBordersXml} from "./rtf-paragraph-borders.js";
import {paragraphDoubleBorderLines} from "./paragraph-double-border.js";
import {paragraphBorderWidth, paragraphBeveledBorderLines} from "./paragraph-beveled-border.js";
import { rtfTextSteps, type RtfTextStep } from "./rtf-text.js";
import {docxNotesMetadata, docxNotesPrefix, rtfDocxNote} from "./rtf-docx-notes.js";
import {rtfHtmlNote} from "./rtf-html-notes.js";
import {htmlNoteAnchor} from "./html-note.js";
import {htmlPdfNotes} from "./html-pdf-notes.js";
import {htmlNoteElements} from "./html-note-import.js";
import {parse as parseHtml} from "parse5";
import { catRetainedText } from "./retained-text.js";
import { renderHtmlSvg } from "./html-image.js";
import {htmlOdtNotes} from "./html-odt-notes.js";
import { parseHtmlBlocks, escapeHtmlText, type DocBlock } from "./html.js";
import { parseMarkdownTableRows } from "./text-table.js";
import { yieldTurn } from "safe-bash-contracts/yield";
import { createMemoryFuseFileSystem, resolvePath } from "@poe-code/safe-fs/core";
import { convertCsvSheets } from "./csv-sheets.js";
import { convertSpreadsheet } from "./spreadsheet.js";
import { starCalcCsvOptions, starCalcCsvEncoder, starCalcCsvMarker } from "./starcalc-csv.js";
import { PdfDocument, rgb, dictGet, dictSet, cosName, cosArray, cosNumber, cosDict, cosString, cosHexString, encodeWinAnsiBytes, encodeWinAnsiChar, type PdfPage, type PdfContentNode, type PdfFontHandle, type PdfRgbColor } from "@poe-code/pdf-ast";

export * from "./command.js";
import { resolveLimits } from "./command.js";
import type { SofficeCliResult } from "./command.js";
import { parseSofficeArguments } from "./arguments.js";

export { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";

function unescapeXml(str: string): string {
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function documentMetadata(metadata: Uint8Array | undefined, odt = false): {title: string; author: string; subject: string; keywords: string} {
  let title: string | undefined, author: string | undefined, subject: string | undefined, keywords: string | undefined;
  if (metadata) for (const element of pptxElements(parseXml(new TextDecoder().decode(metadata)), "title", "subject", odt ? "keyword" : "keywords", odt ? "initial-creator" : "creator")) {
    if (element.localName === "title" && element.namespace === "http://purl.org/dc/elements/1.1/") title ??= element.text;
    else if (element.localName === "subject" && element.namespace === "http://purl.org/dc/elements/1.1/") subject ??= element.text;
    else if (element.localName === (odt ? "keyword" : "keywords") && element.namespace === (odt ? "urn:oasis:names:tc:opendocument:xmlns:meta:1.0" : "http://schemas.openxmlformats.org/package/2006/metadata/core-properties")) {
      if (odt) keywords = keywords === undefined ? element.text : keywords + ", " + element.text;
      else if (keywords === undefined) {
        keywords = "";
        let delimiter = false;
        for (const character of element.text) {
          const nextDelimiter = " ,;:\t".includes(character);
          if (nextDelimiter) {
            if (!delimiter) keywords += ", ";
          } else keywords += character;
          delimiter = nextDelimiter;
        }
      }
    }
    else if (element.localName === (odt ? "initial-creator" : "creator") && element.namespace === (odt ? "urn:oasis:names:tc:opendocument:xmlns:meta:1.0" : "http://purl.org/dc/elements/1.1/")) author ??= element.text;
  }
  return {title: title ?? "", author: author ?? "", subject: subject ?? "", keywords: keywords ?? ""};
}

function parseDocxBlocks(zipBytes: Uint8Array, outputFormat: "pdf" | "doc" | "txt" | "html" | undefined, inputPath?: string, footnoteNumbers?: ReadonlyMap<number, number>, notePageCount = 1, statistics?: {words: number; characters: number}): { title: string; author: string; subject: string; keywords: string; addParaTableSpacing: boolean; bodyTextOriginOffset: number; renumberFootnotes?: ((numbers: ReadonlyMap<number, number>, pageCount: number) => DocBlock[]) | undefined; blocks: DocBlock[]; width: number; height: number; pageWidthTwips: number; pageBackground?: string | undefined; stories?: DocxStories[] | undefined; word97Header?: Word97Story | undefined; word97Footer?: Word97Story | undefined; pageBorders?: (DocxPageBorders | undefined)[] | undefined } {
  const pdf = outputFormat === "pdf";
  let hasStatistics = false;
  const entries = readZipArchiveEntries(zipBytes);
  const docXmlBytes = entries.get("word/document.xml");
  if (!docXmlBytes) throw new Error("Invalid Word package: missing word/document.xml");
  const contentTypes = entries.get("[Content_Types].xml");
  if (contentTypes) {
    const types = parseXml(new TextDecoder().decode(contentTypes));
    const main = types.children.filter(child => child.localName === "Override" && child.namespace === types.namespace &&
      child.attributes.some(attr => attr.name === "PartName" && attr.value === "/word/document.xml"));
    if (types.localName !== "Types" || types.namespace !== "http://schemas.openxmlformats.org/package/2006/content-types" ||
        main.length !== 1 || !wordMainContentTypes.includes(main[0]!.attributes.find(attr => attr.name === "ContentType")?.value ?? ""))
      throw new Error("Invalid Word package: invalid main content type");
    const document = parseXml(new TextDecoder().decode(docXmlBytes));
    if (document.localName !== "document" || !document.children.some(child => child.localName === "body" && child.namespace === document.namespace))
      throw new Error("Invalid Word package: invalid word/document.xml");
  }
  const relTargets = new Map<string, string>(), hyperlinks = new Map<string, string>();
  let fontTheme: Uint8Array | undefined, commentsPart: Uint8Array | undefined;
  const relBytes = entries.get("word/_rels/document.xml.rels");
  if (relBytes) {
    const relXml = new TextDecoder().decode(relBytes);
    const root = parseXml(`<root>${relXml.startsWith("<?xml") ? relXml.slice(relXml.indexOf("?>") + 2) : relXml}</root>`);
    for (const rel of pptxElements(root, "Relationship")) {
      const attribute = (name: string) => rel.attributes.find(attr => attr.localName === name)?.value;
      const id = attribute("Id"), target = attribute("Target");
      if (!id || !target) continue;
      if (attribute("TargetMode") === "External" && attribute("Type")?.endsWith("/hyperlink")) hyperlinks.set(id, pdf && inputPath ? resolveDocxLinkSync(target, inputPath) : target);
      let first = 0;
      while (target[first] === "/") first++;
      const rawTarget = target.slice(first);
      if (outputFormat === "doc" && attribute("TargetMode") === "External" && attribute("Type")?.endsWith("/image"))
        throw new Error("DOC export requires embedded inline PNG pictures");
      relTargets.set(id, rawTarget.startsWith("../") ? rawTarget.slice(3) : rawTarget.startsWith("word/") ? rawTarget : `word/${rawTarget}`);
      if (pdf && attribute("Type")?.endsWith("/comments") && attribute("TargetMode") !== "External")
        commentsPart = entries.get(docxStoryTarget("comments", attribute("Type"), target, attribute("TargetMode"))!);
      if (pdf && attribute("Type")?.endsWith("/theme")) {
        if (attribute("TargetMode") === "External" || fontTheme) throw new Error("Unsupported DOCX run font theme relationship");
        fontTheme = entries.get(relTargets.get(id)!);
      }
    }
  }
  const headingStyleIds = new Set<string>(["title", "subtitle"]);
  const stylesBytes = entries.get("word/styles.xml");
  if (stylesBytes) {
    const stylesXml = new TextDecoder().decode(stylesBytes);
    for (const st of stylesXml.matchAll(/<((?:[A-Za-z0-9_-]+:)?style)\b([^>]*?)>([\s\S]*?)<\/\1>/g)) {
      const idMatch = /\b(?:[A-Za-z0-9_-]+:)?styleId="([^"]+)"/.exec(st[2] ?? "");
      const nameMatch = /<(?:[A-Za-z0-9_-]+:)?name\b[^>]*?\b(?:[A-Za-z0-9_-]+:)?val="([^"]+)"/.exec(st[3] ?? "");
      const styleId = idMatch?.[1] ?? "";
      const styleName = (nameMatch?.[1] ?? "").toLowerCase();
      if (
        styleId &&
        styleId.toLowerCase() !== "normal" &&
        (styleName.startsWith("heading") ||
          styleName.includes("section") ||
          styleName === "title" ||
          styleName === "subtitle" ||
          /^heading/i.test(styleId) ||
          /^title$/i.test(styleId))
      ) {
        headingStyleIds.add(styleId.toLowerCase());
      }
    }
  }
  const styleRoot = stylesBytes ? parseXml(new TextDecoder().decode(stylesBytes)) : undefined;
  const numberingBytes = pdf || outputFormat === "doc" || outputFormat === "txt" ? entries.get("word/numbering.xml") : undefined;
  const listMarker = numberingBytes ? docxNumbering(parseXml(new TextDecoder().decode(numberingBytes)), styleRoot) : undefined;
  const outlineLevel = docxOutline(styleRoot);
  const fonts = pdf ? new DocxRunFonts(styleRoot, fontTheme ? parseXml(new TextDecoder().decode(fontTheme)) : undefined, true) : undefined;
  const source = new TextDecoder().decode(docXmlBytes);
  const root = parseXml(`<root xmlns:w="w" xmlns:wp="wp" xmlns:a="a" xmlns:r="r">${source.startsWith('<?xml') ? source.slice(source.indexOf('?>') + 2) : source}</root>`);
  const attribute = (element: XmlElement, name: string) => element.attributes.find(attr => attr.namespace !== "http://www.w3.org/2000/xmlns/" && attr.localName === name)?.value;
  const comments = new Map<string, Omit<NonNullable<DocBlock["comments"]>[number], "offset">>();
  const commentEnds = new Set<string>();
  if (commentsPart) {
    for (const end of pptxElements(root, "commentRangeEnd")) commentEnds.add(attribute(end, "id") ?? "");
    for (const comment of pptxElements(parseXml(new TextDecoder().decode(commentsPart)), "comment")) {
      const paragraphs: string[] = [];
      for (const paragraph of pptxElements(comment, "p")) {
        let text = "";
        for (const part of pptxElements(paragraph, "t", "tab", "br", "cr"))
          text += part.localName === "t" ? part.text : part.localName === "tab" ? "\t" : "\n";
        paragraphs.push(text);
      }
      let date = attribute(comment, "date") ?? "";
      if (date.length && date.length <= 64) {
        const value = new Date(date);
        if (Number.isFinite(value.getTime())) {
          const iso = value.toISOString();
          date = `D:${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
        }
      }
      comments.set(attribute(comment, "id") ?? "", {contents: paragraphs.join("\n"), author: attribute(comment, "author") ?? "", date});
    }
  }
  // Retain XML ownership before cell merging moves paragraphs. Any ancestor can
  // set xml:space, including nested tables and inline containers such as hyperlinks.
  const preservedText = new WeakSet<XmlElement>();
  if (pdf) {
    const pending = [{node: root, preserve: false}];
    while (pending.length) {
      const current = pending.pop()!, node = current.node;
      const space = node.attributes.find(attribute => attribute.name === "xml:space")?.value;
      const preserve = space === "preserve" || space !== "default" && current.preserve;
      if (node.localName === "t" && preserve) preservedText.add(node);
      for (const child of node.children) pending.push({node: child, preserve});
    }
  }
  // Normalize legacy horizontal groups only in the PDF view, never in package bytes.
  if (pdf) for (const row of pptxElements(root, "tr")) {
    let first: XmlElement | undefined, span = 0;
    const cells = row.children.filter(cell => {
      if (cell.localName !== "tc") return true;
      const properties = cell.children.find(child => child.localName === "tcPr");
      const merge = properties?.children.find(child => child.localName === "hMerge");
      const value = merge && attribute(merge, "val");
      const grid = properties?.children.find(child => child.localName === "gridSpan");
      const count = Number(grid && attribute(grid, "val"));
      const occupied = Number.isSafeInteger(count) && count > 1 ? count : 1;
      if (first && merge && (value === undefined || value === "continue")) {
        span += occupied;
        const firstProperties = first.children.find(child => child.localName === "tcPr")!;
        const previousSpan = firstProperties.children.findIndex(child => child.localName === "gridSpan");
        if (previousSpan >= 0) firstProperties.children.splice(previousSpan, 1);
        firstProperties.children.push(parseXml(`<w:gridSpan xmlns:w="w" w:val="${span}"/>`));
        const content = cell.children.filter(child => child.localName !== "tcPr");
        const empty = content.length === 1 && content[0]!.localName === "p" &&
          ![...pptxElements(content[0]!, "r")].some(run => run.children.some(part =>
            part.localName !== "rPr" && (part.localName !== "t" || part.text.length > 0)));
        if (!empty) first.children.push(...content);
        return false;
      }
      first = value === "restart" ? cell : undefined;
      span = occupied;
      return true;
    });
    row.children.splice(0, row.children.length, ...cells);
  }
  const settings = entries.get("word/settings.xml");
  const settingsRoot = settings ? parseXml(new TextDecoder().decode(settings)) : undefined;
  const defaultTab = settingsRoot && [...pptxElements(settingsRoot, "defaultTabStop")][0];
  const defaultTabTwips = Number(defaultTab?.attributes.find(attribute => attribute.localName === "val")?.value);
  // Without a settings part, the qualified Matbee Writer profile retains its 709-twip preference.
  const defaultTabStop = Number.isSafeInteger(defaultTabTwips) && defaultTabTwips > 0 ? defaultTabTwips / 20 : settings ? 36 : 709 / 20;
  const shiftReturn = settingsRoot && [...pptxElements(settingsRoot, "compat")].flatMap(compat => compat.children).find(child => child.localName === "doNotExpandShiftReturn");
  const doNotExpandShiftReturn = !!shiftReturn && [undefined, "1", "true", "on"].includes(shiftReturn.attributes.find(attribute => attribute.localName === "val")?.value);
  const compatibility = settingsRoot && [...pptxElements(settingsRoot, "compatSetting")].find(element =>
    element.attributes.some(attribute => attribute.localName === "name" && attribute.value === "compatibilityMode") &&
    element.attributes.some(attribute => attribute.localName === "uri" && attribute.value === "http://schemas.microsoft.com/office/word"));
  const justifyLinesWithShrinking = Number(compatibility?.attributes.find(attribute => attribute.localName === "val")?.value) >= 15;
  const sizeCompatibility = settingsRoot && [...pptxElements(settingsRoot, "compatSetting")].find(element =>
    element.attributes.some(attribute => attribute.localName === "name" && attribute.value === "overrideTableStyleFontSizeAndJustification") &&
    element.attributes.some(attribute => attribute.localName === "uri" && attribute.value === "http://schemas.microsoft.com/office/word"));
  const overrideTableStyle = ["1", "true", "on"].includes(sizeCompatibility?.attributes.find(attribute => attribute.localName === "val")?.value ?? "");
  const autoSpacing = settingsRoot && [...pptxElements(settingsRoot, "compat")].flatMap(compat => compat.children).find(child => child.localName === "doNotUseHTMLParagraphAutoSpacing");
  const doNotUseHTMLParagraphAutoSpacing = !!autoSpacing && [undefined, "1", "true", "on"].includes(autoSpacing.attributes.find(attribute => attribute.localName === "val")?.value);
  const styleFonts = docxStyleFonts(stylesBytes, pdf, overrideTableStyle);
  if (pdf) {
    const discarded = new Map<XmlElement, XmlElement>();
    const pending = [{node: root, parent: root}];
    let hasBlock = false, hiddenParagraph: XmlElement | undefined;
    while (pending.length) {
      const {node, parent} = pending.pop()!;
      if (node.localName === "tbl") { hasBlock = true; continue; }
      if (node.localName !== "p") {
        if (node.localName !== "sectPr") pending.push(...[...node.children].reverse().map(child => ({node: child, parent: node})));
        continue;
      }
      let hidden = false, visible = false;
      for (const run of pptxElements(node, "r")) {
        if (styleFonts(node, run).hidden) hidden = true;
        else visible ||= run.children.some(child => child.localName !== "rPr" && child.localName !== "delText" && (child.localName !== "t" || child.text.length > 0));
      }
      // Preserve section anchors while collapsing ordinary hidden-only paragraphs.
      if (node.children.find(child => child.localName === "pPr")?.children.some(child => child.localName === "sectPr")) {
        hasBlock = false; hiddenParagraph = undefined;
      } else if (hidden && !visible) { discarded.set(node, parent); hiddenParagraph = node; }
      else hasBlock = true;
    }
    if (!hasBlock && hiddenParagraph) discarded.delete(hiddenParagraph);
    for (const [paragraph, parent] of discarded) parent.children.splice(parent.children.indexOf(paragraph), 1);
  }
  let styleReference: ReturnType<typeof docxStyleReferences> | undefined;
  const paragraphProperties = docxParagraphProperties(styleRoot, root, pdf, overrideTableStyle, doNotUseHTMLParagraphAutoSpacing);
  const tableProperties = docxTableProperties(styleRoot, Number(compatibility ? compatibility.attributes.find(attribute => attribute.localName === "val")?.value : 0));
  if (pdf && !pptxElements(root, "chart").next().done)
    throw new Error("DOCX chart PDF conversion requires the asynchronous runSofficeCli API");
  const background = root.children.find(child => child.localName === "document")?.children.find(child => child.localName === "background");
  const displayBackground = settingsRoot && pptxElements(settingsRoot, "displayBackgroundShape").next().value;
  const pageBackground = pdf && displayBackground && [undefined, "1", "true", "on"].includes(attribute(displayBackground, "val")) ? docxPageBackground(background && attribute(background, "color")) : undefined;
  const gridStyles = styleRoot ? [...pptxElements(styleRoot, "style")] : [];
  let gridStyle = gridStyles.find(style => attribute(style, "type") === "paragraph" && ["1", "true", "on"].includes(attribute(style, "default") ?? ""));
  let gridSize: string | undefined;
  const gridParents = new Set<XmlElement>();
  while (gridStyle && !gridParents.has(gridStyle)) {
    gridParents.add(gridStyle);
    const size = gridStyle.children.find(child => child.localName === "rPr")?.children.find(child => child.localName === "sz");
    gridSize ??= size && attribute(size, "val");
    const parent = gridStyle.children.find(child => child.localName === "basedOn");
    gridStyle = parent ? gridStyles.find(style => attribute(style, "styleId") === attribute(parent, "val")) : undefined;
  }
  const defaultGridSize = styleRoot && [...pptxElements(styleRoot, "rPrDefault")][0]?.children.find(child => child.localName === "rPr")?.children.find(child => child.localName === "sz");
  gridSize ??= defaultGridSize && attribute(defaultGridSize, "val");
  const pageSizes = docxPageSizes(root, gridSize ? docxRunSize(gridSize) : 12);
  const section = [...pptxElements(root, "sectPr")][0];
  const size = section?.children.find(child => child.localName === "pgSz");
  const authoredWidth = size && attribute(size, "w");
  const width = docxPageDimension(authoredWidth, 612);
  const height = docxPageDimension(size && attribute(size, "h"), 792);
  const stories = pdf ? parseDocxStories(root, entries, width, height) : undefined;
  const sections = [...pptxElements(root, "sectPr")];
  const word97Notes = outputFormat === "doc" ? docxWord97Footnotes([...pptxElements(root, "footnoteReference")], sections, entries) : undefined;
  const word97EndnoteBlocks = outputFormat === "doc" ? docxWord97Endnotes([...pptxElements(root, "endnoteReference")], sections, entries) : undefined;
  const word97Annotation = outputFormat === "doc" ? docxWord97Comment(root, entries) : undefined;
  let word97CommentHandled = false;
  const word97Header = outputFormat === "doc" ? docxWord97Story(sections, entries, "header") : undefined;
  const word97Footer = outputFormat === "doc" ? docxWord97Story(sections, entries, "footer") : undefined;
  const pageBorders: (DocxPageBorders | undefined)[] = [];
  if (pdf) {
    if (sections.length > 1 && sections.some(section => section.children.some(child => child.localName === "pgBorders")) && sections.some(section => {
      const type = section.children.find(child => child.localName === "type");
      return type && ![undefined, "nextPage"].includes(attribute(type, "val"));
    })) throw new Error("Unsupported DOCX page borders: sections must use nextPage");
    for (const [index, section] of sections.entries()) for (const border of section.children.filter(child => child.localName === "pgBorders")) {
      if (pageBorders[index]) throw new Error("Invalid duplicate DOCX page borders");
      const borders: DocxPageBorders = {offsetFrom: validateDocxPageBorders(attribute(border, "offsetFrom"), attribute(border, "display"))};
      for (const edge of docxPageEdges) {
        const sides = border.children.filter(child => child.localName === edge);
        if (sides.length > 1) throw new Error("Invalid duplicate DOCX page border");
        const side = sides[0];
        if (!side) continue;
        const paint = docxPageBorder(attribute(side, "val"), attribute(side, "sz"), attribute(side, "color"), attribute(side, "space"), attribute(side, "shadow"));
        if (paint) borders[edge] = paint;
      }
      pageBorders[index] = borders;
    }
  }
  if (pageBorders.length) {
    for (const size of new Set(pageSizes.values())) docxPageBorderMargins(size.margins, pageBorders[size.sectionIndex ?? 0]);
    stories?.forEach((story, index) => docxPageBorderMargins(story.margins, pageBorders[index]));
  }
  let contentWidth = docxStoryLayout(width, height, stories?.[0]).contentWidth;
  const endnotes: DocBlock[] = [], sectionEndnotes: DocBlock[] = [];
  let sectionIndex = 0;
  const endnotePosition = (owner: XmlElement | undefined) => owner?.children.find(child => child.localName === "endnotePr")?.children.find(child => child.localName === "pos");
  const defaultEndnotePosition = settingsRoot && endnotePosition(settingsRoot);
  const htmlNotes = new Map<string, NonNullable<NonNullable<DocBlock["styles"]>[number]["htmlNote"]>>();
  const resolveNotes = new Map<string, (reference: XmlElement, customMark?: DocxNoteLabel) => string>();
  let renumberFootnotes: ((numbers: ReadonlyMap<number, number>, pageCount: number) => DocBlock[]) | undefined;
  let remainingNotes = 0, pendingFootnotes: FootnoteLine<Uint8Array>[] = [];
  let noteSeparatorHeight = 0;
  for (const kind of ["footnote", "endnote"] as const) {
    if (outputFormat === "txt") {
      let count = 0;
      const used = new Map<string, string>();
      resolveNotes.set(`${kind}Reference`, reference => {
        if (["1", "true", "on"].includes(attribute(reference, "customMarkFollows") ?? "")) return "";
        const id = attribute(reference, "id") ?? "", previous = used.get(id);
        if (previous !== undefined) return previous;
        let start = 1, format = kind === "endnote" ? "lowerRoman" : "decimal";
        for (const owner of [settingsRoot, sections[sectionIndex]]) {
          const properties = owner?.children.find(child => child.localName === `${kind}Pr`);
          for (const setting of properties?.children ?? []) {
            if (setting.localName !== "numStart" && setting.localName !== "numFmt") continue;
            const value = attribute(setting, "val");
            validateNoteSetting(setting.localName, value, kind);
            if (setting.localName === "numStart") start = Number(value);
            else if (owner !== settingsRoot || value !== "none") format = value!;
          }
        }
        const label = formatNoteCounter(start + count++, format);
        used.set(id, label);
        return label;
      });
    }
    const references = pdf || outputFormat === "html" ? [...pptxElements(root, `${kind}Reference`)] : [];
    if (!references.length) continue;
    if (pdf) {
      const defaultNoteFont = styleFonts(root, root);
      noteSeparatorHeight = docxLineAdvance(docxFontHeight(defaultNoteFont.size ?? 11, defaultNoteFont.bold, defaultNoteFont.italic, fonts?.resolve(root, root).fontFamily), undefined);
      remainingNotes += references.length;
    }
    const notes = new Map<string, XmlElement>(), usedNotes = new Map<string, string>();
    if (pdf && kind === "footnote" && sections.length > 1)
      throw new Error(`Unsupported DOCX ${kind}s in multiple sections`);
    for (const table of pdf ? pptxElements(root, "tbl") : [])
      if ([...pptxElements(table, `${kind}Reference`)].length) throw new Error(`Unsupported DOCX ${kind} in table`);
    for (const properties of [...pptxElements(root, `${kind}Pr`), ...(settingsRoot ? pptxElements(settingsRoot, `${kind}Pr`) : [])]) {
      for (const child of properties.children) validateNoteSetting(child.localName, attribute(child, "val"), kind);
    }
    const relationships = relBytes ? [...pptxElements(parseXml(new TextDecoder().decode(relBytes)), "Relationship")].filter(rel => (attribute(rel, "Type") ?? "").endsWith(`/${kind}s`)) : [];
    if (relationships.length !== 1) throw new Error(`Missing or invalid DOCX ${kind}s relationship`);
    const rel = relationships[0]!;
    const path = docxStoryTarget(`${kind}s`, attribute(rel, "Type"), attribute(rel, "Target"), attribute(rel, "TargetMode"));
    const bytes = entries.get(path);
    if (!bytes) throw new Error(`Missing referenced DOCX ${kind}s part`);
    const part = parseXml(new TextDecoder().decode(bytes));
    if (part.localName !== `${kind}s`) throw new Error(`Invalid DOCX ${kind}s part`);
    for (const note of part.children) {
      if (note.localName !== kind) throw new Error(`Invalid DOCX ${kind}s entry`);
      if (["separator", "continuationSeparator", "continuationNotice"].includes(attribute(note, "type") ?? "")) continue;
      const id = attribute(note, "id");
      if (!id || notes.has(id)) throw new Error(`Invalid duplicate DOCX ${kind} id`);
      notes.set(id, note);
    }
    if (outputFormat === "html") {
      resolveNotes.set(`${kind}Reference`, reference => {
        const id = attribute(reference, "id"), note = id ? notes.get(id) : undefined;
        if (!id || !note) throw new Error(`Missing referenced DOCX ${kind}`);
        if (usedNotes.has(id)) throw new Error(`Unsupported DOCX ${kind} reference`);
        const number = usedNotes.size + 1, label = formatNoteCounter(number, kind === "endnote" ? "lowerRoman" : "decimal");
        usedNotes.set(id, label);
        const paragraphs = [...pptxElements(note, "p")].map(paragraph => {
          let text = "";
          const visit = (element: XmlElement) => {
            if (element.localName === "t") text += element.text;
            else if (element.localName === "tab") text += "\t";
            else if (element.localName === "br" || element.localName === "cr") text += "\n";
            else if (element.localName === "noBreakHyphen") text += "\u2011";
            else if (element.localName === "softHyphen") text += "\u00ad";
            else for (const child of element.children) visit(child);
          };
          visit(paragraph);
          return text;
        });
        htmlNotes.set(`${kind}Reference:${label}`, {kind, number, paragraphs: paragraphs.length ? paragraphs : [""]});
        return label;
      });
      continue;
    }
    let automaticNotes = 0;
    resolveNotes.set(`${kind}Reference`, (reference, customMark) => {
      const id = attribute(reference, "id"), note = id ? notes.get(id) : undefined;
      if (!id || !note) throw new Error(`Missing referenced DOCX ${kind}`);
      const previous = usedNotes.get(id);
      if (kind === "footnote" && previous) throw new Error(`Unsupported DOCX ${kind} reference`);
      remainingNotes--;
      if (previous !== undefined) return previous;
      // The buffered parser uses the same style toggles and direct overrides as
      // the retained visibility filter. Prune hidden runs before validation.
      const visible = (element: XmlElement, paragraph?: XmlElement): boolean => {
        if (element.localName === "p") paragraph = element;
        if (element.localName === "r" && paragraph) {
          const style = styleFonts(paragraph, element);
          if (style.hidden) return false;
          const property = style.italicCs ? "iCs" : style.boldCs ? "bCs" : style.sizeCs !== undefined ? "szCs" : undefined;
          if (property) for (const text of pptxElements(element, "t")) validateNoteComplexProperty(text.text, kind, property);
        }
        let removed = false;
        for (let index = element.children.length - 1; index >= 0; index--) {
          if (!visible(element.children[index]!, paragraph)) {element.children.splice(index, 1); removed = true;}
        }
        return !(element.localName === "p" && removed && ![...pptxElements(element, "r")].some(run =>
          run.children.some(child => child.localName !== "rPr" && child.localName !== "delText" && (child.localName !== "t" || child.text.length))));
      };
      visible(note);
      const tableCells = new Map<XmlElement, FootnoteCell>();
      if (pdf && kind === "footnote") for (const table of note.children.filter(child => child.localName === "tbl")) {
        const properties = table.children.find(child => child.localName === "tblPr");
        const grid = table.children.find(child => child.localName === "tblGrid");
        const widths = grid?.children.map(col => docxStoryMargin(attribute(col, "w"), 0)) ?? [];
        const total = widths.reduce((sum, n) => sum + n, 0);
        const width = properties?.children.find(child => child.localName === "tblW");
        if (!widths.length || widths.some(n => n <= 10.8) || total > contentWidth || !width || attribute(width, "type") !== "dxa" || docxStoryMargin(attribute(width, "w"), 0) !== total) throw new Error("Invalid DOCX footnote table grid");
        const borders: import("./docx-table-borders.js").DocxTableBorders = {};
        for (const border of properties?.children.find(child => child.localName === "tblBorders")?.children ?? []) {
          if (!["top", "left", "bottom", "right", "insideH", "insideV"].includes(border.localName)) throw new Error("Unsupported DOCX footnote table border");
          borders[border.localName as "top"] = docxTableBorder(attribute(border, "val"), attribute(border, "sz"), attribute(border, "color"));
        }
        const validateTable = (element: XmlElement) => {
          if (element.localName === "p") return;
          if (!["tbl", "tblPr", "tblGrid", "tblW", "tblLayout", "tblBorders", "gridCol", "tr", "tc", "tcPr", "tcW", "top", "left", "bottom", "right", "insideH", "insideV"].includes(element.localName) || element !== table && element.localName === "tbl") throw new Error(`Unsupported DOCX footnote table content: ${element.localName}`);
          if (element.localName === "tblLayout" && attribute(element, "type") !== "fixed") throw new Error("Unsupported DOCX footnote table layout");
          for (const child of element.children) validateTable(child);
        };
        validateTable(table);
        const rows = table.children.filter(child => child.localName === "tr");
        if (!rows.length) throw new Error("Invalid DOCX footnote table row");
        for (const [row, element] of rows.entries()) {
          const cells = element.children.filter(child => child.localName === "tc");
          if (cells.length !== widths.length) throw new Error("Invalid DOCX footnote table row");
          for (const [column, cell] of cells.entries()) {
            const width = cell.children.find(child => child.localName === "tcPr")?.children.find(child => child.localName === "tcW");
            if (width && (attribute(width, "type") !== "dxa" || docxStoryMargin(attribute(width, "w"), 0) !== widths[column])) throw new Error("Invalid DOCX footnote table cell width");
            const paragraphs = cell.children.filter(child => child.localName === "p");
            if (!paragraphs.length) throw new Error("Invalid DOCX footnote table cell");
            for (const [index, p] of paragraphs.entries()) tableCells.set(p, {column, widths, borders, first: row === 0, last: row === rows.length - 1, end: index === paragraphs.length - 1});
          }
        }
      }
      const hasNotePageCount = pdf && docxNotePageCount(note, notePageCount);
      let markers = 0;
      const pictures = new Map<XmlElement, {image: Uint8Array; width: number; height: number; margins: {left: number; right: number}}>();
      const visit = (element: XmlElement, parent?: XmlElement) => {
        if (element.localName === "bookmarkStart" || element.localName === "bookmarkEnd") return;
        if (element.localName === "drawing" && pdf) {
          const validate = (element: XmlElement) => {
            validateNotePictureElement(element.localName, Object.fromEntries(element.attributes.map(attr => [attr.localName, attr.value])));
            for (const child of element.children) validate(child);
          };
          validate(element);
          const inline = [...pptxElements(element, "inline")], blips = [...pptxElements(element, "blip")];
          if (inline.length !== 1 || blips.length !== 1) throw new Error(`Unsupported DOCX ${kind} picture: expected one inline picture`);
          const id = attribute(blips[0]!, "embed");
          const relPath = path.slice(0, path.lastIndexOf("/") + 1) + "_rels/" + path.slice(path.lastIndexOf("/") + 1) + ".rels";
          const relBytes = entries.get(relPath);
          const relationships = relBytes ? [...pptxElements(parseXml(new TextDecoder().decode(relBytes)), "Relationship")].filter(rel => attribute(rel, "Id") === id) : [];
          if (!id || relationships.length !== 1) throw new Error(`Missing or invalid DOCX ${kind} image relationship`);
          const rel = relationships[0]!, target = docxStoryTarget("image", attribute(rel, "Type"), attribute(rel, "Target"), attribute(rel, "TargetMode"), path);
          const image = entries.get(target);
          if (!image) throw new Error(`Missing referenced DOCX ${kind} image`);
          if (![137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => image[index] === byte)) throw new Error(`Unsupported DOCX ${kind} picture: expected PNG`);
          const extent = pptxElements(element, "extent").next().value;
          pictures.set(element, {image, width: docxImageDimension(extent && attribute(extent, "cx"), 432), height: docxImageDimension(extent && attribute(extent, "cy"), 226.8),
            margins: {left: attribute(inline[0]!, "distL") === undefined ? docxDefaultInlineDistance : 0, right: attribute(inline[0]!, "distR") === undefined ? docxDefaultInlineDistance : 0}});
          return;
        }
        if (element.localName === "tbl" && tableCells.size) {
          for (const paragraph of pptxElements(element, "p")) visit(paragraph);
          return;
        }
        validateNoteElement(element.localName, kind, attribute(element, element.localName === "br" ? "type" : "val"));
        if (kind === "footnote" && element.localName === "spacing") for (const attr of element.attributes)
          if (!(parent?.localName === "rPr" ? ["val"] : ["before", "after", "line", "lineRule"]).includes(attr.localName) && attr.namespace !== "http://www.w3.org/2000/xmlns/") validateNoteElement(`spacing:${attr.localName}`, kind);
        if (element.localName === `${kind}Ref`) markers++;
        for (const child of element.children) visit(child, element);
      };
      visit(note);
      if (markers > 1) throw new Error(`Invalid DOCX ${kind} marker`);
      if (!markers) {
        const paragraph = pptxElements(note, "p").next().value;
        if (!paragraph) throw new Error(`Invalid DOCX ${kind} marker`);
        // Writer creates an automatic label even when the note omits its placeholder.
        paragraph.children.unshift(parseXml(`<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:${kind}Ref/></w:r>`));
      }
      const start = (owner: XmlElement | undefined) => owner?.children.find(child => child.localName === `${kind}Pr`)?.children.find(child => child.localName === "numStart");
      const startSetting = start(sections[sectionIndex]) ?? start(settingsRoot);
      let format = kind === "endnote" ? "lowerRoman" : "decimal";
      for (const owner of [settingsRoot, sections[sectionIndex]]) {
        const numbering = owner?.children.find(child => child.localName === `${kind}Pr`)?.children.find(child => child.localName === "numFmt");
        if (numbering && (owner !== settingsRoot || attribute(numbering, "val") !== "none")) format = attribute(numbering, "val")!;
      }
      const restart = (owner: XmlElement | undefined) => owner?.children.find(child => child.localName === `${kind}Pr`)?.children.find(child => child.localName === "numRestart");
      const restartSetting = restart(sections[sectionIndex]) ?? restart(settingsRoot);
      const eachPage = customMark === undefined && kind === "footnote" && !!restartSetting && attribute(restartSetting, "val") === "eachPage";
      const source = customMark === undefined ? automaticNotes++ : automaticNotes, startNumber = startSetting ? Number(attribute(startSetting, "val")) : 1;
      const number = eachPage ? footnoteNumbers?.get(source) ?? startNumber : source + startNumber;
      const marker = customMark?.text ?? formatNoteCounter(number, format), noteStart = pendingFootnotes.length;
      if (eachPage || hasNotePageCount) renumberFootnotes ??= (numbers, pageCount) => parseDocxBlocks(zipBytes, outputFormat, inputPath, numbers, pageCount).blocks;
      usedNotes.set(id, marker);
      let text = "";
      const placement = endnotePosition(sections[sectionIndex]) ?? defaultEndnotePosition;
      const destination = placement && attribute(placement, "val") === "sectEnd" ? sectionEndnotes : endnotes;
      const firstEndnote = destination.length;
      let labelStyle: NonNullable<DocBlock["styles"]>[number] | undefined;
      let styles: NonNullable<DocBlock["styles"]> = [];
      let noteLineSpacing: DocBlock["lineSpacing"];
      let paragraphFont: Pick<NonNullable<DocBlock["paragraphFont"]>, "size" | "bold" | "italic" | "fontFamily"> | undefined;
      let noteAlignment: DocBlock["alignment"];
      let noteDirection: DocBlock["direction"];
      let noteIndent: DocBlock["indent"];
      let noteTabStops: DocxTabStop[] = [];
      let portionBoundaries: number[] = [];
      const flush = (empty = false) => {
        if (text.trim() || empty) destination.push({kind: "paragraph", text, styles, portionBoundaries, endnoteSeparator: 0, ...(paragraphFont ? {paragraphFont} : {}), lineSpacing: noteLineSpacing, alignment: noteAlignment, direction: noteDirection, doNotExpandShiftReturn, indent: noteIndent,
          defaultTabStop, tabStops: noteTabStops});
        if (text.length && noteIndent) noteIndent = {...noteIndent, firstLine: 0};
        text = ""; styles = []; portionBoundaries = [];
      };
      let lines = kind === "footnote" ? new DocxStoryLines<Uint8Array>(contentWidth, height) : undefined;
      let rowCells: FootnoteLine<Uint8Array>[][] = [], firstParagraph = true;
      if (lines) { lines.roundFootnotePortions = true; lines.defaultTabStop = defaultTabStop; }
      try {
        for (const paragraph of pptxElements(note, "p")) {
          const cell = tableCells.get(paragraph);
          if (lines) {
            lines = new DocxStoryLines<Uint8Array>(cell ? cell.widths[cell.column]! - 10.8 : contentWidth, height);
            lines.roundFootnotePortions = true; lines.defaultTabStop = defaultTabStop;
          }
          const firstLine = lines?.lines.length ?? 0;
          const {spacing, alignment, direction, indent: indentation, tabStops} = paragraphProperties(paragraph);
          noteDirection = direction;
          const mark = paragraph.children.find(child => child.localName === "pPr") ?? paragraph;
          const inheritedMark = styleFonts(paragraph, mark);
          const directMark = mark.children.find(child => child.localName === "rPr")?.children.find(child => child.localName === "sz");
          paragraphFont = {size: directMark ? docxRunSize(attribute(directMark, "val") ?? "") : inheritedMark.size,
            bold: inheritedMark.bold, italic: inheritedMark.italic, fontFamily: fonts?.resolve(paragraph, mark).fontFamily};
          noteTabStops = tabStops;
          if (lines) lines.tabStops = tabStops;
          noteIndent = indentation ? docxIndent(indentation[0], indentation[1], indentation[2], indentation[3]) : undefined;
          lines?.setIndent(noteIndent);
          noteAlignment = alignment === "center" || alignment === "right" || alignment === "both" || alignment === "distribute" ? alignment : undefined;
          if (lines) { lines.direction = direction; lines.alignment = noteAlignment ?? "left"; lines.doNotExpandShiftReturn = doNotExpandShiftReturn; }
          if (lines && firstParagraph) {
            text = marker;
            for (const run of pptxElements(paragraph, "r")) {
              if (pptxElements(run, "footnoteRef").next().done) continue;
              const direct = run.children.find(child => child.localName === "rPr")?.children.find(child => child.localName === "sz");
              const inherited = styleFonts(paragraph, run);
              const size = !customMark && inherited.verticalAlign === "superscript" && inherited.noteLabelFonts[kind].size === undefined ? paragraphFont.size
                : direct ? docxRunSize(attribute(direct, "val") ?? "") : inherited.noteLabelFonts[kind].size ?? inherited.size;
              lines.addParagraphText(text, {noteLabel: true, fontFamilyCs: inherited.fontFamilyCs, sizeCs: inherited.sizeCs, boldCs: inherited.boldCs, italicCs: inherited.italicCs, autoKerning: inherited.autoKerning, highlight: inherited.highlight, ...inherited.noteLabelFonts[kind], color: run.children.find(child => child.localName === "rPr")?.children.some(child => child.localName === "color") ? inherited.color : inherited.noteLabelFonts[kind].color ?? inherited.color, strike: customMark || inherited.strike === "double" ? inherited.strike : inherited.noteLabelFonts[kind].strike, fontFamily: customMark?.fontFamily ?? fonts?.resolve(paragraph, run, undefined, kind).fontFamily, ...(size === undefined ? {} : {size})});
            }
          }
          noteLineSpacing = docxLineSpacing(spacing?.[2], spacing?.[3]);
          const before = paragraph.children.find(child => child.localName === "pPr")?.children.find(child => child.localName === "pageBreakBefore");
          if (kind === "endnote" && before && [undefined, "1", "true", "on"].includes(attribute(before, "val"))) {
            flush(); destination.push({kind: "pageBreakBefore"});
          }
          const first = destination.length;
          for (const {run, ruby} of docxRubyNoteRuns(paragraph)) {
            if (run.localName === "bookmarkStart" || run.localName === "bookmarkEnd") {lines?.endParagraphPortion(); if (kind === "endnote") portionBoundaries.push(text.length); continue;}
            const fontFamily = fonts?.resolve(paragraph, run).fontFamily;
            const direct = run.children.find(child => child.localName === "rPr")?.children.find(child => child.localName === "sz");
            const inherited = styleFonts(paragraph, run);
            const size = ruby?.size ?? (direct ? docxRunSize(attribute(direct, "val") ?? "") : inherited.size);
            const directPosition = run.children.find(child => child.localName === "rPr")?.children.find(child => child.localName === "position");
            const position = directPosition ? docxRunPosition(attribute(directPosition, "val") ?? "") : undefined;
            // Endnotes enter body layout: preserve the source size and alignment until measurement.
            const runMetrics = {ruby, shadingNone: inherited.shadingNone, characterStyle: inherited.characterStyle, combineBrackets: inherited.combineBrackets, combine: inherited.combine, rotation: inherited.rotation, underlineColor: inherited.underlineColor, autoKerning: inherited.autoKerning, sizeCs: inherited.sizeCs, fontFamilyCs: inherited.fontFamilyCs, boldCs: inherited.boldCs, italicCs: inherited.italicCs, border: inherited.border?.style === "thick" || inherited.border?.style === "dotDotDash" || inherited.border?.style === "dotDash" ? undefined : inherited.border, imprint: inherited.imprint, emboss: inherited.emboss, shadow: inherited.shadow, emphasis: inherited.emphasis, outline: inherited.outline, horizontalScale: inherited.horizontalScale, characterSpacing: inherited.characterSpacing, ...(position !== undefined ? position ? {position, baselineRise: docxPosition(position, size ?? (lines ? 11 : 12), inherited.bold, inherited.italic, fontFamily).baselineRise} : {} : inherited.verticalAlign ? lines ? {escapementSize: size ?? 11, ...docxScript(size ?? 11, inherited.verticalAlign, inherited.bold, inherited.italic, fontFamily, inherited.emphasis)} : {size: size ?? 12, verticalAlign: inherited.verticalAlign} : {})};
            const underline = inherited.underline;
            const highlight = inherited.highlight || inherited.shading;
            for (const node of run.children) {
              const picture = pictures.get(node);
              if (picture) {
                if (lines) lines.addParagraphImage(picture.image, picture.width, picture.height, picture.margins);
                else {
                  styles.push({start: text.length, end: text.length + 1, bold: false, italic: false, image: {bytes: picture.image, width: picture.width, height: picture.height, margins: picture.margins}});
                  text += "\ufffc";
                }
                continue;
              }
              if (kind === "endnote" && node.localName === "endnoteRef") {
                labelStyle = {noteLabel: true, start: 0, end: marker.length, highlight, ...inherited.noteLabelFonts[kind], color: run.children.find(child => child.localName === "rPr")?.children.some(child => child.localName === "color") ? inherited.color : inherited.noteLabelFonts[kind].color ?? inherited.color, strike: customMark || inherited.strike === "double" ? inherited.strike : inherited.noteLabelFonts[kind].strike, fontFamily: customMark?.fontFamily ?? fonts?.resolve(paragraph, run, undefined, kind).fontFamily, size: direct ? size : inherited.noteLabelFonts[kind].size ?? size, ...runMetrics,
                  ...(inherited.verticalAlign === "superscript" && inherited.noteLabelFonts[kind].size === undefined ? {size: paragraphFont?.size, verticalAlign: undefined} : {})};
                continue;
              }
              if (kind === "endnote" && node.localName === "br" && attribute(node, "type") === "page") { flush(); destination.push({kind: "pageBreak"}); continue; }
              if (node.localName === "br" || node.localName === "cr") {
                styles.push({start: text.length, end: text.length + 1, bold: inherited.bold, italic: inherited.italic, strike: inherited.strike, fontFamily, size, ...runMetrics, underline, highlight, color: inherited.color});
                text += "\n"; lines?.addParagraphText("\n", {bold: inherited.bold, italic: inherited.italic, strike: inherited.strike, fontFamily, color: inherited.color, highlight, underline, ...(size === undefined ? {} : {size}), ...runMetrics});
                continue;
              }
              if (node.localName === "tab") {
                styles.push({start: text.length, end: text.length + 1, bold: inherited.bold, italic: inherited.italic, fontFamily, size, ...runMetrics, underline, underlineTab: !!underline, color: inherited.color});
                text += "\t"; lines?.addParagraphText("\t", {bold: inherited.bold, italic: inherited.italic, fontFamily, color: inherited.color, underline, underlineTab: !!underline, ...(size === undefined ? {} : {size}), ...runMetrics});
                continue;
              }
              if (node.localName !== "t" && node.localName !== "softHyphen" && node.localName !== "noBreakHyphen") continue;
              const nodeText = node.localName === "noBreakHyphen" ? "\u2011" : node.localName === "softHyphen" ? "\u00ad" : node.text;
              const space = [node, run, paragraph, note, part].map(element => element.attributes.find(attr => attr.name === "xml:space")?.value).find(value => value === "preserve" || value === "default");
              let start = 0, end = nodeText.length;
              if (space !== "preserve") {
                while (start < end && " \t\r\n".includes(nodeText[start]!)) start++;
                while (end > start && " \t\r\n".includes(nodeText[end - 1]!)) end--;
              }
              const value = inherited.caps ? docxDisplayUppercase(nodeText.slice(start, end), inherited.turkishCase) : nodeText.slice(start, end);
              styles.push({smallCaps: inherited.smallCaps, turkishCase: inherited.turkishCase, preserveSpace: space === "preserve", start: text.length, end: text.length + value.length, bold: inherited.bold, italic: inherited.italic, strike: inherited.strike, fontFamily, size, ...runMetrics, underline, highlight, color: inherited.color});
              text += value; lines?.addParagraphText(value, {smallCaps: inherited.smallCaps, turkishCase: inherited.turkishCase, bold: inherited.bold, italic: inherited.italic, strike: inherited.strike, fontFamily, color: inherited.color, highlight, underline, ...(size === undefined ? {} : {size}), ...runMetrics});
            }
          }
          if (kind === "endnote") {
            flush(destination.length === first);
            if (destination.length > first) {
              destination[first]!.spaceBefore = docxParagraphSpacing(spacing?.[0]) ?? 0;
              destination.at(-1)!.spaceAfter = docxParagraphSpacing(spacing?.[1]) ?? 0;
            }
          } else if (lines) {
            text += "\n"; lines.endParagraph(new AbortController().signal, {...paragraphFont, size: paragraphFont.size ?? 11});
            const target = cell ? rowCells[cell.column] ??= [] : pendingFootnotes;
            target.push(...docxFootnoteParagraph(lines.lines.slice(firstLine), noteLineSpacing,
              docxParagraphSpacing(spacing?.[0]) ?? 0, docxParagraphSpacing(spacing?.[1]) ?? 0, noteSeparatorHeight,
              {...paragraphFont, size: paragraphFont.size ?? 11}));
            if (footnoteHeight(target) > height) throw new Error("DOCX footnote cell does not fit on page");
            if (cell?.end && cell.column === cell.widths.length - 1) {pendingFootnotes.push(footnoteTableRow(rowCells, cell)); rowCells = [];}
            firstParagraph = false;
            if (footnoteHeight(pendingFootnotes) > height) throw new Error("DOCX footnotes do not fit on page");
          }
        }
      } catch (error) {
        if (kind === "endnote") throw error;
        throw new Error("Unsupported DOCX footnote: note does not fit on the page", {cause: error});
      }
      if (kind === "endnote") {
        flush();
        for (let index = firstEndnote; index < destination.length; index++) {
          const block = destination[index]!;
          if (block.kind !== "paragraph") continue;
          block.text = marker + (block.text ?? "");
          for (const style of block.styles ?? []) { style.start += marker.length; style.end += marker.length; }
          if (block.portionBoundaries) block.portionBoundaries = block.portionBoundaries.map(offset => offset + marker.length);
          block.styles!.unshift(labelStyle!);
          break;
        }
      }
      const first = pendingFootnotes[noteStart];
      if (eachPage && first && typeof first !== "string") first.numbering = {source, value: number, start: startNumber};
      return marker;
    });
  }
  const blocks: DocBlock[] = [];
  let previousPageSize: {width: number; height: number} | undefined;
  const appendEndnotes = (notes: DocBlock[]) => {
    if (!notes.length) return;
    for (const [index, note] of notes.entries()) blocks.push({...note, ...(index === 0 ? {endnoteSeparator: noteSeparatorHeight} : {}), ...(previousPageSize ? {pageSize: previousPageSize} : {})});
    notes.length = 0;
  };
  const textFrames = new Map<XmlElement, NonNullable<DocBlock["textFrame"]>>();
  const pending = [...root.children].reverse().map(element => ({element, body: true}));
  while (pending.length) {
    const {element, body} = pending.pop()!;
    const pageSize = pageSizes.get(element);
    const firstInSection = pageSize !== undefined && pageSize !== previousPageSize;
    if (pageSize && (pageSize.sectionIndex ?? 0) !== sectionIndex) {
      appendEndnotes(sectionEndnotes);
      sectionIndex = pageSize.sectionIndex ?? 0;
    }
    const first = blocks.length;
    if (pageSize) contentWidth = docxStoryLayout(pageSize.width, pageSize.height, stories?.[pageSize.sectionIndex ?? 0], 1, 1, 1, pageSize.margins).contentWidth;
    const list = element.localName === "p" ? listMarker?.(element) : undefined;
    const properties = element.localName === "p" || element.localName === "tbl" ? paragraphProperties(element, list?.definition) : undefined;
    if (properties?.pageBreakBefore && outputFormat !== "txt") blocks.push({kind: "pageBreakBefore"});
    // Inline pictures use cell line layout; positioned/transformed drawings keep their existing path.
    const separatePictures = pdf && element.localName === "tbl" && (
      ["pict", "anchor", "tile"].some(name => pptxElements(element, name).next().value) ||
      [...pptxElements(element, "xfrm")].some(transform => docxImageRotation(attribute(transform, "rot")) ||
        docxImageFlip(attribute(transform, "flipH")) || docxImageFlip(attribute(transform, "flipV"))) ||
      [...pptxElements(element, "srcRect"), ...pptxElements(element, "fillRect")].some(rectangle =>
        docxImageCropEdges(["l", "t", "r", "b"].map(name => attribute(rectangle, name))).some(edge => edge !== 0)));
    if (element.localName === "tbl" && !separatePictures) {
      if (pdf && ([...pptxElements(element, "oMath")].length || [...pptxElements(element, "oMathPara")].length)) throw new Error("Unsupported DOCX equation in table");
      if (outputFormat === "doc") {
        // Reject features before the general-purpose reader flattens nested or
        // merged cells. This binary writer currently supports plain text tables.
        const allowed = new Set(["tbl", "tblPr", "tblW", "tblGrid", "gridCol", "tr", "tc", "tcPr", "tcW", "p", "pPr", "spacing", "r", "rPr", "rFonts", "sz", "t"]);
        const pending = [element];
        while (pending.length) {
          const part = pending.pop()!;
          if (!allowed.has(part.localName) || part.localName === "tbl" && part !== element ||
              part.localName === "tc" && part.children.filter(child => child.localName === "p").length !== 1 ||
              part.localName === "spacing" && part.attributes.some(attr => !["before", "after"].includes(attr.localName) || attr.value !== "0") ||
              part.localName === "rFonts" && part.attributes.some(attr => !["ascii", "hAnsi", "cs"].includes(attr.localName) || attr.value !== "Times New Roman") ||
              part.localName === "sz" && attribute(part, "val") !== "24")
            throw new Error("DOC export: nested, merged and rich tables are unsupported");
          pending.push(...part.children);
        }
      }
      const resolvedTable = pdf ? tableProperties(element) : undefined;
      const tableRows = element.children.filter(child => child.localName === "tr");
      const cellColSpans = tableRows.map(row => row.children.filter(child => child.localName === "tc").map(cell => {
        const span = cell.children.find(child => child.localName === "tcPr")?.children.find(child => child.localName === "gridSpan");
        const value = Number(span && attribute(span, "val"));
        return Number.isSafeInteger(value) && value > 1 ? value : 1;
      }));
      const cellStyles: NonNullable<DocBlock["styles"]>[][] = [];
      const cellParagraphs: NonNullable<DocBlock["cellParagraphs"]> = [];
      const cellBorders = pdf ? tableRows.map((row, rowIndex) => row.children.filter(child => child.localName === "tc").flatMap((cell, cellIndex) => {
        const borders: import("./odp-cell-borders.js").OdpCellBorders = {...resolvedTable?.inheritedCellBorders[rowIndex]?.[cellIndex]};
        const group = cell.children.find(child => child.localName === "tcPr")?.children.find(child => child.localName === "tcBorders");
        for (const side of ["top", "right", "bottom", "left"] as const) {
          const edge = group?.children.find(child => child.localName === (side === "left" ? "start" : side === "right" ? "end" : side))
            ?? group?.children.find(child => child.localName === side);
          if (edge) {
            const style = attribute(edge, "val");
            if (style !== "single" && style !== "dotted" && style !== "dashed" && style !== "double" && style !== "nil" && style !== "none") throw new Error("Unsupported DOCX cell border style");
            borders[side] = docxTableBorder(style, attribute(edge, "sz"), attribute(edge, "color")) ?? null;
          }
        }
        const span = cellColSpans[rowIndex]![cellIndex]!;
        return Array.from({length: span}, (_, offset) => ({...borders,
          ...((resolvedTable?.bidiVisual ? offset + 1 < span : offset > 0) ? {left: null} : {}), ...((resolvedTable?.bidiVisual ? offset > 0 : offset + 1 < span) ? {right: null} : {})}));
      })) : undefined;
      const cellDirections = tableRows.map((row, rowIndex) => row.children.filter(child => child.localName === "tc").map((cell, column) => {
        const property = cell.children.find(child => child.localName === "tcPr")?.children.find(child => child.localName === "textDirection");
        const value = property ? attribute(property, "val") : resolvedTable?.cellDirections[rowIndex]?.[column];
        return docxCellDirection(value);
      }));
      const cellFills = pdf ? tableRows.map((row, rowIndex) => row.children.filter(child => child.localName === "tc").map((cell, cellIndex) => {
        const shading = cell.children.find(child => child.localName === "tcPr")?.children.find(child => child.localName === "shd");
        const inherited = resolvedTable?.fills[rowIndex]?.[cellIndex];
        return shading ? docxShading(attribute(shading, "val"), attribute(shading, "fill"), attribute(shading, "color"),
          ["themeFill", "themeFillTint", "themeFillShade", "themeColor", "themeTint", "themeShade"].some(name => attribute(shading, name) !== undefined), "cell", inherited, resolvedTable?.fill) : inherited;
      })) : undefined;
      const emptyRows = tableRows.map(() => true);
      const rows = tableRows.map((row, rowIndex) => {
        const layouts: NonNullable<DocBlock["cellParagraphs"]>[number] = [];
        cellParagraphs.push(layouts);
        const styles: NonNullable<DocBlock["styles"]>[] = [];
        cellStyles.push(styles);
        return row.children.filter(child => child.localName === "tc").map((cell, column) => {
          const above = pdf || outputFormat === "txt" ? docxTableAboveSync(element, cell, column) : undefined;
          const automaticColor = docxCellTextColor(cellFills?.[rowIndex]?.[column]);
          let text = "", paragraphCount = 0;
          const spans: NonNullable<DocBlock["styles"]> = [];
          const layout: NonNullable<DocBlock["cellParagraphs"]>[number][number] = [];
          layouts.push(layout);
          const nested = pdf && cell.children.some(child => child.localName === "tbl");
          const horizontal = pdf && !cellDirections[rowIndex]![column] &&
            ![...pptxElements(cell, "textDirection")].some(direction => {
              const value = attribute(direction, "val");
              return value !== "lrTb" && value !== "lrTbV";
            });
          const margins: [number, number] = [resolvedTable?.cellLeftMargins[rowIndex]?.[column] ?? resolvedTable?.left ?? 5.4, resolvedTable?.cellRightMargins[rowIndex]?.[column] ?? resolvedTable?.right ?? 5.4];
          const cellMargins = cell.children.find(child => child.localName === "tcPr")?.children.find(child => child.localName === "tcMar");
          for (const edge of cellMargins?.children ?? []) {
            const index = ["left", "start"].includes(edge.localName) ? 0 : ["right", "end"].includes(edge.localName) ? 1 : undefined;
            if (index !== undefined) margins[index] = docxCellMargin(attribute(edge, "w"), 0);
          }
          for (const {paragraph, left, top, width, boundary} of nested || horizontal ? docxCellParagraphs(cell) : [...pptxElements(cell, "p")].map(paragraph => ({paragraph, left: 0, top: 0, width: 1, boundary: undefined}))) {
            if (boundary) {layout.push({left, top, boundary, text: "", styles: []}); continue;}
            if (!paragraph) continue;
            if (outputFormat === "txt" && paragraphCount) text += "\n";
            paragraphCount++;
            const first = text.length, firstStyle = spans.length;
            const commentAnchors: NonNullable<DocBlock["comments"]> = [];
            const fields = new DocxBodyFields();
            let simpleFormula: typeof fields.document, evaluatedFormula: typeof fields.document;
            let fontFamilyCs: string | undefined, boldCs: boolean | undefined, italicCs: boolean | undefined, sizeCs: number | undefined;
            const visit = (part: XmlElement, bold = false, italic = false, size: number | undefined = undefined, fontFamily?: DocxFontFamily, highlight: boolean | string = false, verticalAlign?: string, position?: number, characterSpacing?: number, horizontalScale?: number, outline = false, color?: string, emphasis?: number, shadow = false, emboss = false, imprint = false, strike: boolean | "double" = false, border?: DocxRunBorder, smallCaps = false, caps = false, turkishCase = false, underline = 0, underlineColor?: string, autoKerning = false): void => {
              if (part.localName === "pPr" || part.localName === "rPr" || outputFormat === "txt" && part.localName === "rt") return;
              if (outputFormat === "html" && resolveNotes.has(part.localName)) {
                const label = resolveNotes.get(part.localName)!(part);
                spans.push({start: text.length, end: text.length + label.length, bold: false, italic: false, htmlNote: htmlNotes.get(`${part.localName}:${label}`)!});
                text += label;
                return;
              }
              if (outputFormat === "txt" && resolveNotes.has(part.localName)) { text += resolveNotes.get(part.localName)!(part); return; }
              if (pdf && (part.localName === "commentRangeEnd" || part.localName === "commentReference")) {
                const id = attribute(part, "id") ?? "", comment = comments.get(id);
                if (comment && (part.localName === "commentRangeEnd" || !commentEnds.has(id)))
                  commentAnchors.push({...comment, offset: text.length - first});
                return;
              }
              const run = part.localName === "fldSimple" ? [...pptxElements(part, "r")][0] : part;
              if (run?.localName === "r") {
                let inheritedHighlight: string | undefined;
                const inherited = styleFonts(paragraph, run, resolvedTable?.bolds[rowIndex]?.[column], resolvedTable?.colors[rowIndex]?.[column], resolvedTable?.sizes[rowIndex]?.[column], resolvedTable?.italics[rowIndex]?.[column], resolvedTable?.strikes[rowIndex]?.[column], resolvedTable?.underlines[rowIndex]?.[column], automaticColor, resolvedTable?.doubleStrikes[rowIndex]?.[column], resolvedTable?.shadows[rowIndex]?.[column], resolvedTable?.smallCaps[rowIndex]?.[column], resolvedTable?.outlines[rowIndex]?.[column], resolvedTable?.verticalAligns[rowIndex]?.[column], resolvedTable?.caps[rowIndex]?.[column], resolvedTable?.spacings[rowIndex]?.[column], resolvedTable?.scales[rowIndex]?.[column], resolvedTable?.highlights[rowIndex]?.[column], resolvedTable?.hiddenCells[rowIndex]?.[column], resolvedTable?.imprints[rowIndex]?.[column], resolvedTable?.embosses[rowIndex]?.[column], resolvedTable?.runShadings[rowIndex]?.[column], resolvedTable?.emphases[rowIndex]?.[column]);
                if (inherited.hidden) return;
                ({highlight: inheritedHighlight, autoKerning, underline, underlineColor, fontFamilyCs, boldCs, italicCs, sizeCs, bold, italic, smallCaps, caps, turkishCase, size, verticalAlign, characterSpacing, horizontalScale, outline = false, color, emphasis, shadow = false, emboss = false, imprint = false, strike, border, shading: highlight = false} = inherited);
                highlight = inheritedHighlight || highlight;
                if (border?.style === "thick" || border?.style === "dotDotDash" || border?.style === "dotDash") border = undefined;
                fontFamily = fonts?.resolve(paragraph, run, resolvedTable?.fonts[rowIndex]?.[column]).fontFamily;
                for (const property of run.children.find(child => child.localName === "rPr")?.children ?? []) {
                  const enabled = [undefined, "1", "true", "on"].includes(attribute(property, "val"));
                  if (pdf && property.localName === "highlight") highlight = docxRunHighlight(attribute(property, "val")) || highlight;
                  if (property.localName === "b") bold = enabled;
                  if (property.localName === "i") italic = enabled;
                  if (property.localName === "sz") size = docxRunSize(attribute(property, "val") ?? "");
                  if (!pdf && property.localName === "rFonts") fontFamily = docxRunFont(attribute(property, "ascii"), attribute(property, "hAnsi"));
                  if (pdf && property.localName === "position") position = docxRunPosition(attribute(property, "val") ?? "");
                }
              }
              if (pdf && part.localName === "drawing") {
                const blip = [...pptxElements(part, "blip")][0];
                const id = blip && attribute(blip, "embed");
                if (!id) return;
                const path = relTargets.get(id), bytes = path ? entries.get(path) : undefined;
                if (!bytes) throw new Error("Missing referenced DOCX image");
                const extent = [...pptxElements(part, "extent"), ...pptxElements(part, "ext")][0];
                const inline = [...pptxElements(part, "inline")][0];
                spans.push({start: text.length, end: text.length + 1, bold, italic, size, fontFamily,
                  image: {bytes: docxColorReplacementImage(docxDuotoneImage(bytes, blip), blip), width: docxImageDimension(extent && attribute(extent, "cx"), 432),
                    height: docxImageDimension(extent && attribute(extent, "cy"), 226.8),
                    margins: inline ? {left: attribute(inline, "distL") === undefined ? docxDefaultInlineDistance : 0,
                      right: attribute(inline, "distR") === undefined ? docxDefaultInlineDistance : 0} : undefined}});
                text += "\ufffc";
                return;
              }
              const lineBreak = part.localName === "br" || part.localName === "cr";
              if ((pdf || above) && part.localName === "instrText") { fields.addInstruction(part.text); return; }
              const markedField = (pdf || above) && part.localName === "fldChar" && fields.marker(attribute(part, "fldCharType"));
              const simplePageField = pdf && part.localName === "fldSimple" ? docxPageInstruction(attribute(part, "instr") ?? "") : undefined;
              const pageField = pdf && (simplePageField?.field || markedField);
              const pageFieldFormat = pageField ? part.localName === "fldSimple" ? simplePageField?.numberFormat : fields.numberFormat : undefined;
              const previousFormula = simpleFormula;
              if (above && part.localName === "fldSimple") {
                const formula = docxArithmeticInstruction(attribute(part, "instr") ?? "", undefined, undefined, above.range);
                simpleFormula = formula === undefined ? undefined : {name: "table-formula", id: 0, fixed: false, formula, result: above.result};
              }
              if (above && part.localName === "fldChar" && attribute(part, "fldCharType") === "separate")
                fields.document ??= fields.arithmeticFormula(undefined, undefined, above);
              const activeFormula = simpleFormula ?? fields.document;
              if (lineBreak || pageField || (part.localName === "t" || part.localName === "noBreakHyphen" || pdf && part.localName === "tab") && (!pdf || !fields.suppress)) {
                color ??= automaticColor;
                if (pdf) size ??= styleFonts(root, root).size ?? 11;
                let result: string | undefined;
                if (activeFormula?.name === "table-formula" && activeFormula.result !== undefined) {
                  if (evaluatedFormula === activeFormula) return;
                  evaluatedFormula = activeFormula;
                  result = activeFormula.result;
                }
                let start = 0, end = part.text.length;
                if (pdf && part.localName === "t" && !preservedText.has(part)) {
                  while (start < end && " \t\r\n".includes(part.text[start]!)) start++;
                  while (end > start && " \t\r\n".includes(part.text[end - 1]!)) end--;
                }
                const value = result ?? (lineBreak ? "\n" : pageField ? "1" : part.localName === "noBreakHyphen" ? "\u2011" : part.localName === "tab" ? "\t" : pdf && caps ? docxDisplayUppercase(part.text.slice(start, end), turkishCase) : part.text.slice(start, end));
                if (pdf && (underline || fontFamilyCs || boldCs || italicCs || sizeCs || smallCaps || border || strike || imprint || emboss || shadow || emphasis || outline || color || horizontalScale || characterSpacing || fontFamily || bold || italic || pageField || highlight || verticalAlign || position !== undefined || size !== undefined)) spans.push({documentField: result !== undefined ? activeFormula : undefined, start: text.length, end: text.length + value.length, autoKerning, underline, underlineColor, fontFamilyCs, boldCs, italicCs, sizeCs, bold, italic, smallCaps, turkishCase, outline, color, emphasis, shadow, emboss, imprint, strike, border, pageField, pageFieldFormat, characterSpacing, horizontalScale, fontFamily, highlight, ...(position !== undefined ? {position, size: size ?? 10, baselineRise: docxPosition(position, size ?? 10, bold, italic, fontFamily).baselineRise}
                  : verticalAlign === "superscript" || verticalAlign === "subscript" ? {escapementSize: size ?? 10, ...docxScript(size ?? 10, verticalAlign, bold, italic, fontFamily, emphasis)} : {size})});
                if (outputFormat === "html" && (highlight || color || fontFamily || size !== undefined || bold || italic || underline || strike || verticalAlign))
                  spans.push({start: text.length, end: text.length + value.length, highlight, color, fontFamily, size, bold, italic, underline, strike, ...(verticalAlign === "superscript" || verticalAlign === "subscript" ? {verticalAlign} : {})});
                text += value;
                return;
              }
              for (const child of part.children) visit(child, bold, italic, size, fontFamily, highlight, verticalAlign, position, characterSpacing, horizontalScale, outline, color, emphasis, shadow, emboss, imprint, strike, border, smallCaps, caps, turkishCase, underline, underlineColor, autoKerning);
              simpleFormula = previousFormula;
            };
            visit(paragraph);
            if (nested || horizontal) {
              const value = text.slice(first);
              let end = value.length;
              if (!value.includes("\t")) {
                // XML text boundaries are already resolved. Keep line breaks as layout boundaries.
                while (end > 0 && value[end - 1] !== "\n" && !value[end - 1]!.trim()) end--;
              }
              const {alignment, spacing, direction, indent, tabStops, context} = paragraphProperties(paragraph, listMarker?.(paragraph)?.definition, resolvedTable?.paragraphAlignments[rowIndex]?.[column], resolvedTable?.paragraphAfterSpacings[rowIndex]?.[column], resolvedTable?.paragraphBefore[rowIndex]?.[column], resolvedTable?.paragraphLineSpacing[rowIndex]?.[column], resolvedTable?.paragraphRightIndents[rowIndex]?.[column], resolvedTable?.paragraphHangingIndents[rowIndex]?.[column], resolvedTable?.paragraphLeftIndents[rowIndex]?.[column], resolvedTable?.paragraphFirstLineIndents[rowIndex]?.[column], resolvedTable?.paragraphTabStops[rowIndex]?.[column]);
              const paragraphIndent = docxIndent(indent?.[0], indent?.[1], indent?.[2], indent?.[3]);
              const font = styleFonts(paragraph, paragraph, resolvedTable?.bolds[rowIndex]?.[column], resolvedTable?.colors[rowIndex]?.[column], resolvedTable?.sizes[rowIndex]?.[column], resolvedTable?.italics[rowIndex]?.[column], resolvedTable?.strikes[rowIndex]?.[column], undefined, undefined, resolvedTable?.doubleStrikes[rowIndex]?.[column], resolvedTable?.shadows[rowIndex]?.[column], resolvedTable?.smallCaps[rowIndex]?.[column], undefined, resolvedTable?.verticalAligns[rowIndex]?.[column], resolvedTable?.caps[rowIndex]?.[column], resolvedTable?.spacings[rowIndex]?.[column], resolvedTable?.scales[rowIndex]?.[column], resolvedTable?.highlights[rowIndex]?.[column]);
              const mark = paragraph.children.find(child => child.localName === "pPr") ?? paragraph;
              const markSizeProperty = mark.children.find(child => child.localName === "rPr")?.children.find(child => child.localName === "sz");
              const markSize = markSizeProperty ? attribute(markSizeProperty, "val") : undefined;
              const size = markSize === undefined ? font.size ?? 11 : docxRunSize(markSize);
              const family = fonts?.resolve(paragraph, mark, resolvedTable?.fonts[rowIndex]?.[column]).fontFamily;
              const paragraphMarkMetrics = {ascent: docxParagraphAscent(size, font.bold, font.italic, family), height: docxFontHeight(size, font.bold, font.italic, family)};
              layout.push({...(commentAnchors.length ? {comments: commentAnchors.map(comment => ({...comment, offset: Math.max(0, Math.min(end, comment.offset))}))} : {}), left, top, ...(nested ? {nested: width, paragraphFontSize: font.size ?? 11} : {}), direction, spacingContext: context, defaultTabStop, tabStops, paragraphMarkMetrics, firstLine: paragraphIndent.firstLine, paragraphFontHeight: docxFontHeight(font.size ?? 11, font.bold, font.italic, fonts?.resolve(paragraph, paragraph, resolvedTable?.fonts[rowIndex]?.[column]).fontFamily), margins: [margins[0] + paragraphIndent.left, margins[1] + (paragraphIndent.right ?? 0)], alignment: alignment === "center" || alignment === "right" ? alignment : undefined,
                lineSpacing: docxLineSpacing(spacing[2], spacing[3]) ?? {line: 240, rule: "auto"}, before: docxParagraphSpacing(spacing[0]), after: docxParagraphSpacing(spacing[1]), text: value.slice(0, end),
                styles: spans.slice(firstStyle).map(span => ({...span, start: span.start - first, end: span.end - first}))});
            }
          }
          emptyRows[rowIndex] &&= paragraphCount <= 1 && text.length === 0;
          const trim = text.length - text.trimStart().length;
          styles.push(spans.map(span => ({...span, start: span.start - trim, end: span.end - trim})));
          return outputFormat === "doc" ? text : text.trim();
        });
      });
      const rowTopBorders = cellBorders?.map((row, index) => row.reduce((width, cell, column) => Math.max(width,
        resolveDocxTableBorder(resolvedTable?.borders[index === 0 ? "top" : "insideH"], cell.top, cellBorders[index - 1]?.[column]?.bottom, index > 0)?.width ?? 0), 0));
      const cellVerticals = tableRows.map((row, rowIndex) => row.children.filter(child => child.localName === "tc").map((cell, cellIndex) => {
        const vertical: DocxCellVertical = {top: docxCellMargin(resolvedTable?.cellTopMargins[rowIndex]?.[cellIndex], resolvedTable?.top ?? 0), bottom: docxCellMargin(resolvedTable?.cellBottomMargins[rowIndex]?.[cellIndex], resolvedTable?.bottom ?? 0), left: resolvedTable?.cellLeftMargins[rowIndex]?.[cellIndex] ?? resolvedTable?.left ?? 5.4, right: resolvedTable?.cellRightMargins[rowIndex]?.[cellIndex] ?? resolvedTable?.right ?? 5.4};
        const alignment = cell.children.find(child => child.localName === "tcPr")?.children.find(child => child.localName === "vAlign");
        const value = alignment ? attribute(alignment, "val") : resolvedTable?.cellAlignments[rowIndex]?.[cellIndex];
        if (value === "center" || value === "bottom") vertical.alignment = value;
        const margins = cell.children.find(child => child.localName === "tcPr")?.children.find(child => child.localName === "tcMar");
        for (const edge of margins?.children ?? []) {
          const side = edge.localName === "start" ? "left" : edge.localName === "end" ? "right" : edge.localName;
          if (side === "top" || side === "bottom" || side === "left" || side === "right")
            vertical[side] = docxCellMargin(attribute(edge, "w"), 0);
        }
        if (pdf && cellDirections?.[rowIndex]?.[cellIndex] !== "btLr") vertical.top += rowTopBorders?.[rowIndex] ?? 0;
        return vertical;
      }));
      if (pdf) for (const [index, row] of cellVerticals.entries()) {
        const spacing = tableRows[index]?.children.find(child => child.localName === "trPr")?.children.find(child => child.localName === "tblCellSpacing")
          ?? element.children.find(child => child.localName === "tblPr")?.children.find(child => child.localName === "tblCellSpacing");
        if (Number(spacing && attribute(spacing, "w")) > 0) continue;
        const top = row.reduce((maximum, cell) => Math.max(maximum, cell.top), 0);
        const bottom = row.reduce((maximum, cell) => Math.max(maximum, cell.bottom), 0);
        for (const [column, cell] of row.entries()) {
          if (!cellDirections?.[index]?.[column]) cell.top = top;
          cell.bottom = bottom;
        }
      }
      let headerRows = 0;
      for (const row of tableRows) {
        const header = row.children.find(child => child.localName === "trPr")?.children.find(child => child.localName === "tblHeader");
        if (!header || ![undefined, "1", "true", "on"].includes(attribute(header, "val"))) break;
        headerRows++;
      }
      let columnWidths: number[] | undefined;
      const properties = element.children.find(child => child.localName === "tblPr");
      if (pdf || outputFormat === "doc") {
        const geometry = new DocxTableWidths();
        for (const width of properties?.children.filter(child => child.localName === "tblW" || child.localName === "tblLayout") ?? []) geometry.add(width.localName, attribute(width, "w"), attribute(width, "type"));
        for (const width of element.children.find(child => child.localName === "tblGrid")?.children ?? [])
          if (width.localName === "gridCol") geometry.add("gridCol", attribute(width, "w"));
        for (const row of tableRows) {
          for (const cell of row.children.filter(child => child.localName === "tc")) {
            const properties = cell.children.find(child => child.localName === "tcPr");
            const width = properties?.children.find(child => child.localName === "tcW");
            if (width) geometry.add("tcW", attribute(width, "w"), attribute(width, "type"));
            const gridSpan = properties?.children.find(child => child.localName === "gridSpan");
            const span = Number(gridSpan && attribute(gridSpan, "val"));
            geometry.endCell(Number.isSafeInteger(span) && span > 1 ? span : 1);
          }
          geometry.endRow();
        }
        columnWidths = geometry.finish(cellColSpans[0]?.reduce((sum, span) => sum + span, 0) ?? 0, contentWidth);
        if (columnWidths && cellColSpans.some(row => row.reduce((sum, span) => sum + span, 0) !== columnWidths!.length)) throw new Error("Unsupported DOCX fixed table grid");
      }
      const borders = resolvedTable?.borders;
      const exactRowHeights: (number | undefined)[] = [], minimumRowHeights: (number | undefined)[] = [];
      for (const [rowIndex, row] of tableRows.entries()) {
        const height = row.children.find(child => child.localName === "trPr")?.children.find(child => child.localName === "trHeight");
        const cells = row.children.filter(child => child.localName === "tc");
        const hideEmptyRowMarks = cells.length > 0 && emptyRows[rowIndex] && cells.every(cell => {
          const properties = cell.children.find(child => child.localName === "tcPr");
          const hideMark = properties?.children.find(child => child.localName === "hideMark");
          return hideMark && [undefined, "1", "true", "on"].includes(attribute(hideMark, "val"))
            && !properties?.children.some(child => child.localName === "vMerge");
        });
        const value = height && attribute(height, "val"), rule = hideEmptyRowMarks ? "exact" : height && attribute(height, "hRule");
        exactRowHeights.push(pdf && height ? docxExactRowHeight(value, rule) : undefined);
        minimumRowHeights.push(pdf && height && (rule === undefined || rule === "atLeast") ? docxExactRowHeight(value, "exact") : undefined);
      }
      if (rows.length) blocks.push({kind: "table", rows, headerRows, columnWidths, tableIndent: resolvedTable?.indent, bidiVisual: resolvedTable?.bidiVisual, exactRowHeights, minimumRowHeights, cellStyles, cellParagraphs, cellDirections, cellVerticals, cellColSpans, ...(cellBorders ? {cellBorders} : {}), borders, ...(cellFills ? {cellFills} : {})});
    } else if (element.localName === "p") {
      const style = [...pptxElements(element, "pStyle")][0];
      const styleName = style ? (attribute(style, "val") ?? "").toLowerCase() : "";
      const kind = styleName.startsWith("heading") || headingStyleIds.has(styleName) ? "heading" : "paragraph";
      const alignment = properties?.alignment;
      const spacing = pdf || outputFormat === "doc" ? properties?.spacing : undefined;
      const shading = outputFormat === "html" ? properties?.shading : pdf ? element.children.find(child => child.localName === "pPr")?.children.find(child => child.localName === "shd") : undefined;
      const paragraphFill = shading ? docxShading(attribute(shading, "val"), attribute(shading, "fill"), attribute(shading, "color"),
        ["themeFill", "themeFillTint", "themeFillShade", "themeColor", "themeTint", "themeShade"].some(name => attribute(shading, name) !== undefined), "paragraph") ?? (outputFormat === "html" ? "" : undefined) : undefined;
      const spaceBefore = docxParagraphSpacing(spacing?.[0]);
      const spaceAfter = docxParagraphSpacing(spacing?.[1]) ?? (pdf && kind === "paragraph" ? 0 : undefined);
      const bottom = pdf ? element.children.find(child => child.localName === "pPr")?.children.find(child => child.localName === "pBdr")?.children.find(child => child.localName === "bottom") : undefined;
      const bottomBorder = bottom ? docxParagraphBorder(attribute(bottom, "val"), attribute(bottom, "sz") ?? "6", attribute(bottom, "color"), attribute(bottom, "space")) : undefined;
      const indentation = properties?.indent;
      let indent = (pdf || outputFormat === "doc") && indentation ? docxIndent(indentation[0], indentation[1], indentation[2], indentation[3]) : undefined;
      const lineSpacing = docxLineSpacing(spacing?.[2], spacing?.[3]);
      const keepLines = properties?.keepLines;
      const tabStops: DocxTabStop[] = pdf || outputFormat === "doc" ? properties?.tabStops ?? [] : [];
      if (pdf && list?.marker && list.suffix === "\t" && !tabStops.length) tabStops.push({position: 36, alignment: "left"});
      const keepNext = pdf && element.children.find(child => child.localName === "pPr")?.children.find(child => child.localName === "keepNext");
      const firstBlock = blocks.length;
      const textBoxes: XmlElement[] = [];
      const labelCase = pdf && list ? styleFonts(element, list.definition) : undefined;
      let marker = outputFormat === "doc" ? undefined : list?.marker && labelCase?.caps ? docxDisplayUppercase(list.marker, labelCase.turkishCase) : list?.marker;
      const numberFormat = list?.definition.children.find(child => child.localName === "numFmt");
      const textBullet = outputFormat === "txt" && list && numberFormat && attribute(numberFormat, "val") === "bullet";
      if (textBullet)
        marker = ["•", "◦", "▪"][list.level % 3];
      let text = marker ? (outputFormat === "txt" ? "    ".repeat(list!.level + 1) : "") + marker + (pdf ? list!.suffix : " ") : ""; pendingFootnotes = [];
      let portionBoundaries: number[] = [];
      let hyperlinkRanges: NonNullable<DocBlock["hyperlinkRanges"]> = [], hyperlinkSource = 0;
      let styles: NonNullable<DocBlock["styles"]> = marker ? [{start: 0, end: text.length, ...styleFonts(element, element), fontFamily: fonts?.numbering(element, list!.definition)}] : [];
      if (pdf && marker) {
        styles[0]!.border = labelCase!.border;
        styles[0]!.autoKerning = labelCase!.autoKerning;
        styles[0]!.emphasis = labelCase!.emphasis;
        styles[0]!.emboss = labelCase!.emboss;
        styles[0]!.outline = labelCase!.outline;
        styles[0]!.italic = labelCase!.italic;
        styles[0]!.imprint = labelCase!.imprint;
        styles[0]!.verticalAlign = labelCase!.verticalAlign;
        styles[0]!.strike = labelCase!.strike;
        styles[0]!.shadow = labelCase!.shadow;
        styles[0]!.highlight = labelCase!.highlight || labelCase!.shading;
        styles[0]!.tabShading = labelCase!.shading;
        styles[0]!.characterSpacing = list!.characterSpacing ?? styles[0]!.characterSpacing;
        styles[0]!.smallCaps = labelCase!.smallCaps;
        styles[0]!.turkishCase = labelCase!.turkishCase;
      }
      const markerWidth = (text: string, small: boolean | undefined, turkish: boolean | undefined) => {
        const label = styles[0]!;
        const size = docxScript(label.size ?? (kind === "heading" ? 18 : 11), label.verticalAlign, kind === "heading" || label.bold, !!label.italic, label.fontFamily).size;
        let width = 0, previous = "";
        for (const part of small ? docxSmallCaps(text, size, turkish) : [{text, size}])
          for (const character of part.text) {
            const tracking = docxCharacterSpacing(label.characterSpacing, part.size);
            width += docxRunWidth(character, part.size, kind === "heading" || label.bold, !!label.italic, label.fontFamily)
              + (label.autoKerning ? runKerning(previous, character, kind === "heading" || label.bold, !!label.italic, label.fontFamily) * part.size : 0)
              + (previous ? tracking : Math.max(0, tracking));
            previous = character;
          }
        return width;
      };
      const labelSize = list?.definition.children.find(entry => entry.localName === "rPr")?.children.find(entry => entry.localName === "sz")
        ?? element.children.find(entry => entry.localName === "pPr")?.children.find(entry => entry.localName === "rPr")?.children.find(entry => entry.localName === "sz");
      if (marker && labelSize) styles[0]!.size = docxRunSize(attribute(labelSize, "val") ?? "");
      const labelColor = list?.definition.children.find(entry => entry.localName === "rPr")?.children.find(entry => entry.localName === "color");
      if (pdf && marker && labelColor) styles[0]!.color = docxRunColor(attribute(labelColor, "val"), ["themeColor", "themeTint", "themeShade"].some(name => attribute(labelColor, name) !== undefined));
      const labelUnderline = list?.definition.children.find(entry => entry.localName === "rPr")?.children.find(entry => entry.localName === "u");
      // A paragraph underline belongs to the body, not its generated label.
      if (pdf && marker) {
        const value = labelUnderline && attribute(labelUnderline, "val");
        styles[0]!.underline = labelUnderline ? docxRunUnderline(value) : 0;
        styles[0]!.underlineColor = labelUnderline && styles[0]!.underline ? docxRunUnderlineColor(attribute(labelUnderline, "color"), ["themeColor", "themeTint", "themeShade"].some(name => attribute(labelUnderline, name) !== undefined), pdf) : undefined;
        // Single/double generated suffixes use the numbering-font blank painter.
        styles[0]!.underlineTab = styles[0]!.underline >= 4;
      }
      const labelBold = list?.definition.children.find(entry => entry.localName === "rPr")?.children.find(entry => entry.localName === "b");
      if (marker && labelBold) styles[0]!.bold = !["0", "false", "off"].includes(attribute(labelBold, "val") ?? "");
      if (pdf && marker && list!.suffix !== "\t") {
        const body = styleFonts(element, [...pptxElements(element, "r")][0] ?? element);
        const measured = body.caps ? docxDisplayUppercase(list!.marker, body.turkishCase) : list!.marker;
        styles[0]!.markerAdvance = markerWidth(measured, body.smallCaps, body.turkishCase)
          - markerWidth(marker, labelCase!.smallCaps, labelCase!.turkishCase);
      }
      const labelAlignment = list?.definition.children.find(entry => entry.localName === "lvlJc");
      const labelAdjust = labelAlignment && attribute(labelAlignment, "val");
      if (pdf && marker && (labelAdjust === "center" || labelAdjust === "right" || labelAdjust === "end")) {
        const label = styles[0]!, prefix = marker + (list!.suffix === " " ? " " : "");
        const size = docxScript(label.size ?? (kind === "heading" ? 18 : 11), label.verticalAlign, kind === "heading" || label.bold, !!label.italic, label.fontFamily).size;
        let lastSize = size;
        if (label.smallCaps) for (const part of docxSmallCaps(prefix, size, label.turkishCase)) lastSize = part.size;
        // Alignment uses the label's ink extent; body advance includes positive terminal spacing.
        const width = markerWidth(prefix, label.smallCaps, label.turkishCase) - Math.max(0, docxCharacterSpacing(label.characterSpacing, lastSize));
        indent = {...indent, left: indent?.left ?? 0, firstLine: (indent?.firstLine ?? 0) - width / (labelAdjust === "center" ? 2 : 1)};
      }
      const mark = element.children.find(child => child.localName === "pPr") ?? element;
      const markFont = styleFonts(element, mark);
      const markSize = mark.children.find(child => child.localName === "rPr")?.children.find(child => child.localName === "sz");
      const paragraphFont = {size: markSize ? docxRunSize(attribute(markSize, "val") ?? "") : markFont.size,
        bold: markFont.bold, italic: markFont.italic, fontFamily: fonts?.resolve(element, mark).fontFamily};
      let word97Endnotes: NonNullable<DocBlock["word97Endnotes"]> = [];
      let word97Footnotes: NonNullable<DocBlock["word97Footnotes"]> = [];
      let word97Comment: DocBlock["word97Comment"];
      const deletedText = outputFormat === "doc" ? docxWord97Deletions(element) : undefined;
      let word97Deletions: NonNullable<DocBlock["word97Deletions"]> = [];
      let word97Fields: NonNullable<DocBlock["word97Fields"]> = [];
      let word97Bookmarks: NonNullable<DocBlock["word97Bookmarks"]> = [];
      let bookmarks: NonNullable<DocBlock["bookmarks"]> = [];
      const bookmarkStarts = new Map<string, {name: string; start: number}>();
      let fixedStyle: NonNullable<DocBlock["styles"]>[number] | undefined;
      let commentAnchors: NonNullable<DocBlock["comments"]> = [];
      const flush = (empty = false) => {
        const value = outputFormat === "doc" ? text : text.split("\n").map(line => line.trim()).join("\n");
        if (empty || value || word97Fields.length || commentAnchors.length || pdf && text === " ") {
          const trimmedStyles: NonNullable<DocBlock["styles"]> = [];
          if (!pdf && outputFormat !== "doc" && styles.length) {
            let sourceOffset = 0, outputOffset = 0;
            for (const line of text.split("\n")) {
              const trimmed = line.trim(), start = sourceOffset + line.indexOf(trimmed);
              for (const style of styles) {
                const first = Math.max(start, style.start), end = Math.min(start + trimmed.length, style.end);
                if (end > first) trimmedStyles.push({...style, start: outputOffset + first - start, end: outputOffset + end - start});
              }
              sourceOffset += line.length + 1; outputOffset += trimmed.length + 1;
            }
          }
          const preserveText = outputFormat === "doc" || outputFormat === "txt" && !!list?.marker || pdf && (styles.length || tabStops.length || text.includes("\t"));
          const trimmedOffset = (offset: number) => {
            let sourceOffset = 0, outputOffset = 0;
            for (const line of text.split("\n")) {
              const trimmed = line.trim(), start = line.indexOf(trimmed);
              if (offset <= sourceOffset + line.length)
                return outputOffset + Math.max(0, Math.min(trimmed.length, offset - sourceOffset - start));
              sourceOffset += line.length + 1; outputOffset += trimmed.length + 1;
            }
            return value.length;
          };
          const anchors = preserveText ? commentAnchors : commentAnchors.map(comment => ({...comment, offset: trimmedOffset(comment.offset)}));
          const marks = preserveText ? bookmarks : bookmarks.map(mark => ({...mark, offset: trimmedOffset(mark.offset)}));
          blocks.push({...(anchors.length ? {comments: anchors} : {}),... (preserveText ? {kind, text, styles, portionBoundaries, ...(hyperlinkRanges.length ? {hyperlinkRanges} : {}), ...(word97Deletions.length ? {word97Deletions} : {}), ...(word97Comment ? {word97Comment} : {}), ...(word97Fields.length ? {word97Fields} : {}), ...(word97Bookmarks.length ? {word97Bookmarks} : {}), ...(word97Footnotes.length ? {word97Footnotes} : {}), ...(word97Endnotes.length ? {word97Endnotes} : {})} : {kind, text: value, ...(trimmedStyles.length ? {styles: trimmedStyles} : {})}), alignment, textAlignment: properties?.textAlignment, decimalListId: outputFormat === "doc" ? list?.decimalListId : undefined, direction: properties?.direction, doNotExpandShiftReturn, justifyLinesWithShrinking, indent, tabStops, defaultTabStop, paragraphFont, paragraphFill, ...(pendingFootnotes.length ? {footnotes: pendingFootnotes} : {}), lineSpacing, keepLines});
          if (marks.length) blocks.at(-1)!.bookmarks = marks;
          if (indent) indent = {...indent, firstLine: 0};
        }
        text = ""; styles = []; hyperlinkRanges = []; commentAnchors = []; portionBoundaries = []; word97Deletions = []; word97Comment = undefined; word97Fields = []; word97Bookmarks = []; bookmarks = []; bookmarkStarts.clear(); word97Footnotes = []; word97Endnotes = []; pendingFootnotes = []; fixedStyle = undefined;
      };
      // Keep one empty owning line before page floats, including at page breaks.
      let anchorOnly = false;
      if (pdf && !list) for (const item of pptxElements(element, "anchor", "inline", "pict", "t", "tab", "br", "cr", "oMath", "oMathPara", "sym", "noBreakHyphen", "softHyphen", "fldSimple", "fldChar", "commentReference", "commentRangeEnd", "bookmarkStart", "bookmarkEnd", ...resolveNotes.keys())) {
        if (item.localName === "t" && !item.text.length) continue;
        if (item.localName !== "anchor") { anchorOnly = false; break; }
        anchorOnly = true;
      }
      if (anchorOnly) blocks.push({kind, text: "", indent, lineSpacing, keepLines, paragraphFill, paragraphFont});
      const mixedPictures = pdf && [...pptxElements(element, "t")].some(run => run.text.length > 0);
      const fields = new DocxBodyFields();
      const word97Complex: {instruction: string; field?: NonNullable<DocBlock["word97Fields"]>[number]}[] = [];
      let evaluatedConditional: ReturnType<typeof docxConditionalInstruction>;
      let evaluatedStatistic: number | undefined;
      let evaluatedStyleReference: number | undefined;
      let fieldId = 0;
      const runs = [...element.children].reverse().map(run => ({run, word97Insertion: undefined as NonNullable<DocBlock["styles"]>[number]["word97Insertion"], word97Field: undefined as NonNullable<DocBlock["word97Fields"]>[number] | undefined, characterStyle: undefined as number | undefined, hidden: undefined as false | undefined, documentField: undefined as typeof fields.document, owner: undefined as XmlElement | undefined, ruby: undefined as DocxRuby | undefined, combineBrackets: undefined as string | undefined, combine: false, rotation: false, autoKerning: false, bold: false, italic: false, caps: false, smallCaps: false, imprint: false, shadow: false, emboss: false, outline: false, border: undefined as DocxRunBorder | undefined, emphasis: undefined as number | undefined, horizontalScale: undefined as number | undefined, characterSpacing: undefined as number | undefined, fontFamily: undefined as DocxFontFamily | undefined, sourceFontFamily: undefined as string | undefined, strike: false as boolean | "double", underline: 0, underlineColor: undefined as string | undefined, color: undefined as string | undefined, highlight: false as boolean | string, position: undefined as number | undefined, italicCs: false, fontFamilyCs: undefined as string | undefined, boldCs: false, sizeCs: undefined as number | undefined, size: undefined as number | undefined, baselineRise: undefined as number | undefined, baselineReset: undefined as boolean | undefined, verticalAlign: undefined as "superscript" | "subscript" | undefined, uri: undefined as string | undefined, linkSource: undefined as number | undefined, linkBold: false}));
      while (runs.length) {
        const current = runs.pop()!;
        const textStart = text.length;
        let {linkSource, linkBold} = current;
        let {run} = current;
        const {ruby} = current;
        if (outputFormat === "txt" && run.localName === "rt") continue;
        let {word97Field, word97Insertion} = current;
        if (outputFormat === "doc" && run.localName === "ins") {
          const author = attribute(run, "author") ?? "", date = new Date(attribute(run, "date") ?? "");
          if (author.length > 0xfffe) throw new Error("DOC insertion author exceeds the Word97 string limit");
          if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 1900 || date.getUTCFullYear() > 2411)
            throw new Error("Invalid Word97 insertion date");
          word97Insertion = {author, date: (date.getUTCMinutes() | date.getUTCHours() << 6 | date.getUTCDate() << 11
            | (date.getUTCMonth() + 1) << 16 | (date.getUTCFullYear() - 1900) << 20 | date.getUTCDay() << 29) >>> 0};
        }
        if (pdf && (run.localName === "commentRangeEnd" || run.localName === "commentReference")) {
          const id = attribute(run, "id") ?? "", comment = comments.get(id);
          if (comment && (run.localName === "commentRangeEnd" || !commentEnds.has(id)))
            commentAnchors.push({...comment, offset: text.length});
          continue;
        }
        if (word97Annotation) {
          if (run === word97Annotation.start) {
            word97Comment = {start: text.length, end: -1, reference: -1, text: word97Annotation.text,
              author: word97Annotation.author, initials: word97Annotation.initials, date: word97Annotation.date};
            continue;
          }
          if (run === word97Annotation.end) {
            if (!word97Comment) throw new Error("DOC comment range must stay in one body paragraph");
            word97Comment.end = text.length;
            continue;
          }
          if (run === word97Annotation.reference) {
            if (!word97Comment || word97Comment.end !== text.length) throw new Error("Invalid DOCX comment range/reference order");
            word97Comment.reference = text.length;
            text += "\x05";
            word97CommentHandled = true;
            continue;
          }
        }
        if (pdf && body && run.localName === "bookmarkStart") {
          const name = attribute(run, "name");
          if (name) bookmarks.push({name, offset: text.length, start: true});
        }
        if (outputFormat === "doc") {
          if (run.localName === "bookmarkStart") {
            const id = attribute(run, "id"), name = attribute(run, "name");
            if (id !== undefined && name) bookmarkStarts.set(id, {name, start: text.length});
          } else if (run.localName === "bookmarkEnd") {
            const id = attribute(run, "id"), start = id === undefined ? undefined : bookmarkStarts.get(id);
            if (start && text.length > start.start) word97Bookmarks.push({...start, end: text.length});
            if (id !== undefined) bookmarkStarts.delete(id);
          }
          const complex = word97Complex.at(-1);
          if (run.localName === "fldSimple") {
            const instruction = attribute(run, "instr") ?? "";
            if (docxPageField(instruction) === "PAGE") {
              word97Field = {start: text.length, end: text.length, instruction: " " + instruction.trim() + " "};
              word97Fields.push(word97Field);
            }
          } else if (run.localName === "instrText" && complex) {
            if (complex.instruction.length + run.text.length > 16384) throw new Error("DOCX field instruction exceeds supported size");
            complex.instruction += run.text;
          } else if (run.localName === "fldChar") {
            const marker = attribute(run, "fldCharType");
            if (marker === "begin") word97Complex.push({instruction: ""});
            else if (marker === "separate" && complex && docxPageField(complex.instruction) === "PAGE") {
              complex.field = {start: text.length, end: text.length, instruction: " " + complex.instruction.trim() + " "};
              word97Fields.push(complex.field);
            } else if (marker === "end") word97Complex.pop();
          }
        }
        let {characterStyle, hidden, documentField, combineBrackets, combine, rotation, autoKerning, bold, italic, caps, smallCaps, imprint, shadow, emboss, outline, border, emphasis, horizontalScale, characterSpacing, fontFamily, sourceFontFamily, strike, underline, underlineColor, color, highlight, baselineRise, baselineReset, verticalAlign, position, size, sizeCs, fontFamilyCs, boldCs, italicCs, uri} = current;
        if (pdf && run.localName === "instrText") { fields.addInstruction(run.text); continue; }
        const fieldEnd = pdf && run.localName === "fldChar" && attribute(run, "fldCharType") === "end" ? fields.document : undefined;
        const simplePageField = pdf && run.localName === "fldSimple" ? docxPageInstruction(attribute(run, "instr") ?? "") : undefined;
        const pageField = pdf && (simplePageField?.field || run.localName === "fldChar" && fields.marker(attribute(run, "fldCharType"), ++fieldId));
        const pageFieldFormat = pageField ? run.localName === "fldSimple" ? simplePageField?.numberFormat : fields.numberFormat : undefined;
        if (pdf && run.localName === "fldChar" && attribute(run, "fldCharType") === "separate") {
          fields.document ??= fields.arithmeticFormula();
          if (fields.stringInput || fields.document?.name === "variable-set") {
            fields.suppress = true;
            portionBoundaries.push(text.length);
          }
        }
        if (pdf && run.localName === "fldSimple") {
          if (docxAskInstruction(attribute(run, "instr") ?? "") || docxSetInstruction(attribute(run, "instr") ?? "")) {
            // An empty Writer field has zero width but separates visible portions.
            portionBoundaries.push(text.length);
            continue;
          }
          const statistic = docxBodyField(attribute(run, "instr") ?? "");
          if (statistic === "NUMWORDS" || statistic === "NUMCHARS") {
            documentField = {name: statistic === "NUMWORDS" ? "word-count" : "character-count", id: ++fieldId, fixed: false};
            if (pptxElements(run, "t").next().done) run = {...run, localName: "t", text: "", children: []};
          }
          const style = docxStyleReferenceInstruction(attribute(run, "instr") ?? "");
          if (style !== undefined) {
            documentField = {name: "style-ref", id: ++fieldId, fixed: false, style};
            if (pptxElements(run, "t").next().done) run = {...run, localName: "t", text: "", children: []};
          }
          const conditional = docxConditionalInstruction(attribute(run, "instr") ?? "");
          if (conditional) documentField = {name: "conditional-text", id: text.length, fixed: false, conditional};
          const formula = docxArithmeticInstruction(attribute(run, "instr") ?? "");
          if (formula !== undefined) documentField = {name: "table-formula", id: ++fieldId, fixed: false, formula};
        }
        const activeField = documentField ?? fields.document ?? (fieldEnd?.name === "style-ref" || fieldEnd?.name === "table-formula" || fieldEnd?.name === "word-count" || fieldEnd?.name === "character-count" ? fieldEnd : undefined);
        let statisticText: string | undefined;
        if (activeField?.name === "word-count" || activeField?.name === "character-count") {
          hasStatistics = true;
          if (["t", "tab", "br", "cr"].includes(run.localName) || fieldEnd === activeField) {
            statisticText = evaluatedStatistic === activeField.id ? "" : String((activeField.name === "character-count" ? statistics?.characters : statistics?.words) ?? 0);
            evaluatedStatistic = activeField.id;
          }
        }
        let styleReferenceText: string | undefined;
        if (pdf && activeField?.name === "style-ref" && (["t", "tab", "br", "cr", "noBreakHyphen", "softHyphen"].includes(run.localName) || fieldEnd === activeField)) {
          styleReference ??= docxStyleReferences(root, styleRoot);
          styleReferenceText = evaluatedStyleReference === activeField.id ? "" : styleReference(element, activeField.style);
          evaluatedStyleReference = activeField.id;
        }
        const activeConditional = activeField?.name === "conditional-text" ? activeField.conditional : undefined;
        let conditionalText: string | undefined;
        // Resolve supported body IF text once, using the first cached run's style.
        // Non-PDF exports retain their existing cached display.
        if (activeConditional
          && ["t", "tab", "br", "cr", "noBreakHyphen", "drawing", "pict"].includes(run.localName)) {
          if (evaluatedConditional === activeConditional) continue;
          evaluatedConditional = activeConditional;
          const greaterEqual = activeConditional.condition.includes(">=");
          const greater = activeConditional.condition.includes(">");
          const lessEqual = activeConditional.condition.includes("<=");
          const [left, right] = activeConditional.condition.split(greaterEqual ? ">=" : greater ? ">" : lessEqual ? "<=" : "<");
          const selected = greaterEqual ? Number(left) >= Number(right) : greater ? Number(left) > Number(right) : lessEqual ? Number(left) <= Number(right) : Number(left) < Number(right);
          conditionalText = selected ? activeConditional.whenTrue : activeConditional.whenFalse;
        }
        if (pageField && run.localName === "fldSimple") run = [...pptxElements(run, "r")][0] ?? run;
        if (pdf && fields.suppress && ["t", "tab", "br", "cr", "drawing", "pict"].includes(run.localName)) continue;
        if (run.localName === "hyperlink") {
          if (pdf) linkSource = ++hyperlinkSource;
          uri = hyperlinks.get(attribute(run, "id") ?? "");
          const anchor = pdf && body && attribute(run, "anchor");
          if (!uri && anchor) uri = `#${anchor}`;
          linkBold = false;
          if (pdf && body && uri) {
            // Writer saves the final nonempty text portion's hyperlink style.
            // Whitespace still supplies that style even when import trims it.
            let last: XmlElement | undefined;
            for (const candidate of pptxElements(run, "r"))
              for (const part of pptxElements(candidate, "t")) if (part.text.length) {last = candidate; break;}
            const property = last?.children.find(child => child.localName === "rPr")?.children.find(child => child.localName === "b");
            linkBold = !!property && [undefined, "1", "true", "on"].includes(attribute(property, "val"));
          }
          if (outputFormat === "doc" && uri) {
            if (uri.length > 8192) throw new Error("DOCX hyperlink URL exceeds supported size");
            word97Field = {start: text.length, end: text.length, instruction: ' HYPERLINK "' + uri.replaceAll("\\", "\\\\").replaceAll('"', '\\"') + '"', uri};
            word97Fields.push(word97Field);
          }
        }
        if (run.localName === "r") {
          const selectedFont = fonts?.resolve(element, run);
          fontFamily = selectedFont?.fontFamily;
          sourceFontFamily = selectedFont?.sourceFontFamily;
          const inherited = styleFonts(element, run);
          if (inherited.hidden) continue;
          ({characterStyle, combineBrackets, combine, rotation, autoKerning, bold, italic, caps, smallCaps, imprint, shadow, emboss, outline, border, emphasis, horizontalScale, characterSpacing, size, sizeCs, fontFamilyCs, boldCs, italicCs, color, baselineRise, verticalAlign, underline, underlineColor, strike} = inherited);
          // Direct properties below, including explicit false, remain stronger.
          // Authored character styles keep their existing resolved font state.
          if (linkBold && !characterStyle && !activeField) bold = true;
          highlight = inherited.highlight || inherited.shading || false;
          if (pdf && inherited.autoColor && inherited.shading) color = docxRunTextColor(parseInt(inherited.shading, 16));
          for (const property of run.children.find(child => child.localName === "rPr")?.children ?? []) {
            const enabled = [undefined, "1", "true", "on"].includes(attribute(property, "val"));
            // Hidden runs were filtered above; retain an authored visible reset.
            if (pdf && property.localName === "vanish" && !enabled) hidden = false;
            if (property.localName === "b") bold = enabled;
            if (property.localName === "i") italic = enabled;
            if (pdf && (property.localName === "strike" || property.localName === "dstrike")) {
              const enabled = docxRunStrike(property.localName, attribute(property, "val"));
              if (enabled) strike = enabled;
            }
            if (pdf && property.localName === "u") {
              if (attribute(property, "val") !== undefined) underline = docxRunUnderline(attribute(property, "val"));
              underlineColor = underline ? docxRunUnderlineColor(attribute(property, "color"), ["themeColor", "themeTint", "themeShade"].some(name => attribute(property, name) !== undefined), pdf) : undefined;
            }
            if (pdf && property.localName === "position") position = docxRunPosition(attribute(property, "val") ?? "") || undefined;
            if (outputFormat === "doc" && property.localName === "rFonts") fontFamily = docxRunFont(attribute(property, "ascii"), attribute(property, "hAnsi"));
            if (property.localName === "sz") size = docxRunSize(attribute(property, "val") ?? "");
            if (property.localName === "vertAlign") {
              const value = attribute(property, "val");
              verticalAlign = value === "superscript" || value === "subscript" ? value : undefined;
              baselineReset = pdf && value === "baseline" || undefined;
            }
          }
        }
        if (pdf && run.localName === "ruby") {
          if (ruby) throw new Error("Unsupported nested DOCX ruby");
          const properties = run.children.find(child => child.localName === "rubyPr");
          const value = (name: string) => {const property = properties?.children.find(child => child.localName === name); return property && attribute(property, "val");};
          const alignment = docxRubyAlignment(value("rubyAlign"));
          for (const part of [...run.children].reverse()) if (part.localName === "rt" || part.localName === "rubyBase") {
            const annotation = part.localName === "rt", size = value(annotation ? "hps" : "hpsBaseText");
            runs.push({...current, run: part, ruby: {id: text.length, annotation, alignment, size: size === undefined ? undefined : docxRunSize(size)}});
          }
          continue;
        }
        if (ruby?.size !== undefined) size = ruby.size;
        const offset = position === undefined ? {baselineRise, baselineReset} : position === 0 ? {verticalAlign: undefined} : {
          verticalAlign: undefined,
          size: size ?? (kind === "heading" ? 18 : 11),
          position,
          baselineRise: docxPosition(position, size ?? (kind === "heading" ? 18 : 11), bold, italic, fontFamily).baselineRise
        };
        if (pageField) {
          styles.push({start: text.length, end: text.length + 1, autoKerning, bold, italic, smallCaps, imprint, shadow, emboss, outline, border, emphasis, horizontalScale, characterSpacing, fontFamily, sourceFontFamily, strike, underline, underlineColor, color, highlight, verticalAlign, size, sizeCs, fontFamilyCs, boldCs, italicCs, uri, pageField, pageFieldFormat, ...offset});
          text += "1";
          continue;
        }
        if (pdf && (run.localName === "oMath" || run.localName === "oMathPara")) {
          const math = docxMathBox(run);
          if (math.display) flush();
          styles.push({start: text.length, end: text.length + 1, ...styleFonts(element, run), fontFamily: fonts?.resolve(element, run).fontFamily, math});
          text += "\ufffc";
          if (math.display) flush();
        }
        else if (styleReferenceText !== undefined || statisticText !== undefined || conditionalText !== undefined || deletedText?.has(run) || run.localName === "t" || run.localName === "tab" || run.localName === "noBreakHyphen" || fieldEnd?.name === "table-formula" && !fields.document) {
          const space = [run, current.owner, element, root.children[0]?.children.find(child => child.localName === "body"), root.children[0]]
            .map(node => node?.attributes.find(attr => attr.name === "xml:space")?.value).find(value => value === "preserve" || value === "default");
          let start = 0, end = run.text.length;
          if ((run.localName === "t" || run.localName === "delText") && space !== "preserve") {
            while (start < end && " \t\r\n".includes(run.text[start]!)) start++;
            while (end > start && " \t\r\n".includes(run.text[end - 1]!)) end--;
          }
          const value = (styleReferenceText === undefined ? undefined : caps ? docxDisplayUppercase(styleReferenceText) : styleReferenceText) ?? statisticText ?? (conditionalText !== undefined ? caps ? docxDisplayUppercase(conditionalText) : conditionalText : run.localName === "noBreakHyphen" ? "\u2011" : run.localName === "tab" ? "\t" : caps ? docxDisplayUppercase(run.text.slice(start, end)) : run.text.slice(start, end));
          // Preserve imported spaces independently of whether the run has explicit formatting.
          if (pdf) {
            const style = {characterStyle, hidden, documentField: conditionalText !== undefined || activeField?.name === "table-formula" ? activeField : undefined, preserveSpace: true, start: text.length, end: text.length + value.length, ruby, rotation, combineBrackets, combine, autoKerning, bold, italic, caps, smallCaps, imprint, shadow, emboss, outline, border, emphasis, horizontalScale, characterSpacing, fontFamily, sourceFontFamily, strike, underline, underlineColor, color, highlight, verticalAlign, size, sizeCs, fontFamilyCs, boldCs, italicCs, uri, ...offset};
            // A cached arithmetic field is one completed portion. Its final run
            // supplies formatting, including the complex field's closing marker.
            if (activeField?.name === "table-formula" && fixedStyle?.documentField === activeField) Object.assign(fixedStyle, style, {start: fixedStyle.start});
            else { styles.push(style); if (activeField?.name === "table-formula") fixedStyle = style; }
          }
          else if (word97Insertion || fontFamily || size || bold || italic || color || highlight || underline === 1 || strike === true || verticalAlign === "superscript" || verticalAlign === "subscript") styles.push({word97Insertion, start: text.length, end: text.length + value.length, bold, italic, underline, strike, verticalAlign, color, highlight, size, fontFamily});
          const deletion = deletedText?.get(run);
          if (deletion && value.length) word97Deletions.push({start: text.length, end: text.length + value.length, ...deletion});
          text += value;
          const retainedField = word97Field ?? word97Complex.at(-1)?.field;
          if (retainedField) retainedField.end = text.length;
        }
        else if (word97EndnoteBlocks?.has(run)) {
          word97Endnotes.push({offset: text.length, blocks: word97EndnoteBlocks.get(run)!});
          word97EndnoteBlocks.delete(run);
          text += "\x02";
        }
        else if (word97Notes?.has(run)) {
          word97Footnotes.push({start: text.length, note: word97Notes.get(run)!});
          word97Notes.delete(run);
          text += "\x02";
        }
        else if (outputFormat === "txt" && resolveNotes.has(run.localName)) text += resolveNotes.get(run.localName)!(run);
        else if (outputFormat === "html" && resolveNotes.has(run.localName)) {
          const label = resolveNotes.get(run.localName)!(run);
          styles.push({start: text.length, end: text.length + label.length, bold: false, italic: false, htmlNote: htmlNotes.get(`${run.localName}:${label}`)!});
          text += label;
        }
        else if (pdf && resolveNotes.has(run.localName)) {
          let customMark: DocxNoteLabel | undefined;
          if (["1", "true", "on"].includes(attribute(run, "customMarkFollows") ?? "")) {
            const next = runs.at(-1);
            if (!current.owner || next?.owner !== current.owner || !["t", "sym"].includes(next.run.localName)) throw new Error(`Unsupported DOCX ${run.localName === "footnoteReference" ? "footnote" : "endnote"} reference`);
            if (next.run.localName === "sym") {
              customMark = docxNoteSymbol(attribute(next.run, "font"), attribute(next.run, "char"));
              runs.pop();
            } else {
              customMark = {text: ""};
              while (runs.at(-1)?.owner === current.owner && runs.at(-1)?.run.localName === "t") {
                customMark.text += runs.pop()!.run.text;
                if (customMark.text.length > 16384) throw new Error("DOCX note label exceeds supported size");
              }
              if (!customMark.text) throw new Error("Invalid DOCX custom note label");
            }
          }
          // Dedicated anchor properties override surrounding run formatting only when authored.
          const {noteAnchorUnderlines, noteAnchorColors, noteAnchorSizes, noteAnchorBolds, noteAnchorItalics, noteAnchorStrikes} = styleFonts(element, run);
          bold = (run.localName === "footnoteReference" ? noteAnchorBolds.footnoteReference : noteAnchorBolds.endnoteReference) ?? bold;
          italic = (run.localName === "footnoteReference" ? noteAnchorItalics.footnoteReference : noteAnchorItalics.endnoteReference) ?? italic;
          strike = (run.localName === "footnoteReference" ? noteAnchorStrikes.footnoteReference : noteAnchorStrikes.endnoteReference) ?? strike;
          const anchorColor = run.localName === "footnoteReference" ? noteAnchorColors.footnoteReference : noteAnchorColors.endnoteReference;
          if (anchorColor) color = docxRunColor(attribute(anchorColor, "val"), ["themeColor", "themeTint", "themeShade"].some(name => attribute(anchorColor, name) !== undefined));
          const anchorUnderline = run.localName === "footnoteReference" ? noteAnchorUnderlines.footnoteReference : noteAnchorUnderlines.endnoteReference;
          if (anchorUnderline) {
            underline = docxRunUnderline(attribute(anchorUnderline, "val"));
            underlineColor = underline ? docxRunUnderlineColor(attribute(anchorUnderline, "color"), ["themeColor", "themeTint", "themeShade"].some(name => attribute(anchorUnderline, name) !== undefined), pdf) : undefined;
          }
          const marker = resolveNotes.get(run.localName)!(run, customMark);
          fontFamily = customMark?.fontFamily ?? fonts?.anchorFamily(run.localName === "footnoteReference" ? "footnoteReference" : "endnoteReference") ?? fontFamily;
          const anchorSize = run.localName === "footnoteReference" ? noteAnchorSizes.footnoteReference : noteAnchorSizes.endnoteReference;
          const citationSize = anchorSize ? docxRunSize(attribute(anchorSize, "val") ?? "") : size ?? (kind === "heading" ? 18 : 11);
          styles.push({start: text.length, end: text.length + marker.length, bold, italic, fontFamily, strike, underline, underlineColor, color, highlight, uri, citationSize, sizeCs, fontFamilyCs, boldCs, italicCs, footnoteReference: run.localName === "footnoteReference",
            size: citationSize, verticalAlign: "superscript"});
          text += marker;
          if (footnoteHeight(pendingFootnotes) > height) throw new Error("Unsupported DOCX footnotes: notes do not fit on page");
        }
        else if (run.localName === "br" && ["page", "column"].includes(attribute(run, "type") ?? "")) {
          const kind = attribute(run, "type") === "column" ? "columnBreak" : "pageBreak";
          // Repeated content-free column breaks within a paragraph advance once.
          if (pdf && kind === "columnBreak" && !text && blocks.length > firstBlock && blocks.at(-1)?.kind === "columnBreak") continue;
          // Writer finishes the empty first section paragraph before a hard page break.
          flush(pdf && kind === "pageBreak" && firstInSection && blocks.length === firstBlock);
          // TXT keeps the text split, not the layout marker. A break-only
          // paragraph is retained by the empty-paragraph fallback below.
          if (outputFormat !== "txt" || kind !== "pageBreak") blocks.push({kind});
        }
        else if (run.localName === "br" || run.localName === "cr") {
          // Empty manual lines use the break's font metrics. Its hyperlink
          // ownership remains independent of either neighboring visible run.
          if (pdf) styles.push({start: text.length, end: text.length + 1, size, bold, italic, fontFamily, uri});
          text += "\n";
        }
        else if (pdf && run.localName === "AlternateContent" && [...pptxElements(run, "Choice")].some(choice =>
          [...pptxElements(choice, "txbxContent")].length && [...pptxElements(choice, "bodyPr")].length && [...pptxElements(choice, "extent")].length && docxTextFrame(choice))) {
          const choice = [...pptxElements(run, "Choice")].find(choice => [...pptxElements(choice, "txbxContent")].length && [...pptxElements(choice, "bodyPr")].length && [...pptxElements(choice, "extent")].length && docxTextFrame(choice))!;
          runs.push({...current, run: choice});
        }
        else if (run.localName === "drawing" || run.localName === "pict") {
          const previousImage = !text && blocks.length > firstBlock ? blocks.at(-1) : undefined;
          const blip = [...pptxElements(run, "blip")][0];
          const id = blip && attribute(blip, "embed");
          if (outputFormat === "doc") {
            if (!id || [...pptxElements(run, "inline")].length !== 1 || [...pptxElements(run, "anchor")].length)
              throw new Error("DOC export requires embedded inline PNG pictures");
            const transforms = [...pptxElements(run, "xfrm")];
            if (transforms.length > 1 || transforms.some(transform => docxImageRotation(attribute(transform, "rot")) ||
              docxImageFlip(attribute(transform, "flipH")) || docxImageFlip(attribute(transform, "flipV"))) ||
              [...pptxElements(run, "srcRect"), ...pptxElements(run, "fillRect")].some(rectangle =>
                docxImageCropEdges(["l", "t", "r", "b"].map(name => attribute(rectangle, name))).some(edge => edge !== 0)) ||
              [...pptxElements(run, "tile")].length)
              throw new Error("DOC export does not support transformed pictures");
          }
          if (!id) {
            if (pdf) for (const content of pptxElements(run, "txbxContent")) {
              const geometry = docxTextFrame(run);
              if (!geometry && run.localName === "drawing") continue;
              const position = geometry?.inline ? {x: 0, y: 0} : undefined;
              const frame = geometry ? {...geometry, first: true, ...(position ? {position} : {})} : undefined;
              textBoxes.push(content);
              if (position && geometry) {
                styles.push({start: text.length, end: text.length + 1, bold, italic, size, fontFamily,
                  image: {bytes: new Uint8Array(), width: geometry.width, height: geometry.height, margins: {left: 0, right: 0}, textFrame: position}});
                text += "\ufffc";
              }
              let first = true;
              for (const paragraph of pptxElements(content, "p", "tbl")) {
                if (pageSize) pageSizes.set(paragraph, pageSize);
                if (frame) textFrames.set(paragraph, {...frame, first});
                first = false;
              }
            }
            continue;
          }
          const path = relTargets.get(id), source = path ? entries.get(path) : undefined;
          if (!source) throw new Error("Missing referenced DOCX image");
          const imageBytes = pdf ? docxColorReplacementImage(docxDuotoneImage(source, blip), blip) : source;
          const pagePosition = pdf ? docxImageAnchor([...pptxElements(run, "anchor")]) : undefined;
          if (pagePosition?.verticalRelativeFrom === "paragraph") throw new Error("Unsupported DOCX floating picture: paragraph-relative PDF export");
          if (pagePosition?.horizontalRelativeFrom === "margin") throw new Error("Unsupported DOCX floating picture: margin-relative PDF export");
          if (pagePosition?.behindText) throw new Error("Unsupported DOCX floating picture: behind-text PDF export");
          const inline = pdf && !pagePosition ? [...pptxElements(run, "inline")][0] : undefined;
          // Inline distance values are ignored by Writer; presence clears the default.
          let imageMargins: DocBlock["imageMargins"] = inline ? {
            left: attribute(inline, "distL") === undefined ? docxDefaultInlineDistance : 0,
            right: attribute(inline, "distR") === undefined ? docxDefaultInlineDistance : 0
          } : undefined;
          const extent = [...pptxElements(run, "extent"), ...pptxElements(run, "ext")][0];
          let width = docxImageDimension(extent && attribute(extent, "cx"), 432);
          let height = docxImageDimension(extent && attribute(extent, "cy"), 226.8);
          if (!pagePosition && width > contentWidth) { height *= contentWidth / width; width = contentWidth; }
          const transforms = [...pptxElements(run, "xfrm")];
          if (pdf && transforms.length > 1) throw new Error("Unsupported DOCX image rotation: multiple transforms");
          const rotation = pdf ? docxImageRotation(transforms[0] && attribute(transforms[0], "rot")) : 0;
          imageMargins = docxInlineImageMargins(width, height, rotation, imageMargins);
          let opacity: number | undefined;
          if (rotation && inline) for (const blip of pptxElements(run, "blip"))
            for (const effect of blip.children.filter(child => child.localName === "alphaModFix"))
              opacity = docxImageOpacity(attribute(effect, "amt"));
          const flipHorizontal = pdf && docxImageFlip(transforms[0] && attribute(transforms[0], "flipH"));
          const flipVertical = pdf && docxImageFlip(transforms[0] && attribute(transforms[0], "flipV"));
          let crop: DocBlock["crop"];
          if (pdf) {
            for (const rectangle of pptxElements(run, "srcRect")) {
              if (crop) throw new Error("Unsupported DOCX image crop: multiple source rectangles");
              crop = docxImageCropEdges(["l", "t", "r", "b"].map(name => attribute(rectangle, name)));
            }
            if (crop?.some(value => value !== 0)) {
              for (const placement of [...pptxElements(run, "tile"), ...pptxElements(run, "fillRect")]) {
                if (placement.localName === "tile" || placement.localName === "fillRect" && docxImageCropEdges(["l", "t", "r", "b"].map(name => attribute(placement, name))).some(value => value !== 0))
                  throw new Error("Unsupported DOCX image crop: tiled or offset destination fill");
              }
            }
          }
          const properties = [...pptxElements(run, "docPr")][0];
          const alt = properties ? [attribute(properties, "title"), attribute(properties, "descr")].filter(Boolean).join(" - ") : "";
          if (outputFormat === "doc" || inline && mixedPictures && !flipHorizontal && !flipVertical) {
            styles.push({start: text.length, end: text.length + 1, bold, italic, size, fontFamily, characterSpacing,
              image: {bytes: imageBytes, width, height, margins: imageMargins, crop, rotation, opacity}});
            text += "\ufffc";
            continue;
          }
          flush();
          if (imageMargins && previousImage?.imageMargins) previousImage.imageContinues = true;
          blocks.push({kind: "image", imageBytes, imageOpacity: opacity, width, height, rotation, flipHorizontal, flipVertical, crop, pagePosition, imageMargins, alt, alignment: inline ? alignment : undefined, ...(inline ? {paragraphFont, lineSpacing} : {})});
        } else if (run.localName !== "pPr" && run.localName !== "rPr") runs.push(...[...run.children].reverse().map(child => ({run: child, word97Insertion, word97Field, characterStyle, hidden, documentField, owner: run.localName === "r" ? run : current.owner, ruby, combineBrackets, combine, rotation, autoKerning, bold, italic, caps, smallCaps, imprint, shadow, emboss, outline, border, emphasis, horizontalScale, characterSpacing, fontFamily, sourceFontFamily, strike, underline, underlineColor, color, highlight, baselineRise, baselineReset, verticalAlign, position, size, sizeCs, fontFamilyCs, boldCs, italicCs, uri, linkSource, linkBold})));
        if (pdf && uri && linkSource !== undefined && text.length > textStart) {
          const previous = hyperlinkRanges.at(-1);
          if (previous?.source === linkSource && previous.end === textStart) previous.end = text.length;
          else hyperlinkRanges.push({start: textStart, end: text.length, source: linkSource});
        }
      }
      flush();
      if (blocks.length === firstBlock) blocks.push({kind, text: "", indent, lineSpacing, keepLines, paragraphFill, ...(pdf && (paragraphFont.size !== undefined || !textBoxes.length) ? {paragraphFont} : {})});
      const level = outlineLevel(element);
      if (level) {
        const paragraphs = blocks.slice(firstBlock).filter(block => block.kind === "heading" || block.kind === "paragraph");
        const first = paragraphs.find(block => block.text);
        if (first) first.outline = {level, title: paragraphs.map(block => block.text ?? "").join(" ")};
      }
      if (properties?.snapToGrid === false)
        for (let index = firstBlock; index < blocks.length; index++) blocks[index]!.snapToGrid = false;
      if (properties?.suppressLineNumbers)
        for (let index = firstBlock; index < blocks.length; index++) blocks[index]!.suppressLineNumbers = true;
      if (keepNext && [undefined, "1", "true", "on"].includes(attribute(keepNext, "val")))
        for (let index = firstBlock; index < blocks.length; index++) blocks[index]!.keepNext = true;
      if (blocks.length > firstBlock) {
        if (pdf && properties) for (let index = firstBlock; index < blocks.length; index++) blocks[index]!.spacingContext = properties.context;
        if (spaceBefore !== undefined) blocks[firstBlock]!.spaceBefore = spaceBefore;
        const lastParagraphBlock = blocks[anchorOnly ? firstBlock : blocks.length - 1]!;
        if (spaceAfter !== undefined) lastParagraphBlock.spaceAfter = spaceAfter;
        if (bottomBorder) lastParagraphBlock.bottomBorder = bottomBorder;
      }
      pending.push(...textBoxes.reverse().map(element => ({element, body: false})));
    } else pending.push(...[...element.children].reverse().map(child => ({element: child, body: body && element.localName !== "tbl"})));
    const textFrame = textFrames.get(element);
    if (textFrame) for (let index = first; index < blocks.length; index++) blocks[index]!.textFrame = {...textFrame, first: textFrame.first && index === first};
    if (pageSize) for (let index = first; index < blocks.length; index++) blocks[index]!.pageSize = pageSize;
    if (pageSize && blocks.length > first) {
      if (pageSize !== previousPageSize) {
        if (pageSize.pageNumberStart !== undefined) blocks[first]!.pageNumberStart = pageSize.pageNumberStart;
        blocks[first]!.pageNumberFormat = pageSize.pageNumberFormat ?? "decimal";
      }
      previousPageSize = pageSize;
    }
  }
  if (word97EndnoteBlocks?.size) throw new Error("Unsupported DOCX endnote reference location");
  if (word97Annotation && !word97CommentHandled) throw new Error("Unsupported DOCX comment reference location");
  if (word97Notes?.size) throw new Error("Unsupported DOCX footnote reference location");
  if (remainingNotes) throw new Error("Unsupported DOCX footnote/endnote reference location");
  appendEndnotes(sectionEndnotes);
  appendEndnotes(endnotes);
  if (hasStatistics && statistics === undefined) {
    let words = 0, characters = 0;
    for (const block of blocks) for (const value of block.rows?.flat() ?? [block.text ?? ""]) {
      let inWord = false;
      for (const character of value) {
        characters++;
        if (!character.trim()) inWord = false;
        else if (!inWord) { words++; inWord = true; }
      }
    }
    // Import the final digits before line fitting, including multi-digit totals.
    return parseDocxBlocks(zipBytes, outputFormat, inputPath, footnoteNumbers, notePageCount, {words, characters});
  }
  return { ...documentMetadata(pdf ? entries.get("docProps/core.xml") : undefined), blocks, width, height, pageWidthTwips: Number(authoredWidth ?? 12240), pageBackground, stories, word97Header, word97Footer, pageBorders, renumberFootnotes, bodyTextOriginOffset: 0.1, addParaTableSpacing: doNotUseHTMLParagraphAutoSpacing };
}

function parseXlsxRows(zipBytes: Uint8Array, signal: AbortSignal, displayFormats: boolean | "standard" = false, exportFormulas = false, sheetPath?: string, entries = readZipArchiveEntries(zipBytes), textCells?: Set<string>, rightAlignedCells?: Set<string>): string[][] {
  const formats = new Map<number, string>();
  const styles: number[] = [];
  let date1904 = false;
  if (displayFormats) {
    const styleBytes = entries.get("xl/styles.xml"), workbookBytes = entries.get("xl/workbook.xml");
    if (styleBytes) {
      const root = parseXml(new TextDecoder().decode(styleBytes));
      for (const node of root.children.find(node => node.localName === "numFmts")?.children ?? []) {
        formats.set(Number(node.attributes.find(attr => attr.localName === "numFmtId")?.value), node.attributes.find(attr => attr.localName === "formatCode")?.value ?? "");
      }
      for (const node of root.children.find(node => node.localName === "cellXfs")?.children ?? [])
        styles.push(Number(node.attributes.find(attr => attr.localName === "numFmtId")?.value ?? 0));
    }
    if (workbookBytes) date1904 = ["1", "true", "on"].includes(parseXml(new TextDecoder().decode(workbookBytes)).children.find(node => node.localName === "workbookPr")?.attributes.find(attr => attr.localName === "date1904")?.value ?? "");
  }
  const sharedStrings: string[] = [];
  const sstBytes = entries.get("xl/sharedStrings.xml");
  if (sstBytes) {
    const root = parseXml(new TextDecoder().decode(sstBytes));
    const spreadsheetElement = (element: XmlElement) => ["", "http://schemas.openxmlformats.org/spreadsheetml/2006/main", "http://purl.oclc.org/ooxml/spreadsheetml/main"].includes(element.namespace);
    for (const si of pptxElements(root, "si")) {
      if (!spreadsheetElement(si)) continue;
      let text = "";
      for (const part of pptxElements(si, "t")) if (spreadsheetElement(part)) text += part.text;
      sharedStrings.push(decodeXlsxString(text).replaceAll("\r\n", "\n"));
    }
  }

  const decoder = new TextDecoder();
  const selected = sheetPath ?? xlsxSheets(
    entries.has("xl/workbook.xml") ? decoder.decode(entries.get("xl/workbook.xml")) : undefined,
    entries.has("xl/_rels/workbook.xml.rels") ? decoder.decode(entries.get("xl/_rels/workbook.xml.rels")) : undefined,
    entries.keys()
  )[0]?.path;
  if (!selected) return [];
  const sheetBytes = entries.get(selected);
  if (!sheetBytes) throw new Error(`Missing worksheet: ${selected}`);
  const sheetXml = decoder.decode(sheetBytes);
  let calculated = new Map<string, CellValue>();
  if (!exportFormulas) {
    const calculation = calculateMissingXlsxFormulas(new Map([...entries].filter(([path]) => path.endsWith(".xml") || path.endsWith(".rels"))
      .map(([path, bytes]) => [path, new TextDecoder().decode(bytes)])), selected, signal);
    let step = calculation.next();
    while (!step.done) step = calculation.next();
    calculated = step.value;
  }

  const rows: string[][] = [];
  const sheet = parseXml(sheetXml);
  let contentRows = 0;
  for (const row of (sheet.children.find(node => node.localName === "sheetData") ?? sheet).children) {
    if (row.localName !== "row") continue;
    const number = Number(row.attributes.find(attr => attr.localName === "r")?.value);
    if (Number.isSafeInteger(number) && number > 0 && number <= 1048576)
      while (rows.length < number - 1) rows.push([""]);
    const rowCells: string[] = [];
    let contentColumns = 0;
    for (const cell of row.children) {
      if (cell.localName !== "c") continue;
      const ref = cell.attributes.find(attr => attr.localName === "r")?.value ?? "";
      let column = 0;
      for (const ch of ref.toUpperCase()) {
        if (ch < "A" || ch > "Z") break;
        column = column * 26 + ch.charCodeAt(0) - 64;
      }
      if (!Number.isSafeInteger(column)) throw new RangeError("Column index exceeds safe storage addressing");
      while (rowCells.length < column - 1) rowCells.push("");
      const result = calculated.get(`${rows.length}:${rowCells.length}`);
      if (!cell.children.length && !result) { rowCells.push(""); continue; }
      const formula = exportFormulas ? cell.children.find(node => node.localName === "f")?.text : undefined;
      if (formula) { textCells?.add(`${rows.length}:${rowCells.length}`); rowCells.push("=" + formula); contentColumns = rowCells.length; continue; }
      const type = result ? result.kind === "string" ? "str" : result.kind === "boolean" ? "b" : result.kind === "error" ? "e" : "n" : cell.attributes.find(attr => attr.localName === "t")?.value ?? "n";
      if (["s", "inlineStr", "str"].includes(type)) textCells?.add(`${rows.length}:${rowCells.length}`);
      const raw = result ? result.kind === "blank" ? "" : String(result.kind === "boolean" ? Number(result.value) : result.value) : cell.children.find(node => node.localName === "v" && !node.attributes.length)?.text ?? "";
      if ((type === "n" || type === "e") && raw !== "") rightAlignedCells?.add(`${rows.length}:${rowCells.length}`);
      if (type === "inlineStr") {
        const parts = cell.children.find(node => node.localName === "is")?.children.flatMap(node =>
          node.localName === "t" ? [node.text] : node.localName === "r"
            ? node.children.filter(child => child.localName === "t").map(child => child.text) : []) ?? [];
        rowCells.push(decodeXlsxString(parts.join("")).replaceAll("\r\n", "\n"));
      }
      else if (type === "s") rowCells.push(sharedStrings[Number.parseInt(raw, 10)] ?? "");
      else if (type === "str") rowCells.push((result ? raw : decodeXlsxString(raw)).replaceAll("\r\n", "\n"));
      else if (type === "b") rowCells.push(raw === "1" || raw === "true" ? "TRUE" : "FALSE");
      else {
        const style = displayFormats && type === "n" ? Number(cell.attributes.find(attr => attr.localName === "s")?.value ?? 0) : undefined;
        const format = style === undefined ? undefined : styles[style];
        rowCells.push(displayFormats && type === "n" ? xlsxDisplayText(raw, format === undefined ? undefined : formats.get(format) ?? format, date1904, displayFormats !== "standard") : raw);
      }
      // Formulas occupy cells even when their result is empty; formatting alone does not.
      if (cell.children.some(node => node.localName === "f") ||
        (["s", "inlineStr", "str"].includes(type) ? rowCells.at(-1) !== "" : raw !== ""))
        contentColumns = rowCells.length;
    }
    if (textCells) rowCells.length = contentColumns;
    rows.push(rowCells.length ? rowCells : [""]);
    if (contentColumns) contentRows = rows.length;
  }
  if (textCells) rows.length = contentRows;
  return rows;
}

interface SlideImagePlacement {
  readonly bytes: Uint8Array;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface SlideTextBoxPlacement {
  readonly paragraphs: string[];
  readonly x: number;
  readonly topY: number;
  readonly width: number;
  readonly fontSize: number;
}

interface SlideTablePlacement {
  readonly rows: string[][];
  readonly x: number;
  readonly topY: number;
  readonly width: number;
}

function wrapTextLines(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let current = words[0]!;
  for (let i = 1; i < words.length; i++) {
    const word = words[i]!;
    if (current.length + 1 + word.length <= maxChars) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  lines.push(current);
  return lines;
}

function* pptxElements(root: XmlElement, name: string, ...names: string[]): Generator<XmlElement> {
  const pending = [root];
  while (pending.length) {
    const element = pending.pop()!;
    if (element.localName === name || names.includes(element.localName)) yield element;
    for (let index = element.children.length - 1; index >= 0; index--) pending.push(element.children[index]!);
  }
}
function pptxAttribute(element: XmlElement | undefined, name: string): string | undefined {
  return element?.attributes.find(attribute => attribute.name === name || name.includes(":") && attribute.prefix !== undefined && attribute.localName === name.slice(name.indexOf(":") + 1))?.value;
}
function pptxXml(bytes: Uint8Array): XmlElement {
  const text = new TextDecoder().decode(bytes);
  // Older generated slide fragments omit the namespace declarations and root.
  return parseXml(`<root xmlns:p="p" xmlns:a="a" xmlns:r="r" xmlns:n="n">${text.startsWith('<?xml') ? text.slice(text.indexOf('?>') + 2) : text}</root>`);
}
function parsePptxSlides(zipBytes: Uint8Array, pdf = false) {
  const entries = readZipArchiveEntries(zipBytes);
  const presentation = entries.get("ppt/presentation.xml");
  const root = presentation ? pptxXml(presentation) : undefined;
  const size = root ? [...pptxElements(root, "sldSz")][0] : undefined;
  const slideCx = Number(pptxAttribute(size, "cx") ?? 12192000);
  const slideCy = Number(pptxAttribute(size, "cy") ?? 6858000);
  if (!Number.isFinite(slideCx) || !Number.isFinite(slideCy) || slideCx <= 0 || slideCy <= 0) throw new Error("Invalid PPTX slide size");
  const relationships = (owner: string) => {
    const targets = new Map<string, string>();
    const slash = owner.lastIndexOf('/');
    const bytes = entries.get(owner.slice(0, slash + 1) + '_rels/' + owner.slice(slash + 1) + '.rels');
    if (bytes) for (const rel of pptxElements(pptxXml(bytes), 'Relationship')) {
      const id = pptxAttribute(rel, 'Id'), target = pptxAttribute(rel, 'Target');
      if (id && target && pptxAttribute(rel, 'TargetMode') !== 'External') targets.set(id, resolvePath('/' + owner.slice(0, slash), target).slice(1));
    }
    return targets;
  };
  const owner = root?.children.find(element => element.localName === 'presentation');
  const declared = owner?.children.find(element => element.localName === 'sldIdLst' && element.namespace === owner.namespace);
  const targets = relationships('ppt/presentation.xml');
  const slideKeys = declared ? declared.children.filter(element => element.localName === 'sldId' && element.namespace === declared.namespace).map(slide => {
    const id = slide.attributes.find(attribute => attribute.localName === 'id' && attribute.namespace && attribute.namespace !== 'http://www.w3.org/2000/xmlns/');
    const target = targets.get(id?.value ?? '');
    if (!target || !entries.has(target)) throw new Error('Missing referenced PPTX slide');
    return target;
  }) : [...entries.keys()].filter(key => key.startsWith('ppt/slides/slide') && key.endsWith('.xml') && key.slice(16,-4).length > 0 && [...key.slice(16,-4)].every(char => char >= '0' && char <= '9')).sort((a,b) => a.localeCompare(b, undefined, {numeric:true}));
  const slides: Array<{ name: string | undefined; title: string; bullets: string[]; images: SlideImagePlacement[]; textBoxes: SlideTextBoxPlacement[]; tables: SlideTablePlacement[]; pageWidth: number; pageHeight: number }> = [];
  for (const key of slideKeys) {
    const xml = new TextDecoder().decode(entries.get(key)!);
    const slideRoot = pptxXml(entries.get(key)!);
    if (pdf && !pptxElements(slideRoot, "chart").next().done)
      throw new Error("PPTX chart PDF conversion requires the asynchronous runSofficeCli API");
    const relTargets = relationships(key);
    const shapes: string[][] = [];
    const textBoxes: SlideTextBoxPlacement[] = [];
    let shapeIdx = 0;
    for (const sp of xml.matchAll(/<((?:[A-Za-z0-9_-]+:)?sp)\b[\s\S]*?<\/\1>/g)) {
      const paras: string[] = [];
      let maxSz = 1800;
      for (const p of sp[0].matchAll(/<((?:[A-Za-z0-9_-]+:)?p)\b[\s\S]*?<\/\1>/g)) {
        for (const szm of p[0].matchAll(/\bsz="(\d+)"/g)) {
          const val = Number.parseInt(szm[1]!, 10);
          if (val > 0) maxSz = val;
        }
        const runs = [...p[0].matchAll(/<((?:[A-Za-z0-9_-]+:)?t)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g)].map((t) =>
          unescapeXml(t[2] ?? "")
        );
        const line = runs.join("").trim();
        if (line) paras.push(line);
      }
      if (paras.length > 0) {
        shapes.push(paras);
        const offMatch = /<(?:[A-Za-z0-9_-]+:)?off\b[^>]*?\bx="(-?\d+)"[^>]*?\by="(-?\d+)"/.exec(sp[0]);
        const extMatch = /<(?:[A-Za-z0-9_-]+:)?ext\b[^>]*?\bcx="(\d+)"[^>]*?\bcy="(\d+)"/.exec(sp[0]);
        if (shapeIdx > 0 && offMatch) {
          const offX = Number.parseInt(offMatch[1]!, 10);
          const offY = Number.parseInt(offMatch[2]!, 10);
          const extCx = extMatch ? Number.parseInt(extMatch[1]!, 10) : Math.round(slideCx * 0.85);
          const x = Math.max(24, Math.min(660, (offX / slideCx) * 720));
          const width = Math.max(120, Math.min(720 - x - 24, (extCx / slideCx) * 720));
          const fontSize = Math.min(15, Math.max(10, Math.round((maxSz / 100) * 0.65)));
          const topY = Math.max(28, Math.min(330, 405 - (offY / slideCy) * 405 - fontSize));
          textBoxes.push({ paragraphs: paras, x, topY, width, fontSize });
        }
        shapeIdx++;
      }
    }

    const images: SlideImagePlacement[] = [];
    for (const pic of pptxElements(slideRoot, 'pic')) {
      const blip = [...pptxElements(pic, 'blip')][0];
      const target = relTargets.get(pptxAttribute(blip, 'r:embed') ?? '');
      const bytes = target ? entries.get(target) : undefined;
      if (!bytes) throw new Error('Missing referenced PPTX image');
      const off = [...pptxElements(pic, 'off')][0], ext = [...pptxElements(pic, 'ext')][0];
      const x = Number(pptxAttribute(off, 'x')) / 12700, top = Number(pptxAttribute(off, 'y')) / 12700;
      const width = Number(pptxAttribute(ext, 'cx')) / 12700, height = Number(pptxAttribute(ext, 'cy')) / 12700;
      if (![x, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) throw new Error('Invalid PPTX picture placement');
      images.push({bytes, x, y: slideCy / 12700 - top - height, width, height});
    }

    const tables: SlideTablePlacement[] = [];
    const tableLines: string[] = [];
    for (const gf of xml.matchAll(/<((?:[A-Za-z0-9_-]+:)?graphicFrame)\b[\s\S]*?<\/\1>/g)) {
      const tblMatch = /<((?:[A-Za-z0-9_-]+:)?tbl)\b[\s\S]*?<\/\1>/.exec(gf[0]);
      if (!tblMatch) continue;
      const rows: string[][] = [];
      for (const tr of tblMatch[0].matchAll(/<((?:[A-Za-z0-9_-]+:)?tr)\b[\s\S]*?<\/\1>/g)) {
        const cells: string[] = [];
        for (const tc of tr[0].matchAll(/<((?:[A-Za-z0-9_-]+:)?tc)\b[\s\S]*?<\/\1>/g)) {
          const runs = [...tc[0].matchAll(/<((?:[A-Za-z0-9_-]+:)?t)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g)].map((t) =>
            unescapeXml(t[2] ?? "")
          );
          cells.push(runs.join("").trim());
        }
        if (cells.length > 0) {
          rows.push(cells);
          tableLines.push(cells.join("\t"));
        }
      }
      if (rows.length > 0) {
        const offMatch = /<(?:[A-Za-z0-9_-]+:)?off\b[^>]*?\bx="(-?\d+)"[^>]*?\by="(-?\d+)"/.exec(gf[0]);
        const extMatch = /<(?:[A-Za-z0-9_-]+:)?ext\b[^>]*?\bcx="(\d+)"[^>]*?\bcy="(\d+)"/.exec(gf[0]);
        const offX = offMatch ? Number.parseInt(offMatch[1]!, 10) : Math.round(slideCx * 0.08);
        const offY = offMatch ? Number.parseInt(offMatch[2]!, 10) : Math.round(slideCy * 0.22);
        const extCx = extMatch ? Number.parseInt(extMatch[1]!, 10) : Math.round(slideCx * 0.84);
        const x = Math.max(24, Math.min(640, (offX / slideCx) * 720));
        const width = Math.max(180, Math.min(720 - x - 24, (extCx / slideCx) * 720));
        const topY = Math.max(60, Math.min(325, 405 - (offY / slideCy) * 405));
        tables.push({ rows, x, topY, width });
      }
    }

    const title = shapes[0]?.[0] ?? (pdf ? "" : `Slide ${slides.length + 1}`);
    const bullets = [...(shapes[0]?.slice(1) ?? []), ...shapes.slice(1).flat(), ...tableLines];
    const name = pptxAttribute(pptxElements(slideRoot, "cSld").next().value, "name");
    slides.push({ name, title, bullets, images, textBoxes, tables, pageWidth: slideCx / 12700, pageHeight: slideCy / 12700 });
  }
  return slides;
}

function* renderBlocksToPdf(blocks: readonly DocBlock[], title = "Document", {author, subject, keywords, width = 612, height = 792, pageBackground, stories: storySections, pageBorders, writerPageGeometry = false, odtFonts = false, rtf = false, tagged = false, skipEmptyPages = true, exportNotes = true, notesInMargin = false, exportNamedDestinations = false, twipSpacing = false, bodyTextOriginOffset = 0, addParaTableSpacing = false, renumberFootnotes, referencePages}: {author?: string | undefined; subject?: string | undefined; keywords?: string | undefined; referencePages?: Map<string, number> | undefined; rtf?: boolean; odtFonts?: boolean; writerPageGeometry?: boolean; addParaTableSpacing?: boolean; bodyTextOriginOffset?: number; renumberFootnotes?: ((numbers: ReadonlyMap<number, number>, pageCount: number) => DocBlock[]) | undefined; width?: number; height?: number; pageBackground?: string | undefined; stories?: DocxStories[] | undefined; pageBorders?: (DocxPageBorders | undefined)[] | undefined; tagged?: boolean; skipEmptyPages?: boolean; exportNotes?: boolean; notesInMargin?: boolean; exportNamedDestinations?: boolean; twipSpacing?: boolean} = {}, storyPageCount = 1, footnotePass = 0): Generator<undefined, Uint8Array> {
  const doc = PdfDocument.create();
  const marginRects = new Map<ReturnType<typeof doc.getPage>, number[][]>();
  const paragraphSpacing = (index: number) => {
    const block = blocks[index], context = block?.spacingContext;
    // Page floats belong to a paragraph; they are not neighboring paragraphs.
    let previous = index - 1, next = index + 1;
    if (context?.enabled && !block?.pagePosition) {
      while (blocks[previous]?.kind === "image" && blocks[previous]?.pagePosition) previous--;
      while (blocks[next]?.kind === "image" && blocks[next]?.pagePosition) next++;
    }
    return {
      before: context?.enabled && blocks[previous]?.spacingContext?.style === context.style && (!addParaTableSpacing || blocks[previous]?.spacingContext?.enabled) ? 0 : block?.spaceBefore,
      after: context?.enabled && blocks[next]?.spacingContext?.style === context.style && (!addParaTableSpacing || rtf || blocks[next]?.spacingContext?.enabled) ? 0 : block?.spaceAfter
    };
  };
  const blankMappings = new Map<string, string>();
  const embeddedFonts = new Map<ReturnType<typeof docxEmbeddedFont>, ReturnType<typeof doc.embedFont>>();
  let cjkFont: ReturnType<typeof doc.embedFont> | undefined;
  const runFont = (family?: DocxFontFamily | ReturnType<typeof docxEmbeddedFont>, bold = false, italic = false, text = "", bodyPaint = false) => {
    let embedded = typeof family === "object" ? family : odtFonts && family === "Courier" || family === "OpenSymbol" || family === "Symbol" || family === "Wingdings" || family === "Noto Sans" || family === "DejaVu Sans" || family === "DejaVu Sans Mono" || family === "Times New Roman" || family === "Arial" || family === "NotoSerif" || family === "Caladea" || family === "Carlito" ? docxEmbeddedFont(bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular", family, bodyPaint) : undefined;
    for (const character of text) {
      if (encodeWinAnsiChar(character) !== 63 || character === "?") continue;
      const selected = typeof family === "object" ? family : docxPdfFont(character, bold, italic, family, bodyPaint);
      if (selected === "cjk") return cjkFont ??= doc.embedFont(fontTables.decodePdfaCjkFont());
      if (typeof selected !== "string") embedded = selected;
    }
    if (!embedded) return doc.embedStandardFont(docxFontName(typeof family === "object" ? undefined : family, bold, italic));
    let font = embeddedFonts.get(embedded);
    if (!font) { font = createTrueTypeFontHandle(embedded); embeddedFonts.set(embedded, font); }
    return font;
  };
  const referenceDestinations = new Map<string, {page: PdfPage; x: number; y: number}>();
  const referenceLinks: {page: PdfPage; target: string; rect: [number, number, number, number]}[] = [];
  const hasPageFields = blocks.some(block => block.styles?.some(style => style.pageField) || block.cellStyles?.some(row => row.some(styles => styles.some(style => style.pageField))));
  const outline = new PdfOutline(doc.cos);
  const tags = tagged ? new PdfParagraphTags() : undefined;
  let cellBlock = -1;
  if (title) doc.setTitle(title);
  if (author) doc.setAuthor(author);
  if (subject) doc.setSubject(subject);
  if (keywords) doc.setKeywords(keywords);
  doc.setCreator("LibreOffice 24.8 (@poe-code/pdf-ast)");

  let skippedEmptyPages = 0;
  let pageNumberOffset = (blocks[0]?.pageNumberStart ?? 1) - 1;
  const pageNumbers: number[] = [];
  const pageNumberFormats: string[] = [];
  let pageNumberFormat = blocks[0]?.pageNumberFormat ?? blocks[0]?.pageSize?.pageNumberFormat ?? "decimal";
  const pageSections: number[] = [], sectionPages: number[] = [];
  let sectionIndex = 0, sectionStart = 1, stories = storySections?.[0];
  const pageMargins: (DocxStories["margins"] | undefined)[] = [];
  let currentSize: DocxPageSize = blocks[0]?.pageSize ?? {width, height};
  ({width, height} = currentSize);
  let layout = docxStoryLayout(width, height, stories, 1, storyPageCount, 1 + pageNumberOffset, currentSize.margins, 1, pageNumberFormat);
  docxGridBody(layout, currentSize.lineGrid);
  let imageAdvance = 0, imageLineHeight = 0, imageLineAscent = 0, imageLineOffset = 0;
  const storyImages = new Map<Uint8Array, ReturnType<typeof doc.embedPng>>();
  let columnTop = layout.top, columnBottom = layout.top, lineNumber = currentSize.lineNumbering?.start ?? 0;
  const addPage = () => {
    if (doc.pageCount && currentSize.lineNumbering?.restart === "newPage") lineNumber = 0;
    const number = doc.pageCount + 1 + pageNumberOffset;
    pageNumbers[doc.pageCount] = number;
    pageNumberFormats[doc.pageCount] = pageNumberFormat;
    pageMargins[doc.pageCount] = currentSize.margins;
    pageSections[doc.pageCount] = sectionIndex;
    sectionPages[doc.pageCount] = doc.pageCount + 2 - sectionStart;
    layout = docxStoryLayout(width, height, stories, doc.pageCount + 1, storyPageCount, number, currentSize.margins, doc.pageCount + 2 - sectionStart, pageNumberFormat);
    docxGridBody(layout, currentSize.lineGrid);
    columnTop = layout.top; columnBottom = layout.top;
    const page = doc.addPage([width, height]);
    // Writer's full-page fill starts one twip left/up; PDF y runs upward.
    if (pageBackground) page.drawRect({x: writerPageGeometry ? -0.05 : 0, y: writerPageGeometry ? 0.05 : 0, width, height,
      fill: rgb(Number.parseInt(pageBackground.slice(0, 2), 16) / 255, Number.parseInt(pageBackground.slice(2, 4), 16) / 255, Number.parseInt(pageBackground.slice(4, 6), 16) / 255)});
    return page;
  };
  let page = addPage();
  const glyphPages = new Map<PdfPage, PdfContentNode[]>();
  // Buffered Writer owns these pages until painting finishes. Keep glyph nodes
  // in paint order, registering resources immediately, and project them once
  // before page post-processing rather than compressing the page per glyph.
  const paintText = (text: string, options: {x: number; y: number; size: number; font: PdfFontHandle; color: PdfRgbColor}) => {
    // A replacement AST (clip, rotation, decoration) must pass through the
    // normal drawing isolation before starting another contiguous glyph batch.
    if (glyphPages.get(page) !== page.getContentAst()) {
      page.drawText(text, options);
      glyphPages.set(page, page.getContentAst());
      return;
    }
    const {font, size, x, y, color} = options;
    const encoded = font.truetype?.encodeTextToCidHex(text);
    const name = encoded ? page.ensureTrueTypeFontResource(font.truetype!, encoded.usedGlyphs)
      : page.ensureStandardFontResource(font.standardName!);
    page.getContentAst().push({kind: "graphics-group", ops: [
      {kind: "state-op", operator: "rg", operands: [color.r, color.g, color.b].map(value => cosNumber(value))},
      {kind: "text-object", commands: [
        {kind: "font", fontName: name, size},
        {kind: "matrix", matrix: [1, 0, 0, 1, x, y]},
        {kind: "show-text", token: encoded ? cosHexString(encoded.hexBytes) : cosString(encodeWinAnsiBytes(text))}
      ]}
    ]});
  };
  const footnoteNumbers = new Map<number, number>();
  let changedFootnotes = false, pageFootnoteCount = 0;
  let y = layout.top, column = 0, previousAfter = 0, previousLeading = 0, pageNotes: FootnoteLine<Uint8Array>[] = [];
  const physicalColumn = () => stories?.columnRtl ? (stories.columnCount ?? 1) - 1 - column : column;
  let textFrameArea: {left: number; width: number} | undefined, textFrameY = 0;
  const contentWidth = () => textFrameArea?.width ?? layout.columns?.[physicalColumn()]?.width ?? layout.contentWidth;
  const left = (index = physicalColumn()) => textFrameArea?.left ?? layout.left + (layout.columns?.[index]?.left
    ?? index * (contentWidth() + (stories?.columnGap ?? 0)));
  // Each section owns a column region; retain its lowest cursor when columns advance.
  const finishColumnSeparators = () => {
    if (stories?.columnSeparator) {
      const bottom = Math.max(layout.bottom, Math.min(columnBottom, y) + layout.baselineInset);
      const top = columnTop + layout.baselineInset;
      for (let boundary = 1; boundary < (stories.columnCount ?? 1) && bottom < top; boundary++) {
        const x = left(boundary) - (layout.columns?.[boundary]?.marginLeft ?? (stories.columnGap ?? 0) / 2);
        page.drawRect({x, y: bottom, width: 0.1, height: top - bottom, fill: rgb(0, 0, 0), stroke: rgb(0, 0, 0), strokeWidth: 0.1});
      }
    }
  };
  const finishNotes = () => {
    const first = pageNotes[0], last = pageNotes.at(-1);
    const trailingLeading = last && typeof last !== "string" ? last.leading ?? 0 : 0;
    if (first && typeof first !== "string" && first.separatorHeight)
      page.drawRect(docxNoteSeparator(left(), contentWidth(), layout.bottom + footnoteHeight(pageNotes) - trailingLeading, first.separatorHeight));
    const noteBaselines = footnoteBaselines(pageNotes, layout.bottom);
    const paintNotes: FootnoteLine<Uint8Array>[] = [], baselines: number[] = [];
    for (const [index, line] of pageNotes.entries()) {
      const top = noteBaselines[index]!;
      if (typeof line === "string" || !line.table) {paintNotes.push(line); baselines.push(top); continue;}
      const table = line.table;
      for (const border of docxTableBorderLines(table.borders, left(), top, table.widths.reduce((sum, n) => sum + n, 0), line.height - (table.last ? table.borders.bottom?.width ?? 0 : 0), table.widths.length, table.first, table.last, table.widths)) page.drawLine(border);
      for (const cell of footnoteTableLines(table, top)) {
        const line = cell.line;
        paintNotes.push(typeof line === "string" ? line : {...line, runs: line.runs.map(run => ({...run, x: run.x + cell.x})),
          ...(line.bidiSpan ? {bidiSpan: {...line.bidiSpan, x: line.bidiSpan.x + cell.x}} : {})});
        baselines.push(cell.baseline);
      }
    }
    let noteBidi: ReturnType<typeof docxBidiText<StoryBidiStyle>>;
    for (const [index, line] of paintNotes.entries()) {
      if (typeof line !== "string" && line.bidi) noteBidi = docxBidiText(line.bidi.text, line.bidi.styles, false, new AbortController().signal, line.bidi.direction, line.bidi.paragraphFont, true, true);
      if (typeof line !== "string" && line.bidiSpan && noteBidi) {
        const span = line.bidiSpan, shaped = noteBidi.line(span.start, span.end, span.width, new Map(span.tabPositions));
        drawDocxBidiLine(doc, page, shaped, left() + span.x, baselines[index]!, 11, line.direction === "ltr" ? bodyTextOriginOffset : 0, line.direction === "ltr" && !!bodyTextOriginOffset && shaped.glyphs.some(glyph => !!glyph.bidiOriginOffset)
          && shaped.glyphs.every(glyph => !glyph.bidiOriginOffset || [...glyph.unicode].every(char => char >= "א" && char <= "ת")));
      }
      // Only an ordinary isolated note span follows drawTextLine's local text frame.
      // Common selections, tabs, controls and transformed runs keep their own origins.
      const ordinaryUnderlineLine = typeof line !== "string" && line.direction === "ltr" && !line.bidiSpan
        && line.runs.every(run => "text" in run && run.tabWidth === undefined);
      for (const [runIndex, run] of (typeof line === "string" ? [{text: line, x: 0}] : line.runs).entries()) {
        if (!("text" in run)) {
          page.drawImage(doc.embedPng(run.image), {x: left() + run.x, y: baselines[index]! + 0.05, width: run.width, height: run.height});
          continue;
        }
        const size = "size" in run ? run.size ?? 11 : 11, family = "fontFamily" in run ? run.fontFamily : undefined;
        const font = runFont(family, "bold" in run && run.bold, "italic" in run && run.italic, run.text), x = left() + run.x;
        const paintFont = stories?.headerFontMetrics ? runFont(family, "bold" in run && run.bold, "italic" in run && run.italic, run.text, true) : font;
        const rotation = "rotation" in run && run.rotation ? docxRotationMetrics(docxRotationAdvance(run.text, run), run) : undefined;
        // Keep Writer's device paint origin separate from layout and decoration bounds.
        const paintX = x + (typeof line !== "string" && line.direction === "ltr" && !rotation ? bodyTextOriginOffset : 0);
        const rotationContent = rotation ? [...page.getContentAst()] : undefined;
        if (rotation) page.setContentAst([]);
        const baseline = baselines[index]! + ("baselineRise" in run ? run.baselineRise ?? 0 : 0);
        const paint = "color" in run ? run.color : undefined;
        const color = paint ? rgb(parseInt(paint.slice(0, 2), 16) / 255, parseInt(paint.slice(2, 4), 16) / 255, parseInt(paint.slice(4, 6), 16) / 255) : rgb(0, 0, 0);
        const scale = ("horizontalScale" in run ? run.horizontalScale ?? 100 : 100) / 100;
        const spacing = docxCharacterSpacing("characterSpacing" in run ? run.characterSpacing ?? 0 : 0, size);
        const layoutSize = "layoutSize" in run ? run.layoutSize : undefined;
        const width = (layoutSize === undefined ? font.widthOfTextAtSize(run.text, size) : docxRunWidth(run.text, layoutSize, "bold" in run && !!run.bold, "italic" in run && !!run.italic, family)) * scale + docxTextTracking(run.text, spacing);
        if ("highlight" in run && run.highlight) {
          const {ascent, descent: portionDescent} = run.position === undefined
            ? docxHighlightMetrics(run.escapementSize ?? size, run.bold, run.italic, family)
            : docxPosition(run.position, size, run.bold, run.italic, family);
          const descent = portionDescent - (run.position === undefined ? 0 : 0.05);
          const portionBaseline = run.position !== undefined || run.escapementSize !== undefined ? baselines[index]! : baseline;
          page.drawRect({x, y: portionBaseline - descent, width, height: ascent + descent,
            fill: typeof run.highlight === "string" ? rgb(parseInt(run.highlight.slice(0, 2), 16) / 255, parseInt(run.highlight.slice(2, 4), 16) / 255, parseInt(run.highlight.slice(4, 6), 16) / 255) : rgb(1, 1, 0)});
        }
        const imprint = "imprint" in run && run.imprint;
        const embossed = "emboss" in run && run.emboss || imprint;
        const shadow = "shadow" in run && run.shadow && !embossed;
        let reliefStart = page.getContentAst().length;
        const foreground = embossed && (!paint || paint === "000000") ? rgb(1, 1, 1) : color;
        let advance = 0, previous = "";
        for (const text of rotation || layoutSize !== undefined || spacing || "emphasis" in run && run.emphasis ? [...run.text] : [run.text]) {
          if (previous) advance += docxPortionTracking(previous, text[0]!, spacing) - spacing;
          if (shadow) {
            const offset = docxShadowOffset(size, "bold" in run && !!run.bold, "italic" in run && !!run.italic, family);
            const gray = docxShadowColor(paint ?? "000000");
            page.drawText(text, {x: paintX + advance + offset, y: baseline - offset, size, font: paintFont, color: rgb(gray, gray, gray)});
            const content = page.getContentAst(), drawing = content.pop()!;
            // Preserve the intended 192/255 gray without serializer rounding.
            if (drawing.kind === "graphics-group") for (const [index, op] of drawing.ops.entries())
              if (op.kind === "state-op" && op.operator === "rg") drawing.ops[index] = {...op, operands: [gray, gray, gray].map(value => ({...cosNumber(value), raw: String(value)}))};
            content.splice(reliefStart++, 0, {kind: "marked-content", tag: "Artifact", properties: cosDict({ActualText: cosString("")}), children: [{kind: "graphics-group", ops: [
              {kind: "state-op", operator: "cm", operands: [scale, 0, 0, 1, (paintX + advance + offset) * (1 - scale), 0].map(value => cosNumber(value))}, drawing
            ]}]});
            page.setContentAst(content);
          }
          if ("outline" in run && run.outline && !embossed) drawOutlinedText(page, text, {x: paintX + advance, y: baseline, size, font: paintFont, color: foreground});
          else page.drawText(text, {x: paintX + advance, y: baseline, size, font: paintFont, color: foreground});
          if (embossed) {
            const content = page.getContentAst(), drawing = content.at(-1)!;
            const relief = !paint || ["000000", "FFFFFF"].includes(paint.toUpperCase()) ? 0 : 192 / 255;
            const offset = imprint ? -0.3 : 0.3;
            // Replay the foreground glyphs behind the whole run, preserving its
            // font advances and tracking while keeping one semantic text copy.
            content.splice(reliefStart++, 0, {kind: "marked-content", tag: "Artifact", properties: cosDict({ActualText: cosString("")}), children: [{kind: "graphics-group", ops: [
              {kind: "state-op", operator: "cm", operands: [scale, 0, 0, 1, (paintX + advance + offset) * (1 - scale), 0].map(value => cosNumber(value))},
              drawing.kind === "graphics-group" ? {...drawing, ops: drawing.ops.map(op => op.kind === "state-op" && op.operator === "rg"
                ? {...op, operands: [relief, relief, relief].map(value => ({...cosNumber(value), raw: String(value)}))}
                : op.kind === "text-object" ? {...op, commands: op.commands.map(command => command.kind === "matrix"
                  ? {...command, matrix: [command.matrix[0], command.matrix[1], command.matrix[2], command.matrix[3], command.matrix[4] + offset, command.matrix[5] - offset]} : command)} : op)} : drawing
            ]}]});
            page.setContentAst(content);
          }
          if (scale !== 1) {
            const content = page.getContentAst(), drawing = content.pop()!;
            content.push({kind: "graphics-group", ops: [
              {kind: "state-op", operator: "cm", operands: [scale, 0, 0, 1, (paintX + advance) * (1 - scale), 0].map(value => cosNumber(value))}, drawing
            ]});
            page.setContentAst(content);
          }
          if ("emphasis" in run && run.emphasis) page.drawPath(docxEmphasisPath(text, run.emphasis, x + advance, baseline, size, "bold" in run && run.bold, "italic" in run && run.italic, family, scale), {fill: color, fillRule: "evenodd"});
          advance += (rotation ? docxRotationAdvance(text, {size, fontFamily: family, bold: "bold" in run && !!run.bold, italic: "italic" in run && !!run.italic}) : layoutSize === undefined ? font.widthOfTextAtSize(text, size) : docxRunWidth(text, layoutSize, "bold" in run && !!run.bold, "italic" in run && !!run.italic, family)) * scale + spacing;
          previous = text.slice(-1);
        }
        if ("strike" in run && run.strike) {
          const single = run.strike === "double" ? undefined : docxSingleStrike(size, "bold" in run && run.bold, "italic" in run && run.italic, family);
          const metrics = single ? {width: single.width, offsets: [single.offset]} : docxDoubleStrike(size, "bold" in run && run.bold, "italic" in run && run.italic, family);
          const local = "noteLabel" in run && run.noteLabel && !!single;
          for (const offset of metrics.offsets) {
            const left = local ? 0 : x, y = (local ? 0 : baseline) + offset;
            page.drawLine({x1: left, x2: left + (local ? Math.trunc(Math.round(width * 120) / 12) / 10 : width), y1: y, y2: y, stroke: color, strokeWidth: metrics.width});
            if (local) {
              const content = page.getContentAst(), drawing = content.pop()!;
              content.push({kind: "graphics-group", ops: [
                {kind: "state-op", operator: "cm", operands: [1, 0, 0, 1, paintX, baseline].map(value => cosNumber(value))}, drawing
              ]});
              page.setContentAst(content);
            }
          }
        }
        const underlinePaint = "underlineColor" in run ? run.underlineColor : undefined;
        const underlineStroke = underlinePaint ? rgb(parseInt(underlinePaint.slice(0, 2), 16) / 255, parseInt(underlinePaint.slice(2, 4), 16) / 255, parseInt(underlinePaint.slice(4, 6), 16) / 255) : color;
        const previousRun = typeof line === "string" ? undefined : line.runs[runIndex - 1];
        const nextRun = typeof line === "string" ? undefined : line.runs[runIndex + 1];
        const localUnderline = ordinaryUnderlineLine
          && previousRun && "text" in previousRun && !previousRun.underline && nextRun && "text" in nextRun && !nextRun.underline
          && "underline" in run && (run.underline === 1 || run.underline === 5 || run.underline === 6)
          && !run.noteLabel && !run.rotation && !run.outline
          && !run.characterSpacing && !run.autoKerning && !run.layoutSize && !run.escapementSize
          && !run.baselineRise && !run.position && !run.border && !run.smallCaps && !run.emphasis
          && (run.horizontalScale ?? 100) === 100 && [...run.text].every(character => character > " " && character <= "~");
        const underlineX = localUnderline ? 0 : x, underlineBaseline = localUnderline ? 0 : baseline;
        const underlineStart = page.getContentAst().length;
        if ("shadow" in run && run.shadow) page.setContentAst([...page.getContentAst(), ...docxUnderlineShadow(run, underlineX, underlineX + (("tabWidth" in run ? run.tabWidth : undefined) ?? width + (run.text.includes("\u00a0") ? 0 : Math.min(0, spacing))), underlineBaseline, size)]);

        if ("underline" in run && (typeof run.underline === "number" && run.underline >= 4 || (run.underline === true || run.underline === 1) && run.outline)) {
          for (const [left, right] of patternUnderlineRanges(run.text, value => docxRunWidth(value, layoutSize ?? size, !!run.bold, !!run.italic, family, run.autoKerning) * scale, spacing)) {
            const pattern = docxPatternUnderline(run.underline === true ? 1 : run.underline!, underlineX + left, underlineX + (run.noteLabel ? Math.trunc(right * 10 + 1e-9) / 10 : right), underlineBaseline, size, !!run.bold, !!run.italic, family);
            drawDocxPatternUnderline(page, pattern, underlineStroke);
          }
        } else if ("underline" in run && run.underline) {
          const single = run.underline === 2 ? undefined : docxSingleUnderline(size, !!run.bold, !!run.italic, family);
          const metrics = single ? {width: single.width, offsets: [-single.offset]} : docxDoubleUnderline(size, !!run.bold, !!run.italic, family);
          const ranges = run.underline === 3 ? wordUnderlineRanges(run.text, value => docxRunWidth(value, layoutSize ?? size, !!run.bold, !!run.italic, family, run.autoKerning) * scale + value.length * spacing) : [[0, ("tabWidth" in run ? run.tabWidth : undefined) ?? width + (run.text.includes("\u00a0") ? 0 : Math.min(0, spacing))]];
          for (const [left, right] of ranges) for (const offset of metrics.offsets) {
            if ((run.emboss || run.imprint) && (run.underline === 1 || run.underline === true)) page.setContentAst([...page.getContentAst(), docxReliefUnderline(underlineX + left!, underlineX + right!, underlineBaseline + offset, metrics.width, run.color, run.underlineColor, run.imprint ? -0.3 : 0.3)]);
            else page.drawLine({x1: underlineX + left!, x2: underlineX + (run.noteLabel ? Math.trunc(right! * 10 + 1e-9) / 10 : right!), y1: underlineBaseline + offset, y2: underlineBaseline + offset, stroke: underlineStroke, strokeWidth: metrics.width});
          }
        }
        if (localUnderline) {
          const content = page.getContentAst(), drawing = content.splice(underlineStart);
          content.push({kind: "graphics-group", ops: [
            {kind: "state-op", operator: "cm", operands: [1, 0, 0, 1, paintX, baseline].map(value => cosNumber(value))}, ...drawing
          ]});
          page.setContentAst(content);
        }
        if (rotation) {
          const content = rotationContent!, drawing = page.getContentAst();
          content.push({kind: "graphics-group", ops: [
            {kind: "state-op", operator: "cm", operands: [0, 1, -1, 0, x + rotation.fontAscent + baseline, baseline - rotation.descent - x].map(value => cosNumber(value))}, ...drawing
          ]});
          page.setContentAst(content);
        }
      }
    }
    for (const [index, line] of paintNotes.entries()) if (typeof line !== "string")
      for (const border of docxStoryBorderLines(line, left(), baselines[index]!)) {
        const content = page.getContentAst();
        content.push({kind: "graphics-group", ops: [
          {kind: "state-op", operator: "RG", operands: [border.stroke.r, border.stroke.g, border.stroke.b].map(value => cosNumber(value))},
          {kind: "state-op", operator: "w", operands: [cosNumber(border.strokeWidth)]},
          {kind: "state-op", operator: "J", operands: [cosNumber(0)]},
          {kind: "state-op", operator: "d", operands: [{kind: "array", items: (border.style === "dashed" ? [8, 2.5] : border.style === "dotted" ? [0.5, 1] : []).map(value => cosNumber(value))}, cosNumber(0)]},
          {kind: "path-op", paint: "S", segments: [{kind: "move", x: border.x1, y: border.y1}, {kind: "line", x: border.x2, y: border.y2}]}
        ]});
        page.setContentAst(content);
      }
    pageNotes = [];
  };

  const ensureSpace = (needed: number) => {
    const remaining = y - needed - layout.bottom - (pageNotes.length ? footnoteHeight(pageNotes) + 10 : 0);
    if (currentSize.lineGrid ? Math.round(remaining * 20) < 0 : remaining < 0) {
      columnBottom = Math.min(columnBottom, y);
      if (column + 1 < (stories?.columnCount ?? 1)) { finishNotes(); column++; }
      else { finishNotes(); finishColumnSeparators(); pageFootnoteCount = 0; page = addPage(); column = 0; }
      y = columnTop; previousAfter = 0; previousLeading = 0;
    }
  };

  // Measure linked paragraphs backwards with the painting loop: the next
  // paragraph's required height is already known, without rescanning a chain.
  const keeps = new Map<number, number>();
  const balanceLines: ColumnBalanceLine[] = [{height: 0, next: 0}];
  const balanceHeads = new Map<number, number>();
  const hasBalance = storySections?.some(section => section.balanceColumns);
  let balanceCursor = 0, balanceHeight: number | undefined, balanceUsed = 0;
  let work = 0;
  // Writer's inclusive bitmap bottom origin is one RTF twip above the frame.
  // Keep this paint offset separate from layout, clipping and frame decoration.
  const bitmapOriginOffset = rtf ? 1 / 20 : 0;
  const paintImage = (block: DocBlock, blockIndex: number, imageLeft: number, imageTop: number) => {
    const b = block.imageBytes!;
    const isPng = b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
    const isJpg = b.length > 3 && b[0] === 0xff && b[1] === 0xd8;
    if (!isPng && !isJpg) throw new Error("Unsupported DOCX image");
    if (isJpg) decodeJpegImage(b);
    const embedded = block.imageOpacity === 0 ? undefined : isPng ? doc.embedPng(b) : doc.embedJpg(b);
    const w = block.width ?? 400;
    const h = block.height ?? 210;
    const contentStart = page.getContentAst().length;
    let imageX = imageLeft + (block.flipHorizontal ? w : 0), imageY = block.flipVertical ? imageTop : imageTop - h;
    let imageWidth = block.flipHorizontal ? -w : w, imageHeight = block.flipVertical ? -h : h;
    const crop = block.crop?.some(value => value !== 0) ? docxImagePdfCrop(block) : undefined;
    if (crop) {
      imageWidth *= 100000 / (100000 - crop[0] - crop[2]);
      imageHeight *= 100000 / (100000 - crop[1] - crop[3]);
      imageX -= imageWidth * crop[0] / 100000;
      imageY -= imageHeight * crop[3] / 100000;
    }
    if (embedded) {
      page.drawImage(embedded, {x: imageX, y: imageY + bitmapOriginOffset, width: imageWidth, height: imageHeight});
      if (rtf || crop) {
        const frame = rtf && !crop ? rtfPictureFrame(imageLeft, imageTop - h, w, h, page.height)
          : {x: imageLeft, y: imageTop - h, width: w, height: h};
        const nodes = page.getContentAst(), image = nodes.pop()!;
        nodes.push({kind: "graphics-group", ops: [
          {kind: "path-op", segments: [{kind: "rect", ...frame}], paint: "n", clip: "W"},
          image
        ]});
        page.setContentAst(nodes);
      }
      pictureOpacity(page, block.imageOpacity);
      paintOdtPictureFrame(page, block.frameBorders, imageLeft, imageTop - h, w, h, block.frameShadow, block.framePadding);
      paintOdtPictureGlow(doc, page, block.drawGlow, imageLeft, imageTop - h, w, h);
      paintOdtPictureDrawShadow(doc, page, block.drawShadow, imageLeft, imageTop - h, w, h);
      if (block.rotation) {
        const content = page.getContentAst(), drawing = content.pop()!;
        content.push({kind: "graphics-group", ops: [
          {kind: "state-op", operator: "cm", operands: docxImageRotationMatrix(block.rotation, imageLeft, imageTop - h, w, h).map(value => cosNumber(value))}, drawing
        ]});
        page.setContentAst(content);
      }
    }
    tags?.add(page, blockIndex, "Figure", contentStart, block.alt);
  };
  // HTML uses Writer's default joining: equal border lines and horizontal
  // bounds join, while vertical padding and paragraph spacing remain local.
  const joinsNextParagraph = (index: number) => {
    const block = blocks[index], next = blocks[index + 1];
    if (!twipSpacing || block?.kind !== "paragraph" || next?.kind !== "paragraph" || next.pageBreakBefore
      || block.paragraphBox?.joinBorder === false || next.paragraphBox?.joinBorder === false
      || block.textFrame || next.textFrame || block.pagePosition || next.pagePosition
      || !block.bottomBorder && !Object.values(block.paragraphBox?.borders ?? {}).some(Boolean)) return false;
    for (const side of ["left", "right"] as const) {
      if ((block.indent?.[side] ?? 0) !== (next.indent?.[side] ?? 0)
        || (block.paragraphBox?.padding[side] ?? 0) !== (next.paragraphBox?.padding[side] ?? 0)) return false;
    }
    return (["top", "right", "bottom", "left"] as const).every(side => {
      const a = side === "bottom" && block.bottomBorder ? docxParagraphBorderPaint(block.bottomBorder) : block.paragraphBox?.borders[side];
      const b = side === "bottom" && next.bottomBorder ? docxParagraphBorderPaint(next.bottomBorder) : next.paragraphBox?.borders[side];
      return a?.width === b?.width && a?.style === b?.style && a?.color === b?.color;
    });
  };
  for (const measuring of hasBalance || blocks.some(block => block.keepNext || block.keepLines) ? [true, false] : [false]) {
  let pendingParagraphBorder: {page: PdfPage; column: number; bottom: number; finish: (joined: boolean, nextTop?: number) => void} | undefined;
  sectionIndex = 0; sectionStart = 1; stories = storySections?.[0];
  currentSize = blocks[0]?.pageSize ?? {width, height};
  ({width, height} = currentSize);
  layout = docxStoryLayout(width, height, stories, 1, storyPageCount, 1 + pageNumberOffset, currentSize.margins, 1, pageNumberFormat);
  docxGridBody(layout, currentSize.lineGrid);
  y = layout.top; columnTop = layout.top; columnBottom = layout.top;
  for (let blockIndex = measuring ? blocks.length - 1 : 0; measuring ? blockIndex >= 0 : blockIndex < blocks.length; blockIndex += measuring ? -1 : 1) {
    const block = blocks[blockIndex]!;
    if (measuring && !hasBalance && (!(block.keepLines || block.keepNext || blocks[blockIndex - 1]?.keepNext) || (block.kind !== "heading" && block.kind !== "paragraph"))) continue;
    if (++work % 32 === 0) yield undefined;
    const size = block.pageSize;
    const precedingSize = blocks[blockIndex - 1]?.pageSize;
    const startsSection = blockIndex === 0 || precedingSize?.sectionIndex !== size?.sectionIndex;
    if (measuring && hasBalance && size && precedingSize && precedingSize.sectionIndex !== size.sectionIndex &&
      (block.kind === "pageBreak" || block.kind === "pageBreakBefore" || !sameDocxPageSize(precedingSize, size))) balanceHeads.set(precedingSize.sectionIndex ?? 0, -1);
    if (measuring && hasBalance && (block.kind !== "paragraph" && block.kind !== "heading" && !(startsSection && (block.kind === "pageBreak" || block.kind === "pageBreakBefore")) || block.keepNext || block.keepLines || block.pagePosition || block.footnotes?.length))
      balanceHeads.set(size?.sectionIndex ?? 0, -1);
    if (measuring && block.kind !== "paragraph" && block.kind !== "heading") continue;

    if (size && (measuring ? !sameDocxPageSize(size, currentSize) : docxPageSizeStartsPage(currentSize, size))) {
      if (!measuring) {
        finishNotes(); finishColumnSeparators(); pageFootnoteCount = 0;
        if (y === layout.top && !column) doc.removePage(doc.pageCount - 1);
      }
      currentSize = size;
      ({width, height} = size);
      if (measuring) { layout = docxStoryLayout(width, height, stories, 1, storyPageCount, 1, currentSize.margins, 1, pageNumberFormat); docxGridBody(layout, currentSize.lineGrid); }
      else { page = addPage(); y = layout.top; column = 0; previousAfter = 0; previousLeading = 0; }
    }

    if (block.kind === "columnBreak") {
      if (!measuring) {
        columnBottom = Math.min(columnBottom, y);
        if (column + 1 < (stories?.columnCount ?? 1)) { finishNotes(); column++; }
        else { finishNotes(); finishColumnSeparators(); pageFootnoteCount = 0; page = addPage(); column = 0; }
        y = columnTop; previousAfter = 0; previousLeading = 0;
      }
      continue;
    }
    if (block.kind === "pageBreak" || block.kind === "pageBreakBefore" || block.pageBreakBefore) {
      if (!measuring && (block.kind === "pageBreak" || y !== layout.top || column)) { finishNotes(); finishColumnSeparators(); pageFootnoteCount = 0; page = addPage(); y = layout.top; column = 0; previousAfter = 0; previousLeading = 0; }
    }
    if (size && (size.sectionIndex ?? 0) !== sectionIndex) {
      if (!measuring && (block.pageNumberStart !== undefined || size.sectionType === "oddPage" || size.sectionType === "evenPage")) {
        if (y !== layout.top || column) {
          finishNotes(); finishColumnSeparators(); pageFootnoteCount = 0;
          page = addPage(); y = layout.top; column = 0; previousAfter = 0; previousLeading = 0;
        }
        const parity = block.pageNumberStart !== undefined ? block.pageNumberStart % 2 : size.sectionType === "evenPage" ? 0 : 1;
        const currentPage = doc.pageCount + (block.pageNumberStart !== undefined ? skippedEmptyPages : pageNumberOffset);
        if (currentPage % 2 !== parity) {
          if (skipEmptyPages) {
            skippedEmptyPages++;
            pageNumberOffset++;
            pageNumbers[doc.pageCount - 1] = doc.pageCount + pageNumberOffset;
          } else {
            // Replace the prepared page with a truly empty parity page.
            doc.removePage(doc.pageCount - 1);
            doc.addPage([width, height]);
            sectionPages[doc.pageCount - 1] = 0;
            page = addPage(); y = layout.top;
          }
        }
      }
      const atTop = y === layout.top && column === 0;
      const bottom = Math.min(columnBottom, y);
      const previousColumns = stories?.columnGap;
      if (!measuring && !atTop) { finishNotes(); finishColumnSeparators(); }
      sectionIndex = size.sectionIndex ?? 0; sectionStart = doc.pageCount;
      currentSize = {...size, width, height};
      if (!measuring && size.lineNumbering?.restart === "newSection") lineNumber = size.lineNumbering.start;
      stories = storySections?.[sectionIndex];
      layout = docxStoryLayout(width, height, stories, doc.pageCount, storyPageCount, doc.pageCount + pageNumberOffset, currentSize.margins, 1, pageNumberFormat);
      docxGridBody(layout, currentSize.lineGrid);
      y = atTop || measuring ? layout.top : bottom;
      columnTop = y; columnBottom = y; column = 0;
      if (previousColumns !== undefined || stories?.columnGap !== undefined) { previousAfter = 0; previousLeading = 0; }
      if (!measuring) {
        pageSections[doc.pageCount - 1] = sectionIndex;
        sectionPages[doc.pageCount - 1] = 1;
      }
    }
    if (!measuring && stories?.balanceColumns && startsSection) {
      balanceCursor = balanceHeads.get(sectionIndex) ?? 0;
      const search = docxColumnBalance(balanceCursor, stories.columnCount ?? 1, columnTop - layout.bottom + layout.baselineInset);
      let step = search.next();
      while (!step.done) {
        step = search.next(balanceLines[step.value]!);
        if (++work % 32 === 0) yield undefined;
      }
      balanceHeight = step.value; balanceUsed = 0;
    } else if (!stories?.balanceColumns) { balanceHeight = undefined; balanceCursor = 0; }
    const numberFormat = block.pageNumberFormat ?? block.pageSize?.pageNumberFormat;
    if (!measuring && (block.pageNumberStart !== undefined || numberFormat !== undefined && numberFormat !== pageNumberFormat)) {
      const atTop = y === layout.top;
      if (block.pageNumberStart !== undefined) pageNumberOffset = block.pageNumberStart - doc.pageCount;
      pageNumberFormat = numberFormat ?? pageNumberFormat;
      pageNumbers[doc.pageCount - 1] = doc.pageCount + pageNumberOffset;
      pageNumberFormats[doc.pageCount - 1] = pageNumberFormat;
      layout = docxStoryLayout(width, height, stories, doc.pageCount, storyPageCount, doc.pageCount + pageNumberOffset, currentSize.margins, doc.pageCount + 1 - sectionStart, pageNumberFormat);
      docxGridBody(layout, currentSize.lineGrid);
      if (atTop) y = layout.top;
    }
    if (block.kind === "pageBreak" || block.kind === "pageBreakBefore") continue;
    if (!measuring && block.endnoteSeparator !== undefined && stories?.columnGap !== undefined) {
      // Document-end notes span the page text area below the column body.
      const bottom = Math.min(y, columnBottom);
      finishColumnSeparators(); finishNotes();
      y = bottom; column = 0;
      stories = {...stories, columnCount: 1};
      delete stories.columnGap; delete stories.columnSeparator;
      layout = docxStoryLayout(width, height, stories, doc.pageCount, storyPageCount, doc.pageCount + pageNumberOffset, currentSize.margins, doc.pageCount + 1 - sectionStart, pageNumberFormat);
      docxGridBody(layout, currentSize.lineGrid);
    }
    if (!measuring && block.endnoteSeparator) {
      y += previousAfter + previousLeading - block.endnoteSeparator;
      previousAfter = 0;
    }
    const flowY = y, flowAfter = previousAfter, flowLeading = previousLeading;
    if (block.textFrame) {
      const frame = block.textFrame;
      textFrameArea = {left: (frame.position?.x ?? frame.x) + frame.insets[0], width: frame.width - frame.insets[0] - frame.insets[2]};
      y = frame.first ? (frame.position?.y ?? height - frame.y) - frame.insets[1] - 11 : textFrameY;
      previousAfter = 0;
    }
    previousLeading = 0;
    const spacing = paragraphSpacing(blockIndex);
    if (!measuring && !block.pagePosition) {
      // Writer adds heading paragraph margins to the surrounding spacing.
      y -= addParaTableSpacing || twipSpacing && (block.kind === "heading" || blocks[blockIndex - 1]?.kind === "heading")
        ? spacing.before ?? 0 : Math.max(0, (spacing.before ?? 0) - previousAfter);
      previousAfter = 0;
    }
    if (block.kind === "heading" || block.kind === "paragraph") {
      const heading = block.kind === "heading", size = heading ? 18 : block.preformatted ? 10 : 11;
      const defaultFamily = block.preformatted ? "Courier" : undefined;
      const grid = !block.pagePosition && block.snapToGrid !== false ? currentSize.lineGrid : undefined;
      const spacingRule = grid ? undefined : block.lineSpacing;
      const lineSpacing = spacingRule?.rule === "auto" ? spacingRule.line / 240 : 1;
      const text = block.text ?? "";
      const styles = rtf ? [] as NonNullable<typeof block.styles> : block.styles ?? [];
      if (rtf) {
        let previousTracking: boolean | undefined;
        for (const source of block.styles ?? []) {
          const current = {...source, rtfNoLigatures: undefined}, previous = styles.at(-1);
          // Reconstruct the existing plain/required-shaping runs. Only the
          // optional fallback below reads the source's new tracking boundaries.
          if (previous && previousTracking !== source.rtfNoLigatures && previous.end === current.start
              && !previous.pageField && !previous.image && previous.uri === current.uri
              && previous.spaceExpansion === current.spaceExpansion && sameDocxRunProperties(previous, current)) previous.end = current.end;
          else styles.push(current);
          previousTracking = source.rtfNoLigatures;
        }
      }
      for (let index = 1; index < styles.length;) {
        const previous = styles[index - 1]!, current = styles[index]!;
        if (previous.end === current.start && previous.uri === current.uri && (sameRotatedRun(previous, current)
          || block.endnoteSeparator !== undefined && !previous.markerAdvance && !previous.image && !previous.math && !previous.pageField && previous.spaceExpansion === current.spaceExpansion && sameDocxRunProperties(previous, current))) { previous.end = current.end; styles.splice(index, 1); }
        else index++;
      }
      const comments = block.comments ?? [];
      let commentIndex = 0, commentOffset = -1;
      const portionBoundaries = block.portionBoundaries ?? [];
      let portionIndex = 0;
      const rotations = new Map(styles.filter(style => style.rotation).map(style => [style.start,
        docxRotationMetrics(docxRotationAdvance(text.slice(style.start, style.end), style), style)]));
      const byteOffsets = new Uint32Array(text.length + 1);
      let byte = 0;
      for (let index = 0; index < text.length;) {
        const cp = text.codePointAt(index)!, length = cp > 0xffff ? 2 : 1;
        for (let i = 0; i < length; i++) byteOffsets[index + i] = byte;
        byte += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4; index += length;
      }
      byteOffsets[text.length] = byte;
      // Page fields are resolved while painting each page; shaping their placeholder freezes it.
      const bodyFit = block.endnoteSeparator === undefined && !block.pagePosition;
      // Preserve the existing required-shaping features. The qualified RTF
      // Latin fallback below independently consumes authored pair kerning.
      let rtfLigatures = bodyFit && rtf && styles.every(style => !style.uri && !style.image && !style.math && !style.pageField && !style.baselineRise
          && !style.underline && !style.strike && !style.highlight);
      if (rtfLigatures) for (const char of text) {
        if (char > "~" || char < " " && char !== "\n" && char !== "\r") {rtfLigatures = false; break;}
      }
      // Ruby uses the full paragraph shaper, including kerning in its cached result.
      const ruby = styles.some(style => style.ruby);
      const bidiStyles = styles.map(style => ({...style, ...(rtf && !ruby ? {autoKerning: undefined} : {}), start: byteOffsets[style.start]!, length: byteOffsets[style.end]! - byteOffsets[style.start]!}));
      const largeBody = bodyFit && !!bodyTextOriginOffset && !odtFonts && (text.length > 65536 || bidiStyles.length > 65536);
      // Keep the segmented ligature line in the inferred renderer union.
      const bidi: ReturnType<typeof docxLigatureText<(typeof bidiStyles)[number]>> = styles.some(style => style.pageField) ? undefined : docxBidiText(text, bidiStyles, heading, new AbortController().signal, block.direction, block.paragraphFont, !largeBody && !styles.some(style => style.math) && !(block.justifyLinesWithShrinking && bodyFit && (block.alignment === "both" || block.alignment === "distribute")), false, bodyFit && !!bodyTextOriginOffset)
        ?? (bodyFit && bodyTextOriginOffset && !odtFonts || rtfLigatures ? docxLigatureText(text, rtfLigatures
          ? (block.styles ?? []).map(style => ({...style, start: byteOffsets[style.start]!, length: byteOffsets[style.end]! - byteOffsets[style.start]!})) : bidiStyles, heading, new AbortController().signal, block.paragraphFont) : undefined);
      const graphicOnly = twipSpacing && styles.length > 0 && styles.every(style => style.image) && text === "\ufffc".repeat(styles.length);
      let textAscent = bidi?.textAscent ?? 0, textDescent = bidi?.textDescent ?? 0;
      if (!textAscent && styles.some(style => style.rotation || style.math)) for (const style of styles) {
        const surroundingSize = style.size ?? size;
        const a = docxParagraphAscent(surroundingSize, style.bold, !!style.italic, style.fontFamily);
        textAscent = Math.max(textAscent, a);
        textDescent = Math.max(textDescent, docxFontHeight(surroundingSize, style.bold, !!style.italic, style.fontFamily) - a);
      }
      const mathAscent = bidi?.textAscent ? bidi.mathAscent : textAscent;
      const mathDescent = bidi?.textAscent ? bidi.mathDescent : textDescent;
      const bodyPaint = bodyFit && !bidi;
      const endnotePaint = block.endnoteSeparator !== undefined && !bidi;
      // Writer's 720dpi PDF device moves LTR glyph paint by one pixel.
      // Layout and backgrounds retain their authored positions.
      const textOriginOffset = !block.pagePosition && block.direction !== "rtl" ? bodyTextOriginOffset : 0;
      // RTF and ODT carry glyph paint separately from DOCX layout rules.
      const bodyGlyphOriginOffset = (rtf ? bodyFit && !block.alignment && (!bidi || rtfLigatures) : bodyPaint)
        && block.direction !== "rtl" ? block.bodyGlyphOriginOffset ?? 0 : 0;
      const glyphOriginOffset = textOriginOffset + bodyGlyphOriginOffset;
      const underlineStyle = styles[0];
      const hasTab = text.includes("\t"), hasHardBlank = text.includes("\u00a0");
      // A generated label owns its suffix tab; authored tabs have their own style.
      const markerUnderline = underlineStyle?.start === 0 && underlineStyle.underlineTab === false
        && text[underlineStyle.end - 1] === "\t" ? underlineStyle : undefined;
      const uniformUnderlineFont = bodyPaint && !!textOriginOffset && !!underlineStyle && !hasTab
        && styles[0]!.start === 0 && styles.at(-1)!.end === text.length
        && styles.every((style, index) => (!index || style.start === styles[index - 1]!.end) && sameDocxRunProperties({...underlineStyle, color: style.color, underlineColor: style.underlineColor}, style))
        && !underlineStyle.image && !underlineStyle.escapementSize && !underlineStyle.border && !underlineStyle.rotation
        && !underlineStyle.outline && !underlineStyle.emboss && !underlineStyle.imprint;
      const controlUnderline = !odtFonts && (text.includes("\u2060") || text.includes("\u200b") || text.includes("\ufeff"));
      const uniformUnderline = uniformUnderlineFont && styles.every(style => sameDocxRunProperties(underlineStyle, style));
      const isolatedUnderlines = new Set<typeof styles[number]>();
      const commonUnderlines = new Map<typeof styles[number], number>();
      if ((!uniformUnderline || controlUnderline && underlineStyle?.underline === 1) && (bodyPaint || endnotePaint) && textOriginOffset && (!hasTab || markerUnderline)
        && !styles.some(style => style.image || style.escapementSize !== undefined || style.border)) {
        for (let first = 0; first < styles.length;) {
          const selection = styles[first]!;
          let end = first + 1, uniform = true, colorOnly = true, baselineOnly = true;
          let superscriptOnly = (selection.underline === 1 || selection.underline === 2) && !selection.verticalAlign;
          if (typeof selection.underline === "number" && selection.underline > 0) {
            // Negative escapement ends the common single selection; its own
            // underline still uses the isolated script paint geometry.
            while (selection !== markerUnderline && end < styles.length && styles[end]!.underline === selection.underline && styles[end]!.start === styles[end - 1]!.end
              && !(selection.underline === 1 && (selection.verticalAlign === "subscript" || styles[end]!.verticalAlign === "subscript"))) {
              const style = styles[end]!;
              uniform &&= sameDocxRunProperties(selection, style);
              colorOnly &&= sameDocxRunProperties({...selection, color: style.color, underlineColor: style.underlineColor, shadow: style.shadow}, style);
              baselineOnly &&= sameDocxRunProperties({...selection, baselineReset: style.baselineReset}, style);
              // Positive escapement contributes no height to CheckSpecialUnderline.
              // Eligible ordinary portions still share one full-size font.
              superscriptOnly &&= style.verticalAlign !== "subscript" && sameDocxRunProperties({...selection, verticalAlign: style.verticalAlign, size: selection.underline === 1 && style.verticalAlign === "superscript" ? style.size : selection.size}, style);
              end++;
            }
            if (endnotePaint) {
              if (uniform && first > 0 && !styles[first - 1]!.underline && end < styles.length && !styles[end]!.underline
                && (selection.underline === 1 || selection.underline === 5 || selection.underline === 6)
                && !hasTab && !selection.noteLabel && !selection.rotation && !selection.outline && !selection.emboss && !selection.imprint
                && !selection.characterSpacing && !selection.autoKerning && !selection.verticalAlign && !selection.baselineRise && !selection.position
                && !selection.smallCaps && !selection.emphasis && (selection.horizontalScale ?? 100) === 100
                && [...text.slice(selection.start, styles[end - 1]!.end)].every(character => character > " " && character <= "~")) {
                for (let index = first; index < end; index++) isolatedUnderlines.add(styles[index]!);
              }
              first = end;
              continue;
            }
            // Zero-width controls remain Writer portions even with uniform formatting.
            if (controlUnderline && selection.underline === 1) {
              const value = text.slice(selection.start, styles[end - 1]!.end);
              if (value.includes("\u2060") || value.includes("\u200b") || value.includes("\ufeff")) uniform = false;
            }
            // Direct baseline resets split paint portions, but both underline
            // strokes still use the complete portion's rounded layout span.
            if (!hasTab && !uniform && selection.underline < 3 && (selection.underline === 1 && colorOnly || (baselineOnly || superscriptOnly)
              && !selection.rotation && !selection.outline && !selection.emboss && !selection.imprint
              && !selection.characterSpacing && !selection.autoKerning && !selection.verticalAlign && !selection.position
              && !selection.smallCaps && !selection.emphasis && (selection.horizontalScale ?? 100) === 100)) {
              for (let index = first; index < end; index++) commonUnderlines.set(styles[index]!, superscriptOnly ? selection.size ?? size : 0);
            }
            if (uniform && (!hasTab || selection.underline <= 3 && selection === markerUnderline) && !selection.rotation && !selection.outline && !selection.emboss && !selection.imprint
              && !selection.characterSpacing && !selection.autoKerning && (!selection.verticalAlign || selection.verticalAlign === "superscript" || selection.underline === 1 || selection.underline === 3) && !selection.position
              && !selection.smallCaps && !selection.emphasis) {
              for (let index = first; index < end; index++) isolatedUnderlines.add(styles[index]!);
            }
          }
          first = end;
        }
      }
      const characterGrid = bodyFit && !bidi ? grid?.character : undefined;
      const gridGlyphs = new Map<number, GridGlyph>(), gridLeading = new Map<number, number>();
      if (characterGrid) {
        const cursor = new DocxCharacterGrid(characterGrid);
        const finish = (portion: ReturnType<DocxCharacterGrid["finish"]>) => {
          if (!portion) return;
          gridLeading.set(portion.first, portion.leading);
          gridGlyphs.get(portion.last)!.width += portion.padding;
        };
        let styleIndex = 0;
        for (let offset = 0; offset < text.length;) {
          while (styles[styleIndex] && styles[styleIndex]!.end <= offset) styleIndex++;
          const style = styles[styleIndex] && styles[styleIndex]!.start <= offset ? styles[styleIndex] : undefined;
          const character = String.fromCodePoint(text.codePointAt(offset)!);
          const {glyph, finished} = cursor.append(character, offset, style, heading);
          finish(finished); gridGlyphs.set(offset, glyph); offset += character.length;
        }
        finish(cursor.finish());
      }
      const measureFit = bodyFit ? docxCursorWidth : docxRunWidth;
      const measureSpacing = bodyFit ? docxFitSpacing : docxCharacterSpacing;
      const alignment = block.alignment, unitScale = bodyFit || alignment ? 1_000_000 : 1000;
      const tabStops = block.tabStops?.length || block.defaultTabStop !== undefined && text.includes("\t") ? block.tabStops ?? [] : undefined;
      const columns = stories?.columnGap !== undefined, sized = !!bidi || !!tabStops || !!stories || alignment !== undefined || styles.some(style => style.border || style.emphasis || style.horizontalScale || style.characterSpacing || style.preserveSpace || style.hardBreak || style.image || style.math || style.pageField || style.smallCaps || style.size !== undefined || style.fontFamily !== undefined);
      const maximum = columns || sized ? Math.floor(contentWidth() * unitScale) : Math.max(1, Math.floor(contentWidth() * (heading ? 48 : 84) / 504));
      // Scan only the following tab-delimited span; do not buffer it or cross a hard break.
      const measureTab = (start: number, styleIndex: number) => {
        let width = 0, decimal: number | undefined, gap = 0, whitespace = false, number = false;
        for (let offset = start; offset < text.length;) {
          const char = String.fromCodePoint(text.codePointAt(offset)!);
          if (char === "\t" || char === "\n") break;
          while (styles[styleIndex] && styles[styleIndex]!.end <= offset) styleIndex++;
          const style = styles[styleIndex], active = style && style.start <= offset ? style : undefined;
          const runSize = active?.math ? docxMathSize : active?.size ?? size;
          const display = active?.pageField ? (active.pageField === "NUMPAGES" ? formatCounter(storyPageCount, active.pageFieldFormat ?? pageNumberFormat) : (writerPageGeometry && active.pageFieldFormat === undefined ? formatDocxCounter : formatCounter)(doc.pageCount + pageNumberOffset + storyPageCount - 1, active.pageFieldFormat ?? pageNumberFormat)) : active?.smallCaps ? docxDisplayUppercase(char, active.turkishCase) : char;
          const script = docxScript(runSize, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis);
          const measureScript = !block.pagePosition && active?.verticalAlign ? docxFitWidth : measureFit;
          const fitSize = (!block.pagePosition && !active?.math ? script.layoutSize : script.size) * (!active?.pageField && active?.smallCaps && display !== char ? 0.8 : 1);
          const digit = char >= "0" && char <= "9";
          if (decimal === undefined && (char === "." || number && !digit && char !== "," && char !== "'")) decimal = width + gap;
          if (digit) number = true;
          if (!docxTypographicSpaces.has(char) && !char.trim() && !active?.preserveSpace) {
            if (width && !whitespace) gap = bidi ? bidi.widthAt(byteOffsets[offset]!) : measureScript(" ", fitSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily) * (active?.horizontalScale ?? 100) / 100;
            whitespace = true;
          } else {
            width += gap; gap = 0; whitespace = false;
            width += active?.checkbox !== undefined ? docxFontHeight(runSize, active.bold ?? heading, !!active.italic, active.fontFamily) : bidi ? bidi.widthAt(byteOffsets[offset]!) : active?.image ? active.image.width + (active.image.margins?.left ?? 0) + (active.image.margins?.right ?? 0) : active?.start === offset && active.math ? active.math.width * runSize : measureScript(display, fitSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily) * (active?.horizontalScale ?? 100) / 100;
          }
          offset += char.length;
        }
        return {width, decimal: decimal ?? width};
      };
      const shrinkLines = !!block.justifyLinesWithShrinking && bodyFit && (alignment === "both" || alignment === "distribute") && !bidi && !text.includes("\t") && !text.includes("\u00ad");
      const singleSpace = bodyFit && text === " " && styles.some(style => style.start === 0 && style.end === 1 && style.preserveSpace);
      const lineWidths: number[] = [];
      const tabPositions = new Map<number, number>();
      const manualBreaks = new Set<number>();
      const hardBreakStyles = new Map<number, typeof styles[number]>();
      const discretionaryBreaks = new Set<number>();
      const forcedLineEnds = new Map<number, number>();
      const paragraphBox = block.paragraphBox;
      const joinNext = joinsNextParagraph(blockIndex);
      let joinPrevious = measuring ? joinsNextParagraph(blockIndex - 1) : !!pendingParagraphBorder;
      const inset = (edge: "top" | "bottom" | "left" | "right") => paragraphBorderWidth(paragraphBox?.borders[edge]) + (paragraphBox?.padding[edge] ?? 0);
      if (block.htmlRuleWidthPercent !== undefined) {
        // Writer positions percentage rules with whole-twip paragraph indents.
        const available = Math.round(contentWidth() * 20);
        const ruleWidth = Math.trunc(available * block.htmlRuleWidthPercent / 100);
        const remaining = available - ruleWidth;
        const indent = Math.trunc(remaining / 2) / 20;
        block.indent = block.alignment === "left" ? {left: 0, right: remaining / 20, firstLine: 0}
          : block.alignment === "right" ? {left: remaining / 20, right: 0, firstLine: 0}
          : {left: indent, right: indent, firstLine: 0};
      }
      const lineIndent = (first: boolean) => inset("left") + (block.indent?.left ?? 0) + (first ? block.indent?.firstLine ?? 0 : 0);
      const lineWidth = (first: boolean) => contentWidth() - lineIndent(first) - (block.indent?.right ?? 0) - inset("right");
      if (lineWidth(true) <= 0 || lineWidth(false) <= 0) throw new Error("Unsupported DOCX paragraph indent: no text width");
      const lineMaximum = (first: boolean) => Math.max(1, Math.floor(columns || sized ? lineWidth(first) * unitScale : maximum * lineWidth(first) / contentWidth()));
      let lines: string[] = [];
      let wrappedComplete = false;
      // Yield before scanning the next line so a column transition can change its width.
      function* wrapLines(start = 0, lineIndex = 0): Generator<string> {
      if (block.preformatted && !styles.length && !tabStops && !alignment) lines = text.split("\n");
      else if (sized || block.indent || styles.some(style => style.rotation || style.math)) {
        let line = "", word = "", units = 0, wordUnits = 0, offset = start, styleIndex = 0;
        let space = block.preformatted ? 0 : columns ? docxColumnTextWidth(" ", heading) : 1, whitespace = false, gap = block.preformatted ? "" : " ";
        let paintAdjustment = 0, wordPaintAdjustment = 0, gapPaintAdjustment = 0;
        let shrinkAllowance: number | undefined, shrinkLine = -1;
        let forcedSpaceUnits: number | undefined;
        let lastForcedSpaceUnits = 0, lastForcedSpaceAdjustment = 0;
        let pendingIdeograph = false;
        let previousStyle: typeof styles[number] | undefined, previousPaintSize = size, previousFitSize = size;
        let wordBorder: DocxRunBorder | undefined, firstBorder: DocxRunBorder | undefined, lastBorder: DocxRunBorder | undefined, gapBorder: DocxRunBorder | undefined;
        let discretionary: {length: number; units: number; paintAdjustment: number; width: number} | undefined;
        const finishWord = function* () {
          if (!word) return;
          if (odtFonts && bodyPaint && start === 0 && lineIndex === 0 && !line && text.startsWith(" ")
            && styles.some(style => style.start === 0 && style.end > 0 && style.preserveSpace)) {
            // The authored blank portion already occupies the line. Fit the
            // first word after it, retaining a real blank-only line on overflow.
            line = gap; units = space; paintAdjustment = gapPaintAdjustment;
            gap = ""; space = 0; gapPaintAdjustment = 0;
          }
          wordUnits += (wordBorder ? wordBorder.width + wordBorder.space : 0) * unitScale;
          const join = firstBorder && sameRunBorder(firstBorder, lastBorder) && sameRunBorder(firstBorder, gapBorder)
            ? 2 * (firstBorder.width + firstBorder.space) * unitScale : 0;
          const gapUnits = space - join;
          if (discretionary && units + (line ? gapUnits : 0) + wordUnits > lineMaximum(lineIndex === 0)) {
            const prefix = word.slice(0, discretionary.length);
            discretionaryBreaks.add(lineIndex);
            lineWidths[lineIndex++] = (units + paintAdjustment + (line ? gapUnits + gapPaintAdjustment : 0) + discretionary.units + discretionary.paintAdjustment + discretionary.width) / unitScale;
            yield line + (line ? gap : "") + prefix;
            line = ""; units = 0; paintAdjustment = 0;
            word = word.slice(discretionary.length); wordUnits -= discretionary.units; wordPaintAdjustment -= discretionary.paintAdjustment;
          }
          discretionary = undefined;
          // A complete Courier font portion uses GetTextSize's integer twips;
          // an internal word boundary still uses raw GetTextBreak advances.
          let wholeCourierPortionFits = false;
          if (bodyFit && !bidi && units + gapUnits + wordUnits > lineMaximum(lineIndex === 0)
            && Math.round((units + gapUnits + wordUnits) / unitScale * 20) <= Math.round(lineWidth(lineIndex === 0) * 20)) {
            const start = offset - word.length - (line ? line.length + gap.length : 0);
            if (odtFonts && bodyPaint) {
              let selected: typeof styles[number] | undefined, portionEnd = 0;
              for (const style of styles) {
                if (style.start <= start) selected = style;
                else if (!selected || style.start !== portionEnd || !sameDocxRunProperties(selected, style)) break;
                portionEnd = style.end;
                if (portionEnd > offset) break;
              }
              wholeCourierPortionFits = selected?.fontFamily === "Courier" && portionEnd === offset;
            } else wholeCourierPortionFits = styles.some(style => style.fontFamily === "Courier" && style.end === offset && style.start <= start);
          }
          if ((line || block.preformatted && gap) && units + gapUnits + wordUnits > lineMaximum(lineIndex === 0) && !wholeCourierPortionFits) {
            if (shrinkLine !== lineIndex) { shrinkAllowance = undefined; shrinkLine = lineIndex; }
            if (shrinkAllowance === undefined) {
              // Writer retries once, using the original line's ASCII spaces plus
              // the next word's gap. Keep that allowance fixed for this line.
              const spaces = (line + gap).split(" ").length - 1;
              shrinkAllowance = shrinkLines && gap.trim() === "" && space > 0
                ? Math.floor(spaces * (space / gap.length / 0.8 - space / gap.length) / unitScale * 20) / 20 * unitScale : 0;
            }
            if (units + gapUnits + wordUnits > lineMaximum(lineIndex === 0) + shrinkAllowance) {
              // PRE blanks belong to the painted line, including a wrap's tail.
              if (block.preformatted) {
                line += gap; units += space; paintAdjustment += gapPaintAdjustment;
                gap = ""; space = 0; gapPaintAdjustment = 0;
              }
              lineWidths[lineIndex++] = (units + paintAdjustment) / unitScale; yield line; line = ""; units = 0; paintAdjustment = 0;
            }
          }
          const breakEnd = hardBreakStyles.get(lineIndex - 1)?.end;
          const keepGap = block.preformatted || !!line || breakEnd !== undefined && text[breakEnd] === " " || bodyFit && (lineIndex === 0 || manualBreaks.has(lineIndex - 1)) && styles.some(style => style.start <= offset - word.length - gap.length && style.end > offset - word.length - gap.length && style.preserveSpace);
          paintAdjustment += (keepGap ? gapPaintAdjustment : 0) + wordPaintAdjustment;
          units += (keepGap ? space - join : 0) + wordUnits;
          lastBorder = wordBorder; wordBorder = undefined; firstBorder = undefined;
          line += (keepGap ? gap : "") + word; word = ""; wordUnits = 0; wordPaintAdjustment = 0;
        };
        for (const char of text.slice(start)) {
          const point = char.codePointAt(0)!;
          const ideograph = point >= 0x3400 && point <= 0x9fff || point >= 0xf900 && point <= 0xfaff || point >= 0x20000 && point <= 0x2fa1f;
          const closingPunctuation = bodyPaint && "、。，！？：；）」》".includes(char);
          // Fit an ideograph and its closing punctuation as one token, even
          // across run boundaries, while preserving nonbreaking characters.
          if (pendingIdeograph && !closingPunctuation && !"\u00a0\u202f\u2011\u2060\ufeff".includes(char)) {
            yield* finishWord();
            gap = ""; space = 0; gapPaintAdjustment = 0;
          }
          pendingIdeograph = false;
          // Em dashes allow breaks on either side; en dashes only after the group.
          if (bodyPaint && !bidi && word
            && char !== "–" && char !== "\u2060" && char !== "\ufeff"
            && (char === "—" && text[offset - 1] !== "—" && text[offset - 1] !== "\u2060" && text[offset - 1] !== "\ufeff"
              || text[offset - 1] === "—" && char !== "—"
              || text[offset - 1] === "–")) {
            yield* finishWord();
            gap = ""; space = 0; gapPaintAdjustment = 0;
          }
          while (styles[styleIndex] && styles[styleIndex]!.end <= offset) styleIndex++;
          const style = styles[styleIndex], active = style && style.start <= offset ? style : undefined;
          if (active?.hardBreak) {
            yield* finishWord();
            if (whitespace && previousStyle?.preserveSpace) {
              line += gap; units += space; paintAdjustment += gapPaintAdjustment;
            }
            // Keep the existing forced-glyph overflow rule for explicit breaks.
            if (bodyPaint && Math.round(units / unitScale * 20) / 20 > lineMaximum(lineIndex === 0) / unitScale && [...line].length === 1) {
              lineWidths[lineIndex++] = (units + paintAdjustment) / unitScale; yield line; line = ""; units = 0; paintAdjustment = 0;
            }
            hardBreakStyles.set(lineIndex, active);
            manualBreaks.add(lineIndex);
            lineWidths[lineIndex++] = (units + paintAdjustment) / unitScale;
            yield line;
            line = ""; units = 0; paintAdjustment = 0;
            space = 0; gap = ""; gapPaintAdjustment = 0; whitespace = false;
            previousStyle = undefined;
            offset += char.length;
            continue;
          }
          const rotation = active?.rotation ? rotations.get(active.start) : undefined;
          const measuredBorder = bidi ? undefined : active?.border;
          const math = active?.start === offset ? active.math : undefined, runSize = active?.math ? docxMathSize : active?.size ?? size;
          const softHyphen = (bodyPaint || endnotePaint) && char === "\u00ad";
          const zeroWidthBreak = (bodyPaint || endnotePaint) && char === "\u200b";
          const invisible = softHyphen || zeroWidthBreak || (bodyPaint || endnotePaint) && (char === "\u00ad" || char === "\u2060" || char === "\ufeff");
          let display = invisible || active?.checkbox !== undefined ? "" : active?.pageField ? (active.pageField === "NUMPAGES" ? formatCounter(storyPageCount, active.pageFieldFormat ?? pageNumberFormat) : (writerPageGeometry && active.pageFieldFormat === undefined ? formatDocxCounter : formatCounter)(doc.pageCount + pageNumberOffset + storyPageCount - 1, active.pageFieldFormat ?? pageNumberFormat)) : active?.smallCaps ? docxDisplayUppercase(char, active.turkishCase) : char;
          const script = docxScript(runSize, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis);
          const paintSize = script.size * (!active?.pageField && active?.smallCaps && display !== char ? 0.8 : 1);
          const measureScript = !block.pagePosition && active?.verticalAlign ? docxFitWidth : measureFit;
          const fitSize = (!block.pagePosition && !active?.math ? script.layoutSize : script.size) * (!active?.pageField && active?.smallCaps && display !== char ? 0.8 : 1);
          // Measure the painted hyphen without changing the logical no-break character.
          if ((bodyPaint || endnotePaint) && char === "\u2011") display = "-";
          const tracking = measureSpacing(active?.characterSpacing, fitSize);
          const markerAdvance = active && offset + char.length === active.end ? active.markerAdvance ?? 0 : 0;
          const trackingAdvance = bidi || invisible || endnotePaint && (text[offset - 1] === "\u00ad" || text[offset - 1] === "\u200b" || text[offset - 1] === "\u2060" || text[offset - 1] === "\ufeff") || bodyPaint && (text[offset - 1] === "\u00ad" || text[offset - 1] === "\u2060" || text[offset - 1] === "\ufeff" || text[offset - 1] === "\u200b") ? 0 : Math.max(0, measureSpacing(previousStyle?.characterSpacing, previousFitSize))
            + (tracking < 0 && sameDocxRunProperties(previousStyle, active) ? docxPortionTracking(text[offset - 1] ?? "", char, tracking) : 0)
            + (rtf && previousStyle && continuesRunKerning(previousStyle, active)
              ? runKerning(text[offset - 1] ?? "", char, previousStyle.bold ?? heading, !!previousStyle.italic, previousStyle.fontFamily) * previousFitSize : 0);
          const paintTracking = docxCharacterSpacing(active?.characterSpacing, paintSize);
          const trackingAdjustment = bodyFit && alignment && alignment !== "center" && alignment !== "right" && !invisible && text[offset - 1] !== "\u200b" && text[offset - 1] !== "\u2060" && text[offset - 1] !== "\ufeff" && !bidi ? (Math.max(0, docxCharacterSpacing(previousStyle?.characterSpacing, previousPaintSize))
            + (paintTracking < 0 && sameDocxRunProperties(previousStyle, active) ? docxPortionTracking(text[offset - 1] ?? "", char, paintTracking) : 0) - trackingAdvance) * unitScale : 0;
          // Writer budgets ODT Times glue and alignment from physical advances,
          // keeping standard metrics for fitting and integer widths for PDF ink.
          const odtTimesAlignment = odtFonts && bodyPaint && (alignment === "both" || alignment === "center" || alignment === "right")
            && active?.fontFamily === "Times-Roman" && active.sourceFontFamily?.toLowerCase() === "times new roman"
            && !active.characterSpacing && !active.autoKerning && !active.smallCaps
            && !active.rotation && !active.pageField && (active.horizontalScale ?? 100) === 100;
          // Keep established expansion metrics independent of integer body PDF widths.
          const glyphAdjustment = bodyFit && alignment && (alignment !== "center" && alignment !== "right" || odtTimesAlignment) && !bidi && !active?.verticalAlign && !active?.image && !math ? ((odtTimesAlignment ? docxFitWidth(display, paintSize, active.bold ?? heading, !!active.italic, "Times New Roman") : docxRunWidth(display, paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily, false, 0, bodyPaint && shrinkLines))
            - measureScript(display, fitSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily)) * ((active?.horizontalScale ?? 100) / 100) * unitScale : 0;
          previousPaintSize = paintSize; previousFitSize = fitSize;
          previousStyle = char === "\n" || char === "\t" ? undefined : active;
          // The forced glyph leaves its following blanks for the next line.
          if (char !== " ") forcedSpaceUnits = undefined;
          else if (bodyPaint && !bidi && !rotation && !active?.combine && !active?.ruby
            && word && wordUnits > lineMaximum(lineIndex === 0 && !line)) {
            yield* finishWord();
            lineWidths[lineIndex++] = (units + paintAdjustment) / unitScale; yield line;
            line = ""; units = 0; paintAdjustment = 0;
            space = 0; gap = ""; gapPaintAdjustment = 0;
            forcedSpaceUnits = 0;
          }
          let forcedSpace = false;
          if (forcedSpaceUnits !== undefined) {
            const previousSpaceUnits = forcedSpaceUnits;
            forcedSpaceUnits += (measureScript(" ", fitSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily) * ((active?.horizontalScale ?? 100) / 100) + trackingAdvance + markerAdvance) * unitScale;
            forcedSpace = forcedSpaceUnits <= lineMaximum(lineIndex === 0);
            // An overflowing blank group leaves its last fitting blank in the hole.
            if (!forcedSpace && previousSpaceUnits <= lineMaximum(lineIndex === 0) && word.length > 1) {
              word = word.slice(0, -1); wordUnits -= lastForcedSpaceUnits;
              wordPaintAdjustment -= lastForcedSpaceAdjustment;
            }
            lastForcedSpaceUnits = forcedSpaceUnits - previousSpaceUnits;
            lastForcedSpaceAdjustment = glyphAdjustment + trackingAdjustment;
          }
          // Writer bypasses the break iterator when the cut falls in a blank.
          // A fitting single blank after WJ still joins the adjacent words.
          const beforeBlank = units + (line ? space : 0) + wordUnits;
          const joinedSpace = bodyPaint && !bidi && char === " " && text[offset - 1] === "\u2060" && text[offset + 1] !== " "
            && (beforeBlank > lineMaximum(lineIndex === 0) || beforeBlank
              + (measureScript(" ", fitSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily) * ((active?.horizontalScale ?? 100) / 100) + trackingAdvance + markerAdvance) * unitScale <= lineMaximum(lineIndex === 0));
          if (!joinedSpace && !forcedSpace && !rotation && !invisible && !docxTypographicSpaces.has(char) && (char !== "\u00a0" && !char.trim() && (!active?.combine && !active?.ruby || char === "\n" || char === "\t"))) {
            yield* finishWord();
            if (char === "\t" && tabStops) {
              const span = measureTab(offset + 1, styleIndex);
              if (whitespace && space) { units += space; line += gap; }
              units = (nextDocxTab(tabStops, lineIndent(lineIndex === 0) + units / unitScale, contentWidth(), span.width, span.decimal, block.defaultTabStop, writerPageGeometry && bodyFit) - lineIndent(lineIndex === 0)) * unitScale;
              tabPositions.set(byteOffsets[offset]!, units / unitScale);
              line += (line ? " " : "") + "\t";
              space = 0; gap = " "; gapPaintAdjustment = 0; paintAdjustment = 0; whitespace = false; offset += char.length; continue;
            }
            if (!whitespace) { gapPaintAdjustment = 0; space = 0; gap = tabStops && line.endsWith("\t") ? " " : ""; gapBorder = measuredBorder; }
            else if (!sameRunBorder(gapBorder, measuredBorder)) gapBorder = undefined;
            // Counted ODT spaces end the preceding ordinary-space collapse.
            const afterPreserved = odtFonts && styles[styleIndex - 1]?.preserveSpace && styles[styleIndex - 1]!.end === offset;
            if (block.preformatted || !whitespace || active?.preserveSpace || afterPreserved || tabStops && block.defaultTabStop !== undefined) {
              const advance = bidi ? bidi.widthAt(byteOffsets[offset]!) * unitScale : sized ? (measureScript(" ", fitSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily) * ((active?.horizontalScale ?? 100) / 100) + trackingAdvance + markerAdvance + (active?.spaceExpansion ?? 0)) * unitScale : columns ? docxColumnTextWidth(" ", heading) : 1;
              // A word separator stays with the preceding line; only a run of
              // preserved blanks can itself wrap before the next word arrives.
              if (block.preformatted && whitespace && (line || gap) && units + space + advance > lineMaximum(lineIndex === 0)) {
                lineWidths[lineIndex++] = (units + space + paintAdjustment + gapPaintAdjustment) / unitScale; yield line + gap;
                line = ""; units = 0; paintAdjustment = 0;
                gap = ""; space = 0; gapPaintAdjustment = 0;
              }
              space += bodyFit || !block.pagePosition && active?.verticalAlign ? advance : Math.ceil(advance);
              gapPaintAdjustment += glyphAdjustment + trackingAdjustment;
              gap += " ";
            }
            whitespace = true;
            if (char === "\n") {
              // A forced portion ends before the authored break; exact twip
              // fits keep the break on the text line.
              if (bodyPaint && Math.round(units / unitScale * 20) / 20 > lineMaximum(lineIndex === 0) / unitScale && [...line].length === 1) {
                lineWidths[lineIndex++] = (units + paintAdjustment) / unitScale; yield line; line = ""; units = 0; paintAdjustment = 0;
              }
              // A blank manual continuation takes its metrics from the break run.
              if (active && !line && lineIndex > 0) hardBreakStyles.set(lineIndex, active);
              manualBreaks.add(lineIndex); lineWidths[lineIndex++] = (units + paintAdjustment) / unitScale; yield line; line = ""; units = 0; paintAdjustment = 0;
              space = 0; gap = ""; gapPaintAdjustment = 0; whitespace = false;
            }
          } else {
            const afterSpace = whitespace;
            if (afterSpace) { space += trackingAdvance * unitScale; gapPaintAdjustment += trackingAdjustment; }
            whitespace = false;
            let next = invisible ? 0 : active?.checkbox !== undefined ? docxFontHeight(runSize, active.bold ?? heading, !!active.italic, active.fontFamily) * unitScale : rotation ? (offset === active!.start ? rotation.width * unitScale : 0) : bidi ? bidi.widthAt(byteOffsets[offset]!) * unitScale : active?.image ? Math.ceil((active.image.width + (active.image.margins?.left ?? 0) + (active.image.margins?.right ?? 0)) * unitScale) : math ? Math.ceil(math.width * runSize * (columns || sized ? unitScale : maximum / contentWidth())) : sized ? ((measureScript(display, fitSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily) * ((active?.horizontalScale ?? 100) / 100) + (afterSpace ? 0 : trackingAdvance)) * unitScale) : columns ? docxColumnTextWidth(char, heading) : char.length;
            if (characterGrid) next = gridGlyphs.get(offset)!.width * unitScale;
            next += markerAdvance * unitScale;
            if (!bodyFit && (block.pagePosition || !active?.verticalAlign)) next = Math.ceil(next);
            if (active?.ruby && next > maximum) throw new Error("Unsupported DOCX ruby: wider than the text column");
            if (math && next > maximum) throw new Error("Unsupported DOCX equation: wider than the text column");
            const clearance = measuredBorder ? measuredBorder.width + measuredBorder.space : 0;
            const transition = sameRunBorder(wordBorder, measuredBorder) ? 0 : (wordBorder ? wordBorder.width + wordBorder.space : 0) + clearance;
            const wholeCourierPortion = bodyFit && !bidi && active?.fontFamily === "Courier"
              && active.start <= offset - word.length && offset + char.length === active.end;
            const wordFit = wordUnits + next + (transition + clearance) * unitScale;
            if (!closingPunctuation && (columns || sized) && word && (wholeCourierPortion ? Math.round(wordFit / unitScale * 20) / 20 * unitScale : wordFit) > lineMaximum(lineIndex === 0 && !line)) {
              yield* finishWord();
              // Retain the source cut independently of the painted line. Writer's
              // AdjustCutPos consumes a cut blank in a zero-width hole portion.
              forcedLineEnds.set(lineIndex, offset);
              lineWidths[lineIndex++] = (units + paintAdjustment) / unitScale; yield line; line = ""; units = 0; paintAdjustment = 0;
              if (joinedSpace) {
                space = 0; gap = ""; gapPaintAdjustment = 0; whitespace = true;
                offset += char.length;
                continue;
              }
            }
            if (!word) firstBorder = measuredBorder;
            if (!sameRunBorder(wordBorder, measuredBorder)) wordUnits += ((wordBorder ? wordBorder.width + wordBorder.space : 0) + (measuredBorder ? measuredBorder.width + measuredBorder.space : 0)) * unitScale;
            wordBorder = measuredBorder;
            word += char; wordUnits += next;
            wordPaintAdjustment += glyphAdjustment + (afterSpace ? 0 : trackingAdjustment);
            pendingIdeograph = bodyPaint && !rotation && !active?.combine && !active?.ruby && (closingPunctuation || ideograph);
            // Ordinary hyphens offer a break only after the complete group.
            if (!bidi && (zeroWidthBreak || endnotePaint && char === "-" && text[offset + char.length] !== "-" && text[offset + char.length] !== "\u2010" || bodyPaint && ((char === "-" || char === "\u2010") && text[offset + char.length] !== "-" && text[offset + char.length] !== "\u2010" || docxTypographicSpaces.has(char) && char !== "\u202f" && char !== "\u2007")) && text[offset + char.length] !== "\u2060" && text[offset + char.length] !== "\ufeff") {
              yield* finishWord();
              gap = ""; space = 0; gapPaintAdjustment = 0;
            }
            if (softHyphen && !bidi && text[offset + char.length] !== "\ufeff") {
              const width = measureScript("-", fitSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily) * ((active?.horizontalScale ?? 100) / 100) * unitScale;
              if (units + (line ? space : 0) + wordUnits + width <= lineMaximum(lineIndex === 0))
                discretionary = {length: word.length, units: wordUnits, paintAdjustment: wordPaintAdjustment, width};
            }
          }
          offset += char.length;
        }
        yield* finishWord();
        if (singleSpace) { line = gap; units = space; paintAdjustment = gapPaintAdjustment; }
        else if (whitespace && (block.preformatted || odtFonts && styles.some(style => style.preserveSpace && style.end === text.length))) {
          // Retained blanks at the paragraph edge have painted advances too.
          line += gap; units += space; paintAdjustment += gapPaintAdjustment;
        }
        lineWidths[lineIndex++] = (units + paintAdjustment) / unitScale; wrappedComplete = true; yield line;
        return;
      } else lines = text.split("\n").flatMap(line => block.preformatted ? [line] : columns ? wrapDocxColumnText(line, contentWidth(), heading) : wrapTextLines(line, maximum));
        for (const [index, line] of lines.entries()) { wrappedComplete = index === lines.length - 1; yield line; }
      }
      const flowingColumns = !!stories?.columns && !measuring;
      let wrapped = wrapLines();
      if (!flowingColumns) lines = [...wrapped];
      if (!measuring && (block.keepNext || block.keepLines)) {
        const needed = keeps.get(blockIndex) ?? 0;
        // An impossible chain is relaxed; each paragraph is visited only once.
        if (needed <= layout.top - layout.bottom) ensureSpace(needed);
      }
      if (!measuring && block.footnotes?.length) {
        const mathHeight = styles.reduce((height, style) => height + Math.max(0, (style.math?.ascent ?? 1) * (style.size ?? size) - size) + Math.max(0, (style.math?.descent ?? 0.25) * (style.size ?? size) - size * 0.25), 0);
        const needed = lines.length * docxLineAdvance(docxFontHeight(size, heading), spacingRule) + (spacingRule?.rule === "exact" ? 0 : mathHeight * lineSpacing) + 11 + footnoteHeight(block.footnotes) + 10;
        if (layout.top - needed < layout.bottom) throw new Error("Unsupported DOCX footnote paragraph: does not fit on page");
        ensureSpace(needed);
        for (const note of block.footnotes) if (typeof note !== "string" && note.numbering) {
          const number = note.numbering.start + pageFootnoteCount++;
          footnoteNumbers.set(note.numbering.source, number);
          changedFootnotes ||= note.numbering.value !== number;
        }
        pageNotes.push(...block.footnotes);
      }
      // Imported Writer headings have no implicit palette; authored run colors still win.
      const color = heading && !writerPageGeometry ? rgb(0.1, 0.15, 0.28) : rgb(0, 0, 0);
      const balanceFirst = balanceLines.length;
      const preceding = blocks[blockIndex - 1];
      const balanceBefore = Math.max(0, (spacing.before ?? 0) - (!addParaTableSpacing && preceding?.pageSize?.sectionIndex === sectionIndex ? paragraphSpacing(blockIndex - 1).after ?? (preceding.kind === "heading" ? 4 : 5) : 0));
      let offset = 0, styleIndex = 0, continuationStyleIndex = 0, measuredHeight = 0, measuredNeed = 0;
      const addExternalLeading = !odtFonts || block.addExternalLeading !== false;
      const measureLine = (line: string, lineIndex: number, offset: number, lastLine: boolean) => {
        // PRE lines keep their exact source length, including blank-only lines.
        const start = block.preformatted ? offset + (lineIndex > 0 && text[offset] === "\n" ? 1 : 0)
          : text.indexOf(line.startsWith(" ") ? " " : line.split(" ")[0] ?? "", Math.max(offset, hardBreakStyles.get(lineIndex - 1)?.end ?? 0));
        // Whitespace normalization does not change the ordering of equation placeholders.
        let end = start;
        if (block.preformatted) end += line.length;
        else for (const word of line.split(" ")) end = text.indexOf(word, end) + word.length;
        if (line && !line.trim() && !line.includes("\t")) end = start + line.length;
        end = forcedLineEnds.get(lineIndex) ?? end;
        // Final counted blanks retain source offsets even when earlier raw gaps collapse.
        if (odtFonts && lastLine && line.endsWith(" ") && styles.some(style => style.preserveSpace && style.end === text.length)) end = text.length;
        const equations = [];
        // Layouts without page margins already anchor the default-font baseline.
        const ascentOffset = layout.baselineInset ? 0 : size - docxParagraphAscent(size, heading, undefined, defaultFamily, undefined, addExternalLeading);
        let ascent = 0, descent = 0, natural = 0, blankHeight = 0, covered = start, hasImage = false;
        let justificationWidth = lineWidths[lineIndex]!, alignmentWidth = lineWidths[lineIndex]!, portionLayoutWidth = 0;
        const ignoreSpaceMetrics = bodyPaint && writerPageGeometry && !odtFonts && lineIndex === 0
          && [...line].some(character => character !== " " && character !== "\t");
        for (let index = styleIndex; styles[index] && styles[index]!.start < end && !singleSpace; index++) {
          const style = styles[index]!;
          if (style.end <= start) continue;
          if (style.math && style.start >= start) equations.push(style.math);
          hasImage ||= !!style.image;
          const runSize = style.math ? docxMathSize : style.citationSize ?? style.escapementSize ?? style.size ?? size;
          if (bodyPaint && style.end >= end && text[end - 1] !== "\t" && !style.image && !style.math && !style.rotation) {
            const character = text[end - 1]!;
            const script = docxScript(style.size ?? size, style.verticalAlign, style.bold ?? heading, !!style.italic, style.fontFamily, style.emphasis);
            const fitSize = script.layoutSize * (style.smallCaps && docxDisplayUppercase(character, style.turkishCase) !== character ? 0.8 : 1);
            // SwKernPortion::FormatEOL reserves the absolute negative kern only
            // for alignment, leaving the line's internal painted advances alone.
            alignmentWidth -= Math.min(0, docxFitSpacing(style.characterSpacing, fitSize));
          }
          if (style.start > covered) {
            natural = Math.max(natural, docxFontHeight(size, heading, undefined, defaultFamily, undefined, addExternalLeading));
            ascent = Math.max(ascent, docxParagraphAscent(size, heading, undefined, defaultFamily, undefined, addExternalLeading) + ascentOffset);
            descent = Math.max(descent, Math.round(docxFontHeight(size, heading, undefined, defaultFamily, undefined, addExternalLeading) * 20) / 20 - docxParagraphAscent(size, heading, undefined, defaultFamily, undefined, addExternalLeading));
          }
          // Justification uses complete integer-twip layout portions.
          if ((block.endnoteSeparator !== undefined || bodyPaint && writerPageGeometry && !odtFonts && lineWidths[lineIndex]! <= lineWidth(lineIndex === 0)) && (alignment === "both" || alignment === "distribute")) {
            const paintSize = docxScript(style.size ?? runSize, style.verticalAlign, style.bold, !!style.italic, style.fontFamily, style.emphasis).size;
            const portion = text.slice(Math.max(start, style.start), Math.min(end, style.end));
            const width = docxRunWidth(portion, paintSize, style.bold, !!style.italic, style.fontFamily, false, 0, bodyPaint && shrinkLines);
            const layoutWidth = docxCursorWidth(portion, paintSize, style.bold, !!style.italic, style.fontFamily);
            const previous = styles[index - 1];
            if (!bodyPaint || odtFonts || !previous || previous.start === previous.end || previous.end !== style.start || !sameDocxRunProperties(previous, style)) portionLayoutWidth = 0;
            justificationWidth += Math.round((portionLayoutWidth + layoutWidth) * 20) / 20 - Math.round(portionLayoutWidth * 20) / 20 - width;
            portionLayoutWidth += layoutWidth;
          }
          covered = Math.max(covered, style.end);
          // HTML numbering labels retain their paint font but the item text
          // supplies line metrics, including Courier's shorter font box.
          if (style.htmlListMarker && end > style.end) continue;
          // Writer excludes ordinary blank text portions from the first line's
          // font box, after accounting for their width and source coverage.
          // Keep empty/all-blank lines and non-text portions on their own paths.
          if (ignoreSpaceMetrics && !style.image && !style.math && !style.rotation && style.end > style.start
            && [...text.slice(Math.max(start, style.start), Math.min(end, style.end))].every(character => character === " ")) continue;
          const rotation = rotations.get(style.start);
          if (rotation) {
            ascent = Math.max(ascent, rotation.ascent + ascentOffset); descent = Math.max(descent, rotation.descent);
            natural = Math.max(natural, rotation.ascent + rotation.descent); continue;
          }
          if (style.border) {
            const clearance = style.border.width + style.border.space;
            const positioned = style.position === undefined ? undefined : docxPosition(style.position, runSize, style.bold, !!style.italic, style.fontFamily);
            const a = positioned?.ascent ?? docxParagraphAscent(runSize, style.bold, !!style.italic, style.fontFamily, undefined, addExternalLeading);
            const height = positioned ? positioned.ascent + positioned.descent : docxFontHeight(runSize, style.bold, !!style.italic, style.fontFamily, undefined, addExternalLeading);
            ascent = Math.max(ascent, a + clearance + ascentOffset);
            descent = Math.max(descent, height - a + clearance);
            natural = Math.max(natural, height + 2 * clearance);
          }
          const emphasis = style.emphasis ? docxEmphasisMetrics(style.emphasis, runSize, style.bold, !!style.italic, style.fontFamily) : undefined;
          const offset = style.position === undefined ? emphasis : docxPosition(style.position, runSize, style.bold, !!style.italic, style.fontFamily);
          natural = Math.max(natural, docxFontHeight(runSize, style.bold, !!style.italic, style.fontFamily, undefined, addExternalLeading));
          ascent = Math.max(ascent, style.image ? style.image.height + (style.image.margins?.top ?? 0) + (style.image.margins?.bottom ?? 0) : style.math ? Math.max(textAscent + ascentOffset, style.math.ascent * runSize + docxMathRise(style.math, mathAscent, mathDescent))
            : (offset?.ascent ?? docxParagraphAscent(runSize, style.bold, !!style.italic, style.fontFamily, undefined, addExternalLeading)) + ascentOffset);
          descent = Math.max(descent, graphicOnly ? 0 : style.math ? Math.max(textDescent, style.math.descent * runSize - docxMathRise(style.math, mathAscent, mathDescent)) : offset?.descent ?? Math.round(docxFontHeight(runSize, style.bold, !!style.italic, style.fontFamily, undefined, addExternalLeading) * 20) / 20 - docxParagraphAscent(runSize, style.bold, !!style.italic, style.fontFamily, undefined, addExternalLeading));
        }
        const gaps = line.split(" ").length - 1;
        // Writer's inclusive line interval leaves integer-twip glue after
        // complete portion rounding, independently of glyph painting and fit.
        const spacingWidth = writerPageGeometry && !odtFonts && !bidi && !block.pagePosition && lineWidths[lineIndex]! <= lineWidth(lineIndex === 0) && justificationWidth <= lineWidth(lineIndex === 0)
          ? (Math.round(lineWidth(lineIndex === 0) * 20) + 1 - Math.round(justificationWidth * 20)) / 20
          : lineWidth(lineIndex === 0) - (block.endnoteSeparator === undefined ? justificationWidth : Math.round(justificationWidth * 20) / 20);
        const wordSpacing = (alignment === "distribute" || alignment === "both" && !lastLine || shrinkLines && spacingWidth < 0) && gaps && !(manualBreaks.has(lineIndex) && block.doNotExpandShiftReturn) && !line.includes("\t")
          ? (shrinkLines ? spacingWidth : Math.max(0, spacingWidth)) / gaps : 0;
        const shaped = bidi?.line(byteOffsets[start]!, byteOffsets[end]!, lineWidth(lineIndex === 0), tabStops ? tabPositions : undefined, wordSpacing);
        if (shaped) {
          ascent = 0; descent = 0; natural = 0; covered = end;
          for (const segment of "segments" in shaped ? shaped.segments() : [{line: shaped}]) {
            const shaped = segment.line;
            for (const {math} of shaped.equations) {
              const rise = docxMathRise(math, mathAscent, mathDescent);
              ascent = Math.max(ascent, textAscent + ascentOffset, math.ascent * docxMathSize + rise);
              descent = Math.max(descent, textDescent, math.descent * docxMathSize - rise);
              natural = Math.max(natural, textAscent + textDescent, (math.ascent + math.descent) * docxMathSize);
            }
            for (const glyph of shaped.glyphs) {
              const portion = glyph.rotationMetrics ?? glyph.rubyMetrics ?? glyph.combineMetrics;
              if (portion) {
                ascent = Math.max(ascent, portion.ascent + ascentOffset);
                descent = Math.max(descent, portion.descent);
                natural = Math.max(natural, glyph.rubyMetrics?.textHeight ?? portion.ascent + portion.descent);
                continue;
              }
              // Note blanks supply proportional leading without moving the
              // visible ascent/descent band or the first baseline.
              if (glyph.unicode === " ") {
                if (block.endnoteSeparator !== undefined) {
                  blankHeight = Math.max(blankHeight, docxFontHeight(glyph.citationSize ?? glyph.size, false, false, undefined, glyph.font, addExternalLeading));
                  continue;
                }
                if (lineIndex === 0) continue;
              }
              const metricFont = glyph.primaryFont ?? glyph.font;
              // Small caps retain their authored line height at reduced paint sizes.
              const lineSize = glyph.citationSize ?? (glyph.style?.smallCaps && !bidi!.fontAt(glyph.sourceOffset)?.complexScript ? glyph.style.size ?? size : glyph.size);
              const emphasis = glyph.style?.emphasis ? docxEmphasisMetrics(glyph.style.emphasis, glyph.size, false, false, undefined, metricFont) : undefined;
              const a = emphasis?.ascent ?? docxParagraphAscent(lineSize, false, false, undefined, metricFont, addExternalLeading);
              const h = emphasis?.height ?? docxFontHeight(lineSize, false, false, undefined, metricFont, addExternalLeading);
              const clearance = glyph.style?.border ? glyph.style.border.width + glyph.style.border.space : 0;
              ascent = Math.max(ascent, a + clearance + ascentOffset);
              descent = Math.max(descent, h - a + clearance);
              natural = Math.max(natural, h + 2 * clearance);
            }
            for (const {image} of shaped.images)
              ascent = Math.max(ascent, image.height + (image.margins?.top ?? 0) + (image.margins?.bottom ?? 0));
          }
        }
        // FEFF is an invisible CTL portion. Its metrics do not change the
        // neighboring Latin glyphs or require paragraph-wide bidi shaping.
        if (bodyPaint) for (let index = styleIndex; styles[index] && styles[index]!.start < end; index++) {
          const style = styles[index]!;
          if (!text.slice(Math.max(start, style.start), Math.min(end, style.end)).includes("\ufeff")) continue;
          const csSize = style.sizeCs ?? style.size ?? size;
          const family = docxRunFont(style.fontFamilyCs) ?? "DejaVu Sans";
          const a = docxParagraphAscent(csSize, style.boldCs, style.italicCs, family, undefined, addExternalLeading);
          const h = docxFontHeight(csSize, style.boldCs, style.italicCs, family, undefined, addExternalLeading);
          ascent = Math.max(ascent, a + ascentOffset);
          descent = Math.max(descent, h - a);
          natural = Math.max(natural, h);
        }
        if (covered < end && !singleSpace) {
          natural = Math.max(natural, docxFontHeight(size, heading, undefined, defaultFamily, undefined, addExternalLeading));
          ascent = Math.max(ascent, docxParagraphAscent(size, heading, undefined, defaultFamily, undefined, addExternalLeading) + ascentOffset);
          descent = Math.max(descent, Math.round(docxFontHeight(size, heading, undefined, defaultFamily, undefined, addExternalLeading) * 20) / 20 - docxParagraphAscent(size, heading, undefined, defaultFamily, undefined, addExternalLeading));
        }
        // Writer SwLineLayout::CalcLine lets an ordinary break contribute
        // height only when it is the sole portion on the line (porlay.cxx).
        const hardBreak = hardBreakStyles.get(lineIndex);
        if (hardBreak && !line) {
          const runSize = hardBreak.size ?? size;
          const a = docxParagraphAscent(runSize, hardBreak.bold, hardBreak.italic, hardBreak.fontFamily, undefined, addExternalLeading);
          const height = docxFontHeight(runSize, hardBreak.bold, hardBreak.italic, hardBreak.fontFamily, undefined, addExternalLeading);
          natural = Math.max(natural, height);
          ascent = Math.max(ascent, a + ascentOffset);
          descent = Math.max(descent, Math.round(height * 20) / 20 - a);
        }
        // Writer seeks before the paragraph end for a terminal ODT break's
        // empty line; ordinary empty paragraphs still use their paragraph font.
        const emptyFont = odtFonts && line === "" ? hardBreakStyles.get(lineIndex - 1) ?? block.paragraphFont : block.paragraphFont;
        if (!natural && lastLine && (line === "" || singleSpace) && emptyFont) {
          const font = emptyFont;
          natural = docxFontHeight(font.size ?? size, font.bold, font.italic, font.fontFamily, undefined, addExternalLeading);
          ascent = docxParagraphAscent(font.size ?? size, font.bold, font.italic, font.fontFamily, undefined, addExternalLeading) + ascentOffset;
          // Empty ODT lines and bordered paragraphs reserve the full font box.
          if ((odtFonts || block.bottomBorder) && line === "") descent = Math.round(natural * 20) / 20 - ascent + ascentOffset;
        }
        if (!natural) {
          natural = docxFontHeight(styles[0]?.size ?? size, styles[0]?.bold ?? heading, !!styles[0]?.italic, styles[0]?.fontFamily ?? defaultFamily, undefined, addExternalLeading);
          ascent = Math.max(ascent, docxParagraphAscent(styles[0]?.size ?? size, styles[0]?.bold ?? heading, !!styles[0]?.italic, styles[0]?.fontFamily ?? defaultFamily, undefined, addExternalLeading) + ascentOffset);
        }
        const fontHeight = natural;
        // A graphic-only line uses the image height even below the font height.
        // Retain fontHeight separately for its proportional leading.
        if (equations.length || hasImage) natural = graphicOnly ? ascent : Math.max(natural, ascent + descent);
        else natural = Math.max(natural, ascent - ascentOffset + descent);
        if ((equations.length || sized) && ascent + descent > layout.top + layout.baselineInset - layout.bottom) throw new Error("Unsupported DOCX equation: taller than the text column");
        // Writer's graphic-only line has no text descent. Proportional leading
        // comes from the font height, rather than scaling the picture's height.
        const leadingHeight = Math.max(graphicOnly || !hasImage && block.endnoteSeparator === undefined ? fontHeight : natural, blankHeight);
        const gridLine = grid ? docxGridLine(natural, ascent, grid, block.lineSpacing, lineIndex === 0) : undefined;
        if (gridLine) {
          natural = gridLine.height; ascent = gridLine.ascent; descent = natural - ascent + ascentOffset;
        }
        const compressed = (writerPageGeometry || block.propLineSpacingShrinksFirstLine) && bodyFit ? docxCompressedLineMetrics(natural, leadingHeight, spacingRule, lineIndex === 0) : undefined;
        if (compressed) {
          natural = compressed.height;
          ascent = compressed.ascent ?? ascent;
          descent = natural - ascent;
        }
        // Page layouts anchor the line independently of the semantic heading
        // size or HTML pre's 10pt default.
        const extraAbove = ascent - ((heading || block.preformatted) && (twipSpacing || layout.baselineInset) ? layout.baselineInset : size);
        const leading = gridLine ? gridLine.advance - natural : !compressed && spacingRule?.rule === "auto" ? docxLineAdvance(leadingHeight, spacingRule) - docxLineAdvance(leadingHeight, undefined) : 0;
        // Inter-line leading uses text portions; the next paragraph still uses
        // the final line's combined font box for its upper spacing.
        const advance = (gridLine ? gridLine.advance : compressed ? compressed.height : spacingRule?.rule === "auto" && (graphicOnly || !lastLine || blankHeight > 0)
          ? (graphicOnly ? natural : docxLineAdvance(natural, undefined)) + leading
          : docxLineAdvance(natural, spacingRule));
        if (spacingRule && advance > layout.top + layout.baselineInset - layout.bottom) throw new Error("Unsupported DOCX line spacing: taller than the text column");
        const topInset = lineIndex === 0 && !joinPrevious ? inset("top") : 0, bottomInset = lastLine && !joinNext ? inset("bottom") : 0;
        const border = docxParagraphBorderPaint(lastLine ? block.bottomBorder : undefined);
        const borderHeight = border && !joinNext ? border.space + border.width : 0;
        const baselineOffset = spacingRule?.rule === "atLeast" ? advance - docxLineAdvance(natural, undefined)
          : spacingRule?.rule === "exact" ? advance * 4 / 5 - ascent : 0;
        // Measure below the default baseline: small fonts can end above it.
        // Exact spacing reserves the authored box as well as the painted descent.
        // A bottom border extends the painted descent, not the next line advance.
        const lineNeeded = Math.max(block.pageSize || spacingRule ? extraAbove + baselineOffset + descent : advance + (heading ? 2 : 1), paragraphBox || spacingRule?.rule === "exact" ? advance - (heading && (twipSpacing || layout.baselineInset) ? layout.baselineInset : size) : -Infinity) + borderHeight + topInset + bottomInset;
        if (border && lineNeeded > layout.top - layout.bottom) throw new Error("Unsupported DOCX paragraph border: does not fit on page with its final line");
        if ((block.pageSize || spacingRule) && lineNeeded > layout.top - layout.bottom) throw new Error("Unsupported DOCX line: taller than the text column");
        return {start, end, shaped, equations, ascent, ascentOffset, descent, natural, fontHeight, gaps, spacingWidth, wordSpacing, alignmentWidth, extraAbove, leading, advance, border, borderHeight, baselineOffset, lineNeeded, topInset, bottomInset};
      };
      const bodyContinuation = bodyFit && !!bodyTextOriginOffset && !rtf && !odtFonts && block.direction !== "rtl"
        && styles.every(style => !style.image && !style.math && !style.rotation && (style.horizontalScale ?? 100) === 100);
      // Native hyperlinks retain separate first/last selection bands. Only
      // equal full-frame interior bands can share one PDF annotation.
      let hyperlinkRangeIndex = 0;
      let joinedLink: {tags: ReturnType<PdfParagraphTags["endLink"]>[]; source: number; page: PdfPage; uri: string; rect: [number, number, number, number]} | undefined;
      const finishJoinedLink = () => {
        if (joinedLink) {
          joinedLink.page.addLinkAnnotation({uri: joinedLink.uri, rect: joinedLink.rect});
          const index = doc.cos.resolveArray(dictGet(joinedLink.page.pageDict, "Annots"))!.items.length - 1;
          for (const tag of joinedLink.tags) dictSet(tag, "SofficeLink", cosNumber(index));
        }
        joinedLink = undefined;
      };
      const sideBorders = new Map<string, {page: PdfPage; line: Parameters<PdfPage["drawLine"]>[0]}>();
      let paintBottom: (() => void) | undefined, paragraphBottom = 0;
      const pendingSides: ((joined: boolean, nextTop?: number) => void)[] = [];
      for (let lineIndex = 0; ; lineIndex++) {
        const next = flowingColumns ? wrapped.next() : {value: lines[lineIndex], done: lineIndex === lines.length};
        if (next.done) break;
        const line = next.value!;
        const lastLine = flowingColumns ? wrappedComplete : lineIndex === lines.length - 1;
        const {start, end, shaped, equations, ascent, ascentOffset, descent, natural, fontHeight, gaps, spacingWidth, wordSpacing, alignmentWidth, extraAbove, leading, advance, border, borderHeight, baselineOffset, lineNeeded, bottomInset} = measureLine(line, lineIndex, offset, lastLine);
        let topInset = lineIndex === 0 && !joinPrevious ? inset("top") : 0;
        const textRise = (style: typeof styles[number] | undefined) => docxTextAlignmentRise(block.textAlignment, ascent - ascentOffset, descent,
          style?.size ?? size, style?.bold ?? heading, !!style?.italic, style?.fontFamily, addExternalLeading);
        // Ordinary DOCX selections use each visual line's logical box.
        // Other stories retain their existing geometry.
        const bodySelection = bodyContinuation && !hasTab;
        while (block.hyperlinkRanges?.[hyperlinkRangeIndex] && block.hyperlinkRanges[hyperlinkRangeIndex]!.end <= start) hyperlinkRangeIndex++;
        const nativeLink = block.hyperlinkRanges?.[hyperlinkRangeIndex];
        const interiorSource = bodySelection && !lastLine && nativeLink && nativeLink.start < start
          && nativeLink.end > (hardBreakStyles.get(lineIndex)?.end ?? end) ? nativeLink.source : undefined;
        if (interiorSource === undefined) finishJoinedLink();
        const addBodyLink = (annotation: {uri: string; rect: [number, number, number, number]}, tag?: ReturnType<PdfParagraphTags["endLink"]>) => {
          const {uri, rect} = annotation;
          if (bodySelection && spacingRule) {
            // Authored spacing selects the logical line box, including leading
            // above subsequent lines but not above the first auto-spaced line.
            const top = y + ascent + baselineOffset + (lineIndex ? leading : 0);
            rect[1] = Math.round((top - advance + (lineIndex ? 0 : leading)) * 20) / 20;
            rect[3] = Math.round(top * 20) / 20;
          }
          if (uri.startsWith("#")) {referenceLinks.push({page, target: uri.slice(1), rect}); return;}
          const full = interiorSource !== undefined && rect[0] === Math.round(left() * 20) / 20 - 0.007
            && rect[2] === Math.round((left() + contentWidth()) * 20) / 20 + 0.057;
          if (joinedLink && (!full || joinedLink.source !== interiorSource || joinedLink.page !== page || joinedLink.uri !== uri
            || joinedLink.rect[0] !== rect[0] || joinedLink.rect[2] !== rect[2] || joinedLink.rect[1] !== rect[3])) finishJoinedLink();
          if (!full) {
            page.addLinkAnnotation(annotation);
            if (tag) dictSet(tag, "SofficeLink", cosNumber(doc.cos.resolveArray(dictGet(page.pageDict, "Annots"))!.items.length - 1));
          }
          else if (joinedLink) { joinedLink.rect[1] = rect[1]; if (tag) joinedLink.tags.push(tag); }
          else joinedLink = {source: interiorSource, page, uri, rect, tags: tag ? [tag] : []};
        };
        // CalcFrameRects extends a selected line break to the text frame,
        // independently of the paragraph's right indent and painted glyphs.
        let continuationUri: string | undefined;
        if (bodyContinuation && !lastLine && !hasTab) {
          const breakOffset = hardBreakStyles.get(lineIndex)?.start ?? end;
          while (styles[continuationStyleIndex] && styles[continuationStyleIndex]!.end <= breakOffset) continuationStyleIndex++;
          const owner = styles[continuationStyleIndex];
          continuationUri = owner && owner.start <= breakOffset ? owner.uri : undefined;
        }
        if (block.preformatted || hardBreakStyles.has(lineIndex - 1)) offset = start;
        const leadingChange = lineIndex === 0 ? 0 : leading - previousLeading;
        let protectedNeed = lineNeeded;
        // HTML orphans protect beginning lines; widows protect ending lines.
        // Overlapping groups stay together. Measure each group once using
        // the same advances, leading changes and extents as painting.
        const widowStart = block.widows && block.widows > 1 ? Math.max(0, lines.length - block.widows) : lines.length;
        let protectedEnd = lineIndex === 0 && block.orphans && block.orphans > 1 ? Math.min(lines.length, block.orphans) : lineIndex + 1;
        if (lineIndex === widowStart || lineIndex === 0 && protectedEnd > widowStart) protectedEnd = lines.length;
        if (!lastLine && protectedEnd > lineIndex + 1) {
          let distance = advance + borderHeight + topInset + bottomInset, followingOffset = end, precedingLeading = leading;
          for (let index = lineIndex + 1; index < protectedEnd; index++) {
            const following = measureLine(lines[index]!, index, followingOffset, index === lines.length - 1);
            distance += following.leading - precedingLeading;
            protectedNeed = Math.max(protectedNeed, distance + following.lineNeeded);
            if (++work % 32 === 0) yield undefined;
            if (protectedNeed > layout.top - layout.bottom) {protectedNeed = lineNeeded; break;}
            distance += following.advance + following.borderHeight + following.topInset + following.bottomInset;
            followingOffset = following.end;
            precedingLeading = following.leading;
          }
        }
        // DOCX/RTF boolean protection applies at both ends: pairs may split
        // 2+2, but a three-line paragraph cannot split without a lone line.
        if (block.widowControl && !lastLine && (lineIndex === 0 || lineIndex === lines.length - 2)) {
          const following = measureLine(lines[lineIndex + 1]!, lineIndex + 1, end, lineIndex + 2 === lines.length);
          protectedNeed = Math.max(lineNeeded, advance + borderHeight + following.lineNeeded);
          if (lineIndex === 0 && lines.length === 3) {
            const third = measureLine(lines[2]!, 2, following.end, true);
            protectedNeed = Math.max(protectedNeed, advance + borderHeight + following.advance + following.borderHeight + third.lineNeeded);
          }
          if (protectedNeed > layout.top - layout.bottom) protectedNeed = lineNeeded;
        }
        if (measuring) {
          if (stories?.balanceColumns) balanceLines.push({
            height: advance + leadingChange + borderHeight + topInset + bottomInset + (lineIndex === 0 ? balanceBefore : 0) + (lastLine ? spacing.after ?? (heading ? 4 : 5) : 0),
            next: balanceLines.length + 1
          });
          if (block.keepLines || block.keepNext && keeps.has(blockIndex + 1) || lineIndex === 0) measuredNeed = Math.max(measuredNeed, measuredHeight + leadingChange + protectedNeed);
          measuredHeight += advance + leadingChange + borderHeight + topInset + bottomInset;
          previousLeading = leading;
          offset = end;
          while (styles[styleIndex] && styles[styleIndex]!.end <= offset) styleIndex++;
          if (++work % 32 === 0) yield undefined;
          continue;
        }
        if (balanceHeight !== undefined && balanceCursor > 0) {
          const step = balanceLines[balanceCursor]!;
          if (balanceUsed && balanceUsed + step.height > balanceHeight + 0.000001) {
            columnBottom = Math.min(columnBottom, y);
            finishNotes(); column++; y = columnTop; previousAfter = 0; previousLeading = 0; balanceUsed = 0;
          }
          balanceUsed += step.height; balanceCursor = step.next;
        }
        y -= leadingChange;
        const previousWidth = contentWidth();
        ensureSpace(protectedNeed);
        if (lineIndex === 0 && joinPrevious && pendingParagraphBorder
          && (pendingParagraphBorder.page !== page || pendingParagraphBorder.column !== column)) {
          pendingParagraphBorder.finish(false);
          pendingParagraphBorder = undefined;
          joinPrevious = false;
          topInset = inset("top");
        }
        if (flowingColumns && previousWidth !== contentWidth()) {
          // This line has not been painted; fit it again in the destination column.
          forcedLineEnds.delete(lineIndex);
          wrappedComplete = false;
          wrapped = wrapLines(start, lineIndex);
          lineIndex--;
          continue;
        }
        if (lineIndex === 0 && block.endnoteSeparator)
          page.drawRect(docxNoteSeparator(left(), contentWidth(), y + size + (spacing.before ?? 0), block.endnoteSeparator));
        const boxTop = y + (heading && (twipSpacing || layout.baselineInset) ? layout.baselineInset : size);
        const joinedTop = lineIndex === 0 && joinPrevious ? pendingParagraphBorder?.bottom : undefined;
        if (lineIndex === 0 && pendingParagraphBorder) {
          pendingParagraphBorder.finish(true, boxTop);
          pendingParagraphBorder = undefined;
        }
        const boxBottom = boxTop - topInset - advance - bottomInset - (twipSpacing ? borderHeight : 0);
        paragraphBottom = boxBottom;
        y -= topInset;
        if (paragraphBox) {
          const x1 = left() + (block.indent?.left ?? 0), x2 = left() + contentWidth() - (block.indent?.right ?? 0);
          for (const [edge, fromX, fromY, toX, toY] of [
            ["top", x1, boxTop - paragraphBorderWidth(paragraphBox.borders.top) / 2, x2, boxTop - paragraphBorderWidth(paragraphBox.borders.top) / 2],
            ["right", x2 - paragraphBorderWidth(paragraphBox.borders.right) / 2, joinedTop ?? boxTop, x2 - paragraphBorderWidth(paragraphBox.borders.right) / 2, boxBottom],
            ["bottom", x1, boxBottom + paragraphBorderWidth(paragraphBox.borders.bottom) / 2, x2, boxBottom + paragraphBorderWidth(paragraphBox.borders.bottom) / 2],
            ["left", x1 + paragraphBorderWidth(paragraphBox.borders.left) / 2, joinedTop ?? boxTop, x1 + paragraphBorderWidth(paragraphBox.borders.left) / 2, boxBottom]
          ] as const) {
            const edgeBorder = paragraphBox.borders[edge];
            if (!edgeBorder || edge === "top" && (lineIndex !== 0 || joinPrevious) || edge === "bottom" && (!lastLine || joinNext)) continue;
            const stroke = rgb(parseInt(edgeBorder.color.slice(0, 2), 16) / 255, parseInt(edgeBorder.color.slice(2, 4), 16) / 255, parseInt(edgeBorder.color.slice(4, 6), 16) / 255);
            if (edgeBorder.style === "inset" || edgeBorder.style === "outset" || edgeBorder.style === "groove" || edgeBorder.style === "ridge" || edgeBorder.style === "double" || edgeBorder.style === "dotted" || edgeBorder.style === "dashed") {
              const borderPage = page;
              const paintSide = (bottom = toY, last = lastLine) => {
                if (edgeBorder.style === "inset" || edgeBorder.style === "outset" || edgeBorder.style === "groove" || edgeBorder.style === "ridge") {
                  for (const line of paragraphBeveledBorderLines(paragraphBox.borders, edge,
                    {x1: fromX, y1: fromY, x2: toX, y2: bottom}, lineIndex === 0 && !joinPrevious, last, height)) {
                    const [r, g, b] = line.color.split(" ").map(Number);
                    borderPage.drawLine({...line, stroke: rgb(r!, g!, b!)});
                  }
                } else if (edgeBorder.style === "double") {
                  for (const line of paragraphDoubleBorderLines(paragraphBox.borders, edge,
                    {x1: fromX, y1: fromY, x2: toX, y2: bottom}, lineIndex === 0 && !joinPrevious, last, height)) borderPage.drawLine({...line, stroke});
                } else if (edgeBorder.style === "dotted" || edgeBorder.style === "dashed") {
                  const reverse = edge === "bottom" || edge === "left";
                  const content = borderPage.getContentAst();
                  content.push({kind: "graphics-group", ops: [
                    {kind: "state-op", operator: "RG", operands: [stroke.r, stroke.g, stroke.b].map(value => cosNumber(value))},
                    {kind: "state-op", operator: "w", operands: [cosNumber(edgeBorder.width)]},
                    {kind: "state-op", operator: "J", operands: [cosNumber(0)]},
                    {kind: "state-op", operator: "d", operands: [{kind: "array", items: (edgeBorder.style === "dotted" ? [0.5, 1] : [8, 2.5]).map(value => cosNumber(value))}, cosNumber(0)]},
                    {kind: "path-op", paint: "S", segments: [{kind: "move", x: reverse ? toX : fromX, y: reverse ? bottom : fromY}, {kind: "line", x: reverse ? fromX : toX, y: reverse ? fromY : bottom}]}
                  ]});
                  borderPage.setContentAst(content);
                }
              };
              if (joinNext && lastLine && (edge === "left" || edge === "right")) {
                const bottom = docxParagraphBorderPaint(block.bottomBorder);
                pendingSides.push((joined, nextTop) => paintSide(joined ? nextTop ?? toY : toY - (bottom ? bottom.space + bottom.width : 0), !joined));
              } else paintSide();
            } else if ((edge === "left" || edge === "right") && !rtf) {
              // One solid rule per paragraph fragment, including wrapped and
              // explicit lines. Align its top without moving the logical box.
              let sideBorder = sideBorders.get(edge);
              if (sideBorder && (sideBorder.page !== page || sideBorder.line.x1 !== fromX)) {
                sideBorder.page.drawLine(sideBorder.line);
                sideBorder = undefined;
              }
              sideBorder ??= {page, line: {x1: fromX, x2: toX,
                y1: joinedTop ?? height - Math.ceil(Math.round((height - boxTop) * 20) / 2) / 10,
                y2: toY, strokeWidth: edgeBorder.width, stroke}};
              sideBorder.line = {...sideBorder.line, y2: toY};
              sideBorders.set(edge, sideBorder);
            } else {
              // Align the solid top outer edge inward on Writer's two-twip
              // device grid, preserving the logical box and its clearance.
              const top = height - Math.ceil(Math.round((height - boxTop) * 20) / 2) / 10 - edgeBorder.width / 2;
              page.drawLine({x1: fromX, y1: edge === "top" ? top : fromY, x2: toX, y2: edge === "top" ? top : toY, strokeWidth: edgeBorder.width, stroke});
            }
          }
        }
        if (block.paragraphFill) {
          // Fill only this line's paragraph area, before painting any text.
          const x = Math.max(0, left() + (block.indent?.left ?? 0));
          // Auto leading separates lines; it does not extend the final painted line.
          const fillHeight = lastLine && spacingRule?.rule === "auto" ? Math.min(advance, docxLineAdvance(natural, undefined)) : advance;
          const top = Math.min(height, y + size), bottom = Math.max(layout.bottom, y + size - fillHeight);
          const fill = block.paragraphFill;
          const right = Math.max(x, Math.min(width, left() + contentWidth() - (block.indent?.right ?? 0)));
          const color = rgb(Number.parseInt(fill.slice(0, 2), 16) / 255, Number.parseInt(fill.slice(2, 4), 16) / 255, Number.parseInt(fill.slice(4, 6), 16) / 255);
          if (rtf) {
            // Match Writer's inclusive twip fill edges, as in retained PDF output.
            const [leftEdge, upper, rightEdge, lower] = [x, height - top, right, height - Math.min(top, bottom)]
              .map(edge => (2 * Math.ceil(Math.round(edge * 20) / 2) - 1) / 20);
            page.drawPath([{kind: "move", x: leftEdge!, y: height - upper!}, {kind: "line", x: rightEdge!, y: height - upper!},
              {kind: "line", x: rightEdge!, y: height - lower!}, {kind: "line", x: leftEdge!, y: height - lower!}, {kind: "close"}], {fill: color});
          } else page.drawRect({x, y: bottom, width: right - x, height: Math.max(0, top - bottom), fill: color});
        }
        if (styles.some(style => style.revision && style.start < end && style.end > start)) {
          const x = left() - 141 / 20, top = y + size;
          page.drawLine({x1: x, x2: x, y1: top, y2: top - advance, stroke: rgb(0, 0, 0), strokeWidth: 0.1});
        }
        // Match retained layout: minimum leading is above the natural line,
        // while exact line boxes use a four-fifths ascent.
        y -= extraAbove + baselineOffset;
        if (lineIndex === 0 && block.outline) outline.add(block.outline.level, block.outline.title, page.ref, y + ascent - ascentOffset + (writerPageGeometry ? docxPdfPageGeometry({width, height}).offset : 0));
        if (!block.pagePosition && !block.suppressLineNumbers && block.pageSize?.lineNumbering && ++lineNumber % block.pageSize.lineNumbering.interval === 0) {
          const label = String(lineNumber), font = runFont("Arial");
          page.drawText(label, {x: left() - block.pageSize.lineNumbering.distance - Math.round(font.widthOfTextAtSize(label, 12) * 20) / 20 + textOriginOffset, y, size: 12, font, color: rgb(0, 0, 0)});
        }
        let font = doc.embedStandardFont(heading ? "Helvetica-Bold" : block.preformatted ? "Courier" : "Helvetica");
        // Writer aligns the integer layout width inside an inclusive twip boundary.
        const alignmentOffset = alignment === "center" || alignment === "right"
          ? bodyPaint || bodyFit && !!bodyTextOriginOffset && !!shaped ? Math.floor((Math.round(lineWidth(lineIndex === 0) * 20) + 1 - Math.round((shaped?.width ?? alignmentWidth) * 20)) / (alignment === "center" ? 2 : 1)) / 20
            : (lineWidth(lineIndex === 0) - (shaped?.width ?? lineWidths[lineIndex]!)) / (alignment === "center" ? 2 : 1)
          : 0;
        const lineLeft = left() + (block.direction === "rtl" ? block.indent?.right ?? 0 : lineIndent(lineIndex === 0)) + alignmentOffset;
        for (const mark of block.bookmarks ?? []) if (mark.start && mark.offset >= start && (mark.offset < end || lastLine && mark.offset === end) && !referenceDestinations.has(mark.name)) {
          const prefix = text.slice(start, mark.offset), style = styles.find(style => style.start <= mark.offset && style.end > mark.offset)
            ?? (mark.offset === text.length ? styles.at(-1) : undefined);
          const x = lineLeft + (shaped ? shaped.anchor(byteOffsets[mark.offset]!) : docxRunWidth(prefix, style?.size ?? size, style?.bold ?? heading, !!style?.italic, style?.fontFamily, !!style?.autoKerning));
          referenceDestinations.set(mark.name, {page, x, y: y + ascent});
          referencePages?.set(mark.name, doc.pageCount + pageNumberOffset);
        }
        const contentStart = tags ? page.getContentAst().length : 0;
        let taggedSpaceX: number | undefined, taggedSpaceStyle: typeof bidiStyles[number] | typeof styles[number] | undefined;
        let layoutLoss = 0, commentLayoutLoss = 0, odtFontLoss = 0;
        const emitComments = (offset: number, x: number) => {
          while (comments[commentIndex] && comments[commentIndex]!.offset <= offset) {
            const comment = comments[commentIndex++]!;
            commentOffset = comment.offset;
            if (notesInMargin) {
              const rects = marginRects.get(page) ?? [];
              rects.push([lineLeft, y + ascent - natural, odtFonts ? lineLeft + alignmentWidth : x + layoutLoss + commentLayoutLoss, y + ascent]);
              marginRects.set(page, rects);
            }
            if (!exportNotes) continue;
            // GetCharRect/CalcAscentAndHeight adds proportional leading to
            // both cursor height and ascent after the first paragraph line.
            const cursorLeading = lineIndex === 0 ? 0 : leading;
            const top = (writerPageGeometry && bodyFit ? Math.round((y + ascent) * 20) / 20 : y + ascent) + (writerPageGeometry ? docxPdfPageGeometry(page).offset : 0);
            const left = writerPageGeometry && bodyFit ? Math.round((x + layoutLoss + commentLayoutLoss) * 20) / 20 : x + textOriginOffset;
            const rect = writerPageGeometry && bodyFit ? [left, top - natural, left + 0.05, top + cursorLeading] : [left, top - 16, left + 16, top];
            const annotation = cosDict({Type: cosName("Annot"), Subtype: cosName("Text"), Name: cosName("Comment"),
              Rect: cosArray(rect.map(value => cosNumber(value)))});
            for (const [key, value] of [["Contents", comment.contents], ["T", comment.author], ["M", comment.date]] as const) {
              if (!value && key === "M") continue;
              const bytes = new Uint8Array(2 + value.length * 2), view = new DataView(bytes.buffer);
              view.setUint16(0, 0xfeff);
              for (let i = 0; i < value.length; i++) view.setUint16(2 + i * 2, value.charCodeAt(i));
              dictSet(annotation, key, cosString(bytes));
            }
            const annotations = doc.cos.resolveArray(dictGet(page.pageDict, "Annots")) ?? cosArray([]);
            annotations.items.push(doc.cos.allocateObject(annotation));
            dictSet(page.pageDict, "Annots", annotations);
          }
        };
        const paintCheckbox = (x: number, checked: boolean, size: number, bold: boolean, italic: boolean, family?: DocxFontFamily) => {
          const advance = docxFontHeight(size, bold, italic, family);
          const left = x + 1.25, top = y + docxParagraphAscent(size, bold, italic, family) - 1.25;
          const side = advance - 2.5, right = left + side, bottom = top - side;
          page.drawRect({x: left, y: bottom, width: side, height: side, stroke: {r: 0, g: 0, b: 0}, strokeWidth: 0.1});
          if (checked) {
            page.drawLine({x1: left, y1: top, x2: right - 0.05, y2: bottom + 0.05, stroke: {r: 0, g: 0, b: 0}, strokeWidth: 0.1});
            page.drawLine({x1: left, y1: bottom + 0.05, x2: right - 0.05, y2: top, stroke: {r: 0, g: 0, b: 0}, strokeWidth: 0.1});
          }
          return advance;
        };
        const paintMath = (math: DocxMathBox, x: number) => {
          if (math.display) x = lineLeft + (lineWidth(lineIndex === 0) - math.width * docxMathSize) / 2;
          const mathY = y + docxMathRise(math, mathAscent, mathDescent);
          for (const run of math.runs) {
            page.drawText(run.text, {x: x + run.x * docxMathSize, y: mathY + run.y * docxMathSize, size: run.size * docxMathSize, font: runFont(run.symbol ? docxMathSymbolFont() : docxMathFont, false, run.italic, run.text), color});
            if (run.scaleX !== undefined) {
              const content = page.getContentAst(), drawing = content.pop()!;
              const origin = x + run.x * docxMathSize;
              content.push({kind: "graphics-group", ops: [
                {kind: "state-op", operator: "cm", operands: [run.scaleX, 0, 0, 1, origin * (1 - run.scaleX), 0].map(value => cosNumber(value))}, drawing
              ]});
              page.setContentAst(content);
            }
            if (run.actualText) {
              const content = page.getContentAst(), drawing = content.pop()!;
              content.push({kind: "marked-content", tag: "Span", properties: cosDict({ActualText: cosString(run.actualText)}), children: [drawing]});
              page.setContentAst(content);
            }
          }
          for (const bar of math.bars) page.drawLine({x1: x + bar.x * docxMathSize, x2: x + (bar.x + bar.width) * docxMathSize, y1: mathY + bar.y * docxMathSize, y2: mathY + (bar.y + (bar.rise ?? 0)) * docxMathSize, stroke: color, strokeWidth: docxMathSize * (bar.thickness ?? 0.045)});
        };
        if (shaped) {
          // The breaker excludes separator spaces. Keep the fitting LTR gap,
          // or its fitting source portions, without changing either line layout.
          if (!("segments" in shaped) && bodyFit && !alignment && block.direction !== "rtl" && !lastLine && !manualBreaks.has(lineIndex)
            && (rtfLigatures || shaped.glyphs.every(glyph => glyph.unicode.length === 1 && glyph.unicode >= " " && glyph.unicode <= "~"
              && !glyph.bidiOriginOffset && !glyph.cluster))) {
            let gapEnd = end, gapWidth = 0, measuredGapWidth = 0;
            while (text[gapEnd] === " ") {
              const active = bidi!.fontAt(byteOffsets[gapEnd]!)?.style;
              const paintSize = docxScript(active?.size ?? size, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis).size;
              const width = active?.fontFamily === "Arial" || active?.fontFamily === "Times New Roman"
                ? docxFitWidth(" ", paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily)
                : docxRunWidth(" ", paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily, false, 0, true);
              gapWidth += Math.max(0, width * (active?.horizontalScale ?? 100) / 100 + Math.min(0, docxCharacterSpacing(active?.characterSpacing, paintSize)));
              measuredGapWidth += bidi!.widthAt(byteOffsets[gapEnd]!);
              gapEnd++;
            }
            if (gapEnd > end) {
              let gap = bidi!.line(byteOffsets[end]!, byteOffsets[gapEnd]!);
              const previous = shaped.glyphs.at(-1), next = gap.glyphs[0];
              const kern = previous && next && continuesRunKerning(previous.style, next.style)
                && !previous.style?.math && !previous.style?.image && !previous.style?.pageField
                && previous.style?.verticalAlign === next.style?.verticalAlign && previous.style?.smallCaps === next.style?.smallCaps
                ? runKerning(previous.unicode, next.unicode, !!previous.style?.bold, !!previous.style?.italic, previous.style?.fontFamily)
                  * previous.size * (previous.style?.horizontalScale ?? 100) / 100 : 0;
              const lastGap = bidi!.fontAt(byteOffsets[gapEnd - 1]!)?.style, following = bidi!.fontAt(byteOffsets[gapEnd]!)?.style;
              // A continued portion retains its measured pair into the next
              // word; a paint or URI boundary ends the blanks' physical extent.
              const continuesGap = writerPageGeometry && !odtFonts && !rtf
                && sameDocxRunProperties(lastGap, following) && lastGap?.uri === following?.uri;
              if ((continuesGap ? lineWidths[lineIndex]! + measuredGapWidth : shaped.width + gapWidth) > lineWidth(lineIndex === 0)) {
                let fitEnd = end, fitWidth = Math.round(lineWidths[lineIndex]! * 20) / 20;
                while (fitEnd < gapEnd) {
                  const active = bidi!.fontAt(byteOffsets[fitEnd]!)?.style;
                  const preceding = bidi!.fontAt(byteOffsets[fitEnd - 1]!)?.style;
                  if (sameDocxRunProperties(preceding, active) && preceding?.uri === active?.uri) break;
                  let portionEnd = fitEnd + 1;
                  while (portionEnd < gapEnd) {
                    const next = bidi!.fontAt(byteOffsets[portionEnd]!)?.style;
                    if (!sameDocxRunProperties(active, next) || active?.uri !== next?.uri) break;
                    portionEnd++;
                  }
                  const paintSize = docxScript(active?.size ?? size, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis).size;
                  const width = Math.max(0, (active?.fontFamily === "Arial" || active?.fontFamily === "Times New Roman"
                    ? docxFitWidth(" ", paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily)
                    : docxRunWidth(" ", paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily, false, 0, true))
                    * (active?.horizontalScale ?? 100) / 100);
                  // A completed portion excludes its terminal negative tracking;
                  // internal blanks keep their physical tracking advances.
                  const portionWidth = Math.max(0, width * (portionEnd - fitEnd)
                    + Math.min(0, docxFitSpacing(active?.characterSpacing, paintSize)) * (portionEnd - fitEnd - 1));
                  fitWidth = Math.round(fitWidth * 20) / 20;
                  if (fitWidth + portionWidth <= lineWidth(lineIndex === 0)) {
                    fitWidth += portionWidth;
                    fitEnd = portionEnd;
                  } else {
                    if (fitWidth + width <= lineWidth(lineIndex === 0)) { fitEnd++; fitWidth += width; }
                    break;
                  }
                }
                if (tagged && writerPageGeometry && !odtFonts && !rtf && fitEnd < gapEnd && text[gapEnd] !== "\u2060" && text[gapEnd] !== "\ufeff") {
                  // With no admitted blank, a continued first portion ends at
                  // the visible line, before its pair with an omitted space.
                  taggedSpaceX = lineLeft + (fitEnd === end && sameDocxRunProperties(previous?.style, next?.style) && previous?.style?.uri === next?.style?.uri
                    ? Math.round(shaped.width * 20) / 20 : fitWidth);
                  taggedSpaceStyle = bidi!.fontAt(byteOffsets[fitEnd - 1]!)?.style;
                }
                gapEnd = fitEnd;
                gap = bidi!.line(byteOffsets[end]!, byteOffsets[gapEnd]!);
              }
              if (gapEnd > end) {
                if (rtfLigatures) shaped.glyphs = bidi!.line(byteOffsets[start]!, byteOffsets[gapEnd]!).glyphs;
                else {
                  // The separately shaped gap still follows the last visible
                  // character. Its preceding run owns the pair adjustment.
                  if (previous) previous.advance += kern;
                  // Scaled shaping can carry more wrap blanks; keep the admitted source extent.
                  shaped.glyphs.push(...gap.glyphs.filter(glyph => glyph.sourceOffset < byteOffsets[gapEnd]!)
                    .map(glyph => ({...glyph, x: glyph.x + shaped.width + kern})));
                }
                // Shape the complete hole for border joins and clearance, while
                // keeping the already-painted words and blank glyphs unchanged.
                if (shaped.borders.length || gap.borders.length) shaped.borders = bidi!.line(byteOffsets[start]!, byteOffsets[gapEnd]!).borders;
              }
            }
          }
          // The endnote breaker omits a wrap separator from glyphs, but its
          // highlight still belongs to the preceding line, as in retained PDF.
          if (block.endnoteSeparator !== undefined && !("note" in shaped && shaped.note) && !lastLine && !manualBreaks.has(lineIndex) && text[end] === " "
            && !alignment && !odtFonts && !rtf && block.direction !== "rtl") {
            const gap = bidi!.line(byteOffsets[end]!, byteOffsets[end + 1]!).glyphs[0];
            const active = gap?.style;
            if (gap && active?.highlight) {
              const portionSize = active.escapementSize ?? active.size ?? size;
              const rise = active.position !== undefined || active.escapementSize !== undefined || active.verticalAlign ? 0 : textRise(active);
              const metrics = active.position === undefined ? docxHighlightMetrics(portionSize, active.bold ?? heading, !!active.italic, active.fontFamily)
                : docxPosition(active.position, portionSize, active.bold ?? heading, !!active.italic, active.fontFamily);
              const descent = metrics.descent - (active.position === undefined ? 0 : 0.05);
              const width = Math.max(0, docxRunWidth(" ", gap.size, !!active.bold, !!active.italic, active.fontFamily) * (active.horizontalScale ?? 100) / 100
                + Math.min(0, docxCharacterSpacing(active.characterSpacing, gap.size)));
              const paint = typeof active.highlight === "string" ? active.highlight : "ffff00";
              if (shaped.width + width <= lineWidth(lineIndex === 0)) page.drawRect({x: lineLeft + shaped.width, y: y + rise - descent,
                width, height: metrics.ascent + descent, fill: rgb(parseInt(paint.slice(0, 2), 16) / 255, parseInt(paint.slice(2, 4), 16) / 255, parseInt(paint.slice(4, 6), 16) / 255)});
            }
          }
          for (const segment of "segments" in shaped ? shaped.segments() : [{line: shaped, left: 0, end: byteOffsets[end]!}]) {
            for (const checkbox of segment.line.checkboxes) paintCheckbox(lineLeft + segment.left + checkbox.x, checkbox.checked, checkbox.size, checkbox.style.bold ?? heading, !!checkbox.style.italic, checkbox.style.fontFamily);
            if (block.textAlignment) segment.line.glyphs = segment.line.glyphs.map(glyph => ({...glyph, baselineRise: textRise(glyph.style) + (glyph.baselineRise ?? glyph.style?.baselineRise ?? docxScript(glyph.style?.size ?? size, glyph.style?.verticalAlign, glyph.style?.bold, glyph.style?.italic, glyph.style?.fontFamily, glyph.style?.emphasis).baselineRise)}));
            drawDocxBidiLine(doc, page, segment.line, lineLeft + segment.left, y, size, glyphOriginOffset, bodyFit && !!bodyTextOriginOffset, bodySelection && segment.line.glyphs.every(glyph => !glyph.cluster && glyph.paintIndex === undefined)
              ? {bottom: Math.round((y - descent) * 20) / 20, top: Math.round((y + ascent) * 20) / 20} : undefined,
              continuationUri && segment.end >= byteOffsets[end]! ? {uri: continuationUri, right: Math.round((left() + contentWidth()) * 20) / 20 + 0.057} : undefined, bodySelection || rtf ? addBodyLink : undefined, block.endnoteSeparator !== undefined && !wordSpacing && !odtFonts && !rtf, tagged);
            for (const tab of segment.line.tabs) {
              const active = tab.style, x = segment.left + tab.x, next = x + tab.advance;
              const leader = docxTabLeader(tabStops ?? [], lineIndent(lineIndex === 0) + x, lineIndent(lineIndex === 0) + next,
                character => docxFitWidth(character, tab.size, active?.bold ?? heading, !!active?.italic, active?.fontFamily));
              if (!leader) continue;
              const font = runFont(active?.fontFamily, active?.bold ?? heading, active?.italic, "", bodyPaint), paint = active?.color;
              const rise = textRise(active) + (active?.baselineRise ?? docxScript(active?.size ?? size, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis).baselineRise);
              page.drawText(leader, {x: lineLeft + x + glyphOriginOffset, y: y + rise, size: tab.size, font,
                color: paint ? rgb(parseInt(paint.slice(0, 2), 16) / 255, parseInt(paint.slice(2, 4), 16) / 255, parseInt(paint.slice(4, 6), 16) / 255) : color});
              if (leader.length > 1) {
                const spacing = docxTabLeaderSpacing(leader.length, tab.advance, tab.size, font.widthOfTextAtSize(leader[0]!, tab.size),
                  docxFitWidth(leader[0]!, tab.size, active?.bold ?? heading, !!active?.italic, active?.fontFamily));
                const content = page.getContentAst(), drawing = content.pop()!;
                content.push({kind: "graphics-group", ops: [{kind: "text-object", commands: [{kind: "char-spacing", charSpace: spacing}]}, drawing]});
                page.setContentAst(content);
              }
            }
            for (const object of segment.line.equations) paintMath(object.math, lineLeft + segment.left + object.x);
            while (comments[commentIndex] && byteOffsets[comments[commentIndex]!.offset]! <= segment.end) {
              const offset = comments[commentIndex]!.offset;
              emitComments(offset, lineLeft + segment.left + segment.line.anchor(byteOffsets[offset]!));
            }
          }
          offset = end;
        }
        else {
          const display = line === "\ufffc" && equations[0]?.display ? equations[0] : undefined;
          let x = display ? left() + lineIndent(lineIndex === 0) + (lineWidth(lineIndex === 0) - display.width * size) / 2 : lineLeft, link: {uri: string; left: number; right: number} | undefined;
          emitComments(start, x);
          let rotationPaint: {start: number; x: number; advance: number} | undefined;
          let selectionUri: string | undefined, selectionLoss = 0, linkStart: number | undefined;
          const finishLink = () => {
            if (link) addBodyLink({uri: link.uri, rect: bodySelection ? [Math.round(link.left * 20) / 20 - 0.007, Math.round((y - descent) * 20) / 20, Math.round(link.right * 20) / 20 + 0.057, Math.round((y + ascent) * 20) / 20] : [link.left, y - descent, link.right, y + ascent]}, linkStart === undefined ? undefined : tags!.endLink(page, linkStart));
            link = undefined; linkStart = undefined;
          };
          // NBSP common underlines retain their logical origin only within
          // the current visual line and matching contiguous paint selection.
          let rtfUnderlineIndex = styleIndex, rtfUnderlineEnd = 0, rtfUnderlineOrigin = 0;
          const rtfUnderlineOffset = (active: typeof styles[number]) => {
            if (!rtf || !bodyGlyphOriginOffset || active.rotation) return 0;
            if (active.underline !== 1 && active.underline !== 2 && active.underline !== 4) return bodyGlyphOriginOffset;
            const from = Math.max(start, active.start);
            if (from < rtfUnderlineEnd) return rtfUnderlineOrigin;
            while (styles[rtfUnderlineIndex] && styles[rtfUnderlineIndex]!.end <= from) rtfUnderlineIndex++;
            let selected = styles[rtfUnderlineIndex]!;
            rtfUnderlineEnd = Math.min(end, selected.end);
            while (rtfUnderlineEnd < end && styles[rtfUnderlineIndex + 1]?.start === rtfUnderlineEnd
              && sameDocxRunProperties(active, styles[rtfUnderlineIndex + 1])) {
              selected = styles[++rtfUnderlineIndex]!;
              rtfUnderlineEnd = Math.min(end, selected.end);
            }
            rtfUnderlineOrigin = bodyGlyphOriginOffset;
            for (let position = from; position < rtfUnderlineEnd; position++) {
              if (text[position] === "\u00a0") {rtfUnderlineOrigin = 0; break;}
            }
            return rtfUnderlineOrigin;
          };
          // CheckSpecialUnderline clips its selection to the current line.
          const localUnderline = uniformUnderline && !(controlUnderline && underlineStyle?.underline === 1
            && (line.includes("\u2060") || line.includes("\u200b") || line.includes("\ufeff")));
          // Color changes keep the common font, but each NBSP owns its paint portion.
          const hardBlankUnderline = uniformUnderlineFont && !odtFonts && hasHardBlank
            && (underlineStyle?.underline === 1 || underlineStyle?.underline === 2)
            && !underlineStyle.characterSpacing && !underlineStyle.autoKerning && !underlineStyle.verticalAlign
            && !underlineStyle.smallCaps && !underlineStyle.emphasis && !wordSpacing && !underlineStyle.position
            && !underlineStyle.math && !underlineStyle.pageField && (underlineStyle.horizontalScale ?? 100) === 100;
          // Ordinary untracked body decorations use the PDF1 integer device span,
          // independently of glyph paint and line-fitting advances.
          const deviceUnderline = hardBlankUnderline || localUnderline && (underlineStyle?.underline === 1 || underlineStyle?.underline === 2 || underlineStyle?.underline === 3 || underlineStyle?.underline === 5 || underlineStyle?.underline === 6)
            && !underlineStyle?.characterSpacing && !underlineStyle?.autoKerning
            && (!underlineStyle?.verticalAlign || underlineStyle.underline === 3) && !underlineStyle?.smallCaps && !underlineStyle?.emphasis && !wordSpacing;
          let joinedUnderline: {options: Parameters<typeof page.drawLine>[0]; baseline: number; width: number; style: typeof styles[number]; size: number; local: boolean} | undefined;
          const finishJoinedUnderline = () => {
            if (!joinedUnderline) return;
            const {options, baseline, width, style, size, local} = joinedUnderline, left = options.x1;
            if (style.emboss || style.imprint) {
              page.setContentAst([...page.getContentAst(), docxReliefUnderline(left, options.x2, options.y1, options.strokeWidth!, style.color ?? (heading ? "1A2647" : "000000"), style.underlineColor, style.imprint ? -0.3 : 0.3)]);
              joinedUnderline = undefined;
              return;
            }
            // Keep common underlines at their logical origin while serializing
            // the same geometry relative to the existing text baseline.
            // Round the complete common portion in twips before device conversion.
            const common = !local && commonUnderlines.has(style)
              && !style.characterSpacing && !style.autoKerning && (!style.verticalAlign || commonUnderlines.get(style)) && !style.position
              && !style.smallCaps && !style.emphasis && !wordSpacing && (style.horizontalScale ?? 100) === 100;
            // DrawStretchText uses two blanks; GenericSalLayout::Justify cannot
            // shrink their common font span below one blank.
            // Round the cumulative layout on the 8640dpi grid before truncating
            // to 720dpi. Isolated scripts use their unrounded layout-size span.
            // A zero-width FEFF text portion still draws the two un-stretched
            // blanks used by SwSubFont::DrawText_ for its common underline.
            const span = common && controlUnderline && width === 0 ? Math.trunc((underlineFont
              ? 2 * underlineFont.getAdvanceWidthUnits(underlineFont.getGlyphId(32)) * size / underlineFont.unitsPerEm
              : docxFitWidth("  ", size, style.bold, !!style.italic, style.fontFamily)) * 10) / 10
              : style.noteLabel || local && !localUnderline && style.verticalAlign ? Math.trunc(width * 10 + 1e-9) / 10 : common || hardBlankUnderline ? Math.trunc(Math.max(Math.round(width * 20) / 2, commonUnderlines.get(style) ? docxFitWidth(" ", size, style.bold, !!style.italic, style.fontFamily) * 10 : 0)) / 10
              : local && (deviceUnderline || !localUnderline && !style.verticalAlign) ? Math.trunc(Math.round(width * 120) / 12) / 10 : options.x2 - left;
            if (style.shadow) page.setContentAst([...page.getContentAst(), ...docxUnderlineShadow(style, left + (local && !hardBlankUnderline ? textOriginOffset : 0), left + (local && !hardBlankUnderline ? textOriginOffset : 0) + span, baseline, size, heading ? "1A2647" : "000000")]);
            const double = style.underline === 2 ? docxDoubleUnderline(size, style.bold, !!style.italic, style.fontFamily) : undefined;
            for (const shift of double ? [0, double.offsets[1]! - double.offsets[0]!] : [0]) {
              page.drawLine({...options, x1: 0, x2: span, y1: options.y1 - baseline + shift, y2: options.y2 - baseline + shift});
              const content = page.getContentAst(), drawing = content.pop()!;
              content.push({kind: "graphics-group", ops: [
                {kind: "state-op", operator: "cm", operands: [1, 0, 0, 1, left + (local && !hardBlankUnderline ? textOriginOffset : 0), baseline].map(value => cosNumber(value))}, drawing
              ]});
              page.setContentAst(content);
            }
            joinedUnderline = undefined;
          };
          let underlineFontEnd = -1;
          let underlineFont: ReturnType<typeof docxEmbeddedFont> | undefined;
          const drawUnderline = (options: Parameters<typeof page.drawLine>[0], baseline: number, style: typeof styles[number], underlineSize: number, local: boolean, width = options.x2 - options.x1) => {
            if (rtf) {
              const origin = rtfUnderlineOffset(style);
              options = {...options, x1: options.x1 + origin, x2: options.x2 + origin};
            }
            // CheckSpecialUnderline keeps the normal portion's font and baseline
            // across equivalent superscript portions; CalcEsc only raises glyphs.
            if (commonUnderlines.get(style) && !wordSpacing) {
              underlineSize = commonUnderlines.get(style)!;
              const single = style.underline === 1 ? docxSingleUnderline(underlineSize, style.bold, !!style.italic, style.fontFamily) : undefined;
              const metrics = single ? {width: single.width, offsets: [-single.offset]} : docxDoubleUnderline(underlineSize, style.bold, !!style.italic, style.fontFamily);
              baseline = y;
              options = {...options, y1: y + metrics.offsets[0]!, y2: y + metrics.offsets[0]!, strokeWidth: metrics.width};
            }
            if (bodyPaint && !odtFonts && style.underline === 1 && (localUnderline || isolatedUnderlines.has(style) || commonUnderlines.has(style))) {
              if (style.start >= underlineFontEnd) {
                let first = styleIndex, last = styleIndex + 1;
                while (first > 0 && styles[first]!.start > start && styles[first - 1]!.end === styles[first]!.start && styles[first - 1]!.underline === 1
                  && styles[first]!.verticalAlign !== "subscript" && styles[first - 1]!.verticalAlign !== "subscript") first--;
                while (last < styles.length && styles[last]!.start === styles[last - 1]!.end && styles[last]!.underline === 1
                  && styles[last - 1]!.verticalAlign !== "subscript" && styles[last]!.verticalAlign !== "subscript") last++;
                const selected = styles[first]!;
                underlineFontEnd = styles[last - 1]!.end;
                // The first physical portion owns common underline metrics,
                // including when its literal FEFF is in a separate XML run.
                underlineFont = text[Math.max(start, selected.start)] === "\ufeff" ? docxEmbeddedFont(
                  selected.boldCs ? selected.italicCs ? "BoldItalic" : "Bold" : selected.italicCs ? "Italic" : "Regular",
                  docxRunFont(selected.fontFamilyCs) ?? "DejaVu Sans") : undefined;
              }
              if (underlineFont && style.underlineOffset === undefined) {
                const metrics = docxSingleUnderline(underlineSize, style.bold, !!style.italic, style.fontFamily, underlineFont);
                options = {...options, y1: baseline - metrics.offset, y2: baseline - metrics.offset, strokeWidth: metrics.width};
              }
            }
            if (style.noteLabel) options = {...options, x2: options.x1 + Math.trunc(width * 10 + 1e-9) / 10};
            local ||= isolatedUnderlines.has(style) && !wordSpacing;
            if (!bodyPaint || style.underline !== 1 && !(style.underline === 2 && (commonUnderlines.has(style) || deviceUnderline || isolatedUnderlines.has(style)) && !wordSpacing) || style.outline || style.rotation) {
              finishJoinedUnderline();
              if (!local) { page.drawLine(options); return; }
              const left = options.x1;
              page.drawLine({...options, x1: 0, x2: bodyPaint && !localUnderline ? Math.trunc(Math.round(width * 120) / 12) / 10 : deviceUnderline ? Math.trunc(width * 10 + 1e-9) / 10 : options.x2 - left, y1: options.y1 - baseline, y2: options.y2 - baseline});
              const content = page.getContentAst(), drawing = content.pop()!;
              content.push({kind: "graphics-group", ops: [
                {kind: "state-op", operator: "cm", operands: [1, 0, 0, 1, left + textOriginOffset, baseline].map(value => cosNumber(value))}, drawing
              ]});
              page.setContentAst(content);
              return;
            }
            if (joinedUnderline && (!sameDocxRunProperties(joinedUnderline.style, style) || joinedUnderline.local !== local || joinedUnderline.size !== underlineSize || joinedUnderline.baseline !== baseline || joinedUnderline.options.y1 !== options.y1 || joinedUnderline.options.strokeWidth !== options.strokeWidth || Math.abs(joinedUnderline.options.x2 - options.x1) > 0.001)) finishJoinedUnderline();
            if (joinedUnderline) { joinedUnderline.options = {...joinedUnderline.options, x2: options.x2}; joinedUnderline.width += width; }
            else joinedUnderline = {options, baseline, width, style, size: underlineSize, local};
          };
          // Paint the complete text portion before its continuous strike.
          let joinedStrike: {style: typeof styles[number]; left: number; right: number; width: number; size: number; rise: number; paint: ReturnType<typeof rgb>; local: boolean; device: boolean; physical: boolean} | undefined;
          const finishStrike = () => {
            if (!joinedStrike) return;
            const {style, left, right, width, size, rise, paint, local, device, physical} = joinedStrike;
            if (style.strike === "/" || style.strike === "X") {
              const span = Math.trunc(Math.round(width * 120) / 12) / 10;
              const ascent = Math.round(docxFontAscent(size, style.bold, !!style.italic, style.fontFamily) * 10) / 10;
              const descent = Math.round(docxFontDescent(size, style.bold, !!style.italic, style.fontFamily) * 10) / 10;
              const count = Math.ceil(span / (Math.round(docxFitWidth(style.strike, size, style.bold, !!style.italic, style.fontFamily) * 20) / 20));
              page.drawText(style.strike.repeat(count), {x: left + textOriginOffset, y: y + rise, size, color: paint,
                font: runFont(docxEmbeddedFont(style.bold ? style.italic ? "BoldItalic" : "Bold" : style.italic ? "Italic" : "Regular", style.fontFamily, true))});
              const content = page.getContentAst(), drawing = content.pop()!;
              content.push({kind: "graphics-group", ops: [
                {kind: "path-op", segments: [{kind: "rect", x: left + textOriginOffset, y: y + rise - descent, width: span, height: ascent + descent}], paint: "n", clip: "W"}, drawing
              ]});
              page.setContentAst(content);
              joinedStrike = undefined;
              return;
            }
            const double = style.strike === "double" ? docxDoubleStrike(size, style.bold, !!style.italic, style.fontFamily) : undefined;
            const single = style.fontStrike ? docxFontStrike(size, style.bold, !!style.italic, style.fontFamily, undefined, style.strike === "bold") : style.strike === true || style.strike === "bold" ? docxSingleStrike(size, style.bold, !!style.italic, style.fontFamily, undefined, style.strike === "bold") : undefined;
            // Writer rounds cumulative physical advances to six subunits per
            // twip (8640dpi), then PDFWriter truncates their sum at 720dpi.
            for (const offset of double?.offsets ?? [size * 0.3]) {
              const lineY = (local ? 0 : y + rise) + (single ? Math.round(single.offset * 20) / 20 : offset);
              page.drawLine({x1: local ? 0 : left, x2: local ? physical || device ? Math.trunc(Math.round(width * 120) / 12) / 10 : right - left : right,
                y1: lineY, y2: lineY, stroke: paint, strokeWidth: single ? Math.round(single.width * 20) / 20 : double?.width ?? size * 0.05});
              if (local) {
                const content = page.getContentAst(), drawing = content.pop()!;
                content.push({kind: "graphics-group", ops: [
                  {kind: "state-op", operator: "cm", operands: [1, 0, 0, 1, left + glyphOriginOffset, y + rise].map(value => cosNumber(value))}, drawing
                ]});
                page.setContentAst(content);
              }
            }
            joinedStrike = undefined;
          };
          const drawStrike = (style: typeof styles[number], left: number, right: number, width: number, size: number, rise: number, paint: ReturnType<typeof rgb>, physicalWidth?: number) => {
            if (rtf && !style.rotation) { left += bodyGlyphOriginOffset; right += bodyGlyphOriginOffset; }
            const local = style.noteLabel && style.strike === true || bodyPaint && !!(rtf || twipSpacing ? textOriginOffset : glyphOriginOffset) && !style.characterSpacing && !style.rotation;
            const device = local && (style.noteLabel && style.strike === true || bodyPaint && !!textOriginOffset && (!style.verticalAlign || style.citationSize !== undefined && style.strike === true) && !style.smallCaps && !style.emphasis && !wordSpacing);
            const join = style.strike === "/" || style.strike === "X" || bodyPaint && !block.pagePosition && !style.characterSpacing && !style.rotation && (!style.autoKerning || rtf)
              && !style.verticalAlign && !style.smallCaps && !style.emphasis && !wordSpacing;
            if (joinedStrike && (!join || !sameDocxRunProperties(joinedStrike.style, style) || joinedStrike.size !== size || joinedStrike.rise !== rise || Math.abs(joinedStrike.right - left) > 0.001)) finishStrike();
            if (joinedStrike) { joinedStrike.right = right; joinedStrike.width += physicalWidth ?? width; }
            else joinedStrike = {style, left, right, width: physicalWidth ?? width, size, rise, paint, local, device, physical: physicalWidth !== undefined};
            if (!join) finishStrike();
          };
          let patternUnderline: {style: typeof styles[number]; left: number; right: number; portionLeft: number; width: number; size: number; rise: number; paint: ReturnType<typeof rgb>; origin: number} | undefined;
          const finishPatternUnderline = () => {
            if (!patternUnderline) return;
            const {style, left: logicalLeft, right: logicalRight, width, size, rise, paint, origin} = patternUnderline;
            const left = logicalLeft + origin, right = logicalRight + origin;
            const color = style.underlineColor;
            const local = localUnderline || isolatedUnderlines.has(style) && !wordSpacing;
            const pattern = docxPatternUnderline(style.underline!, local ? 0 : left, style.noteLabel ? (local ? 0 : left) + Math.trunc(width * 10 + 1e-9) / 10 : local ? deviceUnderline ? Math.trunc(width * 10 + 1e-9) / 10 : right - left : right, local ? 0 : y + rise, size, style.bold, !!style.italic, style.fontFamily);
            drawDocxPatternUnderline(page, pattern, color ? rgb(parseInt(color.slice(0, 2), 16) / 255, parseInt(color.slice(2, 4), 16) / 255, parseInt(color.slice(4, 6), 16) / 255) : paint);
            if (local) {
              const content = page.getContentAst(), drawing = content.pop()!;
              content.push({kind: "graphics-group", ops: [
                {kind: "state-op", operator: "cm", operands: [1, 0, 0, 1, left + textOriginOffset, y + rise].map(value => cosNumber(value))}, drawing
              ]});
              page.setContentAst(content);
            }
            patternUnderline = undefined;
          };
          const addPatternUnderline = (style: typeof styles[number], left: number, right: number, size: number, rise: number, paint: ReturnType<typeof rgb>, width = right - left) => {
            // Endnote glyph endpoints and space origins use different width grids.
            // Keep the dash phase while the existing layout portion remains open;
            // hard blanks and other explicit boundaries still finish it below.
            if (patternUnderline && (patternUnderline.style !== style || patternUnderline.size !== size || patternUnderline.rise !== rise || (patternUnderline.portionLeft !== portionLeft || !endnotePaint) && Math.abs(patternUnderline.right - left) > 0.001)) finishPatternUnderline();
            if (patternUnderline) { patternUnderline.right = right; patternUnderline.width += width; }
            else patternUnderline = {style, left, right, portionLeft, width, size, rise, paint, origin: rtfUnderlineOffset(style)};
          };
          // PDF glyph widths are truncated; the next styled portion and its
          // background still use the font's full layout advances.
          let spacingLoss = 0, paintStyleIndex = styleIndex, afterTab = false, paintedSize = size;
          let portionLeft = x, scriptWordLayout = 0, commentPortionStart = 0;
          let rtfWordStyle: typeof styles[number] | undefined, rtfWordOffset = 0;
          let trackedGlyphs: ReturnType<typeof docxTrackedGlyphs> | undefined;
          let justifiedSpaces: ReturnType<typeof docxJustifiedSpaces> | undefined;
          let previousStyle: typeof styles[number] | undefined;
          let background: {active: typeof styles[number]; left: number; right: number; rect: {kind: "rect"; x: number; y: number; width: number; height: number}} | undefined;
          const fillBackground = (x: number, y: number, width: number, height: number, active: typeof styles[number], portionSize: number, terminalItalic = false) => {
            const snap = bodyPaint && active.position === undefined && !active.verticalAlign && active.escapementSize === undefined && !active.rotation;
            // Writer reserves one twelfth of the formatted height at a terminal italic portion.
            if (snap && terminalItalic) width += Math.floor(Math.round(docxFontHeight(portionSize, active.bold ?? heading, true, active.fontFamily) * 20) / 12) / 20;
            const right = x + width;
            if (snap) {
              // Keep the portion top and text baseline; only its background uses
              // the formatted font height and inward-aligned inclusive paint edges.
              const band = docxHighlightBounds(page.height - y - height, singleSpace ? fontHeight : docxFontHeight(portionSize, active.bold ?? heading, !!active.italic, active.fontFamily));
              height = band.width;
              y = page.height - band.left - height;
            }
            if (background && sameDocxRunProperties(background.active, active) && background.rect.y === y && background.rect.height === height
              && width >= 0 && background.rect.width >= 0 && x >= background.left && x <= background.right + 1e-9) {
              // Kerning can overlap adjacent painted words. Keep one background
              // across that overlap and snap from the original portion origin.
              const bounds = snap ? docxHighlightBounds(background.left, Math.max(background.right, right) - background.left) : {left: background.left, width: Math.max(background.right, right) - background.left};
              background.rect.width = bounds.left + bounds.width - background.rect.x;
              background.active = active;
              background.right = Math.max(background.right, right);
              page.setContentAst(page.getContentAst());
            } else {
              const bounds = snap ? docxHighlightBounds(x, width) : {left: x, width};
              const rect = {kind: "rect" as const, x: bounds.left, y, width: bounds.width, height};
              const color = active.highlight;
              page.drawPath([rect], {fill: typeof color === "string" ? rgb(parseInt(color.slice(0, 2), 16) / 255, parseInt(color.slice(2, 4), 16) / 255, parseInt(color.slice(4, 6), 16) / 255) : rgb(1, 1, 0)});
              background = {active, left: x, right, rect};
            }
          };
          let runBox: {border: DocxRunBorder; left: number; right: number; ascent: number; descent: number} | undefined;
          const finishRunBorder = () => {
            if (!runBox) return;
            const {border, left, right, ascent, descent} = runBox;
            x += border.width + border.space;
            const stroke = rgb(parseInt(border.color.slice(0, 2), 16) / 255, parseInt(border.color.slice(2, 4), 16) / 255, parseInt(border.color.slice(4, 6), 16) / 255);
            const content = page.getContentAst();
            content.push({kind: "graphics-group", ops: [
              {kind: "state-op", operator: "RG", operands: [stroke.r, stroke.g, stroke.b].map(value => cosNumber(value))},
              {kind: "state-op", operator: "w", operands: [cosNumber(border.style === "double" ? border.width / 3 : border.width)]},
              {kind: "state-op", operator: "J", operands: [cosNumber(0)]},
              {kind: "state-op", operator: "d", operands: [{kind: "array", items: (border.style === "dotDash" ? [8, 2.5, 2.5, 2.5] : border.style === "dotDotDash" ? [8, 2.5, 2.5, 2.5, 2.5, 2.5] : border.style === "dashed" ? [8, 2.5] : border.style === "dotted" ? [0.5, 1] : []).map(value => cosNumber(value))}, cosNumber(0)]},
              ...Array.from(runBorderLines(border, left, right + border.width + border.space, y + ascent, y - descent), ([x1, y1, x2, y2]) => ({
                kind: "path-op" as const, paint: "S" as const, segments: [{kind: "move" as const, x: x1, y: y1}, {kind: "line" as const, x: x2, y: y2}]
              }))
            ]});
            page.setContentAst(content);
            runBox = undefined;
          };
          const changeRunBorder = (active: typeof styles[number] | undefined) => {
            if (!sameRunBorder(runBox?.border, active?.border)) finishRunBorder();
            if (!active?.border) return;
            const border = active.border, clearance = border.width + border.space;
            const portionSize = active.escapementSize ?? active.size ?? size;
            const positioned = active.position === undefined ? undefined : docxPosition(active.position, portionSize, active.bold, !!active.italic, active.fontFamily);
            const a = (positioned?.ascent ?? docxParagraphAscent(portionSize, active.bold, !!active.italic, active.fontFamily)) + clearance;
            const d = positioned ? positioned.descent + clearance : docxFontHeight(portionSize, active.bold, !!active.italic, active.fontFamily) + 2 * clearance - a;
            if (!runBox) { runBox = {border, left: x, right: x + clearance, ascent: a, descent: d}; x += clearance; }
            else { runBox.ascent = Math.max(runBox.ascent, a); runBox.descent = Math.max(runBox.descent, d); }
          };
          const shadowLineEnd = end;
          let shadowEnd = 0, shadowScanEnd = 0, continuousShadow = false;
          const words = line.split(" ");
          for (const [index, word] of words.entries()) {
            const hardBlank = word.includes("\u00a0");
            if (tabStops && word === "\t") {
              background = undefined;
              finishJoinedUnderline();
              finishStrike();
              finishLink();
              offset = text.indexOf("\t", offset) + 1;
              const next = lineLeft + tabPositions.get(byteOffsets[offset - 1]!)!;
              while (styles[styleIndex] && styles[styleIndex]!.end <= offset - 1) styleIndex++;
              const active = styles[styleIndex] && styles[styleIndex]!.start <= offset - 1 ? styles[styleIndex] : undefined;
              // ODT normalizes Times New Roman to Times-Roman; both use layout twips.
              const layoutTabs = bodyPaint && (active?.fontFamily === "Arial" || active?.fontFamily === "Times New Roman" || active?.fontFamily === "Carlito" || active?.fontFamily === "Times-Roman");
              // Tab portions use whole layout twips, not the preceding Tj endpoint.
              x = layoutTabs ? Math.round((x + layoutLoss) * 20) / 20 : x + layoutLoss;
              layoutLoss = 0;
              // Close a bordered label before moving to its suffix tab stop.
              if (active?.end === offset) finishRunBorder();
              const runSize = active?.math ? docxMathSize : active?.size ?? size, paintSize = docxScript(runSize, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis).size;
              const rise = textRise(active) + (active?.baselineRise ?? docxScript(runSize, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis).baselineRise);
              const paintFamily = odtFonts && bodyPaint && active?.fontFamily === "Times-Roman" && active.sourceFontFamily?.toLowerCase() === "times new roman"
                ? "Times New Roman" : active?.fontFamily ?? (block.preformatted ? "Courier" : undefined);
              font = runFont(paintFamily, active?.bold ?? heading, active?.italic, "", bodyPaint);
              const leader = docxTabLeader(tabStops, x - left(), next - left(), character => layoutTabs || character === "·"
                ? docxFitWidth(character, paintSize, active?.bold ?? heading, !!active?.italic, paintFamily) : font.widthOfTextAtSize(character, paintSize));
              if (active?.tabShading) {
                const {ascent, descent} = docxHighlightMetrics(paintSize, active.bold, !!active.italic, active.fontFamily);
                background = undefined;
                fillBackground(x, y + rise - descent, next - x, ascent + descent, {...active, highlight: active.tabShading}, paintSize);
              }
              const paint = active?.color;
              const generatedTab = bodyPaint && block.bodyGlyphOriginOffset === undefined && !!active && active === markerUnderline;
              const underlineWidth = generatedTab ? docxNumberingTabUnderlineWidth(next - x, docxFitWidth(" ", paintSize, active.bold ?? heading, !!active.italic, active.fontFamily)) : next - x;
              const underlineEnd = generatedTab ? x + underlineWidth : next;
              if (active && (active.underlineTab || generatedTab && underlineEnd > x) && active.shadow) page.setContentAst([...page.getContentAst(), ...docxUnderlineShadow(active, x, underlineEnd, y + rise, paintSize, heading ? "1A2647" : "000000")]);

              if (active && (active.underlineTab || generatedTab && underlineEnd > x && active.underline === 1 && active.outline) && (typeof active.underline === "number" && (active.underline >= 4 || active.underline === 1 && active.outline))) {
                finishPatternUnderline();
                const paint = active.underlineColor ?? active.color;
                addPatternUnderline(active, x, underlineEnd, paintSize, rise, paint ? rgb(parseInt(paint.slice(0, 2), 16) / 255, parseInt(paint.slice(2, 4), 16) / 255, parseInt(paint.slice(4, 6), 16) / 255) : color);
                finishPatternUnderline();
              }
              if (active && (active.underlineTab || generatedTab && underlineEnd > x) && (active.underline === 1 && !active.outline || active.underline === 2)) {
                const paint = active.underlineColor ?? active.color;
                const single = active.underline === 1 ? docxSingleUnderline(paintSize, active.bold, !!active.italic, active.fontFamily) : undefined;
                const metrics = single ? {width: single.width, offsets: [-single.offset]} : docxDoubleUnderline(paintSize, active.bold, !!active.italic, active.fontFamily);
                for (const offset of metrics.offsets) {
                  const bottom = y + rise + offset;
                  if ((active.emboss || active.imprint) && active.underline === 1) page.setContentAst([...page.getContentAst(), docxReliefUnderline(x, underlineEnd, bottom, metrics.width, active.color ?? (heading ? "1A2647" : "000000"), active.underlineColor, active.imprint ? -0.3 : 0.3)]);
                  else {
                    const local = generatedTab || block.endnoteSeparator !== undefined && active.underline === 1;
                    page.drawLine({x1: generatedTab ? 0 : x, x2: generatedTab ? underlineWidth : underlineEnd, y1: local ? offset : bottom, y2: local ? offset : bottom, strokeWidth: metrics.width,
                      stroke: paint ? rgb(parseInt(paint.slice(0, 2), 16) / 255, parseInt(paint.slice(2, 4), 16) / 255, parseInt(paint.slice(4, 6), 16) / 255) : color});
                    if (local) {
                      const content = page.getContentAst(), drawing = content.pop()!;
                      content.push({kind: "graphics-group", ops: [
                        {kind: "state-op", operator: "cm", operands: [1, 0, 0, 1, generatedTab ? x : 0, y + rise].map(value => cosNumber(value))}, drawing
                      ]});
                      page.setContentAst(content);
                    }
                  }
                }
              }
              if (!active?.strikeWords && (active?.strike === "double" || (active?.strike && active.underline !== 3))) {
                drawStrike(active, x, next, next - x, paintSize, rise,
                  paint ? rgb(parseInt(paint.slice(0, 2), 16) / 255, parseInt(paint.slice(2, 4), 16) / 255, parseInt(paint.slice(4, 6), 16) / 255) : color);
                finishStrike();
              }
              if (leader) {
                page.drawText(leader, {x: x + glyphOriginOffset, y: y + rise, size: paintSize, font, color: paint ? rgb(Number.parseInt(paint.slice(0, 2), 16) / 255, Number.parseInt(paint.slice(2, 4), 16) / 255, Number.parseInt(paint.slice(4, 6), 16) / 255) : color});
                if (leader.length > 1) {
                  const spacing = docxTabLeaderSpacing(leader.length, layoutTabs ? Math.round((next - x) * 20) / 20 : next - x, paintSize, font.widthOfTextAtSize(leader[0]!, paintSize),
                    docxFitWidth(leader[0]!, paintSize, active?.bold ?? heading, !!active?.italic, paintFamily));
                  const content = page.getContentAst(), drawing = content.pop()!;
                  content.push({kind: "graphics-group", ops: [
                    {kind: "text-object", commands: [{kind: "char-spacing", charSpace: spacing}]}, drawing
                  ]});
                  page.setContentAst(content);
                }
              }
              x = next; commentLayoutLoss = 0; portionLeft = x; odtFontLoss = 0; scriptWordLayout = 0; commentPortionStart = commentLayoutLoss; afterTab = true; trackedGlyphs = undefined;
              continue;
            }
            if (index && !(tabStops && words[index - 1] === "\t")) {
              while (styles[styleIndex] && styles[styleIndex]!.end <= offset) styleIndex++;
              const active = styles[styleIndex] && styles[styleIndex]!.start <= offset ? styles[styleIndex] : undefined;
              if (active?.underline !== 3) rtfWordStyle = undefined;
              if (joinedStrike && !sameDocxRunProperties(joinedStrike.style, active)) finishStrike();
              if (joinedUnderline && !sameDocxRunProperties(joinedUnderline.style, active)) finishJoinedUnderline();
              const paintFamily = odtFonts && bodyPaint && active?.fontFamily === "Times-Roman" && active.sourceFontFamily?.toLowerCase() === "times new roman"
                ? "Times New Roman" : active?.fontFamily ?? (block.preformatted ? "Courier" : undefined);
              const preciseTracking = bodyPaint && !wordSpacing && (!active?.verticalAlign || !active.characterSpacing) && !active?.rotation;
              const preciseLayout = preciseTracking && !active?.verticalAlign && (paintFamily !== active?.fontFamily || active?.fontFamily === "Arial" || active?.fontFamily === "Times New Roman"
                || active?.fontFamily === "Carlito" && !wordSpacing && !active.characterSpacing && (!active.autoKerning || rtf)
                && !active.smallCaps && !active.image && !active.math && !active.pageField && (active.horizontalScale ?? 100) === 100);
              const endnoteLayout = endnotePaint && wordSpacing >= 0 && !active?.verticalAlign && !active?.rotation
                && !active?.characterSpacing && !active?.autoKerning && !active?.smallCaps && !active?.image && !active?.math && !active?.pageField
                && (active?.horizontalScale ?? 100) === 100 && (active?.fontFamily === "Arial" || active?.fontFamily === "Times New Roman");
              const quantizedTracking = preciseTracking && (active?.characterSpacing || active?.fontFamily === "Arial" || active?.fontFamily === "Times New Roman" || active?.fontFamily === "Carlito" || active?.fontFamily === "Caladea" || active?.fontFamily === "NotoSerif" || active?.fontFamily === "Courier" || active?.fontFamily === "DejaVu Sans" || active?.fontFamily === "Noto Sans") && (!active.autoKerning || rtf) && !active.smallCaps && (active.horizontalScale ?? 100) === 100;
              if (!quantizedTracking || !sameDocxRunProperties(previousStyle, active)) trackedGlyphs = undefined;
              // SpaceDistribution adjusts the cumulative glyph array inside each portion;
              // endnotes use the same grid as body text, with their own fit budget.
              const gridSpaces = wordSpacing > 0 && (endnoteLayout || (bodyFit || endnotePaint) && active?.fontFamily === "Courier" || bodyFit && bodyPaint && (odtFonts ? alignment === "both" && !lastLine : writerPageGeometry) && (paintFamily === "Arial" || paintFamily === "Times New Roman")) && !active?.characterSpacing && !active?.autoKerning && !active?.smallCaps
                && !active?.verticalAlign && !active?.rotation && !active?.image && !active?.math && !active?.pageField
                && (active?.horizontalScale ?? 100) === 100;
              if (!gridSpaces || !sameDocxRunProperties(previousStyle, active)) justifiedSpaces = undefined;
              if (gridSpaces) justifiedSpaces ??= docxJustifiedSpaces(active?.size ?? size, active?.bold ?? heading, !!active?.italic, paintFamily, (paintFamily === "Arial" || paintFamily === "Times New Roman") ? x + glyphOriginOffset : undefined);
              changeRunBorder(active);
              const script = docxScript(active?.size ?? size, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis);
              const spaceSize = sized ? script.size : size, rise = textRise(active) + (active?.baselineRise ?? script.baselineRise);
              if (layoutLoss && active?.smallCaps && paintedSize !== spaceSize) { x += layoutLoss; layoutLoss = 0; }
              paintedSize = spaceSize;
              if (sized) font = runFont(paintFamily, active?.bold ?? heading, active?.italic, "", bodyPaint);
              // Writer paints each styled portion at its layout origin. Within
              // a portion it uses whole-twip spacing and integer PDF adjustments.
              let underlineGap = 0;
              while (portionIndex < portionBoundaries.length && portionBoundaries[portionIndex]! < offset) portionIndex++;
              const portionBoundary = (bodyPaint || endnotePaint) && portionBoundaries[portionIndex] === offset;
              while (portionBoundaries[portionIndex] === offset) portionIndex++;
              // Comment fields complete a portion independently of annotation visibility.
              const commentBoundary = bodyPaint && !odtFonts && commentOffset === offset;
              if (rtf && portionBoundary) trackedGlyphs = undefined;
              if (commentBoundary || odtFonts && bodyPaint && portionBoundary) { trackedGlyphs = undefined; previousStyle = undefined; }
              if (odtFonts && bodyPaint && portionBoundary) finishStrike();
              if (paintStyleIndex !== styleIndex || portionBoundary || commentBoundary) {
                const previous = styles[paintStyleIndex];
                const sameProperties = !portionBoundary && !commentBoundary && sameDocxRunProperties(previous, active);
                let boundaryKerning = 0;
                const courierComment = commentBoundary && previous?.fontFamily === "Courier";
                const odtStrikeBoundary = odtFonts && bodyPaint && previous && active
                  && previous.strike !== active.strike
                  && [false, true, "double", "bold"].includes(previous.strike ?? false)
                  && [false, true, "double", "bold"].includes(active.strike ?? false);
                const odtPhysicalBoundary = odtFonts && bodyPaint && (portionBoundary || odtStrikeBoundary)
                  && paintFamily !== active?.fontFamily;
                // Round the completed layout portion, preserving identical XML run splits.
                if (!sameProperties && (bodyPaint || endnotePaint && !previous?.verticalAlign) && (!wordSpacing || endnoteLayout) && previous
                  && (courierComment || odtPhysicalBoundary || previous.verticalAlign || previous.fontFamily === "Arial" || previous.fontFamily === "Times New Roman" || bodyPaint && previous.fontFamily === "Carlito" && !previous.pageField)
                  && !previous.characterSpacing && (!previous.autoKerning || rtf) && !previous.smallCaps
                  && !previous.rotation && !previous.image && !previous.math && (!previous.pageField || bodyPaint)
                  && (previous.horizontalScale ?? 100) === 100) {
                  // The preceding RTF portion owns the pair across its boundary.
                  if (rtf && quantizedTracking && continuesRunKerning(previous, active))
                    boundaryKerning = runKerning(text[offset - 1] ?? "", text[offset] ?? "", previous.bold ?? heading, !!previous.italic, previous.fontFamily) * (previous.size ?? size);
                  const width = x + layoutLoss + (endnoteLayout ? spacingLoss : 0) + boundaryKerning - portionLeft;
                  // GetTextSize completes the physical advance array in twips;
                  // glyph paint and the annotation cursor keep their own widths.
                  const physicalLoss = odtPhysicalBoundary ? odtFontLoss : courierComment ? commentLayoutLoss - commentPortionStart : 0;
                  const rounding = Math.round((width + physicalLoss) * 20 + 1e-9) / 20 - width;
                  layoutLoss += rounding;
                  if (courierComment) commentLayoutLoss -= rounding;
                }
                if (layoutLoss && !sameProperties) {
                  // A baseline reset splits glyph paint without breaking an identical underline.
                  if (previous && active && (!commonUnderlines.has(active) || wordSpacing) && (active.underline === 1 || active.underline === 2)
                    && (previous.baselineRise ?? 0) === (active.baselineRise ?? 0)
                    && sameDocxRunProperties({...previous, baselineRise: active.baselineRise, baselineReset: active.baselineReset}, active)) underlineGap = layoutLoss;
                  x += layoutLoss; layoutLoss = 0;
                }
                if (!bodyPaint || !sameProperties || !gridSpaces || odtFonts) { x += spacingLoss; spacingLoss = 0; }
                paintStyleIndex = styleIndex;
                if (!sameProperties) { portionLeft = x + boundaryKerning; odtFontLoss = 0; scriptWordLayout = 0; commentPortionStart = commentLayoutLoss; }
              }
              const tracking = docxCharacterSpacing(active?.characterSpacing, spaceSize);
              const roundBodySpaces = bodyFit && wordSpacing > 0 && !tracking;
              const roundSpace = twipSpacing || block.endnoteSeparator !== undefined || roundBodySpaces;
              // Reuse Writer's inclusive twip boundary for ordinary ODT glue.
              const spacingTwips = roundSpace ? justifiedSpaces
                ? odtFonts && (paintFamily === "Arial" || paintFamily === "Times New Roman") && alignment === "both"
                  ? Math.floor((Math.round(lineWidth(lineIndex === 0) * 20) + 1 - Math.round(lineWidths[lineIndex]! * 20)) / gaps)
                  : Math.floor(Math.round(spacingWidth * unitScale) / (unitScale / 20 * gaps)) : Math.floor(wordSpacing * 20) : 0;
              // SpaceDistribution uses the continuous formatting portion's edges.
              // Looking across an identical XML seam does not merge the source runs.
              const preceding = styles[styleIndex - 1], following = styles[styleIndex + 1];
              const continuousBefore = bodyPaint && !odtFonts && !portionBoundary && !commentBoundary
                && preceding && preceding.start < preceding.end && preceding.end === offset && sameDocxRunProperties(preceding, active);
              const spaceEnd = text.indexOf(word, offset);
              const continuousAfter = bodyPaint && !odtFonts && following && following.start < following.end && following.start === spaceEnd
                && portionBoundaries[portionIndex] !== spaceEnd && comments[commentIndex]?.offset !== spaceEnd
                && sameDocxRunProperties(active, following);
              const beforeTwips = roundBodySpaces && active?.underline === 3 ? 0 : !active || active.start < offset || continuousBefore
                ? !active || active.end > spaceEnd || continuousAfter ? Math.floor(spacingTwips / 2) : spacingTwips : 0;
              let beforeSpace = -Math.trunc(-beforeTwips / 20 / spaceSize * 1000 + 0.5) * spaceSize / 1000;
              const spaceRounding = roundBodySpaces ? (docxRunWidth(" ", spaceSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily, false, 0, bodyPaint)
                - docxFitWidth(" ", spaceSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily)) / spaceSize * 1000 : 0;
              let afterSpace = roundSpace ? -Math.trunc(spaceRounding - (spacingTwips - beforeTwips) / 20 / spaceSize * 1000 + 0.5) * spaceSize / 1000 : wordSpacing;
              if (justifiedSpaces) [beforeSpace, afterSpace] = justifiedSpaces.space(beforeTwips, spacingTwips - beforeTwips);
              const trackingLoss = preciseTracking ? docxFitSpacing(active?.characterSpacing, spaceSize) - tracking : 0;
              if (tracking < 0 && sameDocxRunProperties(previousStyle, active)) {
                x += docxPortionTracking(text[offset - 1] ?? "", text[offset]!, tracking);
                layoutLoss += docxPortionTracking(text[offset - 1] ?? "", text[offset]!, trackingLoss);
              }
              const kern = rtf && quantizedTracking && previousStyle && continuesRunKerning(previousStyle, active)
                ? runKerning(text[offset - 1] ?? "", " ", previousStyle.bold ?? heading, !!previousStyle.italic, previousStyle.fontFamily) * (previousStyle.size ?? size) : 0;
              x += kern;
              previousStyle = active;
              const rotation = active?.rotation ? rotations.get(active.start) : undefined;
              const rotationContent = rotation ? [...page.getContentAst()] : undefined;
              if (rotation) page.setContentAst([]);
              if (rotation) {
                if (rotationPaint?.start !== active!.start) rotationPaint = {start: active!.start, x, advance: 0};
                x = rotationPaint.x + rotationPaint.advance;
              }
              // Compatibility expansion is a PDF adjustment, not a new styled portion.
              const spaceExpansion = -Math.trunc(-(active?.spaceExpansion ?? 0) / spaceSize * 1000 + 0.5) * spaceSize / 1000;
              const expansion = spaceExpansion + Math.max(0, tracking);
              if (writerPageGeometry && bodyFit && (comments[commentIndex] || bodySelection) && !wordSpacing && active?.fontFamily === "Courier"
                && !active.verticalAlign && !active.rotation && !active.smallCaps) {
                const physical = docxEmbeddedFont((active.bold ?? heading) ? active.italic ? "BoldItalic" : "Bold" : active.italic ? "Italic" : "Regular", active.fontFamily);
                commentLayoutLoss += (physical.getAdvanceWidthUnits(physical.getGlyphId(32)) * spaceSize / physical.unitsPerEm
                  - font.widthOfTextAtSize(" ", spaceSize)) * (active.horizontalScale ?? 100) / 100;
              }
              if (odtFonts && bodyPaint && paintFamily !== active?.fontFamily && !wordSpacing)
                odtFontLoss += (docxFitWidth(" ", spaceSize, active?.bold ?? heading, !!active?.italic, paintFamily)
                  - docxFitWidth(" ", spaceSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily)) * (active?.horizontalScale ?? 100) / 100;
              if (bodySelection && !preciseLayout && active?.fontFamily !== "Courier" && !active?.verticalAlign)
                selectionLoss += (docxCursorWidth(" ", spaceSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily) - font.widthOfTextAtSize(" ", spaceSize)) * (active?.horizontalScale ?? 100) / 100;
              const spaceLayoutLoss = preciseLayout
                ? (docxFitWidth(" ", spaceSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily) - font.widthOfTextAtSize(" ", spaceSize)) * (active?.horizontalScale ?? 100) / 100 : 0;
              const advance = (!block.pagePosition && active?.verticalAlign ? docxFitWidth(" ", script.layoutSize, active.bold ?? heading, !!active.italic, active.fontFamily) : font.widthOfTextAtSize(" ", spaceSize)) * (active?.horizontalScale ?? 100) / 100 + expansion + beforeSpace + afterSpace;
              if (active?.underline === 3 && active.verticalAlign) scriptWordLayout += docxScriptUnderlineWidth(" ", script.layoutSize, active.bold ?? heading, !!active.italic, active.fontFamily) * (active.horizontalScale ?? 100) / 100;
              if (active?.highlight) {
                const portionSize = active.escapementSize ?? (active.verticalAlign ? active.size ?? size : spaceSize);
                const portionRise = active.position !== undefined || active.escapementSize !== undefined || active.verticalAlign ? 0 : rise;
                const {ascent, descent: portionDescent} = singleSpace ? docxHighlightMetrics(block.paragraphFont?.size ?? size, block.paragraphFont?.bold ?? heading, !!block.paragraphFont?.italic, block.paragraphFont?.fontFamily) : active.position === undefined ? docxHighlightMetrics(portionSize, active.bold, !!active.italic, active.fontFamily)
                  : docxPosition(active.position, portionSize, active.bold, !!active.italic, active.fontFamily);
                const descent = portionDescent - (active.position === undefined ? 0 : 0.05);
                fillBackground(x + layoutLoss, y + portionRise - descent, advance + spaceLayoutLoss + (endnoteLayout ? docxFitWidth(" ", spaceSize, active.bold ?? heading, !!active.italic, active.fontFamily) - font.widthOfTextAtSize(" ", spaceSize) : 0) + Math.max(0, trackingLoss), ascent + descent, active, portionSize);
              }
              const paint = active?.color;
              const spaceColor = paint ? rgb(Number.parseInt(paint.slice(0, 2), 16) / 255, Number.parseInt(paint.slice(2, 4), 16) / 255, Number.parseInt(paint.slice(4, 6), 16) / 255) : color;
              if (quantizedTracking) trackedGlyphs ??= docxTrackedGlyphs(spaceSize, active.bold ?? heading, !!active.italic, active.fontFamily, active.characterSpacing ?? 0, active.verticalAlign ? script.layoutSize : undefined, blankMappings, active.characterSpacing || active.verticalAlign ? undefined : x);
              const paintOffset = quantizedTracking ? trackedGlyphs!(" ", kern) : 0;
              const paintFont = endnoteLayout ? runFont(paintFamily, active.bold ?? heading, active.italic, " ", true) : font;
              // Tracking advances the cursor after the blank; it does not shift its glyph.
              const textOptions = {x: x + beforeSpace + spaceExpansion + (rotation ? 0 : glyphOriginOffset) + paintOffset, y: y + rise, size: spaceSize, font: paintFont, color: spaceColor};
              if (active?.outline) drawOutlinedText(page, " ", textOptions);
              else paintText(" ", textOptions);
              if (active?.horizontalScale !== undefined && active.horizontalScale !== 100) {
                const scale = active.horizontalScale / 100, content = page.getContentAst(), drawing = content.pop()!;
                content.push({kind: "graphics-group", ops: [
                  {kind: "state-op", operator: "cm", operands: [scale, 0, 0, 1, (x + beforeSpace + spaceExpansion + (rotation ? 0 : glyphOriginOffset)) * (1 - scale), 0].map(value => cosNumber(value))}, drawing
                ]});
                page.setContentAst(content);
              }
              if (endnoteLayout) layoutLoss += docxFitWidth(" ", spaceSize, active.bold ?? heading, !!active.italic, active.fontFamily) - paintFont.widthOfTextAtSize(" ", spaceSize);
              layoutLoss += spaceLayoutLoss + Math.max(0, trackingLoss) + (active?.spaceExpansion ?? 0) - spaceExpansion;
              spacingLoss += (justifiedSpaces ? spacingTwips / 20 : wordSpacing) - beforeSpace - afterSpace;
              const underline = active?.underline === 1 && active.underlineOffset === undefined ? docxSingleUnderline(spaceSize, active.bold, !!active.italic, active.fontFamily) : undefined;
              const underlinePaint = active?.underlineColor;
              if (active?.shadow && (!bodyPaint || active.outline || active.rotation)) page.setContentAst([...page.getContentAst(), ...docxUnderlineShadow(active, x - underlineGap + (endnotePaint && isolatedUnderlines.has(active) ? textOriginOffset : 0), x + (endnotePaint && isolatedUnderlines.has(active) ? textOriginOffset : 0) + advance + (hardBlank ? 0 : Math.min(0, tracking)), y + rise, spaceSize, heading ? "1A2647" : "000000")]);
              if (typeof active?.underline === "number" && (active.underline >= 4 || active.underline === 1 && active.outline)) addPatternUnderline(active, x, x + advance + (hardBlank ? 0 : Math.min(0, tracking)), spaceSize, rise, spaceColor, advance + spaceLayoutLoss);
              const doubleUnderline = active?.underline === 2 ? docxDoubleUnderline(spaceSize, active.bold, !!active.italic, active.fontFamily) : undefined;
              for (const offset of doubleUnderline?.offsets.slice(0, (commonUnderlines.has(active!) || deviceUnderline || isolatedUnderlines.has(active!)) && !wordSpacing ? 1 : 2) ?? (active?.underline && active.underline !== 3 && active.underline < 4 && !(active.underline === 1 && active.outline) ? [underline ? -underline.offset : spaceSize * (active.underlineOffset ?? -0.1)] : [])) {
                if ((active?.emboss || active?.imprint) && active.underline === 1 && (!bodyPaint || active.rotation)) page.setContentAst([...page.getContentAst(), docxReliefUnderline(x - underlineGap, x + advance + (hardBlank ? 0 : Math.min(0, tracking)), y + rise + offset, underline?.width ?? spaceSize * 0.05, active.color ?? (heading ? "1A2647" : "000000"), active.underlineColor, active.imprint ? -0.3 : 0.3)]);
                else drawUnderline({x1: x - underlineGap + (singleSpace && !localUnderline ? textOriginOffset : 0), x2: x + advance + (singleSpace && !localUnderline ? textOriginOffset : 0) + (hardBlank ? 0 : Math.min(0, tracking)), y1: y + rise + offset, y2: y + rise + offset, stroke: underlinePaint ? rgb(parseInt(underlinePaint.slice(0, 2), 16) / 255, parseInt(underlinePaint.slice(2, 4), 16) / 255, parseInt(underlinePaint.slice(4, 6), 16) / 255) : spaceColor, strokeWidth: underline?.width ?? doubleUnderline?.width ?? spaceSize * 0.05}, y + rise, active!, spaceSize, localUnderline, advance + spaceLayoutLoss);
              }
              if (active?.overline) {
                const overline = docxSingleOverline(spaceSize, active.bold, active.italic, active.fontFamily, undefined, active.overline === "bold");
                const double = active.overline === "double" ? docxDoubleOverline(spaceSize, active.bold, active.italic, active.fontFamily) : undefined;
                for (const offset of double?.offsets ?? [overline.offset]) {
                  const lineY = y + rise + offset;
                  page.drawLine({x1: x, x2: x + advance, y1: lineY, y2: lineY, stroke: spaceColor, strokeWidth: double?.width ?? overline.width});
                }
              }
              const strikeAdvance = advance + (active?.htmlListMarker && offset + 1 === active.end ? active.markerAdvance ?? 0 : 0);
              if (active?.strike && !active.strikeWords) drawStrike(active, x, x + strikeAdvance, strikeAdvance + spaceLayoutLoss, spaceSize, rise, spaceColor,
                odtFonts && bodyPaint && active.strike === true && !active.characterSpacing && !active.autoKerning && !active.rotation
                  && !active.verticalAlign && !active.smallCaps && !active.emphasis && !wordSpacing
                  ? docxFitWidth(" ", spaceSize, active.bold ?? heading, !!active.italic, paintFamily) * (active.horizontalScale ?? 100) / 100 : undefined);
              if (rotation && rotationPaint) {
                const content = rotationContent!, drawing = page.getContentAst();
                content.push({kind: "graphics-group", ops: [
                  {kind: "state-op", operator: "cm", operands: [0, 1, -1, 0, rotationPaint.x + rotation.fontAscent + y, y - rotation.descent - rotationPaint.x].map(value => cosNumber(value))}, ...drawing
                ]});
                page.setContentAst(content);
                rotationPaint.advance += docxRotationAdvance(" ", active!);
                x = rotationPaint.x + rotation.width - advance;
              }
              x += advance + (endnoteLayout ? paintFont.widthOfTextAtSize(" ", spaceSize) - font.widthOfTextAtSize(" ", spaceSize) : 0);
              if (runBox) runBox.right = x + layoutLoss - Math.max(0, tracking);
              if (active && offset + 1 === active.end) x += active.markerAdvance ?? 0;
              offset++;
            }
            if (afterTab && word) { x += layoutLoss; layoutLoss = 0; afterTab = false; }
            offset = text.indexOf(word, offset);
            const limit = offset + word.length;
            let invisibleControl = bodyPaint || endnotePaint ? Math.min(...[text.indexOf("\u200b", offset), text.indexOf("\u2060", offset), text.indexOf("\ufeff", offset), text.indexOf("\u00ad", offset)].filter(position => position >= 0), limit) : limit;
            let decorationEnd = offset, decorationLeft = x, decorationWordLeft = x, decorationWidth = 0, decorationStrikeWidth = 0;
            let reliefStart = 0, reliefStyle: (typeof styles)[number] | undefined;
            while (offset < limit) {
              emitComments(offset, x);
              while (styles[styleIndex] && styles[styleIndex]!.end <= offset) styleIndex++;
              const style = styles[styleIndex];
              const active = style && style.start <= offset ? style : undefined;
              if (!sameDocxRunProperties(reliefStyle, active)) reliefStyle = undefined;
              if (joinedStrike && !sameDocxRunProperties(joinedStrike.style, active)) finishStrike();
              if (joinedUnderline && !sameDocxRunProperties(joinedUnderline.style, active)) finishJoinedUnderline();
              const paintFamily = odtFonts && bodyPaint && active?.fontFamily === "Times-Roman" && active.sourceFontFamily?.toLowerCase() === "times new roman"
                ? "Times New Roman" : active?.fontFamily ?? (block.preformatted ? "Courier" : undefined);
              const preciseTracking = bodyPaint && !wordSpacing && (!active?.verticalAlign || !active.characterSpacing) && !active?.rotation;
              const preciseLayout = bodyPaint && wordSpacing >= 0 && !active?.verticalAlign && !active?.rotation && (paintFamily !== active?.fontFamily || active?.fontFamily === "Arial" || active?.fontFamily === "Times New Roman"
                || active?.fontFamily === "Carlito" && !wordSpacing && !active.characterSpacing && (!active.autoKerning || rtf)
                && !active.smallCaps && !active.image && !active.math && !active.pageField && (active.horizontalScale ?? 100) === 100);
              const endnoteLayout = endnotePaint && wordSpacing >= 0 && !active?.verticalAlign && !active?.rotation
                && !active?.characterSpacing && !active?.autoKerning && !active?.smallCaps && !active?.image && !active?.math && !active?.pageField
                && (active?.horizontalScale ?? 100) === 100 && (active?.fontFamily === "Arial" || active?.fontFamily === "Times New Roman");
              const quantizedTracking = preciseTracking && (active?.characterSpacing || active?.fontFamily === "Arial" || active?.fontFamily === "Times New Roman" || active?.fontFamily === "Carlito" || active?.fontFamily === "Caladea" || active?.fontFamily === "NotoSerif" || active?.fontFamily === "Courier" || active?.fontFamily === "DejaVu Sans" || active?.fontFamily === "Noto Sans") && (!active.autoKerning || rtf) && !active.smallCaps && (active.horizontalScale ?? 100) === 100;
              if (!quantizedTracking || !sameDocxRunProperties(previousStyle, active)) trackedGlyphs = undefined;
              // SpaceDistribution adjusts the cumulative glyph array inside each portion;
              // endnotes use the same grid as body text, with their own fit budget.
              const gridSpaces = wordSpacing > 0 && (endnoteLayout || (bodyFit || endnotePaint) && active?.fontFamily === "Courier" || bodyFit && bodyPaint && (odtFonts ? alignment === "both" && !lastLine : writerPageGeometry) && (paintFamily === "Arial" || paintFamily === "Times New Roman")) && !active?.characterSpacing && !active?.autoKerning && !active?.smallCaps
                && !active?.verticalAlign && !active?.rotation && !active?.image && !active?.math && !active?.pageField
                && (active?.horizontalScale ?? 100) === 100;
              if (!gridSpaces || !sameDocxRunProperties(previousStyle, active)) justifiedSpaces = undefined;
              if (gridSpaces) justifiedSpaces ??= docxJustifiedSpaces(active?.size ?? size, active?.bold ?? heading, !!active?.italic, paintFamily, (paintFamily === "Arial" || paintFamily === "Times New Roman") ? x + glyphOriginOffset : undefined);
              changeRunBorder(active);
              let underlineGap = 0;
              while (portionIndex < portionBoundaries.length && portionBoundaries[portionIndex]! < offset) portionIndex++;
              const portionBoundary = (bodyPaint || endnotePaint) && portionBoundaries[portionIndex] === offset;
              while (portionBoundaries[portionIndex] === offset) portionIndex++;
              // Comment fields complete a portion independently of annotation visibility.
              const commentBoundary = bodyPaint && !odtFonts && commentOffset === offset;
              if (rtf && portionBoundary) trackedGlyphs = undefined;
              if (commentBoundary || odtFonts && bodyPaint && portionBoundary) { trackedGlyphs = undefined; previousStyle = undefined; }
              if (odtFonts && bodyPaint && portionBoundary) finishStrike();
              if (paintStyleIndex !== styleIndex || portionBoundary || commentBoundary) {
                const previous = styles[paintStyleIndex];
                const sameProperties = !portionBoundary && !commentBoundary && sameDocxRunProperties(previous, active);
                let boundaryKerning = 0;
                const courierComment = commentBoundary && previous?.fontFamily === "Courier";
                const odtStrikeBoundary = odtFonts && bodyPaint && previous && active
                  && previous.strike !== active.strike
                  && [false, true, "double", "bold"].includes(previous.strike ?? false)
                  && [false, true, "double", "bold"].includes(active.strike ?? false);
                const odtPhysicalBoundary = odtFonts && bodyPaint && (portionBoundary || odtStrikeBoundary)
                  && paintFamily !== active?.fontFamily;
                // Round the completed layout portion, preserving identical XML run splits.
                if (!sameProperties && (bodyPaint || endnotePaint && !previous?.verticalAlign) && (!wordSpacing || endnoteLayout) && previous
                  && (courierComment || odtPhysicalBoundary || previous.verticalAlign || previous.fontFamily === "Arial" || previous.fontFamily === "Times New Roman" || bodyPaint && previous.fontFamily === "Carlito" && !previous.pageField)
                  && !previous.characterSpacing && (!previous.autoKerning || rtf) && !previous.smallCaps
                  && !previous.rotation && !previous.image && !previous.math && (!previous.pageField || bodyPaint)
                  && (previous.horizontalScale ?? 100) === 100) {
                  // The preceding RTF portion owns the pair across its boundary.
                  if (rtf && quantizedTracking && continuesRunKerning(previous, active))
                    boundaryKerning = runKerning(text[offset - 1] ?? "", text[offset] ?? "", previous.bold ?? heading, !!previous.italic, previous.fontFamily) * (previous.size ?? size);
                  const width = x + layoutLoss + (endnoteLayout ? spacingLoss : 0) + boundaryKerning - portionLeft;
                  // GetTextSize completes the physical advance array in twips;
                  // glyph paint and the annotation cursor keep their own widths.
                  const physicalLoss = odtPhysicalBoundary ? odtFontLoss : courierComment ? commentLayoutLoss - commentPortionStart : 0;
                  const rounding = Math.round((width + physicalLoss) * 20 + 1e-9) / 20 - width;
                  layoutLoss += rounding;
                  if (courierComment) commentLayoutLoss -= rounding;
                }
                if (layoutLoss && !sameProperties) {
                  if (previous && active && (!commonUnderlines.has(active) || wordSpacing) && (active.underline === 1 || active.underline === 2)
                    && (previous.baselineRise ?? 0) === (active.baselineRise ?? 0)
                    && sameDocxRunProperties({...previous, baselineRise: active.baselineRise, baselineReset: active.baselineReset}, active)) underlineGap = layoutLoss;
                  x += layoutLoss; layoutLoss = 0;
                }
                if (!bodyPaint || !sameProperties || !gridSpaces || odtFonts) { x += spacingLoss; spacingLoss = 0; }
                paintStyleIndex = styleIndex;
                if (!sameProperties) { portionLeft = x + boundaryKerning; odtFontLoss = 0; scriptWordLayout = 0; commentPortionStart = commentLayoutLoss; }
              }
              const hardBlankPortions = bodyPaint || endnoteLayout && !active?.underline;
              const hardPortionAt = Math.min(...[hardBlankPortions ? text.indexOf("\u00a0", offset) : limit, bodyPaint || endnotePaint ? text.indexOf("\u2011", offset) : limit].filter(position => position >= 0), limit);
              const hardBlankPortion = hardBlankPortions && text[offset] === "\u00a0";
              const hardPortion = hardBlankPortion || (bodyPaint || endnotePaint) && text[offset] === "\u2011";
              if (hardPortion) {
                if (hardBlankPortion && hardBlankUnderline) finishJoinedUnderline();
                // Hard blanks and nonbreaking hyphens have independent Writer layout widths.
                const next = portionLeft + Math.round((x + layoutLoss - portionLeft) * 20) / 20;
                underlineGap = hardBlankPortion && hardBlankUnderline ? 0 : underlineGap + next - x;
                x = next;
                portionLeft = x; odtFontLoss = 0; scriptWordLayout = 0; commentPortionStart = commentLayoutLoss; layoutLoss = 0; trackedGlyphs = undefined;
                previousStyle = undefined;
              }
              const paintHyphen = (bodyPaint || endnotePaint) && text[offset] === "\u00ad" && discretionaryBreaks.has(lineIndex) && index === words.length - 1 && offset === limit - 1;
              if ((bodyPaint || endnotePaint) && (text[offset] === "\u00ad" || text[offset] === "\u2060" || text[offset] === "\ufeff" || text[offset] === "\u200b")) {
                // Common underline fonts span controls, but their painted strokes do not.
                if (controlUnderline) finishJoinedUnderline();
                // Invisible controls retain source offsets and a whole-twip portion boundary.
                const width = x + layoutLoss - portionLeft;
                x = portionLeft + Math.round(width * 20) / 20;
                portionLeft = x; odtFontLoss = 0; scriptWordLayout = 0; commentPortionStart = commentLayoutLoss; layoutLoss = 0; trackedGlyphs = undefined;
                previousStyle = undefined;
                if (text[offset] === "\ufeff" && (offset === start || text[offset - 1] !== "\ufeff")
                  && active?.underline === 1 && commonUnderlines.has(active)) {
                  const script = docxScript(active.size ?? size, active.verticalAlign, active.bold, !!active.italic, active.fontFamily, active.emphasis);
                  const paintSize = script.size, rise = textRise(active) + (active.baselineRise ?? script.baselineRise);
                  const metrics = docxSingleUnderline(paintSize, active.bold, !!active.italic, active.fontFamily);
                  const paint = active.underlineColor ?? active.color;
                  const stroke = paint ? rgb(parseInt(paint.slice(0, 2), 16) / 255, parseInt(paint.slice(2, 4), 16) / 255, parseInt(paint.slice(4, 6), 16) / 255) : color;
                  drawUnderline({x1: x, x2: x, y1: y + rise - metrics.offset, y2: y + rise - metrics.offset,
                    stroke, strokeWidth: metrics.width}, y + rise, active, paintSize, false, 0);
                  finishJoinedUnderline();
                }
                if (!paintHyphen) {
                  offset++;
                  invisibleControl = Math.min(...[text.indexOf("\u200b", offset), text.indexOf("\u2060", offset), text.indexOf("\ufeff", offset), text.indexOf("\u00ad", offset)].filter(position => position >= 0), limit);
                  continue;
                }
              }
              let end = Math.min(limit, portionBoundaries[portionIndex] ?? limit, comments[commentIndex]?.offset ?? limit, active ? active.end : style?.start ?? limit);
              end = Math.min(end, invisibleControl + (paintHyphen ? 1 : 0));
              end = Math.min(end, hardPortionAt + (hardPortion ? 1 : 0));
              const decorationStart = offset >= decorationEnd;
              if (decorationStart) decorationEnd = end;
              if (characterGrid || quantizedTracking || active?.rotation || active?.emphasis || active?.characterSpacing || !block.pagePosition && active?.verticalAlign) end = Math.min(end, offset + String.fromCodePoint(text.codePointAt(offset)!).length);
              // Keep standard-font spans intact and paint Unicode with its own
              // embedded face, matching the character metrics used for layout.
              if (!active?.image && !active?.math && !active?.pageField) {
                for (let at = offset; at < end;) {
                  const character = String.fromCodePoint(text.codePointAt(at)!);
                  const display = active?.smallCaps ? docxDisplayUppercase(character) : character;
                  if (encodeWinAnsiChar(display) === 63 && display !== "?") {
                    end = at === offset ? at + character.length : at;
                    break;
                  }
                  at += character.length;
                }
              }
              const rotation = active?.rotation ? rotations.get(active.start) : undefined;
              const rotationContent = rotation ? [...page.getContentAst()] : undefined;
              if (rotation) page.setContentAst([]);
              if (rotation) {
                if (rotationPaint?.start !== active!.start) rotationPaint = {start: active!.start, x, advance: 0};
                x = rotationPaint.x + rotationPaint.advance;
              }
              if (characterGrid) {
                const glyph = gridGlyphs.get(offset)!;
                x = lineLeft + docxGridPaint(gridGlyphs.get(start)!, glyph, gridLeading.get(glyph.portion)!);
                layoutLoss = 0; spacingLoss = 0; trackedGlyphs = undefined;
              }
              const bold = active?.bold ?? heading, italic = active?.italic, runSize = active?.math ? docxMathSize : active?.size ?? size;
              if (bodySelection && selectionUri !== active?.uri) {
                const cursor = x + layoutLoss + commentLayoutLoss + selectionLoss;
                selectionLoss += Math.round(cursor * 20) / 20 - cursor;
                selectionUri = active?.uri;
              }
              if (link?.uri !== active?.uri) finishLink();
              // Selection retains the logical cursor independently of the glyph device offset.
              if (active?.uri && !link) link = {uri: active.uri, left: bodySelection ? x + layoutLoss + commentLayoutLoss + selectionLoss : x + (rotation ? 0 : textOriginOffset), right: x};
              if (tags && link && !link.uri.startsWith("#") && linkStart === undefined) linkStart = tags.beginLink(page);
              let part = paintHyphen ? "-" : active?.pageField ? (active.pageField === "NUMPAGES" ? formatCounter(storyPageCount, active.pageFieldFormat ?? pageNumberFormat) : (writerPageGeometry && active.pageFieldFormat === undefined ? formatDocxCounter : formatCounter)(doc.pageCount + pageNumberOffset, active.pageFieldFormat ?? pageNumberFormat)) : text.slice(offset, end);
              if (bodyPaint || endnotePaint) part = part.replaceAll("\u2011", "-");
              if (active?.checkbox !== undefined) {
                x += paintCheckbox(x, active.checkbox, runSize, active.bold ?? heading, !!active.italic, active.fontFamily);
              }
              else if (active?.image) {
                const {bytes, width, height, margins} = active.image;
                const imageLeft = x + (margins?.left ?? 0), imageBottom = y + (margins?.bottom ?? 0);
                if (active.image.textFrame) {active.image.textFrame.x = imageLeft; active.image.textFrame.y = imageBottom + height;}
                else if (active.image.opacity !== 0) {
                  const png = bytes[0] === 0x89 && bytes[1] === 0x50;
                  if (!png) decodeJpegImage(bytes);
                  const embedded = png ? doc.embedPng(bytes) : doc.embedJpg(bytes);
                  const crop = active.image.crop;
                  const imageWidth = (crop ? width * 100000 / (100000 - crop[0] - crop[2]) : width) * (active.image.flipHorizontal ? -1 : 1);
                  const imageHeight = crop ? height * 100000 / (100000 - crop[1] - crop[3]) : height;
                  page.drawImage(embedded, {x: imageLeft + (active.image.flipHorizontal ? width : 0) - imageWidth * (crop?.[0] ?? 0) / 100000, y: imageBottom - imageHeight * (crop?.[3] ?? 0) / 100000 + bitmapOriginOffset, width: imageWidth, height: imageHeight});
                  if (rtf || crop?.some(value => value !== 0)) {
                    const frame = rtf && !crop?.some(value => value !== 0)
                      ? rtfPictureFrame(imageLeft, imageBottom, width, height, page.height)
                      : {x: imageLeft, y: imageBottom, width, height};
                    const nodes = page.getContentAst(), image = nodes.pop()!;
                    nodes.push({kind: "graphics-group", ops: [
                      {kind: "path-op", segments: [{kind: "rect", ...frame}], paint: "n", clip: "W"}, image
                    ]});
                    page.setContentAst(nodes);
                  }
                  pictureOpacity(page, active.image.opacity);
                  paintOdtPictureFrame(page, active.image.frameBorders, imageLeft, imageBottom, width, height, active.image.frameShadow, active.image.framePadding);
                  paintOdtPictureGlow(doc, page, active.image.drawGlow, imageLeft, imageBottom, width, height);
                  paintOdtPictureDrawShadow(doc, page, active.image.drawShadow, imageLeft, imageBottom, width, height);
                  if (active.image.rotation) {
                    const nodes = page.getContentAst(), drawing = nodes.pop()!;
                    nodes.push({kind: "graphics-group", ops: [
                      {kind: "state-op", operator: "cm", operands: docxImageRotationMatrix(active.image.rotation, imageLeft, imageBottom, width, height).map(value => cosNumber(value))}, drawing
                    ]});
                    page.setContentAst(nodes);
                  }
                }
                x += width + (margins?.left ?? 0) + (margins?.right ?? 0);
              } else if (active?.math) {
                // Embedded body layout places inline objects on whole twips,
                // independently of the integer PDF glyph advances.
                if (preciseLayout) x = Math.round(x * 20) / 20;
                paintMath(active.math, x);
                x += preciseLayout ? Math.round(active.math.width * runSize * 20) / 20 : active.math.width * runSize;
              } else {
                const {size: paintSize, layoutSize} = docxScript(runSize, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis);
                const rise = textRise(active) + (active?.baselineRise ?? docxScript(runSize, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis).baselineRise);
                const segments = active?.smallCaps ? [...docxSmallCaps(part, paintSize, active.turkishCase)] : [{text: part, size: paintSize}];
                for (const segment of segments) {
                  // A small-caps size change starts a new layout portion.
                  if (layoutLoss && active?.smallCaps && paintedSize !== segment.size) { x += layoutLoss; layoutLoss = 0; }
                  paintedSize = segment.size;
                  font = runFont(paintFamily, bold, italic, segment.text, bodyPaint);
                  // Endnotes keep their layout font for placement and decorations.
                  const paintFont = block.endnoteSeparator !== undefined && !bidi
                    ? runFont(active?.fontFamily, bold, italic, segment.text, true) : font;
                  justifiedSpaces?.append(segment.text);
                  const tracking = docxCharacterSpacing(active?.characterSpacing, segment.size);
                  const trackingLoss = preciseTracking ? docxFitSpacing(active?.characterSpacing, segment.size) - tracking : 0;
                  // SwTextCursor::GetCharRect_ measures physical hmtx advances even
                  // when Courier's body glyphs paint through Standard 14.
                  if (writerPageGeometry && bodyFit && (comments[commentIndex] || bodySelection) && !wordSpacing && active?.fontFamily === "Courier"
                    && !active.verticalAlign && !active.rotation && !active.smallCaps) {
                    const physical = docxEmbeddedFont(bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular", active.fontFamily);
                    for (const character of segment.text) {
                      const glyph = physical.getGlyphId(character.codePointAt(0)!);
                      if (glyph) commentLayoutLoss += (physical.getAdvanceWidthUnits(glyph) * segment.size / physical.unitsPerEm
                        - font.widthOfTextAtSize(character, segment.size)) * (active.horizontalScale ?? 100) / 100;
                    }
                  }
                  if (odtFonts && bodyPaint && paintFamily !== active?.fontFamily)
                    odtFontLoss += (docxFitWidth(segment.text, segment.size, bold, !!italic, paintFamily)
                      - docxFitWidth(segment.text, segment.size, bold, !!italic, active?.fontFamily)) * (active?.horizontalScale ?? 100) / 100;
                  if (bodySelection && !preciseLayout && active?.fontFamily !== "Courier" && !active?.verticalAlign)
                    selectionLoss += (docxCursorWidth(segment.text, segment.size, bold, !!italic, active?.fontFamily) - font.widthOfTextAtSize(segment.text, segment.size)) * (active?.horizontalScale ?? 100) / 100;
                  const segmentLayoutLoss = (preciseLayout
                    ? (docxFitWidth(segment.text, segment.size, bold, !!italic, active?.fontFamily) - font.widthOfTextAtSize(segment.text, segment.size)) * (active?.horizontalScale ?? 100) / 100 : 0)
                    + Math.max(0, trackingLoss) + (tracking < 0 && sameDocxRunProperties(previousStyle, active) ? docxPortionTracking(text[offset - 1] ?? "", segment.text[0]!, trackingLoss) : 0);
                  if (active?.highlight) {
                    const portionSize = active.escapementSize ?? (active.verticalAlign ? runSize : segment.size);
                    const portionRise = active.position !== undefined || active.escapementSize !== undefined || active.verticalAlign ? 0 : rise;
                    const {ascent, descent: portionDescent} = active.position === undefined ? docxHighlightMetrics(portionSize, active.bold, !!active.italic, active.fontFamily)
                      : docxPosition(active.position, portionSize, active.bold, !!active.italic, active.fontFamily);
                    const descent = portionDescent - (active.position === undefined ? 0 : 0.05);
                    let width = (!block.pagePosition && active.verticalAlign ? docxFitWidth(segment.text, layoutSize * segment.size / paintSize, bold, !!italic, active.fontFamily) : endnoteLayout ? docxFitWidth(segment.text, segment.size, bold, !!italic, active.fontFamily) : font.widthOfTextAtSize(segment.text, segment.size)) * (active.horizontalScale ?? 100) / 100
                      + Math.max(0, tracking) + (tracking < 0 && sameDocxRunProperties(previousStyle, active) ? docxPortionTracking(text[offset - 1] ?? "", segment.text[0]!, tracking) : 0);
                    if (!lastLine && index === words.length - 1 && end === limit && tracking > 0
                      && (manualBreaks.has(lineIndex) || x + width + docxRunWidth(" ", segment.size, bold, !!italic, active.fontFamily, false, 0, bodyPaint) * (active.horizontalScale ?? 100) / 100 > left() + lineIndent(lineIndex === 0) + lineWidth(lineIndex === 0))) width -= tracking;
                    fillBackground(x + layoutLoss, y + portionRise - descent, width + segmentLayoutLoss, ascent + descent, active, portionSize, !!active.italic && end === limit && segment === segments.at(-1) && index === words.length - 1 && (lastLine || manualBreaks.has(lineIndex)) && segment.text.trim().length > 0);
                  }
                  if (tracking < 0 && sameDocxRunProperties(previousStyle, active)) x += docxPortionTracking(text[offset - 1] ?? "", text[offset]!, tracking);
                  const kern = rtf && quantizedTracking && previousStyle && continuesRunKerning(previousStyle, active)
                    ? runKerning(text[offset - 1] ?? "", segment.text, previousStyle.bold ?? heading, !!previousStyle.italic, previousStyle.fontFamily) * (previousStyle.size ?? size) : 0;
                  // A continued wave follows the incoming pair without restarting its phase.
                  if (patternUnderline && patternUnderline.style === active && !segment.text.startsWith("\u00a0") && Math.abs(patternUnderline.right - x) < 0.001) {
                    patternUnderline.right += kern;
                    if (deviceUnderline) patternUnderline.width += kern;
                  }
                  // Keep a pending continuous RTF strike joined across the incoming pair.
                  if (rtf && bodyPaint && !block.alignment && block.direction !== "rtl" && kern < 0
                    && active?.strike === true && !active.strikeWords && joinedStrike?.style === active
                    && !joinedStrike.local && !joinedStrike.physical && Math.abs(joinedStrike.right - x - bodyGlyphOriginOffset) < 0.001) {
                    joinedStrike.right += kern;
                    joinedStrike.width += kern;
                  }
                  x += kern;
                  if (joinedUnderline && sameDocxRunProperties(joinedUnderline.style, active)) underlineGap += kern;
                  previousStyle = active;
                  if (quantizedTracking) trackedGlyphs ??= docxTrackedGlyphs(segment.size, bold, !!italic, active.fontFamily, active.characterSpacing ?? 0, active.verticalAlign ? layoutSize * segment.size / paintSize : undefined, blankMappings, active.characterSpacing || active.verticalAlign ? undefined : x);
                  const paintX = x + (rotation ? 0 : glyphOriginOffset) + (!characterGrid && quantizedTracking ? trackedGlyphs!(segment.text, kern) : 0);
                  const paint = active?.color;
                  if (active?.shadow && !active.emboss && !active.imprint && offset >= shadowEnd) {
                    const sourceEnd = Math.min(active.end, shadowLineEnd);
                    if (offset >= shadowScanEnd) {
                      shadowScanEnd = sourceEnd;
                      continuousShadow = bodyPaint && !wordSpacing && !active.characterSpacing && !active.spaceExpansion
                        && !active.autoKerning && !active.verticalAlign && !active.smallCaps && !active.rotation
                        && !active.pageField && !active.highlight && !active.emphasis;
                      const advances = quantizedTracking ? docxTrackedGlyphs(segment.size, bold, !!italic, active.fontFamily, 0, undefined, undefined, x) : undefined;
                      for (let at = offset; continuousShadow && at < sourceEnd; at++)
                        if (text.charCodeAt(at) < 32 || text.charCodeAt(at) >= 127 || (advances?.(text[at]!) ?? 0) !== 0) continuousShadow = false;
                    }
                    const shadowText = continuousShadow ? text.slice(offset, sourceEnd) : segment.text;
                    if (continuousShadow) shadowEnd = sourceEnd;
                    const shadowOffset = docxShadowOffset(segment.size, bold, !!italic, active.fontFamily);
                    const shadow = docxShadowColor(paint ?? (heading ? "1A2647" : "000000"));
                    const scale = (active.horizontalScale ?? 100) / 100;
                    page.drawText(shadowText, {x: paintX + shadowOffset, y: y + rise - shadowOffset, size: segment.size, font: paintFont, color: rgb(shadow, shadow, shadow)});
                    const content = page.getContentAst(), drawing = content.pop()!;
                    // Keep the native gray precise: six decimal places can
                    // quantize 192/255 to a darker raster color.
                    if (drawing.kind === "graphics-group") for (const [index, op] of drawing.ops.entries()) {
                      if (op.kind === "state-op" && op.operator === "rg") drawing.ops[index] = {...op, operands: [shadow, shadow, shadow].map(value => ({...cosNumber(value), raw: String(value)}))};
                    }
                    // Apply the scale in Tm itself: an equivalent outer cm can
                    // round differently in the font rasterizer at high resolution.
                    if (continuousShadow && drawing.kind === "graphics-group") for (const op of drawing.ops) {
                      if (op.kind === "text-object") for (const [index, command] of op.commands.entries())
                        if (command.kind === "matrix") op.commands[index] = {...command, matrix: [scale, 0, 0, 1, paintX + shadowOffset, y + rise - shadowOffset]};
                    }
                    // Keep all script shadows behind the word's foreground,
                    // even when quantization paints one glyph at a time.
                    if (!quantizedTracking || !active.verticalAlign || reliefStyle !== active) { reliefStart = content.length; reliefStyle = active; }
                    content.splice(reliefStart++, 0, {kind: "marked-content", tag: "Artifact", properties: cosDict({ActualText: cosString("")}), children: continuousShadow ? [drawing] : [{kind: "graphics-group", ops: [
                      {kind: "state-op", operator: "cm", operands: [scale, 0, 0, 1, (paintX + shadowOffset) * (1 - scale), 0].map(value => cosNumber(value))}, drawing
                    ]}]});
                    page.setContentAst(content);
                  }
                  const textOptions = {x: paintX, y: y + rise, size: segment.size, font: paintFont, color: paint ? rgb(Number.parseInt(paint.slice(0, 2), 16) / 255, Number.parseInt(paint.slice(2, 4), 16) / 255, Number.parseInt(paint.slice(4, 6), 16) / 255) : color};
                  if (active?.emboss || active?.imprint) {
                    const black = textOptions.color.r === 0 && textOptions.color.g === 0 && textOptions.color.b === 0;
                    const white = textOptions.color.r === 1 && textOptions.color.g === 1 && textOptions.color.b === 1;
                    const relief = black || white ? rgb(0, 0, 0) : rgb(192 / 255, 192 / 255, 192 / 255);
                    const offset = active.imprint ? -0.3 : 0.3;
                    page.drawText(segment.text, {...textOptions, x: paintX + offset, y: y + rise - offset, color: relief});
                    const content = page.getContentAst(), drawing = content.pop()!;
                    if (drawing.kind === "graphics-group") for (const [index, op] of drawing.ops.entries()) {
                      if (op.kind === "state-op" && op.operator === "rg") drawing.ops[index] = {...op, operands: [relief.r, relief.g, relief.b].map(value => ({...cosNumber(value), raw: String(value)}))};
                    }
                    const scale = (active.horizontalScale ?? 100) / 100;
                    if (!sameDocxRunProperties(reliefStyle, active)) { reliefStart = content.length; reliefStyle = active; }
                    content.splice(reliefStart++, 0, {kind: "marked-content", tag: "Artifact", properties: cosDict({ActualText: cosString("")}), children: [{kind: "graphics-group", ops: [
                      {kind: "state-op", operator: "cm", operands: [scale, 0, 0, 1, (x + (rotation ? 0 : glyphOriginOffset) + offset) * (1 - scale), 0].map(value => cosNumber(value))}, drawing
                    ]}]});
                    page.setContentAst(content);
                    page.drawText(segment.text, {...textOptions, color: black ? rgb(1, 1, 1) : textOptions.color});
                  } else if (active?.outline) drawOutlinedText(page, segment.text, textOptions);
                  else paintText(segment.text, textOptions);
                  if (active?.horizontalScale !== undefined && active.horizontalScale !== 100) {
                    const scale = active.horizontalScale / 100, content = page.getContentAst(), drawing = content.pop()!;
                    content.push({kind: "graphics-group", ops: [
                      {kind: "state-op", operator: "cm", operands: [scale, 0, 0, 1, (x + (rotation ? 0 : glyphOriginOffset)) * (1 - scale), 0].map(value => cosNumber(value))}, drawing
                    ]});
                    page.setContentAst(content);
                  }
                  // Emphasis follows layout positions independently of integer PDF glyph widths.
                  if (active?.emphasis) page.drawPath(docxEmphasisPath(segment.text, active.emphasis, x + layoutLoss, y + rise, segment.size, bold, italic, active.fontFamily, (active.horizontalScale ?? 100) / 100), {fill: paint ? rgb(parseInt(paint.slice(0, 2), 16) / 255, parseInt(paint.slice(2, 4), 16) / 255, parseInt(paint.slice(4, 6), 16) / 255) : color, fillRule: "evenodd"});
                  const advance = (rotation ? docxRotationAdvance(segment.text, {...active, size: segment.size, horizontalScale: 100, characterSpacing: 0}) : !block.pagePosition && active?.verticalAlign ? docxFitWidth(segment.text, layoutSize * segment.size / paintSize, bold, !!italic, active.fontFamily) : font.widthOfTextAtSize(segment.text, segment.size)) * (active?.horizontalScale ?? 100) / 100 + Math.max(0, tracking);
                  if (active?.overline) {
                    const overline = docxSingleOverline(segment.size, bold, !!italic, active.fontFamily, undefined, active.overline === "bold");
                    const double = active.overline === "double" ? docxDoubleOverline(segment.size, bold, !!italic, active.fontFamily) : undefined;
                    for (const offset of double?.offsets ?? [overline.offset]) {
                      const lineY = y + rise + offset;
                      page.drawLine({x1: x, x2: x + advance, y1: lineY, y2: lineY, stroke: textOptions.color, strokeWidth: double?.width ?? overline.width});
                    }
                  }
                  const underline = (active?.underline === 1 || active?.underline === 3) && active.underlineOffset === undefined ? docxSingleUnderline(segment.size, active.bold, !!active.italic, active.fontFamily) : undefined;
                  const underlinePaint = active?.underlineColor ?? paint;
                  if (active?.shadow && (!bodyPaint || active.outline || active.rotation)) page.setContentAst([...page.getContentAst(), ...docxUnderlineShadow(active, x - underlineGap + (endnotePaint && isolatedUnderlines.has(active) ? textOriginOffset : 0), x + (endnotePaint && isolatedUnderlines.has(active) ? textOriginOffset : 0) + advance + (hardBlank ? 0 : Math.min(0, tracking)), y + rise, segment.size, heading ? "1A2647" : "000000")]);
                  if (typeof active?.underline === "number" && (active.underline >= 4 || active.underline === 1 && active.outline)) {
                    const widths = deviceUnderline ? patternUnderlineRanges(segment.text, value => docxFitWidth(value, segment.size, bold, !!italic, active.fontFamily) * (active.horizontalScale ?? 100) / 100) : undefined;
                    const stroke = paint ? rgb(Number.parseInt(paint.slice(0, 2), 16) / 255, Number.parseInt(paint.slice(2, 4), 16) / 255, Number.parseInt(paint.slice(4, 6), 16) / 255) : color;
                    for (const [left, right] of patternUnderlineRanges(segment.text, value => (!block.pagePosition && active.verticalAlign ? docxFitWidth(value, layoutSize * segment.size / paintSize, bold, !!italic, active.fontFamily) : font.widthOfTextAtSize(value, segment.size)) * (active.horizontalScale ?? 100) / 100, tracking)) {
                      if (left || segment.text.startsWith("\u00a0")) finishPatternUnderline();
                      const measured = widths?.next().value;
                      addPatternUnderline(active, x + left, x + right, segment.size, rise, stroke, measured ? measured[1] - measured[0] : right - left);
                    }
                    if (segment.text.endsWith("\u00a0")) finishPatternUnderline();
                  }
                  // Single strikes complete physical words and blanks at the real
                  // portion boundary; other forms retain their in-word scope.
                  const physicalStrike = odtFonts && bodyPaint && active && (active.strike === true
                    || active.start >= limit - word.length && active.end <= limit && (active.strike === "double" || active.strike === "bold"))
                    && !active.autoKerning && !active.strikeWords
                    && !active.characterSpacing && !active.rotation && !active.verticalAlign && !active.smallCaps && !active.emphasis && !wordSpacing;
                  const deviceStrike = physicalStrike || bodyPaint && !!textOriginOffset && !active?.characterSpacing && !active?.rotation
                    && !active?.verticalAlign && !active?.smallCaps && !active?.emphasis && !wordSpacing;
                  const isolatedWords = active?.underline === 3 && isolatedUnderlines.has(active) && !wordSpacing;
                  const rtfWords = rtf && bodyPaint && active?.underline === 3
                    && !active.verticalAlign && !active.characterSpacing && !active.smallCaps && !active.rotation && (active.horizontalScale ?? 100) === 100;
                  // Word decorations follow rounded layout positions; glyphs and strikes keep their own origins.
                  const scriptWords = active?.underline === 3 && active.verticalAlign && (deviceUnderline || isolatedWords);
                  const wordLeft = scriptWords ? portionLeft + Math.round(Math.round(scriptWordLayout * 120) / 6) / 20
                    : isolatedWords || deviceUnderline && active?.underline === 3 ? portionLeft + Math.round((x + layoutLoss - portionLeft) * 20) / 20 : x;
                  const scriptWidth = scriptWords ? docxScriptUnderlineWidth(segment.text, layoutSize * segment.size / paintSize, bold, !!italic, active.fontFamily) * (active.horizontalScale ?? 100) / 100 : 0;
                  if (scriptWords) scriptWordLayout += scriptWidth;
                  // decorationEnd completes a resolved portion inside this word;
                  // styles continuing across whitespace retain their joined span.
                  // PDFWriterImpl truncates its full physical layout width to
                  // 720dpi units. Fit widths and PDF glyph advances remain separate.
                  const strikeWidth = physicalStrike
                    ? docxFitWidth(segment.text, segment.size, bold, !!italic, paintFamily) * (active?.horizontalScale ?? 100) / 100
                    : advance + segmentLayoutLoss;
                  const underlineWidth = hardBlankUnderline ? docxFitWidth(segment.text, segment.size, bold, !!italic, active?.fontFamily) : advance + segmentLayoutLoss;
                  if (deviceStrike && quantizedTracking || scriptWords) {
                    if (decorationStart) { decorationLeft = x; decorationWordLeft = wordLeft; decorationWidth = decorationStrikeWidth = 0; }
                    decorationWidth += scriptWords ? scriptWidth : underlineWidth;
                    decorationStrikeWidth += strikeWidth;
                  }
                  if (rtfWords) {
                    if (decorationStart) {
                      decorationWordLeft = x + layoutLoss;
                      const previous = styles[styleIndex - 1];
                      const leading = previous?.end === offset && previous.spaceExpansion && previous.autoKerning
                        ? runKerning(" ", String.fromCodePoint(segment.text.codePointAt(0)!), previous.bold ?? heading, !!previous.italic, previous.fontFamily) * (previous.size ?? size) : 0;
                      if (!sameDocxRunProperties(rtfWordStyle, active)) {
                        rtfWordOffset = Math.round((decorationWordLeft + leading) * 20) / 20 - decorationWordLeft;
                        rtfWordStyle = active;
                      } else rtfWordOffset += leading;
                    }
                    // Keep the whole logical word, including pairs, while glyph paint
                    // advances independently through its integer PDF widths.
                    decorationWidth = x + advance + layoutLoss + segmentLayoutLoss - decorationWordLeft;
                  } else rtfWordStyle = undefined;
                  // Script doubles join their unrounded layout advances just like singles.
                  const deviceStraightUnderline = rtfWords || (deviceUnderline || active && isolatedUnderlines.has(active) && !wordSpacing) && (active?.underline === 2 && !active.verticalAlign || active?.underline === 3);
                  const doubleUnderline = active?.underline === 2 ? docxDoubleUnderline(segment.size, bold, italic, active.fontFamily) : undefined;
                  if (!deviceStraightUnderline || !quantizedTracking && !scriptWords || end === decorationEnd) {
                    for (const offset of doubleUnderline?.offsets.slice(0, (commonUnderlines.has(active!) || deviceUnderline || isolatedUnderlines.has(active!)) && !wordSpacing ? 1 : 2) ?? (active?.underline && active.underline < 4 && !(active.underline === 1 && active.outline) ? [underline ? -underline.offset : segment.size * (active.underlineOffset ?? -0.1)] : [])) for (const [left, right] of active?.underline === 3 ? wordUnderlineRanges(segment.text, value => (!block.pagePosition && active.verticalAlign ? docxFitWidth(value, layoutSize * segment.size / paintSize, bold, !!italic, active.fontFamily) : font.widthOfTextAtSize(value, segment.size)) * (active.horizontalScale ?? 100) / 100) : [[0, advance + (hardBlank ? 0 : Math.min(0, tracking))]]) {
                      if ((active?.emboss || active?.imprint) && active.underline === 1 && (!bodyPaint || active.rotation)) page.setContentAst([...page.getContentAst(), docxReliefUnderline(x + left! - underlineGap, x + right!, y + rise + offset, underline?.width ?? segment.size * 0.05, active.color ?? (heading ? "1A2647" : "000000"), active.underlineColor, active.imprint ? -0.3 : 0.3)]);
                      else drawUnderline({x1: rtfWords ? Math.round(Math.round((decorationWordLeft + rtfWordOffset) * 120) / 6) / 20 : deviceStraightUnderline && (quantizedTracking || scriptWords) ? active?.underline === 3 ? decorationWordLeft : decorationLeft : wordLeft + left! - underlineGap, x2: hardBlankPortion ? portionLeft + Math.round((x + right! + layoutLoss + segmentLayoutLoss - portionLeft) * 20) / 20 : x + right!, y1: y + rise + offset, y2: y + rise + offset, stroke: underlinePaint ? rgb(Number.parseInt(underlinePaint.slice(0, 2), 16) / 255, Number.parseInt(underlinePaint.slice(2, 4), 16) / 255, Number.parseInt(underlinePaint.slice(4, 6), 16) / 255) : color, strokeWidth: underline?.width ?? doubleUnderline?.width ?? segment.size * 0.05}, y + rise, active!, segment.size, localUnderline || rtfWords, rtfWords || deviceStraightUnderline && (quantizedTracking || scriptWords) ? decorationWidth : underlineWidth);
                    }
                  }
                  underlineGap = 0;
                  if (active?.strikeWords && active.strike) {
                    for (const [left, right] of wordUnderlineRanges(segment.text, value => font.widthOfTextAtSize(value, segment.size) * (active.horizontalScale ?? 100) / 100)) {
                      drawStrike(active, x + left, x + right, right - left, segment.size, rise,
                        paint ? rgb(Number.parseInt(paint.slice(0, 2), 16) / 255, Number.parseInt(paint.slice(2, 4), 16) / 255, Number.parseInt(paint.slice(4, 6), 16) / 255) : color);
                    }
                  } else if (active?.strike && (!deviceStrike || !quantizedTracking || end === decorationEnd)) {
                    drawStrike(active, deviceStrike && quantizedTracking ? decorationLeft : x, x + advance,
                      deviceStrike && quantizedTracking ? decorationWidth : advance + segmentLayoutLoss, segment.size, rise,
                      paint ? rgb(Number.parseInt(paint.slice(0, 2), 16) / 255, Number.parseInt(paint.slice(2, 4), 16) / 255, Number.parseInt(paint.slice(4, 6), 16) / 255) : color,
                      physicalStrike ? quantizedTracking ? decorationStrikeWidth : strikeWidth : undefined);
                  }
                  // Endnote words and spaces share physical font advances;
                  // retain the layout font for decorations and completed portions.
                  x += advance + (endnoteLayout ? paintFont.widthOfTextAtSize(segment.text, segment.size) - font.widthOfTextAtSize(segment.text, segment.size) : 0);
                  layoutLoss += segmentLayoutLoss;
                  if (endnoteLayout) layoutLoss += docxFitWidth(segment.text, segment.size, bold, !!italic, active.fontFamily) - paintFont.widthOfTextAtSize(segment.text, segment.size);
                  // Positive tracking advances the next glyph, but stays outside the border.
                  if (runBox) runBox.right = x + layoutLoss - Math.max(0, tracking);
                }
              }
              if (rotation && rotationPaint) {
                rotationPaint.advance = x - rotationPaint.x;
                const content = rotationContent!, drawing = page.getContentAst();
                content.push({kind: "graphics-group", ops: [
                  {kind: "state-op", operator: "cm", operands: [0, 1, -1, 0, rotationPaint.x + rotation.fontAscent + y, y - rotation.descent - rotationPaint.x].map(value => cosNumber(value))}, ...drawing
                ]});
                page.setContentAst(content); x = rotationPaint.x + rotation.width;
              }
              if (hardPortion) {
                if (hardBlankPortion && hardBlankUnderline) finishJoinedUnderline();
                x = portionLeft + Math.round((x + layoutLoss - portionLeft) * 20) / 20;
                portionLeft = x; odtFontLoss = 0; scriptWordLayout = 0; commentPortionStart = commentLayoutLoss; layoutLoss = 0; trackedGlyphs = undefined;
                previousStyle = undefined;
              }
              if (active && end === active.end) x += active.markerAdvance ?? 0;
              if (link) link.right = bodySelection ? x + layoutLoss + commentLayoutLoss + selectionLoss : x + (rotation ? 0 : textOriginOffset);
              offset = end;
              emitComments(offset, x);
            }
          }
          // Soft-wrap spaces retain their decoration without participating in
          // line measurement and justification.
          if (!block.preformatted && !lastLine && !manualBreaks.has(lineIndex) && !forcedLineEnds.has(lineIndex) && lineWidths[lineIndex]! <= lineWidth(lineIndex === 0)) {
            const gapStart = offset;
            let paintEnd = offset, fitX = lineLeft + lineWidths[lineIndex]!;
            let gapWidth = 0, strikeGapWidth = 0, gapStyleIndex = styleIndex, gapEnd = offset;
            for (; text[gapEnd] === " "; gapEnd++) {
              while (styles[gapStyleIndex] && styles[gapStyleIndex]!.end <= gapEnd) gapStyleIndex++;
              const active = styles[gapStyleIndex] && styles[gapStyleIndex]!.start <= gapEnd ? styles[gapStyleIndex] : undefined;
              const paintSize = docxScript(active?.size ?? size, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis).size;
              const width = bodyPaint && !wordSpacing && (active?.fontFamily === "Arial" || active?.fontFamily === "Times New Roman")
                ? docxFitWidth(" ", paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily)
                : docxRunWidth(" ", paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily, false, 0, bodyPaint);
              gapWidth += Math.max(0, width * (active?.horizontalScale ?? 100) / 100 + Math.min(0, docxCharacterSpacing(active?.characterSpacing, paintSize)));
              strikeGapWidth += Math.max(0, docxCursorWidth(" ", paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily)
                * (active?.horizontalScale ?? 100) / 100 + Math.min(0, docxCharacterSpacing(active?.characterSpacing, paintSize)));
            }
            const emitSpaces = !alignment && bodyPaint
              && x + layoutLoss + gapWidth <= left() + lineIndent(lineIndex === 0) + lineWidth(lineIndex === 0);
            const taggedGap = tagged && writerPageGeometry && !odtFonts && !rtf && !alignment && bodyPaint && !emitSpaces
              && gapEnd > gapStart && text[gapEnd] !== "\u2060" && text[gapEnd] !== "\ufeff";
            if (taggedGap) { taggedSpaceX = fitX; taggedSpaceStyle = styles[paintStyleIndex]; }
            // Consume the source blank, but omit its PDF text and decorations
            // when the following no-break portion turns it into a Writer hole.
            if (emitSpaces && (text[gapEnd] === "\u2060" || text[gapEnd] === "\ufeff")) offset = gapEnd;
            const borderGapFits = runBox && x + layoutLoss + gapWidth + runBox.border.width + runBox.border.space <= left() + lineIndent(lineIndex === 0) + lineWidth(lineIndex === 0);
            let backgroundX = x + layoutLoss, spaceX = x, spacePortionX = x, spacePortionStart = offset;
            while (text[offset] === " ") {
              while (styles[styleIndex] && styles[styleIndex]!.end <= offset) styleIndex++;
              const active = styles[styleIndex] && styles[styleIndex]!.start <= offset ? styles[styleIndex] : undefined;
              if (joinedStrike && !sameDocxRunProperties(joinedStrike.style, active)) finishStrike();
              if (joinedUnderline && !sameDocxRunProperties(joinedUnderline.style, active)) finishJoinedUnderline();
              const {size: paintSize, baselineRise} = docxScript(active?.size ?? size, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis);
              const rise = textRise(active) + (active?.baselineRise ?? baselineRise);
              const width = docxRunWidth(" ", paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily, false, 0, bodyPaint);
              const fitSpaceWidth = (bodyPaint && !wordSpacing && (active?.fontFamily === "Arial" || active?.fontFamily === "Times New Roman") ? docxFitWidth(" ", paintSize, active?.bold ?? heading, !!active?.italic, active?.fontFamily) : width) * (active?.horizontalScale ?? 100) / 100;
              const physicalWidth = Math.max(0, fitSpaceWidth + Math.min(0, docxCharacterSpacing(active?.characterSpacing, paintSize)));
              if (!emitSpaces && offset === paintEnd && (offset === gapStart || offset === active?.start) && !alignment && bodyPaint
                && text[gapEnd] !== "\u2060" && text[gapEnd] !== "\ufeff") {
                const preceding = styles[offset === gapStart ? paintStyleIndex : styleIndex - 1];
                if (!sameDocxRunProperties(preceding, active) || preceding?.uri !== active?.uri) {
                  let portionEnd = Math.min(gapEnd, active?.end ?? styles[styleIndex]?.start ?? gapEnd);
                  for (let index = styleIndex + 1; portionEnd < gapEnd && styles[index]?.start === portionEnd; index++) {
                    if (!sameDocxRunProperties(active, styles[index]) || active?.uri !== styles[index]?.uri) break;
                    portionEnd = Math.min(gapEnd, styles[index]!.end);
                  }
                  const portionWidth = Math.max(0, fitSpaceWidth * (portionEnd - offset)
                    + Math.min(0, docxFitSpacing(active?.characterSpacing, paintSize)) * (portionEnd - offset - 1));
                  fitX = Math.round(fitX * 20) / 20;
                  paintEnd = fitX + portionWidth <= left() + lineIndent(lineIndex === 0) + lineWidth(lineIndex === 0)
                    ? portionEnd : fitX + fitSpaceWidth <= left() + lineIndent(lineIndex === 0) + lineWidth(lineIndex === 0) ? offset + 1 : offset;
                  fitX += paintEnd === portionEnd ? portionWidth : fitSpaceWidth;
                }
              }
              if ((emitSpaces || offset < paintEnd) && !active?.math && !active?.image) {
                const paint = active?.color;
                const spaceColor = paint ? rgb(parseInt(paint.slice(0, 2), 16) / 255, parseInt(paint.slice(2, 4), 16) / 255, parseInt(paint.slice(4, 6), 16) / 255) : color;
                const paintFamily = odtFonts && active?.fontFamily === "Times-Roman" && active.sourceFontFamily?.toLowerCase() === "times new roman"
                  ? "Times New Roman" : active?.fontFamily;
                const font = runFont(paintFamily, active?.bold ?? heading, active?.italic, " ", bodyPaint);
                if (bodySelection && selectionUri !== active?.uri) {
                  const cursor = spaceX + layoutLoss + commentLayoutLoss + selectionLoss;
                  selectionLoss += Math.round(cursor * 20) / 20 - cursor;
                  selectionUri = active?.uri;
                }
                if (link?.uri !== active?.uri) finishLink();
                if (active?.uri && !link) link = {uri: active.uri, left: bodySelection ? spaceX + layoutLoss + commentLayoutLoss + selectionLoss : spaceX + textOriginOffset, right: spaceX};
                if (tags && link && !link.uri.startsWith("#") && linkStart === undefined) linkStart = tags.beginLink(page);
                const paintX = spaceX + textOriginOffset + (active?.rotation ? 0 : bodyGlyphOriginOffset);
                paintText(" ", {x: paintX, y: y + rise, size: paintSize, font, color: spaceColor});
                if (active?.horizontalScale !== undefined && active.horizontalScale !== 100) {
                  const scale = active.horizontalScale / 100, content = page.getContentAst(), drawing = content.pop()!;
                  content.push({kind: "graphics-group", ops: [
                    {kind: "state-op", operator: "cm", operands: [scale, 0, 0, 1, paintX * (1 - scale), 0].map(value => cosNumber(value))}, drawing
                  ]});
                  page.setContentAst(content);
                }
                // Writer fits the complete gap with physical advances before PDF
                // rounding. Emitted Courier blanks can still overflow that edge.
                if (lineWidths[lineIndex]! + strikeGapWidth <= lineWidth(lineIndex === 0)
                  && odtFonts && active?.strike === true && !active.strikeWords && !active.characterSpacing
                  && !active.autoKerning && !active.rotation && !active.verticalAlign && !active.smallCaps && !active.emphasis && !wordSpacing) {
                  drawStrike(active, x, x + width, width, paintSize, rise, spaceColor,
                    docxFitWidth(" ", paintSize, active.bold ?? heading, !!active.italic, paintFamily) * (active.horizontalScale ?? 100) / 100);
                }
                const tracking = docxCharacterSpacing(active?.characterSpacing, paintSize);
                const following = active && offset + 1 < active.end ? active : styles[styleIndex + (active ? 1 : 0)];
                // A completed style/URI portion has no outgoing negative
                // tracking; same-portion blanks retain their internal spacing.
                spaceX += font.widthOfTextAtSize(" ", paintSize) * (active?.horizontalScale ?? 100) / 100 + tracking;
                if (!sameDocxRunProperties(active, following) || active?.uri !== following?.uri) {
                  const spaces = offset + 1 - spacePortionStart;
                  if (emitSpaces && tracking < 0) spaceX = spacePortionX + Math.round(Math.max(0,
                    fitSpaceWidth * spaces + docxFitSpacing(active?.characterSpacing, paintSize) * (spaces - 1)) * 20) / 20;
                  spacePortionX = spaceX;
                  spacePortionStart = offset + 1;
                }
                if (taggedGap) { taggedSpaceX = fitX; taggedSpaceStyle = active; }
                if (link) link.right = bodySelection ? spaceX + layoutLoss + commentLayoutLoss + selectionLoss : spaceX + textOriginOffset;
              }
              if (active?.highlight && !active.math && !active.image) {
                const portionSize = active.escapementSize ?? active.size ?? size;
                const portionRise = active.position !== undefined || active.escapementSize !== undefined || active.verticalAlign ? 0 : rise;
                const {ascent, descent: portionDescent} = active.position === undefined ? docxHighlightMetrics(portionSize, active.bold ?? heading, !!active.italic, active.fontFamily)
                  : docxPosition(active.position, portionSize, active.bold ?? heading, !!active.italic, active.fontFamily);
                const descent = portionDescent - (active.position === undefined ? 0 : 0.05);
                if (backgroundX + physicalWidth <= left() + lineIndent(lineIndex === 0) + lineWidth(lineIndex === 0)) fillBackground(backgroundX, y + portionRise - descent, physicalWidth, ascent + descent, active, portionSize);
              }
              if (active?.overline) {
                const overline = docxSingleOverline(paintSize, active.bold, active.italic, active.fontFamily, undefined, active.overline === "bold");
                const double = active.overline === "double" ? docxDoubleOverline(paintSize, active.bold, active.italic, active.fontFamily) : undefined;
                const paint = active.color;
                for (const offset of double?.offsets ?? [overline.offset]) {
                  const lineY = y + rise + offset;
                  page.drawLine({x1: x, x2: x + width, y1: lineY, y2: lineY, strokeWidth: double?.width ?? overline.width,
                    stroke: paint ? rgb(parseInt(paint.slice(0, 2), 16) / 255, parseInt(paint.slice(2, 4), 16) / 255, parseInt(paint.slice(4, 6), 16) / 255) : color});
                }
              }
              const paint = active?.underlineColor ?? active?.color;
              const stroke = paint ? rgb(parseInt(paint.slice(0, 2), 16) / 255, parseInt(paint.slice(2, 4), 16) / 255, parseInt(paint.slice(4, 6), 16) / 255) : color;
              if (typeof active?.underline === "number" && (active.underline >= 4 || active.underline === 1 && active.outline)) {
                const tracking = Math.min(0, docxCharacterSpacing(active.characterSpacing, paintSize));
                addPatternUnderline(active, x + tracking, x + width + tracking, paintSize, rise, stroke);
              }
              const underlineLeft = x + (paintStyleIndex === styleIndex ? Math.min(0, docxCharacterSpacing(active?.characterSpacing, paintSize)) : 0);
              if (active?.shadow && (!bodyPaint || active.outline || active.rotation)) page.setContentAst([...page.getContentAst(), ...docxUnderlineShadow(active, underlineLeft, x + width + Math.min(0, docxCharacterSpacing(active.characterSpacing, paintSize)), y + rise, paintSize, heading ? "1A2647" : "000000")]);
              const single = active?.underline === 1 && active.underlineOffset === undefined ? docxSingleUnderline(paintSize, active.bold, !!active.italic, active.fontFamily) : undefined;
              const double = active?.underline === 2 ? docxDoubleUnderline(paintSize, active.bold, !!active.italic, active.fontFamily) : undefined;
              for (const shift of double?.offsets.slice(0, (commonUnderlines.has(active!) || deviceUnderline || isolatedUnderlines.has(active!)) && !wordSpacing ? 1 : 2) ?? (active?.underline === 1 && !active.outline ? [single ? -single.offset : paintSize * (active.underlineOffset ?? -0.1)] : [])) {
                if ((active?.emboss || active?.imprint) && active.underline === 1 && (!bodyPaint || active.rotation)) page.setContentAst([...page.getContentAst(), docxReliefUnderline(underlineLeft, x + width + Math.min(0, docxCharacterSpacing(active.characterSpacing, paintSize)), y + rise + shift, single?.width ?? paintSize * 0.05, active.color ?? (heading ? "1A2647" : "000000"), active.underlineColor, active.imprint ? -0.3 : 0.3)]);
                else drawUnderline({x1: underlineLeft, x2: x + width + Math.min(0, docxCharacterSpacing(active?.characterSpacing, paintSize)), y1: y + rise + shift, y2: y + rise + shift, stroke, strokeWidth: single?.width ?? double?.width ?? paintSize * 0.05}, y + rise, active!, paintSize, localUnderline);
              }
              if (runBox && borderGapFits && sameRunBorder(runBox.border, active?.border)) {
                runBox.right = backgroundX + physicalWidth;
              }
              x += width;
              backgroundX += physicalWidth;
              offset++;
            }
            if (paintEnd === gapEnd) taggedSpaceX = undefined;
          }
          emitComments(end, x);
          finishRunBorder();
          finishStrike();
          finishJoinedUnderline();
          finishPatternUnderline();
          if (link && link.uri === continuationUri) link.right = Math.round((left() + contentWidth()) * 20) / 20 + (bodySelection ? 0 : 0.057);
          finishLink();
        }
        if (!line && bodySelection && continuationUri) {
          // Proportional leading belongs above subsequent selection boxes;
          // the first empty line selects only its natural font height.
          const top = y + ascent + baselineOffset + (lineIndex ? leading : 0);
          addBodyLink({uri: continuationUri, rect: [
            Math.round(left() * 20) / 20 - 0.007, Math.round((top - advance + (lineIndex ? 0 : leading)) * 20) / 20,
            Math.round((left() + contentWidth()) * 20) / 20 + 0.057, Math.round(top * 20) / 20
          ]});
        }
        if (taggedSpaceX !== undefined) {
          // The tag-only hole follows the retained physical portion, excluding
          // terminal negative tracking. It owns no authored link or decoration.
          const active = taggedSpaceStyle;
          const script = docxScript(active?.size ?? size, active?.verticalAlign, active?.bold ?? heading, !!active?.italic, active?.fontFamily, active?.emphasis);
          const x = Math.round((taggedSpaceX - Math.min(0, docxFitSpacing(active?.characterSpacing, script.size))) * 20) / 20 + glyphOriginOffset;
          const paint = active?.color, scale = (active?.horizontalScale ?? 100) / 100;
          page.drawText(" ", {x, y: y + textRise(active) + (active?.baselineRise ?? script.baselineRise), size: script.size,
            font: runFont(active?.fontFamily, active?.bold ?? heading, active?.italic, " ", bodyFit),
            color: paint ? rgb(parseInt(paint.slice(0, 2), 16) / 255, parseInt(paint.slice(2, 4), 16) / 255, parseInt(paint.slice(4, 6), 16) / 255) : color});
          if (scale !== 1) {
            const content = page.getContentAst(), drawing = content.pop()!;
            content.push({kind: "graphics-group", ops: [
              {kind: "state-op", operator: "cm", operands: [scale, 0, 0, 1, x * (1 - scale), 0].map(value => cosNumber(value))}, drawing
            ]});
            page.setContentAst(content);
          }
        }
        tags?.add(page, blockIndex, block.outline?.level ?? (heading ? 1 : 0), contentStart);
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
          const right = Math.round((left() + contentWidth() - (block.indent?.right ?? 0)) * 20);
          const borderRight = (2 * Math.floor((right - 1) / 2) + 1) / 20;
          const borderLeft = left() + (block.indent?.left ?? 0);
          const stroke = rgb(parseInt(border.color.slice(0, 2), 16) / 255, parseInt(border.color.slice(2, 4), 16) / 255, parseInt(border.color.slice(4, 6), 16) / 255);
          const borderPage = page;
          const drawBottom = () => {
            if (border.style === "dotted" || border.style === "dashed") {
              const content = borderPage.getContentAst();
              content.push({kind: "graphics-group", ops: [
                {kind: "state-op", operator: "RG", operands: [stroke.r, stroke.g, stroke.b].map(value => cosNumber(value))},
                {kind: "state-op", operator: "w", operands: [cosNumber(border.strokeWidth)]},
                {kind: "state-op", operator: "J", operands: [cosNumber(0)]},
                // Writer's patterns use fixed point lengths and start at the right edge.
                {kind: "state-op", operator: "d", operands: [{kind: "array", items: (border.style === "dotted" ? [0.5, 1] : [8, 2.5]).map(value => cosNumber(value))}, cosNumber(0)]},
                {kind: "path-op", paint: "S", segments: [
                  {kind: "move", x: borderRight, y: borderY}, {kind: "line", x: borderLeft, y: borderY}
                ]}
              ]});
              borderPage.setContentAst(content);
            } else if (border.style === "double") {
              for (const offset of border.strokeOffsets)
                borderPage.drawLine({x1: borderRight, x2: borderLeft, y1: borderY + offset, y2: borderY + offset, strokeWidth: border.strokeWidth, stroke});
            } else borderPage.drawLine({x1: borderLeft, x2: borderRight, y1: borderY, y2: borderY, strokeWidth: border.strokeWidth, stroke});
          };
          if (joinNext) paintBottom = drawBottom;
          else drawBottom();
        }
        previousLeading = grid || spacingRule?.rule === "auto" ? advance - docxLineAdvance(natural, undefined) : 0;
        y -= advance - extraAbove - baselineOffset + borderHeight + bottomInset;
      }
      finishJoinedLink();
      // Keep only the preceding paragraph until the next line has a page.
      // A page break closes its box; a joined boundary extends both sides.
      if (!measuring && joinNext) {
        const bottom = docxParagraphBorderPaint(block.bottomBorder);
        pendingParagraphBorder = {page, column, bottom: paragraphBottom, finish(joined, nextTop) {
          if (!joined) paintBottom?.();
          for (const paint of pendingSides) paint(joined, nextTop);
          for (const border of sideBorders.values()) {
            if (border.page === this.page) border.line = {...border.line, y2: joined ? nextTop ?? border.line.y2 : border.line.y2 - (bottom ? bottom.space + bottom.width : 0)};
            border.page.drawLine(border.line);
          }
        }};
      } else for (const border of sideBorders.values()) border.page.drawLine(border.line);
      if (measuring) {
        if (stories?.balanceColumns && balanceLines.length > balanceFirst && (balanceHeads.get(sectionIndex) ?? 0) >= 0) {
          balanceLines.at(-1)!.next = balanceHeads.get(sectionIndex) ?? 0;
          balanceHeads.set(sectionIndex, balanceFirst);
        }
        const nextSize = blocks[blockIndex + 1]?.pageSize;
        const next = !nextSize || sameDocxPageSize(nextSize, currentSize) ? keeps.get(blockIndex + 1) : undefined;
        if (block.keepNext && next !== undefined) measuredNeed = Math.max(measuredNeed,
          measuredHeight + (addParaTableSpacing
            ? (spacing.after ?? (heading ? 4 : 5)) + (paragraphSpacing(blockIndex + 1).before ?? 0)
            : Math.max(spacing.after ?? (heading ? 4 : 5), paragraphSpacing(blockIndex + 1).before ?? 0)) + next);
        keeps.set(blockIndex, measuredNeed + (block.footnotes?.length ? footnoteHeight(block.footnotes) + 10 : 0));
        continue;
      }
      previousAfter = spacing.after ?? (heading ? 4 : 5);
      y -= previousAfter;
      if (block.textFrame) {
        textFrameY = y;
        y = flowY; previousAfter = flowAfter; previousLeading = flowLeading; textFrameArea = undefined;
      }
      // The following paragraph's top margin adds to the graphic paragraph gap.
      if (graphicOnly) previousAfter = 0;
    } else if (block.kind === "table" && block.rows) {
      const cellPadding = block.htmlCellPadding ?? 6;
      // Row boxes start at the content edge; y retains the surrounding
      // paragraph baseline convention, including after the table and page breaks.
      const tableTopInset = layout.baselineInset;
      const rowClearance = block.htmlCellPadding === undefined ? 6 : -tableTopInset;
      const columnWidths = block.htmlAutoWidth ? htmlTableWidths(undefined, block.rows, block.cellStyles ?? [], cellPadding, contentWidth(), block.cellParagraphs, block.htmlLayoutBorder, block.htmlCellSpacing) : block.columnWidths;
      const colCount = Math.max(1, ...block.rows.map((row, index) => block.cellColSpans?.[index]?.reduce((sum, span) => sum + span, 0) ?? row.length));
      const tableWidth = columnWidths?.reduce((sum, width) => sum + width, 0) ?? contentWidth();
      const colWidth = tableWidth / colCount;
      const cellWidths = block.rows.map((row, index) => {
        let column = 0;
        return row.map((_, cell) => {
          const span = block.cellColSpans?.[index]?.[cell] ?? 1;
          const width = columnWidths?.slice(column, column + span).reduce((sum, width) => sum + width, 0) ?? colWidth * span;
          column += span;
          return width;
        });
      });
      const cellParagraphs = block.rows.map((row, rowIndex) => row.map((text, column) => {
        const paragraphs: NonNullable<DocBlock["cellParagraphs"]>[number][number] = block.cellParagraphs?.[rowIndex]?.[column]?.length
          ? block.cellParagraphs[rowIndex]![column]!
          : [{left: 0, top: 0, text, styles: block.cellStyles?.[rowIndex]?.[column] ?? [], margins: [cellPadding, cellPadding],
            ...(block.cellDirections?.[rowIndex]?.[column] ? {lineSpacing: {line: 240, rule: "auto" as const}} : {})}];
        let extraTop = 0;
        const flow = new DocxCellRows();
        return paragraphs.flatMap((paragraph, paragraphIndex) => {
          if (paragraph.boundary) {
            flow.boundary(paragraph.boundary);
            return paragraph.boundary.kind === "endRow" ? [{...paragraph, top: flow.height, height: 0, continuation: true}] : [];
          }
          const context = paragraph.spacingContext;
          const before = context?.enabled && paragraphs[paragraphIndex - 1]?.spacingContext?.style === context.style ? 0 : paragraph.before;
          const after = context?.enabled && paragraphs[paragraphIndex + 1]?.spacingContext?.style === context.style ? 0 : paragraph.after;
          if (paragraph.image) {
            const margins = paragraph.image.margins;
            const scale = Math.min(1, Math.max(1, cellWidths[rowIndex]![column]! - cellPadding * 2 - (margins?.left ?? 0) - (margins?.right ?? 0)) / paragraph.image.width);
            const image = {...paragraph.image, width: paragraph.image.width * scale, height: paragraph.image.height * scale};
            // Adjacent images share their paragraph; apply its after-spacing to following text.
            const top = flow.top + (paragraph.before ?? 0) + (margins?.top ?? 0);
            extraTop += image.height - paragraph.image.height + (margins?.top ?? 0) + (margins?.bottom ?? 0);
            flow.top = top + image.height + (margins?.bottom ?? 0);
            // Bare graphics keep the interparagraph gap without adding a terminal margin.
            flow.after = paragraph.after ?? 283 / 20;
            return [{...paragraph, top, image}];
          }
          if (!paragraph.margins) return [paragraph];
          const vertical = block.cellVerticals?.[rowIndex]?.[column];
          const available = Math.max(1, block.cellDirections?.[rowIndex]?.[column]
            ? (block.exactRowHeights?.[rowIndex] ?? Infinity) / 20 - (vertical?.top ?? cellPadding) - (vertical?.bottom ?? cellPadding)
            : paragraph.nested ? cellWidths[rowIndex]![column]! * paragraph.nested - cellPadding * 2 : cellWidths[rowIndex]![column]! - (paragraph.margins[0] + paragraph.margins[1]));
          for (const style of paragraph.styles) if (style.image) {
            const image = style.image;
            const scale = Math.min(1, Math.max(1, available - (image.margins?.left ?? 0) - (image.margins?.right ?? 0)) / image.width);
            if (scale < 1) style.image = {...image, width: image.width * scale, height: image.height * scale};
          }
          const byteOffsets: number[] = [];
          let byte = 0, index = 0;
          for (const character of paragraph.text) {
            byteOffsets[index] = byte;
            const point = character.codePointAt(0)!;
            byte += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4; index += character.length;
          }
          byteOffsets[index] = byte;
          const styles = paragraph.styles.map(style => ({...style, start: byteOffsets[Math.max(0, style.start)]!, length: byteOffsets[Math.min(paragraph.text.length, style.end)]! - byteOffsets[Math.max(0, style.start)]!}));
          const bidi = paragraph.nested ? undefined : docxBidiText(paragraph.text, styles, false, new AbortController().signal, paragraph.direction, undefined, false)
            ?? (bodyTextOriginOffset && !odtFonts ? docxLigatureText(paragraph.text, styles, false, new AbortController().signal) : undefined);
          const lines = new DocxCellLines(available, paragraph.lineSpacing, paragraph.paragraphFontHeight, paragraph.firstLine, paragraph.paragraphMarkMetrics, paragraph.defaultTabStop, paragraph.tabStops, paragraph.paragraphFontSize), spans: ReturnType<DocxCellLines["finish"]>[] = [];
          const tabWidths = new Map<number, ReturnType<typeof docxCellTabWidth>>();
          let position = 0, styleIndex = 0;
          for (const character of paragraph.text) {
            while (paragraph.styles[styleIndex] && paragraph.styles[styleIndex]!.end <= position) styleIndex++;
            const next = paragraph.styles[styleIndex], active = next && next.start <= position ? next : undefined;
            const image = active?.image;
            const display = active?.smallCaps && !active.pageField ? docxDisplayUppercase(character, active.turkishCase) : character;
            const paintSize = (active?.size ?? 10) * (display !== character ? 0.8 : 1);
            // Neutral fallback spaces affect width, not the occupied script line band.
            const shapedFont = character.trim() ? bidi?.fontAt(byteOffsets[position]!) : undefined;
            const advance = bidi ? bidi.widthAt(byteOffsets[position]!) : image ? image.width + (image.margins?.left ?? 0) + (image.margins?.right ?? 0) : docxRunWidth(display, paintSize, !!active?.bold, !!active?.italic, active?.fontFamily) * (active?.horizontalScale ?? 100) / 100;
            const tabWidth = character === "\t" && paragraph.tabStops?.some(stop => stop.alignment !== "left") ? docxCellTabWidth(paragraph.text, position + 1, paragraph.styles, styleIndex) : undefined;
            if (tabWidth) tabWidths.set(position, tabWidth);
            spans.push(...lines.add(character, character.length, advance, shapedFont?.size ?? active?.escapementSize ?? active?.size, !!active?.bold, !!active?.italic, active?.fontFamily,
              image ? image.height + (image.margins?.top ?? 0) + (image.margins?.bottom ?? 0) : undefined, active?.position, image || bidi ? 0 : docxCharacterSpacing(active?.characterSpacing, paintSize), image ? 0 : active?.emphasis, image || bidi ? undefined : active?.border, shapedFont?.font, tabWidth?.width, tabWidth?.decimal, active));
            position += character.length;
          }
          spans.push(lines.finish());
          flow.top += Math.max(flow.after, before ?? 0);
          const minimumCellHeight = paragraph.lineSpacing && paragraphIndex === paragraphs.length - 1 && (paragraph.after ?? 0) > 0
            ? flow.top + paragraph.after! : undefined;
          const result = spans.map((span, index) => {
            const shaped = bidi?.line(byteOffsets[span.start]!, byteOffsets[span.end]!, available - span.left);
            const comments = paragraph.comments?.filter(comment => (index === 0 || comment.offset > spans[index - 1]!.end) && (index === spans.length - 1 || comment.offset <= span.end))
              .map(comment => ({...comment, offset: Math.max(0, Math.min(span.end, comment.offset) - span.start), x: shaped?.anchor(byteOffsets[Math.max(span.start, Math.min(span.end, comment.offset))]!)}));
            const top = (paragraph.lineSpacing ? flow.top : paragraph.top + extraTop) + span.top;
            let height = span.height + (paragraph.lineSpacing && index === spans.length - 1 ? after ?? 0 : 0);
            if (paragraph.nested && index === spans.length - 1) height = Math.round((top + height) * 20) / 20 - top;
            return {...paragraph, comments, shaped, tabWidth: (offset: number) => tabWidths.get(span.start + offset), tabOffset: span.left, minimumCellHeight, continuation: index > 0,
            inset: paragraph.nested ? cellPadding + paragraph.left * (cellWidths[rowIndex]![column]! - cellPadding * 2) + span.left : paragraph.margins![0] + span.left + (paragraph.alignment ? docxCellAlignmentOffset(available - span.left, paragraph.alignment === "center", shaped?.width ?? span.width, shaped ? NaN : span.alignmentWidth) : 0),
            top, height, text: paragraph.text.slice(span.start, span.end),
            styles: paragraph.styles.filter(style => style.end > span.start && style.start < span.end).map(style => ({...style, start: style.start - span.start, end: style.end - span.start}))};
          });
          extraTop += lines.height - 15;
          flow.height = Math.max(flow.height, flow.top + lines.height + (after ?? 0));
          flow.top += lines.paragraphAdvance;
          flow.after = after ?? 0;
          return result;
        });
      }));
      const cellHeights = block.rows.map((row, rIdx) => row.map((text, cIdx) => {
        let height = cellParagraphs[rIdx]![cIdx]!.some(paragraph => paragraph.lineSpacing) ? 0 : 10;
        for (const paragraph of cellParagraphs[rIdx]![cIdx]!) {
          if (paragraph.image) { height = Math.max(height, paragraph.top + paragraph.image.height + (paragraph.image.margins?.bottom ?? 0) + (paragraph.after ?? 0)); continue; }
          const size = paragraph.styles.reduce((size, style) => Math.max(size, style.size ?? 10), 10);
          height = Math.max(height, paragraph.top + (paragraph.height ?? 10 + (size - 10) * 0.5));
        }
        if (!block.cellDirections?.[rIdx]?.[cIdx]) return height;
        const styles = block.cellStyles?.[rIdx]?.[cIdx] ?? [];
        let length = 0, offset = 0, styleIndex = 0;
        for (const character of text) {
          while (styles[styleIndex] && styles[styleIndex]!.end <= offset) styleIndex++;
          const next = styles[styleIndex], active = next && next.start <= offset ? next : undefined;
          const display = active?.smallCaps && !active.pageField ? docxDisplayUppercase(character, active.turkishCase) : character;
          const size = (active?.size ?? 10) * (display !== character ? 0.8 : 1);
          length += docxRunWidth(display, size, !!active?.bold, !!active?.italic, active?.fontFamily, false, active?.characterSpacing);
          offset += character.length;
        }
        return Math.max(height, length);
      }));
      const rowHeights = cellHeights.map((row, rIdx) => {
        const exact = block.exactRowHeights?.[rIdx];
        if (exact !== undefined) return exact / 20;
        return row.reduce((height, contentHeight, cIdx) => {
          const vertical = block.cellVerticals?.[rIdx]?.[cIdx];
          return Math.max(height, contentHeight + (vertical?.top ?? cellPadding) + (vertical?.bottom ?? cellPadding));
        }, (block.minimumRowHeights?.[rIdx] ?? 0) / 20);
      });
      if (stories?.columnGap !== undefined && (tableWidth > contentWidth() + 0.001 ||
          y - rowHeights.reduce((sum, height) => sum + height, 0) - rowClearance < layout.bottom))
        throw new Error("Unsupported DOCX columns: table does not fit in the current column");
      const rowHeight = (row: number) => rowHeights[row]!;
      const headerRows = block.headerRows ?? 0;
      let headerHeight = 0;
      for (let header = 0; header < headerRows; header++) headerHeight += rowHeight(header);
      if (headerRows) {
        const needed = headerHeight + (headerRows < block.rows.length ? rowHeight(headerRows) : 0) + 6;
        if (layout.top - needed < layout.bottom) throw new Error("Unsupported table headers: do not fit on page with a data row");
        ensureSpace(needed);
      }
      let tablePage: typeof page | undefined, tableStart = 0;
      const borderOrigins: number[] = [];
      const drawRow = (rIdx: number, first: boolean, last: boolean) => {
        if (tablePage !== page) {
          if (tablePage) tags?.wrap(tablePage, "Table", tableStart);
          tablePage = page; tableStart = tags ? page.getContentAst().length : 0;
        }
        const rowStart = tags ? page.getContentAst().length : 0;
        const row = block.rows![rIdx]!;
        const height = rowHeight(rIdx);
        const exact = block.exactRowHeights?.[rIdx] !== undefined;
        const rowTop = y + tableTopInset;
        const rowBottom = rowTop - height;
        const tableLeft = left() + (block.tableIndent ?? 0);
        let fillX = tableLeft + (block.bidiVisual ? tableWidth : 0);
        block.cellFills?.[rIdx]?.forEach((fill, cIdx) => {
          const width = cellWidths[rIdx]![cIdx]!;
          if (block.bidiVisual) fillX -= width;
          if (fill) page.drawRect({x: fillX, y: rowBottom, width, height: height,
            fill: rgb(Number.parseInt(fill.slice(0, 2), 16) / 255, Number.parseInt(fill.slice(2, 4), 16) / 255, Number.parseInt(fill.slice(4, 6), 16) / 255)});
          if (!block.bidiVisual) fillX += width;
        });
        if (block.htmlBorder) {
          for (const line of htmlTableBorderLines(block.htmlBorder, tableLeft, rowTop, tableWidth, height, colCount, first, last, columnWidths)) page.drawLine(line);
        } else if (block.borders) {
          for (const line of docxTableBorderLines(block.borders, tableLeft, rowTop, tableWidth, height, colCount, first, last, columnWidths, borderOrigins, block.cellBorders?.[rIdx], first ? undefined : block.cellBorders?.[rIdx - 1], block.bidiVisual, last ? undefined : block.cellBorders?.[rIdx + 1])) {
            const content = page.getContentAst();
            content.push({kind: "graphics-group", ops: [
              {kind: "state-op", operator: "RG", operands: [line.stroke.r, line.stroke.g, line.stroke.b].map(value => cosNumber(value))},
              {kind: "state-op", operator: "w", operands: [cosNumber(line.strokeWidth)]},
              {kind: "state-op", operator: "J", operands: [cosNumber(0)]},
              {kind: "state-op", operator: "d", operands: [{kind: "array", items: line.dashArray.map(value => cosNumber(value))}, cosNumber(line.dashPhase)]},
              {kind: "path-op", paint: "S", segments: [{kind: "move", x: line.x1, y: line.y1}, {kind: "line", x: line.x2, y: line.y2}]}
            ]});
            page.setContentAst(content);
          }
        } else if (rIdx === 0) {
          page.drawRect({
            x: tableLeft,
            y: rowBottom,
            width: tableWidth,
            height,
            stroke: rgb(0.5, 0.55, 0.62),
            strokeWidth: 0.75
          });
        } else {
          page.drawRect({
            x: tableLeft,
            y: rowBottom,
            width: tableWidth,
            height,
            stroke: rgb(0.7, 0.72, 0.75),
            strokeWidth: 0.5
          });
        }
        let cellX = tableLeft + (block.bidiVisual ? tableWidth : 0);
        row.forEach((cellText, cIdx) => {
          const cellWidth = cellWidths[rIdx]![cIdx]!;
          if (block.bidiVisual) cellX -= cellWidth;
          if (cIdx > 0 && !block.borders) {
            page.drawLine({
              x1: cellX,
              y1: rowBottom,
              x2: cellX,
              y2: rowTop,
              stroke: rgb(0.7, 0.72, 0.75),
              strokeWidth: 0.5
            });
          }
          const cellStart = tags ? page.getContentAst().length : 0;
          const vertical = block.cellVerticals?.[rIdx]?.[cIdx];
          const undersized = exact && cellHeights[rIdx]![cIdx]! > Math.max(0, height - (vertical?.top ?? cellPadding) - (vertical?.bottom ?? cellPadding));
          const offsetY = vertical ? docxCellVerticalOffset(vertical, height, cellHeights[rIdx]![cIdx]!) : cellPadding - 6;
          const paragraphs = cellParagraphs[rIdx]![cIdx]!;
          const direction = block.cellDirections?.[rIdx]?.[cIdx];
          const offsetX = direction && vertical ? docxCellVerticalOffset(vertical, cellWidth,
            paragraphs.reduce((extent, paragraph) => Math.max(extent, paragraph.top + (paragraph.height ?? 10)), 0), direction) : 0;
          const contents = paragraphs?.length ? paragraphs : [{tabWidth: undefined, tabStops: undefined, defaultTabStop: undefined, tabOffset: undefined, shaped: undefined, left: 0, top: undefined, continuation: false, inset: undefined, image: undefined, text: cellText, styles: block.cellStyles?.[rIdx]?.[cIdx] ?? []}];
          for (const paragraph of contents) {
          if (exact && !direction && "minimumCellHeight" in paragraph && typeof paragraph.minimumCellHeight === "number" &&
            Math.round((height - (vertical?.top ?? cellPadding) - (vertical?.bottom ?? cellPadding)) * 20) <= Math.round(paragraph.minimumCellHeight * 20)) continue;
          const paragraphStart = tags ? page.getContentAst().length : 0;
          if (paragraph.image) {
            const image = paragraph.image;
            page.drawImage(doc.embedPng(image.bytes), {x: cellX + cellPadding + (image.margins?.left ?? 0), y: rowTop - 6 - paragraph.top! - offsetY - image.height + bitmapOriginOffset,
              width: image.width, height: image.height});
            tags?.add(page, --cellBlock, "Figure", paragraphStart);
            continue;
          }
          const textOriginOffset = !direction && (!("direction" in paragraph) || paragraph.direction !== "rtl") ? bodyTextOriginOffset : 0;
          const cellText = paragraph.text, styles = paragraph.styles;
          let offset = 0, styleIndex = 0, x = direction ? 0 : cellX + (paragraph.inset ?? cellPadding + paragraph.left * (cellWidth - cellPadding * 2)), draws = 0, previousSpacing = 0;
          const cellComments = (exportNotes || notesInMargin) && "comments" in paragraph ? paragraph.comments ?? [] : [];
          let cellCommentIndex = 0;
          const emitCellComments = (end: number, anchor: (offset: number, shapedX?: number) => number, size = 10, bold = false, italic = false, family?: DocxFontFamily) => {
            while (cellComments[cellCommentIndex] && cellComments[cellCommentIndex]!.offset <= end) {
              const comment = cellComments[cellCommentIndex++]!;
              const left = Math.round(anchor(comment.offset, comment.x) * 20) / 20;
              const baseline = rowTop - 16 - (paragraph.top ?? 0) - offsetY;
              const top = Math.round((baseline + docxParagraphAscent(size, bold, italic, family)) * 20) / 20;
              const rect = [left, top - docxFontHeight(size, bold, italic, family), left + 0.05, top];
              if (notesInMargin) {
                const rects = marginRects.get(page) ?? [];
                rects.push(rect); marginRects.set(page, rects);
              }
              if (!exportNotes) continue;
              const annotation = cosDict({Type: cosName("Annot"), Subtype: cosName("Text"), Name: cosName("Comment"), Rect: cosArray(rect.map(value => cosNumber(value)))});
              for (const [key, value] of [["Contents", comment.contents], ["T", comment.author], ["M", comment.date]] as const) {
                if (!value && key === "M") continue;
                const bytes = new Uint8Array(2 + value.length * 2), view = new DataView(bytes.buffer);
                view.setUint16(0, 0xfeff);
                for (let i = 0; i < value.length; i++) view.setUint16(2 + i * 2, value.charCodeAt(i));
                dictSet(annotation, key, cosString(bytes));
              }
              const annotations = doc.cos.resolveArray(dictGet(page.pageDict, "Annots")) ?? cosArray([]);
              annotations.items.push(doc.cos.allocateObject(annotation));
              dictSet(page.pageDict, "Annots", annotations);
            }
          };
          const tabOrigin = x - (paragraph.tabOffset ?? 0);
          let tab = paragraph.defaultTabStop === undefined ? -1 : cellText.indexOf("\t");
          let hardBlankAt = cellText.indexOf("\u00a0"), hardHyphenAt = cellText.indexOf("\u2011"), portionWidth = 0, portionFit = 0, commentFit = 0, commentCorrection = 0;
          let previousCharacter = "";
          let paintedX: number | undefined, paintedSize = 0;
          let trackedGlyphs: ReturnType<typeof docxTrackedGlyphs> | undefined, trackedSize = 0, trackedX = 0;
          let previousStyle: typeof styles[number] | undefined;
          let runBox: {border: DocxRunBorder; left: number; right: number; top: number; bottom: number} | undefined;
          const finishCellBorder = () => {
            if (!runBox) return;
            const {border, left, right, top, bottom} = runBox;
            const color = rgb(parseInt(border.color.slice(0, 2), 16) / 255, parseInt(border.color.slice(2, 4), 16) / 255, parseInt(border.color.slice(4, 6), 16) / 255);
            const content = page.getContentAst();
            content.push({kind: "graphics-group", ops: [
              {kind: "state-op", operator: "RG", operands: [color.r, color.g, color.b].map(value => cosNumber(value))},
              {kind: "state-op", operator: "w", operands: [cosNumber(border.style === "double" ? border.width / 3 : border.width)]},
              {kind: "state-op", operator: "J", operands: [cosNumber(0)]},
              {kind: "state-op", operator: "d", operands: [{kind: "array", items: (border.style === "dashed" ? [8, 2.5] : border.style === "dotted" ? [0.5, 1] : []).map(value => cosNumber(value))}, cosNumber(0)]},
              ...Array.from(runBorderLines(border, left, right + border.width + border.space, top, bottom), ([x1, y1, x2, y2]) => ({
                kind: "path-op" as const, paint: "S" as const, segments: [{kind: "move" as const, x: x1, y: y1}, {kind: "line" as const, x: x2, y: y2}]
              }))
            ]});
            page.setContentAst(content); draws++;
            x += border.width + border.space;
            runBox = undefined;
          };
          if (paragraph.shaped) {
            for (const segment of paragraph.shaped.segments ? paragraph.shaped.segments() : [{line: paragraph.shaped, left: 0}])
              drawDocxBidiLine(doc, page, segment.line, x + segment.left, rowTop - 16 - paragraph.top! - offsetY, 10, textOriginOffset);
            emitCellComments(Infinity, (_offset, shapedX) => x + (shapedX ?? 0), styles[0]?.size, styles[0]?.bold, styles[0]?.italic, styles[0]?.fontFamily);
            draws++;
          }
          while (!paragraph.shaped && offset < cellText.length) {
            while (styles[styleIndex] && styles[styleIndex]!.end <= offset) styleIndex++;
            const next = styles[styleIndex], active = next && next.start <= offset ? next : undefined;
            if (!sameDocxRunProperties(previousStyle, active)) {
              // Finish the preceding formatting portion in Writer layout units;
              // equivalent XML runs retain their separate painted endpoint.
              if (!previousStyle?.characterSpacing && Number.isFinite(portionFit)) {
                if (Number.isFinite(commentFit)) commentCorrection += (Math.round(commentFit * 20 + 1e-9) - Math.round(portionFit * 20 + 1e-9)) / 20;
                x += Math.round(portionFit * 20 + 1e-9) / 20 - portionWidth;
              }
              previousCharacter = "";
              portionFit = portionWidth = commentFit = 0; trackedGlyphs = undefined; paintedX = undefined;
            }
            previousStyle = active;
            if (cellText[offset] === "\t" && paragraph.defaultTabStop !== undefined) {
              finishCellBorder();
              const measured = paragraph.tabWidth?.(offset);
              // Complete the layout position so paint rounding cannot reuse the previous stop.
              x = tabOrigin + nextDocxTab(paragraph.tabStops ?? [], Math.round((x - tabOrigin) * 20) / 20, Infinity, measured?.width, measured?.decimal, paragraph.defaultTabStop);
              previousSpacing = 0; previousCharacter = ""; offset++;
              portionFit = portionWidth = commentFit = 0; trackedGlyphs = undefined; paintedX = undefined;
              commentCorrection = 0;
              tab = cellText.indexOf("\t", offset);
              continue;
            }
            const roundHardPortions = !!bodyTextOriginOffset && ((active?.characterSpacing ?? 0) <= 0 || !active?.underline) && !active?.border && !active?.position
              && !active?.smallCaps && !active?.escapementSize && (active?.horizontalScale ?? 100) === 100
              && !active?.autoKerning && !active?.rotation && !active?.pageField && !active?.image && !active?.math;
            if (hardBlankAt >= 0 && hardBlankAt < offset) hardBlankAt = cellText.indexOf("\u00a0", offset);
            if (hardHyphenAt >= 0 && hardHyphenAt < offset) hardHyphenAt = cellText.indexOf("\u2011", offset);
            const hardPortionAt = Math.min(hardBlankAt < 0 ? Infinity : hardBlankAt, hardHyphenAt < 0 || active?.characterSpacing ? Infinity : hardHyphenAt);
            // Negative underlines retain their selection extent; only glyph paint
            // completes hard blanks within that unsplit selection.
            const splitHardPortions = roundHardPortions && (!active?.characterSpacing || !active.underline);
            const hardPortion = splitHardPortions && offset === hardPortionAt;
            if (hardPortion) {
              // Complete the preceding layout portion, not each glyph or XML run.
              if (Number.isFinite(portionFit)) {
                if (Number.isFinite(commentFit)) commentCorrection += (Math.round(commentFit * 20 + 1e-9) - Math.round(portionFit * 20 + 1e-9)) / 20;
                x += Math.round(portionFit * 20 + 1e-9) / 20 - portionWidth;
              }
              portionFit = portionWidth = commentFit = 0; trackedGlyphs = undefined; paintedX = undefined;
            }
            const end = Math.min(cellText.length, active ? active.end : next?.start ?? cellText.length, tab < 0 ? Infinity : tab,
              splitHardPortions ? hardPortionAt + (hardPortion ? 1 : 0) : Infinity);
            const source = active?.pageField ? (active.pageField === "NUMPAGES" ? formatCounter(storyPageCount, active.pageFieldFormat ?? pageNumberFormat) : (writerPageGeometry && active.pageFieldFormat === undefined ? formatDocxCounter : formatCounter)(doc.pageCount + pageNumberOffset, active.pageFieldFormat ?? pageNumberFormat)) : active?.image ? "" : cellText.slice(offset, end);
            for (const {text, size} of active?.smallCaps && !active.pageField ? docxSmallCaps(source, active.size ?? 10, active.turkishCase) : [{text: source, size: active?.size ?? 10}]) {
            // Adapt only the PDF paint text, before selecting its current-face font.
            const value = bodyTextOriginOffset ? text.replaceAll("\u2011", "-") : text;
            const bodyPaint = block.htmlCellPadding !== undefined;
            const integerPaintWidths = bodyPaint || !!bodyTextOriginOffset;
            const font = runFont(active?.fontFamily, active?.bold, active?.italic, value, integerPaintWidths);
            const y = (direction ? -(paragraph.top ?? 0) : paragraph.top !== undefined ? rowTop - 16 - paragraph.top - offsetY : vertical ? rowTop - 16 - offsetY : exact || cellParagraphs?.[rIdx]?.some(cell => cell.length) ? rowTop - 16 : rowBottom + 6) + (active?.baselineRise ?? 0);
            if (!sameRunBorder(runBox?.border, active?.border)) finishCellBorder();
            if (active?.border) {
              const border = active.border, clearance = border.width + border.space;
              const portionSize = active.escapementSize ?? active.size ?? size;
              const positioned = active.position === undefined ? undefined : docxPosition(active.position, portionSize, active.bold, active.italic, active.fontFamily);
              const baseline = y - (positioned || active.escapementSize !== undefined ? active.baselineRise ?? 0 : 0);
              const ascent = positioned?.ascent ?? docxParagraphAscent(portionSize, active.bold, active.italic, active.fontFamily);
              const descent = positioned?.descent ?? docxFontHeight(portionSize, active.bold, active.italic, active.fontFamily) - ascent;
              const top = baseline + ascent + clearance, bottom = baseline - descent - clearance;
              if (!runBox) {
                runBox = {border, left: x, right: x + clearance, top, bottom};
                x += clearance;
              } else { runBox.top = Math.max(runBox.top, top); runBox.bottom = Math.min(runBox.bottom, bottom); }
            }
            if (active?.image) {
              const image = active.image;
              page.drawImage(image.bytes[0] === 137 ? doc.embedPng(image.bytes) : doc.embedJpg(image.bytes), {x: x + (image.margins?.left ?? 0), y: y + (image.margins?.bottom ?? 0) + bitmapOriginOffset, width: image.width, height: image.height});
              if (rtf && !image.crop?.some(value => value !== 0)) {
                const frame = rtfPictureFrame(x + (image.margins?.left ?? 0), y + (image.margins?.bottom ?? 0), image.width, image.height, page.height);
                const nodes = page.getContentAst(), drawing = nodes.pop()!;
                nodes.push({kind: "graphics-group", ops: [{kind: "path-op", segments: [{kind: "rect", ...frame}], paint: "n", clip: "W"}, drawing]});
                page.setContentAst(nodes);
              }
              x += image.width + (image.margins?.left ?? 0) + (image.margins?.right ?? 0);
              offset = end; draws++; paintedX = undefined;
              continue;
            }
            const scale = (active?.horizontalScale ?? 100) / 100;
            const spacing = docxCharacterSpacing(active?.characterSpacing, size);
            const autoKerning = !!bodyTextOriginOffset && !!active?.autoKerning && !active.smallCaps && !active.rotation && !active.escapementSize && !active.pageField;
            const leadingPair = autoKerning ? runKerning(previousCharacter, value[0] ?? "", !!active?.bold, !!active?.italic, active?.fontFamily) * size * scale : 0;
            const leadingTracking = spacing < 0 && previousSpacing === active?.characterSpacing ? docxPortionTracking(previousCharacter, value[0] ?? "", spacing) : 0;
            const advance = docxRunWidth(value, size, !!active?.bold, !!active?.italic, active?.fontFamily, autoKerning, 0, bodyPaint) * scale + docxTextTracking(value, spacing) + leadingTracking + leadingPair;
            // Annotation endpoints do not split or restart a cell's painted portion.
            emitCellComments(end, point => {
              const prefix = value.slice(0, Math.max(0, point - offset));
              // SwTextCursor sums physical portion widths, independently of PDF advances.
              if (roundHardPortions && !active?.characterSpacing && Number.isFinite(commentFit)) return x + commentCorrection + commentFit - portionWidth
                + docxCursorWidth(prefix, size, !!active?.bold, !!active?.italic, active?.fontFamily);
              return x + commentCorrection + docxRunWidth(prefix, size, !!active?.bold, !!active?.italic, active?.fontFamily, autoKerning) * scale
                + docxTextTracking(prefix, spacing) + (prefix ? leadingTracking + leadingPair : 0);
            }, size, active?.bold, active?.italic, active?.fontFamily);
            if (active?.highlight) {
              const portionSize = active.escapementSize ?? size;
              const {ascent, descent} = active.position ? docxPosition(active.position, portionSize, !!active.bold, !!active.italic, active.fontFamily)
                : docxHighlightMetrics(portionSize, !!active.bold, !!active.italic, active.fontFamily);
              const baseline = y - (active.position || active.escapementSize !== undefined ? active.baselineRise ?? 0 : 0);
              page.drawRect({x, y: baseline - descent, width: advance, height: ascent + descent, fill: typeof active.highlight === "string" ? rgb(parseInt(active.highlight.slice(0, 2), 16) / 255, parseInt(active.highlight.slice(2, 4), 16) / 255, parseInt(active.highlight.slice(4, 6), 16) / 255) : rgb(1, 1, 0)});
              draws++;
            }
            const foreground = (active?.emboss || active?.imprint) && (!active.color || active.color === "000000") ? "FFFFFF" : active?.color;
            let reliefStart = page.getContentAst().length;
            const paintCellText = (text: string, characterX: number) => {
              if (active?.shadow && !active.emboss && !active.imprint) {
                const offset = docxShadowOffset(size, !!active.bold, !!active.italic, active.fontFamily);
                const gray = docxShadowColor(active.color ?? "000000");
                const shadowX = characterX + textOriginOffset + offset;
                page.drawText(text, {x: shadowX, y: y - offset, size, font, color: rgb(gray, gray, gray)});
                const content = page.getContentAst(), drawing = content.pop()!;
                // Keep the intended gray at full precision, as in the story painter.
                if (drawing.kind === "graphics-group") for (const [index, op] of drawing.ops.entries())
                  if (op.kind === "state-op" && op.operator === "rg") drawing.ops[index] = {...op, operands: [gray, gray, gray].map(value => ({...cosNumber(value), raw: String(value)}))};
                content.splice(reliefStart++, 0, {kind: "marked-content", tag: "Artifact", properties: cosDict({ActualText: cosString("")}), children: [{kind: "graphics-group", ops: [
                  {kind: "state-op", operator: "cm", operands: [scale, 0, 0, 1, shadowX * (1 - scale), 0].map(value => cosNumber(value))}, drawing
                ]}]});
                page.setContentAst(content); draws++;
              }
              const textOptions = {x: characterX + textOriginOffset, y, size, font, color: foreground
                ? rgb(parseInt(foreground.slice(0, 2), 16) / 255, parseInt(foreground.slice(2, 4), 16) / 255, parseInt(foreground.slice(4, 6), 16) / 255) : rgb(0, 0, 0)};
              if (active?.outline && !active.emboss && !active.imprint) drawOutlinedText(page, text, textOptions);
              else page.drawText(text, textOptions);
              if (active?.emboss || active?.imprint) {
                const content = page.getContentAst(), drawing = content.at(-1)!;
                const relief = !active.color || ["000000", "FFFFFF"].includes(active.color.toUpperCase()) ? 0 : 192 / 255;
                const offset = active.imprint ? -0.3 : 0.3;
                content.splice(reliefStart++, 0, {kind: "marked-content", tag: "Artifact", properties: cosDict({ActualText: cosString("")}), children: [{kind: "graphics-group", ops: [
                  {kind: "state-op", operator: "cm", operands: [scale, 0, 0, 1, (textOptions.x + offset) * (1 - scale), 0].map(value => cosNumber(value))},
                  drawing.kind === "graphics-group" ? {...drawing, ops: drawing.ops.map(op => op.kind === "state-op" && op.operator === "rg"
                    ? {...op, operands: [relief, relief, relief].map(value => ({...cosNumber(value), raw: String(value)}))}
                    : op.kind === "text-object" ? {...op, commands: op.commands.map(command => command.kind === "matrix"
                      ? {...command, matrix: [command.matrix[0], command.matrix[1], command.matrix[2], command.matrix[3], command.matrix[4] + offset, command.matrix[5] - offset]} : command)} : op)} : drawing
                ]}]});
                page.setContentAst(content); draws++;
              }
              if (scale !== 1) {
                const content = page.getContentAst(), drawing = content.pop()!;
                content.push({kind: "graphics-group", ops: [
                  {kind: "state-op", operator: "cm", operands: [scale, 0, 0, 1, textOptions.x * (1 - scale), 0].map(value => cosNumber(value))}, drawing
                ]});
                page.setContentAst(content);
              }
              return textOptions.color;
            };
            // Equivalent XML runs continue the ink while layout/decorations keep
            // their own cursor. Real properties and hard portions reset it.
            const paintStartX = bodyTextOriginOffset && !active?.characterSpacing && paintedSize === size ? paintedX ?? x : x;
            if (active && (active.characterSpacing || active.emphasis || autoKerning)) {
              let characterX = paintStartX;
              for (const character of value) {
                const pair = autoKerning ? runKerning(previousCharacter, character, !!active.bold, !!active.italic, active.fontFamily) * size : 0;
                characterX += pair * scale;
                if ((active.characterSpacing ?? 0) < 0 && previousSpacing === active.characterSpacing) characterX += docxPortionTracking(previousCharacter, character, spacing);
                let paintX = characterX;
                if (bodyTextOriginOffset && (active.characterSpacing || autoKerning)) {
                  if (!trackedGlyphs || trackedSize !== size) {
                    trackedGlyphs = roundHardPortions && active.underline && (active.characterSpacing ?? 0) < 0
                      ? docxHardBlankGlyphs(size, !!active.bold, !!active.italic, active.fontFamily, active.characterSpacing!, blankMappings)
                      : docxTrackedGlyphs(size, !!active.bold, !!active.italic, active.fontFamily, active.characterSpacing ?? 0, undefined, blankMappings);
                    trackedSize = size; trackedX = characterX - pair * scale;
                  } else if (spacing < 0 && previousSpacing === active.characterSpacing) trackedX += docxPortionTracking(previousCharacter, character, spacing);
                  trackedX += pair * scale;
                  paintX = trackedX + trackedGlyphs(character, pair) * scale;
                  trackedX += docxRunWidth(character, size, !!active.bold, !!active.italic, active.fontFamily, false, 0, true) * scale + Math.max(0, spacing);
                }
                const textColor = paintCellText(character, paintX);
                if (active.emphasis) {
                  const path = docxEmphasisPath(character, active.emphasis, paintX, y, size, !!active.bold, !!active.italic, active.fontFamily, scale);
                  if (path.length) {page.drawPath(path, {fill: textColor, fillRule: "evenodd"}); draws++;}
                }
                characterX += docxRunWidth(character, size, !!active.bold, !!active.italic, active.fontFamily, false, 0, integerPaintWidths) * scale + docxCharacterSpacing(Math.max(0, active.characterSpacing ?? 0), size);
                previousSpacing = active.characterSpacing ?? 0;
                previousCharacter = character;
                draws++;
              }
              paintedX = characterX;
              draws--;
            } else {
              paintCellText(value, paintStartX);
              paintedX = paintStartX + docxRunWidth(value, size, !!active?.bold, !!active?.italic, active?.fontFamily, false, 0, integerPaintWidths) * scale;
            }
            paintedSize = size;
            if (active?.uri && !active.uri.startsWith("#")) page.addLinkAnnotation({uri: active.uri,
              rect: [x, y - size * 0.25, x + advance, y + docxParagraphAscent(size, active.bold, active.italic, active.fontFamily)]});
            if (active?.underline === 1 || active?.underline === 2 || active?.underline === 3) {
              const preceding = styles[styleIndex - 1], following = styles[styleIndex + 1];
              const ordinaryUnderline = !!textOriginOffset && paragraph.top !== undefined && active.underline !== 3
                && !active.characterSpacing && !active.verticalAlign && !active.baselineRise && !active.position
                && !active.smallCaps && !active.emphasis && !active.rotation && !active.outline && !active.shadow && !active.emboss && !active.imprint
                && !active.border && !active.image && !active.math && !active.pageField && active.escapementSize === undefined
                && active.underlineOffset === undefined && scale === 1;
              // Unkerned selections use cumulative physical widths; keep shaped advances otherwise.
              const local = ordinaryUnderline && !active.autoKerning
                && (preceding && !preceding.underline && preceding.end === active.start || following && !following.underline && active.end === following.start)
                && !(preceding?.underline === active.underline && preceding.end === active.start)
                && !(following?.underline === active.underline && active.end === following.start);
              const uniform = ordinaryUnderline && active.start === 0 && !preceding && !following
                && !cellText.includes("\u00a0") && !cellText.includes("\u2011") && !cellText.includes("\t");
              const common = ordinaryUnderline && !active.autoKerning && active.start === 0 && !preceding && !following
                && splitHardPortions && !cellText.includes("\t") && (cellText.includes("\u00a0") || cellText.includes("\u2011"));
              const underlineLeft = x + leadingTracking;
              // Hard-blank portions retain their logical origin and complete their
              // common-font width in twips before converting to the device span.
              const underlineRight = x + advance + (value.includes("\u00a0") ? 0 : Math.min(0, spacing));
              const single = active.underline !== 2 && active.underlineOffset === undefined ? docxSingleUnderline(size, active.bold, active.italic, active.fontFamily) : undefined;
              const metrics = active.underline === 2 ? docxDoubleUnderline(size, active.bold, active.italic, active.fontFamily)
                : {width: single?.width ?? size * 0.05, offsets: [single ? -single.offset : size * active.underlineOffset!]};
              const ranges = active.underline === 3 ? wordUnderlineRanges(value, text => docxRunWidth(text, size, !!active.bold, !!active.italic, active.fontFamily, autoKerning, 0, bodyPaint) * scale + docxTextTracking(text, spacing)) : [[0, underlineRight - underlineLeft]];
              for (const [left, right] of ranges) for (const offset of metrics.offsets) {
                const underlineY = (local || uniform || common ? 0 : y) + offset;
                if (active.underline === 1 && (active.emboss || active.imprint)) page.setContentAst([...page.getContentAst(), docxReliefUnderline(underlineLeft, underlineRight, underlineY, metrics.width, active.color, active.underlineColor, active.imprint ? -0.3 : 0.3)]);
                else {
                  const paint = active.underlineColor ?? active.color ?? "000000";
                  // Each word ends with its own negative kern, without shifting the next word.
                  page.drawLine({x1: local || uniform || common ? 0 : underlineLeft + left!, x2: common ? Math.trunc(Math.round(docxFitWidth(value, size, !!active.bold, !!active.italic, active.fontFamily) * 20) / 2) / 10 : local || uniform && !active.autoKerning ? Math.trunc(Math.round(docxFitWidth(value, size, !!active.bold, !!active.italic, active.fontFamily) * 120) / 12) / 10 : (uniform ? 0 : underlineLeft) + right! + (active.underline === 3 ? Math.min(0, spacing) : 0), y1: underlineY, y2: underlineY,
                    stroke: rgb(parseInt(paint.slice(0, 2), 16) / 255, parseInt(paint.slice(2, 4), 16) / 255, parseInt(paint.slice(4, 6), 16) / 255), strokeWidth: metrics.width});
                  if (local || uniform || common) {
                    const content = page.getContentAst(), drawing = content.pop()!;
                    content.push({kind: "graphics-group", ops: [
                      {kind: "state-op", operator: "cm", operands: [1, 0, 0, 1, (local ? paintStartX : underlineLeft) + (common ? 0 : textOriginOffset), y].map(value => cosNumber(value))}, drawing
                    ]});
                    page.setContentAst(content);
                  }
                }
                draws++;
              }
            }
            if (active?.strike) {
              const single = active.strike === "double" ? undefined : (active.fontStrike ? docxFontStrike : docxSingleStrike)(size, active.bold, active.italic, active.fontFamily, undefined, active.strike === "bold");
              const metrics = single ? {width: Math.round(single.width * 20) / 20, offsets: [Math.round(single.offset * 20) / 20]} : docxDoubleStrike(size, active.bold, active.italic, active.fontFamily);
              for (const offset of metrics.offsets) {
                const strikeY = y + offset;
                const strikeWidth = textOriginOffset && !active.characterSpacing && scale === 1 && !active.smallCaps && active.escapementSize === undefined && !autoKerning
                  ? Math.trunc(Math.round(docxFitWidth(value, size, !!active.bold, !!active.italic, active.fontFamily) * 120) / 12) / 10 : advance;
                page.drawLine({x1: x + textOriginOffset, x2: x + textOriginOffset + strikeWidth, y1: strikeY, y2: strikeY,
                  stroke: active.color ? rgb(parseInt(active.color.slice(0, 2), 16) / 255, parseInt(active.color.slice(2, 4), 16) / 255, parseInt(active.color.slice(4, 6), 16) / 255) : rgb(0, 0, 0), strokeWidth: metrics.width});
                draws++;
              }
            }
            previousSpacing = active?.characterSpacing ?? 0;
            previousCharacter = value.at(-1) ?? previousCharacter;
            x += advance; draws++;
            commentFit += cellComments.length && roundHardPortions && !active?.characterSpacing ? docxCursorWidth(value, size, !!active?.bold, !!active?.italic, active?.fontFamily) : NaN;
            portionWidth += advance;
            // Positive SwKernPortion retains the final tracking width beside
            // each hard blank. Measure it in twips, then restart device paint
            // at both boundaries; PDF TJ widths must not carry into the next text.
            portionFit += roundHardPortions || autoKerning && !active?.characterSpacing && !active?.border && !active?.position && scale === 1
              ? docxFitWidth(value, size, !!active?.bold, !!active?.italic, active?.fontFamily)
                + docxTextTracking(value, docxFitSpacing(active?.characterSpacing, size))
                + (leadingTracking < 0 ? docxFitSpacing(active?.characterSpacing, size) : 0)
                + (autoKerning ? advance - docxRunWidth(value, size, !!active?.bold, !!active?.italic, active?.fontFamily) : 0) : NaN;
            if (hardPortion) {
              if (Number.isFinite(commentFit)) commentCorrection += (Math.round(commentFit * 20 + 1e-9) - Math.round(portionFit * 20 + 1e-9)) / 20;
              x += Math.round(portionFit * 20 + 1e-9) / 20 - portionWidth;
              portionFit = portionWidth = commentFit = 0; trackedGlyphs = undefined; paintedX = undefined;
            }
            if (runBox) runBox.right = x - docxCharacterSpacing(Math.max(0, active?.characterSpacing ?? 0), size);
            }
            offset = end;
          }
          finishCellBorder();
          emitCellComments(Infinity, () => x + commentCorrection + (Number.isFinite(commentFit) ? commentFit - portionWidth : 0), previousStyle?.size, previousStyle?.bold, previousStyle?.italic, previousStyle?.fontFamily);
          if ((undersized || direction) && draws) {
            const nodes = page.getContentAst(), text = nodes.splice(-draws);
            const overflow = direction ? 0 : Math.min(0, paragraph.inset ?? 0);
            nodes.push({kind: "graphics-group", ops: [
              {kind: "path-op", segments: [{kind: "rect", x: cellX + overflow, y: rowBottom + (exact ? vertical?.bottom ?? 0 : 0), width: cellWidth - overflow,
                height: exact ? Math.max(0, height - (vertical?.top ?? 0) - (vertical?.bottom ?? 0)) : height}], paint: "n", clip: "W"},
              ...(direction ? [{kind: "state-op" as const, operator: "cm", operands: (direction === "tbRl"
                ? [0, -1, 1, 0, cellX + cellWidth - 16 - offsetX, rowTop - (vertical?.top ?? 6)]
                : [0, 1, -1, 0, cellX + 16 + offsetX, rowBottom + (vertical?.bottom ?? 6)]).map(value => cosNumber(value))}] : []), ...text
            ]});
            page.setContentAst(nodes);
          }
          if (!paragraph.continuation) cellBlock--;
          tags?.add(page, cellBlock, 0, paragraphStart);
          }
          tags?.wrap(page, "TD", cellStart, block.cellColSpans?.[rIdx]?.[cIdx]);
          if (!block.bidiVisual) cellX += cellWidth;
        });
        tags?.wrap(page, "TR", rowStart);
        y -= height;
      };
      for (let rIdx = 0; rIdx < block.rows.length; rIdx++) {
        if (++work % 32 === 0) yield undefined;
        const previousPage = page;
        const needed = rowHeight(rIdx) + rowClearance;
        if (layout.top - needed - (rIdx >= headerRows ? headerHeight : 0) < layout.bottom)
          throw new Error("Unsupported DOCX row height: row and repeated headers do not fit on page");
        ensureSpace(needed);
        const newPage = page !== previousPage;
        if (newPage) for (let header = 0; header < headerRows; header++) drawRow(header, header === 0, false);
        drawRow(rIdx, rIdx === 0 || newPage && !headerRows, rIdx === block.rows.length - 1 || y - rowHeight(rIdx) - (rIdx + 1 < block.rows.length ? rowHeight(rIdx + 1) : 22) - rowClearance < layout.bottom);
      }
      if (tablePage) tags?.wrap(tablePage, "Table", tableStart);
      // Page-margin layouts and HTML rows leave y at the next line origin.
      // The following paragraph supplies its own ascent and authored spacing.
      if (block.htmlCellPadding === undefined && !layout.baselineInset) y -= 14;
    } else if (block.kind === "image" && block.imageBytes) {
      if (block.pagePosition?.pageNumber !== undefined) continue;
      const w = block.width ?? 400, h = block.height ?? 210;
      const margins = block.imageMargins;
      const boxWidth = w + (margins?.left ?? 0) + (margins?.right ?? 0);
      const boxHeight = h + (margins?.top ?? 0) + (margins?.bottom ?? 0);
      if (!block.pagePosition) {
        const font = block.paragraphFont;
        const fontHeight = font && block.lineSpacing?.rule !== "exact"
          ? docxLineAdvance(docxFontHeight(font.size ?? 11, font.bold, font.italic, font.fontFamily), block.lineSpacing) : 0;
        if (imageAdvance && imageAdvance + boxWidth > contentWidth()) {
          y -= imageLineHeight; imageAdvance = 0; imageLineHeight = 0;
        }
        const previousPage = page;
        ensureSpace(Math.max(boxHeight, fontHeight) + 12);
        if (page !== previousPage) { imageAdvance = 0; imageLineHeight = 0; }
        if (!imageAdvance) {
          imageLineHeight = boxHeight;
          let lineWidth = boxWidth, continues = block.imageContinues;
          for (let next = blockIndex + 1; continues && next < blocks.length; next++) {
            if (++work % 32 === 0) yield undefined;
            const candidate = blocks[next]!;
            if (candidate.kind !== "image" || candidate.pagePosition) break;
            const candidateWidth = (candidate.width ?? 400) + (candidate.imageMargins?.left ?? 0) + (candidate.imageMargins?.right ?? 0);
            if (lineWidth + candidateWidth > contentWidth()) break;
            lineWidth += candidateWidth;
            imageLineHeight = Math.max(imageLineHeight, (candidate.height ?? 210) + (candidate.imageMargins?.top ?? 0) + (candidate.imageMargins?.bottom ?? 0));
            continues = candidate.imageContinues;
          }
          imageLineOffset = block.alignment === "center" || block.alignment === "right" ? (contentWidth() - lineWidth) / (block.alignment === "center" ? 2 : 1) : 0;
          imageLineAscent = imageLineHeight;
          // The font floor affects line advance, not the shared picture ascent.
          imageLineHeight = Math.max(imageLineHeight, fontHeight);
        }
      }
      // Word's cursor is a text baseline. Recover the line top, then place
      // each picture above the shared ascent measured from all fitting pictures.
      // This is the same line frame used by retained Writer and FlyCnt::SetBase.
      const imageLeft = block.pagePosition?.x ?? left() + imageLineOffset + imageAdvance + (margins?.left ?? 0), imageTop = block.pagePosition ? height - block.pagePosition.y
        : y + (writerPageGeometry ? layout.baselineInset + boxHeight - imageLineAscent : 0) - (margins?.top ?? 0);
      paintImage(block, blockIndex, imageLeft, imageTop);
      if (!block.pagePosition) {
        imageAdvance += boxWidth; imageLineHeight = Math.max(imageLineHeight, boxHeight);
        if (!block.imageContinues) {
          previousAfter = spacing.after ?? 12;
          y -= imageLineHeight + previousAfter;
          imageAdvance = 0; imageLineHeight = 0;
        }
      }
    }
  }

  }
  finishNotes(); finishColumnSeparators();
  const layoutPageCount = doc.pageCount + skippedEmptyPages;
  if ((changedFootnotes || layoutPageCount !== storyPageCount) && renumberFootnotes) {
    if (footnotePass >= 16) throw new Error("DOCX footnote numbering did not converge");
    yield;
    return yield* renderBlocksToPdf(renumberFootnotes(footnoteNumbers, layoutPageCount), title,
      {author, subject, keywords, width, height, pageBackground, stories: storySections, pageBorders, writerPageGeometry, odtFonts, rtf, tagged, skipEmptyPages, exportNotes, notesInMargin, exportNamedDestinations, twipSpacing, bodyTextOriginOffset, addParaTableSpacing, renumberFootnotes, referencePages}, layoutPageCount, footnotePass + 1);
  }
  // Re-measure fields with enough digits for the complete page span, including numbering restarts.
  if (hasPageFields && layoutPageCount > storyPageCount)
    return yield* renderBlocksToPdf(blocks, title, {author, subject, keywords, width, height, pageBackground, stories: storySections, pageBorders, writerPageGeometry, odtFonts, rtf, tagged, skipEmptyPages, exportNotes, notesInMargin, exportNamedDestinations, twipSpacing, bodyTextOriginOffset, addParaTableSpacing, renumberFootnotes, referencePages}, layoutPageCount, footnotePass);
  // A larger final count can wrap a story; repeat pagination only if its bounds grow.
  for (let index = 0; stories && index < doc.pageCount; index++) {
    if (!sectionPages[index]) continue;
    const page = doc.getPage(index), number = pageNumbers[index]!, pageNumberFormat = pageNumberFormats[index]!;
    const stories = storySections?.[pageSections[index]!];
    const before = docxStoryLayout(page.width, page.height, stories, index + 1, storyPageCount, number, pageMargins[index], sectionPages[index], pageNumberFormat);
    const after = docxStoryLayout(page.width, page.height, stories, index + 1, layoutPageCount, number, pageMargins[index], sectionPages[index], pageNumberFormat);
    if (after.top < before.top || after.bottom > before.bottom)
      return yield* renderBlocksToPdf(blocks, title, {author, subject, keywords, width, height, pageBackground, stories: storySections, pageBorders, writerPageGeometry, odtFonts, rtf, tagged, skipEmptyPages, exportNotes, notesInMargin, exportNamedDestinations, twipSpacing, bodyTextOriginOffset, addParaTableSpacing, renumberFootnotes, referencePages}, layoutPageCount, footnotePass);
  }
  for (const [index, block] of blocks.entries()) {
    if (++work % 32 === 0) yield undefined;
    const position = block.pagePosition;
    if (block.kind !== "image" || !block.imageBytes || position?.pageNumber === undefined || position.pageNumber > doc.pageCount) continue;
    page = doc.getPage(position.pageNumber - 1);
    paintImage(block, index, position.x, page.height - position.y);
  }
  for (const page of glyphPages.keys()) page.setContentAst(page.getContentAst());
  if (stories || pageBorders?.length) for (let index = 0; index < doc.pageCount; index++) {
    if (!sectionPages[index]) continue;
    yield;
    const page = doc.getPage(index);
    const stories = storySections?.[pageSections[index]!];
    for (const line of docxPageBorderPaint(pageBorders?.[pageSections[index]!], page.width, page.height, pageMargins[index] ?? stories?.margins)) {
      if (line.fill) { page.drawRect(line); continue; }
      const content = page.getContentAst();
      content.push({kind: "graphics-group", ops: [
        {kind: "state-op", operator: "RG", operands: [line.stroke.r, line.stroke.g, line.stroke.b].map(value => cosNumber(value))},
        {kind: "state-op", operator: "w", operands: [cosNumber(line.strokeWidth)]},
        {kind: "state-op", operator: "J", operands: [cosNumber(0)]},
        {kind: "state-op", operator: "d", operands: [{kind: "array", items: line.dashArray.map(value => cosNumber(value))}, cosNumber(0)]},
        {kind: "path-op", paint: "S", segments: [{kind: "move", x: line.x1, y: line.y1}, {kind: "line", x: line.x2, y: line.y2}]}
      ]});
      page.setContentAst(content);
    }
    const finalLayout = docxStoryLayout(page.width, page.height, stories, index + 1, layoutPageCount, pageNumbers[index]!, pageMargins[index], sectionPages[index], pageNumberFormats[index]);
    for (const kind of ["header", "footer"] as const) {
      let top = kind === "header" ? finalLayout.headerY : finalLayout.footerY;
      for (const line of finalLayout[kind]) {
        // Writer offsets LTR text by one 720dpi device pixel, after layout.
        const textOriginOffset = line.direction === "ltr" ? bodyTextOriginOffset : 0;
        // DOCX ordinary stories share body PDF widths, independently of layout.
        const integerPaintWidths = !!stories?.bodyFontMetrics || !!stories?.headerFontMetrics && line.direction === "ltr";
        const baseline = top - (line.ascent ?? line.height - 4);
        if (line.shaped) {
          // DOCX stories retain per-glyph origins independently of paragraph direction.
          drawDocxBidiLine(doc, page, line.shaped, finalLayout.left, baseline, 11, textOriginOffset, !!stories?.headerFontMetrics);
          top -= line.height;
          continue;
        }
        for (const border of docxStoryBorderLines(line, finalLayout.left, baseline)) {
          const content = page.getContentAst();
          content.push({kind: "graphics-group", ops: [
            {kind: "state-op", operator: "RG", operands: [border.stroke.r, border.stroke.g, border.stroke.b].map(value => cosNumber(value))},
            {kind: "state-op", operator: "w", operands: [cosNumber(border.strokeWidth)]},
            {kind: "state-op", operator: "J", operands: [cosNumber(0)]},
            {kind: "state-op", operator: "d", operands: [{kind: "array", items: (border.style === "dashed" ? [8, 2.5] : border.style === "dotted" ? [0.5, 1] : []).map(value => cosNumber(value))}, cosNumber(0)]},
            {kind: "path-op", paint: "S", segments: [{kind: "move", x: border.x1, y: border.y1}, {kind: "line", x: border.x2, y: border.y2}]}
          ]});
          page.setContentAst(content);
        }
        for (const [runIndex, run] of line.runs.entries()) {
          if ("text" in run) {
            const baseline = top - (line.ascent ?? line.height - 4) + (run.baselineRise ?? 0);
            const color = run.color ?? "000000";
            const font = runFont(run.fontFamily, !!run.bold, !!run.italic, run.text, !!stories?.bodyFontMetrics), size = run.size ?? 11;
            const paintFont = runFont(run.fontFamily, !!run.bold, !!run.italic, run.text, integerPaintWidths);
            const paint = {r: Number.parseInt(color.slice(0, 2), 16) / 255, g: Number.parseInt(color.slice(2, 4), 16) / 255, b: Number.parseInt(color.slice(4, 6), 16) / 255};
            const x = finalLayout.left + run.x, paintX = x + textOriginOffset, scale = (run.horizontalScale ?? 100) / 100;
            if (run.highlight && run.text) {
              const portionSize = run.escapementSize ?? size;
              const {ascent, descent} = run.position ? docxPosition(run.position, portionSize, !!run.bold, !!run.italic, run.fontFamily)
                : docxHighlightMetrics(portionSize, !!run.bold, !!run.italic, run.fontFamily);
              const portionBaseline = baseline - (run.position || run.escapementSize !== undefined ? run.baselineRise ?? 0 : 0);
              const spacing = docxCharacterSpacing(run.characterSpacing, size);
              const width = docxRunWidth(run.text, run.layoutSize ?? size, !!run.bold, !!run.italic, run.fontFamily, run.autoKerning, 0, !!stories?.bodyFontMetrics) * scale
                + docxTextTracking(run.text, spacing);
              page.drawRect({x, y: portionBaseline - descent, width, height: ascent + descent,
                fill: typeof run.highlight === "string" ? rgb(parseInt(run.highlight.slice(0, 2), 16) / 255, parseInt(run.highlight.slice(2, 4), 16) / 255, parseInt(run.highlight.slice(4, 6), 16) / 255) : rgb(1, 1, 0)});
            }
            let reliefStart = page.getContentAst().length;
            const foreground = (run.emboss || run.imprint) && color === "000000" ? rgb(1, 1, 1) : paint;
            // Replay the same font drawing behind the whole run. Offset its text
            // origin directly, preserving device rounding and the 0.3pt shift.
            const drawText = (text: string, advance: number) => {
              if (run.shadow && !run.emboss && !run.imprint) {
                const offset = docxShadowOffset(size, !!run.bold, !!run.italic, run.fontFamily);
                const gray = docxShadowColor(color);
                page.drawText(text, {x: paintX + advance + offset, y: baseline - offset, size, font: paintFont, color: rgb(gray, gray, gray)});
                const content = page.getContentAst(), drawing = content.pop()!;
                // Preserve the intended gray without rounding it in the path serializer.
                if (drawing.kind === "graphics-group") for (const [index, op] of drawing.ops.entries())
                  if (op.kind === "state-op" && op.operator === "rg") drawing.ops[index] = {...op, operands: [gray, gray, gray].map(value => ({...cosNumber(value), raw: String(value)}))};
                content.splice(reliefStart++, 0, {kind: "marked-content", tag: "Artifact", properties: cosDict({ActualText: cosString("")}), children: [{kind: "graphics-group", ops: [
                  {kind: "state-op", operator: "cm", operands: [scale, 0, 0, 1, (paintX + offset) * (1 - scale), 0].map(value => cosNumber(value))}, drawing
                ]}]});
                page.setContentAst(content);
              }
              const options = {x: paintX + advance, y: baseline, size, font: paintFont, color: foreground};
              if (run.outline && !run.emboss && !run.imprint) drawOutlinedText(page, text, options);
              else page.drawText(text, options);
              if (run.emboss || run.imprint) {
                const content = page.getContentAst(), drawing = content.at(-1)!;
                const relief = ["000000", "FFFFFF"].includes(color.toUpperCase()) ? 0 : 192 / 255;
                const offset = run.imprint ? -0.3 : 0.3;
                content.splice(reliefStart++, 0, {kind: "marked-content", tag: "Artifact", properties: cosDict({ActualText: cosString("")}), children: [{kind: "graphics-group", ops: [
                  {kind: "state-op", operator: "cm", operands: [scale, 0, 0, 1, (paintX + offset) * (1 - scale), 0].map(value => cosNumber(value))},
                  drawing.kind === "graphics-group" ? {...drawing, ops: drawing.ops.map(op => op.kind === "state-op" && op.operator === "rg"
                    ? {...op, operands: [relief, relief, relief].map(value => ({...cosNumber(value), raw: String(value)}))}
                    : op.kind === "text-object" ? {...op, commands: op.commands.map(command => command.kind === "matrix"
                      ? {...command, matrix: [command.matrix[0], command.matrix[1], command.matrix[2], command.matrix[3], command.matrix[4] + offset, command.matrix[5] - offset]} : command)} : op)} : drawing
                ]}]});
                page.setContentAst(content);
              }
              if (scale !== 1) {
                const content = page.getContentAst(), drawing = content.pop()!;
                content.push({kind: "graphics-group", ops: [
                  {kind: "state-op", operator: "cm", operands: [scale, 0, 0, 1, paintX * (1 - scale), 0].map(value => cosNumber(value))}, drawing
                ]});
                page.setContentAst(content);
              }
            };
            let advance = 0, previous = "", segment = "";
            for (const char of run.text) {
              const kern = (run.autoKerning ? runKerning(previous, char, !!run.bold, !!run.italic, run.fontFamily) * (run.layoutSize ?? size) : 0)
                + (previous ? docxPortionTracking(previous, char, docxCharacterSpacing(run.characterSpacing, size)) / scale
                  + font.widthOfTextAtSize(previous, (run.layoutSize ?? size) - size) : 0);
              if (kern) {
                if (segment) drawText(segment, advance);
                advance += paintFont.widthOfTextAtSize(segment, size) + kern; segment = "";
              }
              segment += char; previous = char;
            }
            if (segment) drawText(segment, advance);
            advance += paintFont.widthOfTextAtSize(segment, size)
              + font.widthOfTextAtSize(previous, (run.layoutSize ?? size) - size);
            // Decorations retain their layout widths after the glyph-only correction.
            advance += font.widthOfTextAtSize(run.text, size) - paintFont.widthOfTextAtSize(run.text, size);
            advance *= scale;
            if (run.text) advance += Math.max(0, docxCharacterSpacing(run.characterSpacing, size));
            if (run.emphasis) {
              let markX = x, previous = "";
              for (const character of run.text) {
                if (previous) markX += (run.autoKerning ? runKerning(previous, character, !!run.bold, !!run.italic, run.fontFamily) * (run.layoutSize ?? size) * scale : 0)
                  + docxPortionTracking(previous, character, docxCharacterSpacing(run.characterSpacing, size));
                const segments = docxEmphasisPath(character, run.emphasis, markX, baseline, size, !!run.bold, !!run.italic, run.fontFamily, scale);
                if (segments.length) page.drawPath(segments, {fill: paint, fillRule: "evenodd"});
                markX += font.widthOfTextAtSize(character, run.layoutSize ?? size) * scale;
                previous = character;
              }
            }
            // A whole line or a single/double range bounded by plain text uses
            // its own integer 720dpi span. Keep common and wrapped ranges separate.
            const deviceUnderlineWidth = textOriginOffset && (line.runs.length === 1
              || (run.underline === 1 || run.underline === 2)
                && [line.runs[runIndex - 1], line.runs[runIndex + 1]].every(adjacent => adjacent && "text" in adjacent && !adjacent.underline))
              && (run.underline === 1 || run.underline === 2 || run.underline === 5) && !run.characterSpacing && !run.autoKerning
              && !run.baselineRise && !run.smallCaps && !run.emphasis && !run.escapementSize && !run.border
              && !run.outline && !run.shadow && !run.emboss && !run.imprint && !run.breakSpace
              && [...run.text].every(character => character >= " " && character <= "~")
              ? Math.trunc(docxFitWidth(run.text, run.layoutSize ?? size, !!run.bold, !!run.italic, run.fontFamily) * scale * 10 + 1e-9) / 10 : undefined;
            const underlineAdvance = run.commonUnderlineWidth ?? deviceUnderlineWidth ?? advance + (run.breakSpace ?? 0)
              + ((run.underline === 2 || (run.underline === 1 || run.underline === true) && !run.outline) && !run.text.includes("\u00a0") ? Math.min(0, docxPortionTracking(run.text.at(-1) ?? "", "", docxCharacterSpacing(run.characterSpacing, size))) : 0);
            // Keep arithmetic local; common underlines start at layout, not glyph paint.
            const localUnderline = !!run.underline && !!textOriginOffset;
            const underlineX = localUnderline ? 0 : x;
            const underlineBaseline = localUnderline ? 0 : baseline;
            const underlineStart = page.getContentAst().length;
            if (run.shadow) page.setContentAst([...page.getContentAst(), ...docxUnderlineShadow(run, underlineX, underlineX + underlineAdvance, underlineBaseline, size)]);
            if (typeof run.underline === "number" && run.underline >= 4 || (run.underline === true || run.underline === 1) && run.outline) {
              for (const [left, right] of patternUnderlineRanges(run.text, value => docxRunWidth(value, run.layoutSize ?? size, !!run.bold, !!run.italic, run.fontFamily, run.autoKerning, 0, !!stories?.bodyFontMetrics) * scale, docxCharacterSpacing(run.characterSpacing, size))) {
                const end = deviceUnderlineWidth ?? right + (Math.abs(right - advance) < 0.001 ? run.breakSpace ?? 0 : 0);
                const pattern = docxPatternUnderline(run.underline === true ? 1 : run.underline!, underlineX + left, underlineX + end, underlineBaseline, size, !!run.bold, !!run.italic, run.fontFamily);
                drawDocxPatternUnderline(page, pattern, paint);
              }
            } else if (run.underline) {
              const underlinePaint = run.underlineColor ? rgb(parseInt(run.underlineColor.slice(0, 2), 16) / 255, parseInt(run.underlineColor.slice(2, 4), 16) / 255, parseInt(run.underlineColor.slice(4, 6), 16) / 255) : paint;
              const single = run.underline === 2 ? undefined : docxSingleUnderline(size, !!run.bold, !!run.italic, run.fontFamily);
              const metrics = single ? {width: single.width, offsets: [-single.offset]} : docxDoubleUnderline(size, !!run.bold, !!run.italic, run.fontFamily);
              const ranges = run.underline === 3 ? wordUnderlineRanges(run.text, value => docxRunWidth(value, run.layoutSize ?? size, !!run.bold, !!run.italic, run.fontFamily, run.autoKerning, 0, !!stories?.bodyFontMetrics) * scale + value.length * docxCharacterSpacing(run.characterSpacing, size)) : [[0, underlineAdvance]];
              for (const [start, end] of ranges) for (const offset of metrics.offsets) {
                if ((run.emboss || run.imprint) && (run.underline === 1 || run.underline === true)) page.setContentAst([...page.getContentAst(), docxReliefUnderline(underlineX + start!, underlineX + end!, underlineBaseline + offset, metrics.width, run.color, run.underlineColor, run.imprint ? -0.3 : 0.3)]);
                else page.drawLine({x1: underlineX + start!, x2: underlineX + end!, y1: underlineBaseline + offset, y2: underlineBaseline + offset, stroke: underlinePaint, strokeWidth: metrics.width});
              }
            }
            if (localUnderline) {
              const content = page.getContentAst(), drawing = content.splice(underlineStart);
              content.push({kind: "graphics-group", ops: [
                {kind: "state-op", operator: "cm", operands: [1, 0, 0, 1, x + (line.commonUnderline ? 0 : textOriginOffset), baseline].map(value => cosNumber(value))}, ...drawing
              ]});
              page.setContentAst(content);
            }
            if (run.strike) {
              const single = run.strike === "double" ? undefined : docxSingleStrike(size, !!run.bold, !!run.italic, run.fontFamily);
              const metrics = single ? {width: single.width, offsets: [single.offset]} : docxDoubleStrike(size, !!run.bold, !!run.italic, run.fontFamily);
              for (const offset of metrics.offsets) page.drawLine({x1: x, x2: x + advance, y1: baseline + offset, y2: baseline + offset, stroke: paint, strokeWidth: metrics.width});
            }
          }
          else {
            const bytes = run.image;
            const png = bytes.length > 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71;
            const jpeg = bytes.length > 3 && bytes[0] === 255 && bytes[1] === 216;
            if (!png && !jpeg) throw new Error("Unsupported DOCX header/footer image");
            let image = storyImages.get(bytes);
            if (!image) {
              if (jpeg) decodeJpegImage(bytes);
              image = png ? doc.embedPng(bytes) : doc.embedJpg(bytes); storyImages.set(bytes, image);
            }
            const x = finalLayout.left + run.x, y = baseline + (run.y ?? 0);
            page.drawImage(image, {x, y, width: run.width, height: run.height});
            if (run.rotation) {
              const content = page.getContentAst(), drawing = content.pop()!;
              content.push({kind: "graphics-group", ops: [
                {kind: "state-op", operator: "cm", operands: docxImageRotationMatrix(run.rotation, x, y, run.width, run.height).map(value => cosNumber(value))}, drawing
              ]});
              page.setContentAst(content);
            }
          }
        }
        top -= line.height;
      }
    }
  }
  if (exportNamedDestinations && referenceDestinations.size) {
    const destinations = cosDict({});
    for (const [name, target] of referenceDestinations) {
      const offset = writerPageGeometry ? docxPdfPageGeometry(target.page).offset : 0;
      dictSet(destinations, name, cosArray([target.page.ref, cosName("XYZ"), cosNumber(target.x), cosNumber(target.y + offset), cosNumber(0)]));
    }
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Dests", doc.cos.allocateObject(destinations));
  }
  if (writerPageGeometry) for (let index = 0; index < doc.pageCount; index++) {
    const page = doc.getPage(index), geometry = docxPdfPageGeometry(page);
    dictSet(doc.cos.resolveDict(page.ref)!, "MediaBox", cosArray([0, 0, geometry.width, geometry.height].map(value => cosNumber(value, String(value)))));
    if (geometry.offset) page.setContentAst([{kind: "graphics-group", ops: [
      {kind: "state-op", operator: "cm", operands: [1, 0, 0, 1, 0, geometry.offset].map(value => cosNumber(value))}, ...page.getContentAst()
    ]}]);
  }
  for (const link of referenceLinks) {
    const destination = referenceDestinations.get(link.target);
    if (!destination) continue;
    const annotations = doc.cos.resolveArray(dictGet(link.page.pageDict, "Annots")) ?? cosArray([]);
    annotations.items.push(doc.cos.allocateObject(cosDict({Type: cosName("Annot"), Subtype: cosName("Link"),
      Rect: cosArray(link.rect.map(value => cosNumber(value))), Border: cosArray([0, 0, 0].map(value => cosNumber(value))),
      Dest: cosArray([destination.page.ref, cosName("XYZ"), cosNumber(destination.x), cosNumber(destination.y), cosNumber(0)])})));
    dictSet(link.page.pageDict, "Annots", annotations);
  }
  if (marginRects.size) for (const page of doc.getPages()) {
    for (const annotation of doc.cos.resolveArray(dictGet(page.pageDict, "Annots"))?.items ?? []) {
      const dictionary = doc.cos.resolveDict(annotation), rect = dictionary && doc.cos.resolveArray(dictGet(dictionary, "Rect"));
      if (rect) dictSet(dictionary!, "Rect", cosArray(rect.items.map((value, index) => value.kind === "number" ? cosNumber(value.value * .75 + (index % 2 ? page.height / 8 : 0)) : value)));
    }
    const rects = marginRects.get(page) ?? [];
    const prefix = new TextEncoder().encode(`q\n0.75 0 0 0.75 0 ${page.height / 8} cm\n` + rects.map((rect, index) => pdfNoteMargin(rect, page.width, page.height, index, rects.length)).join(""));
    const original = page.getRawContentStream(), content = new Uint8Array(prefix.length + original.length + 3);
    content.set(prefix); content.set(original, prefix.length); content.set([10, 81, 10], prefix.length + original.length);
    page.setRawContentStream(content);
  }
  return doc.save();
}

function renderSlidesToPdf(slides: readonly { name: string | undefined; title: string; bullets: string[]; images?: readonly SlideImagePlacement[]; textBoxes?: readonly SlideTextBoxPlacement[]; tables?: readonly SlideTablePlacement[]; pageWidth: number; pageHeight: number }[]): Uint8Array {
  const doc = PdfDocument.create();
  doc.setCreator("LibreOffice Impress (@poe-code/pdf-ast)");
  const outline = new PdfOutline(doc.cos);

  for (const slide of slides) {
    const page = doc.addPage([slide.pageWidth, slide.pageHeight]);
    if (slide.name) outline.add(1, slide.name, page.ref, slide.pageHeight);
    if (slide.title) page.drawText(slide.title, {x:40, y:slide.pageHeight - 40, size:22, font:"Helvetica-Bold"});
    for (const img of slide.images ?? []) {
      const isPng = img.bytes[0] === 0x89 && img.bytes[1] === 0x50;
      const isJpg = img.bytes[0] === 0xff && img.bytes[1] === 0xd8;
      if (!isPng && !isJpg) throw new Error("Unsupported PPTX image");
      if (isJpg) decodeJpegImage(img.bytes);
      const handle = isPng ? doc.embedPng(img.bytes) : doc.embedJpg(img.bytes);
      page.drawImage(handle, { x: img.x, y: img.y, width: img.width, height: img.height });
    }
    let cursorY = 330;
    let prevBoxX: number | undefined;
    if (slide.textBoxes && slide.textBoxes.length > 0) {
      for (const box of slide.textBoxes) {
        let y = prevBoxX !== undefined && Math.abs(box.x - prevBoxX) < 40 ? Math.min(box.topY, cursorY) : box.topY;
        prevBoxX = box.x;
        const maxChars = Math.max(24, Math.floor(box.width / (box.fontSize * 0.52)));
        const lineHeight = Math.round(box.fontSize * 1.35);
        for (const para of box.paragraphs) {
          const lines = wrapTextLines(para, maxChars);
          lines.forEach((line, idx) => {
            if (y >= 14) {
              page.drawText(idx === 0 ? `- ${line}` : `  ${line}`, {
                x: box.x,
                y,
                size: box.fontSize,
                font: "Helvetica",
                color: rgb(0.18, 0.2, 0.24)
              });
              y -= lineHeight;
            }
          });
          y -= 4;
        }
        cursorY = y - 4;
      }
    } else if (!slide.tables || slide.tables.length === 0) {
      let y = 300;
      for (const bullet of slide.bullets) {
        const lines = wrapTextLines(bullet, 78);
        lines.forEach((line, idx) => {
          page.drawText(idx === 0 ? `- ${line}` : `  ${line}`, {
            x: 52,
            y,
            size: 14,
            font: "Helvetica",
            color: rgb(0.18, 0.2, 0.24)
          });
          y -= 20;
        });
        y -= 6;
      }
    }
    for (const tbl of slide.tables ?? []) {
      const colCount = Math.max(1, ...tbl.rows.map((r) => r.length));
      const colWidth = tbl.width / colCount;
      const rowHeight = 22;
      let rowTop = Math.min(tbl.topY, cursorY);
      for (let rIdx = 0; rIdx < tbl.rows.length; rIdx++) {
        const row = tbl.rows[rIdx]!;
        const rowBottom = rowTop - rowHeight;
        if (rowBottom < 14) break;
        if (rIdx === 0) {
          page.drawRect({
            x: tbl.x,
            y: rowBottom,
            width: tbl.width,
            height: rowHeight,
            fill: rgb(0.92, 0.94, 0.97),
            stroke: rgb(0.5, 0.55, 0.62),
            strokeWidth: 0.75
          });
        } else {
          page.drawRect({
            x: tbl.x,
            y: rowBottom,
            width: tbl.width,
            height: rowHeight,
            stroke: rgb(0.7, 0.72, 0.75),
            strokeWidth: 0.5
          });
        }
        row.forEach((cellText, cIdx) => {
          const cellX = tbl.x + cIdx * colWidth;
          if (cIdx > 0) {
            page.drawLine({
              x1: cellX,
              y1: rowBottom,
              x2: cellX,
              y2: rowTop,
              stroke: rgb(0.7, 0.72, 0.75),
              strokeWidth: 0.5
            });
          }
          page.drawText(cellText, {
            x: cellX + 6,
            y: rowBottom + 6,
            size: 10,
            font: rIdx === 0 ? "Helvetica-Bold" : "Helvetica",
            color: rgb(0.15, 0.15, 0.15)
          });
        });
        rowTop -= rowHeight;
      }
      cursorY = rowTop - 8;
    }
  }

  return doc.save();
}

function formatStarCalcCsv(rows: readonly string[][], filterOptions?: string, textCells?: ReadonlySet<string>): Uint8Array {
  const { separator: sep, quote, quoteAll, charset, includeBOM } = starCalcCsvOptions(filterOptions);

  const columns = rows.reduce((width, row) => Math.max(width, row.length), 0);
  const lines = rows.map((row, rowIndex) => {
    if (rowIndex === 0 && row.slice(1).every(cell => !cell)) {
      const marker = starCalcCsvMarker(row[0] ?? "", sep, quote);
      if (marker !== undefined) return marker;
    }
    return Array.from({ length: columns }, (_, column) => {
      const cell = row[column] ?? "";
      if (!quote) return cell;
      const mustQuote =
        quoteAll && (textCells?.has(`${rowIndex}:${column}`) ?? true) ||
        cell.includes(sep) ||
        cell.includes(quote) ||
        cell.includes("\n") ||
        cell.includes("\r");
      if (!mustQuote) return cell;
      const escaped = cell.split(quote).join(quote + quote);
      return `${quote}${escaped}${quote}`;
    }).join(sep);
  });
  return starCalcCsvEncoder(charset, includeBOM).encode(lines.join("\n") + "\n");
}

function renderBlocksToText(blocks: readonly DocBlock[], separator = "\n\n"): Uint8Array {
  const lines = blocks.map(block => {
    if (block.kind === "table") return (block.rows ?? []).map(row => row.join("\t")).join("\n");
    let text = block.text ?? "";
    if (block.htmlListLevel) {
      const marker = block.styles?.find(style => style.htmlListMarker);
      // Text uses Unicode defaults by actual list depth, independent of PDF glyphs.
      if (marker?.htmlListMarker === "bullet") text = "•◦▪"[(block.htmlListLevel - 1) % 3] + text.slice(1);
      text = " ".repeat(block.htmlListLevel * 4 + (marker ? 0 : 2)) + text;
    }
    return text;
  });
  return new TextEncoder().encode(lines.join(separator) + "\n");
}

function renderBlocksToHtml(blocks: readonly DocBlock[], title = "Document", rtf = false, authoredFonts = false, footnotesHtml = "", htmlInput = false): Uint8Array {
  const noteCounters = {footnote: 0, endnote: 0};
  const spacedBefore = authoredFonts && blocks.some(block => block.kind === "paragraph" && block.spaceBefore);
  const spacedAfter = authoredFonts && blocks.some(block => block.kind === "paragraph" && block.spaceAfter);
  let html = `<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>${escapeHtmlText(title)}</title></head><body>\n`;
  let footnotes = "";
  let listItems: NonNullable<DocBlock["htmlListItems"]> = [];
  for (const [blockIndex, b] of blocks.entries()) {
    const nextItems = b.htmlListItems ?? [];
    let shared = 0;
    while (shared < listItems.length && shared < nextItems.length && listItems[shared]!.id === nextItems[shared]!.id && listItems[shared]!.item === nextItems[shared]!.item) shared++;
    const sibling = listItems[shared] && nextItems[shared] && listItems[shared]!.id === nextItems[shared]!.id;
    for (let level = listItems.length - 1; level >= shared; level--) html += level === shared && sibling ? "</li>" : `</li></${listItems[level]!.format === "bullet" ? "ul" : "ol"}>`;
    for (let level = shared; level < nextItems.length; level++) {
      const item = nextItems[level]!;
      const type = item.format === "upperLetter" ? "A" : item.format === "lowerLetter" ? "a" : item.format === "upperRoman" ? "I" : item.format === "lowerRoman" ? "i" : "1";
      html += level === shared && sibling ? "<li>" : item.format === "bullet" ? "<ul><li>" : `<ol start="${item.start}" type="${type}"><li>`;
    }
    listItems = nextItems;
    // Empty paragraphs after hard breaks are emitted directly by the ODT writer.
    if (authoredFonts && b.kind === "paragraph" && b.text === "" && !b.styles?.length && blocks[blockIndex - 1]?.kind === "pageBreak") continue;
    const escapeText = (value: string, start: number, citation = false) => {
      if (citation) return escapeHtmlText(value).replaceAll(" ", "<code> </code>").replaceAll("\n", "<br>").replaceAll("\t", "<code>\t</code>");
      let text = "", offset = 0;
      if (authoredFonts && b.kind === "paragraph") {
        for (let at = value.indexOf(" "); at >= 0; at = value.indexOf(" ", at)) {
          let end = at + 1;
          while (value[end] === " ") end++;
          // Preserve paragraph edges and repeated spaces, including split styled runs.
          if (start + at === 0 || start + end === b.text?.length || b.text?.[start + at - 1] === " " || b.text?.[start + at + 1] === " ") {
            text += escapeHtmlText(value.slice(offset, at)) + `<code>${value.slice(at, end)}</code>`;
            offset = end;
          }
          at = end;
        }
      }
      // HTML source whitespace is already collapsed; ordinary block newlines are authored BRs.
      const breaks = htmlInput && !b.preformatted && (b.kind === "paragraph" || b.kind === "heading");
      return (text + escapeHtmlText(value.slice(offset))).replaceAll("\n", (breaks || rtf || authoredFonts && b.kind !== "table") ? "<br>" : "\n").replaceAll("\t", authoredFonts ? "<code>\t</code>" : "\t");
    };
    const styledText = (value: string, styles: DocBlock["styles"], row?: number, column?: number): string => {
      const paragraphs = row === undefined || column === undefined ? undefined : b.cellParagraphs?.[row]?.[column];
      let paragraphIndex = 0, paragraphStart = 0, paragraphStyleIndex = 0;
      let text = "", offset = 0, uri: string | undefined, endLink = "</a>", citation: NonNullable<DocBlock["styles"]>[number]["documentField"];
      let rubyEnd = 0;
      for (const [styleIndex, style] of (styles ?? []).entries()) {
        if (styleIndex < rubyEnd) continue;
        if (style.htmlNote) {
          if (uri) {text += endLink; uri = undefined; citation = undefined;}
          const {kind, number, paragraphs} = style.htmlNote, label = value.slice(style.start, style.end);
          text += escapeText(value.slice(offset, style.start), offset) + htmlNoteAnchor(kind, number, label);
          footnotes += `<div id="sd${kind}${number}">` + paragraphs.map((paragraph, index) => `<p>${index ? "" : htmlNoteAnchor(kind, number, label, true)}${escapeHtmlText(paragraph).replaceAll("\n", "<br>")}</p>`).join("") + "</div>\n";
          offset = style.end;
          continue;
        }
        if (rtf && style.noteId) {
          if (uri) {text += endLink; uri = undefined; citation = undefined;}
          const kind = style.noteKind!;
          const label = formatNoteCounter(++noteCounters[kind], kind === "endnote" ? "lowerRoman" : "decimal");
          text += escapeText(value.slice(offset, style.start), offset) + htmlNoteAnchor(kind, style.noteId, label);
          offset = style.end;
          continue;
        }
        if (authoredFonts && style.noteId) {
          if (uri) {text += endLink; uri = undefined; citation = undefined;}
          text += escapeText(value.slice(offset, style.start), offset);
          text += `<a role="doc-noteref" href="#rtf-note-${style.noteId}">${style.noteId}</a>`;
          offset = style.end;
          continue;
        }
        if (authoredFonts && style.ruby && b.kind === "paragraph") {
          if (uri) {text += endLink; uri = undefined; citation = undefined;}
          text += escapeText(value.slice(offset, style.start), offset);
          rubyEnd = styleIndex + 1;
          while (styles![rubyEnd]?.ruby?.id === style.ruby.id) rubyEnd++;
          const base = styles!.slice(styleIndex, rubyEnd).filter(run => !run.ruby!.annotation);
          const first = base[0]!.start, end = base.at(-1)!.end;
          const content = styledText(value.slice(first, end), base.map(run => ({...run, ruby: undefined, start: run.start - first, end: run.end - first})));
          text += `<a href="rtf-ruby:${blockIndex}:${styleIndex}" data-rtf-ruby="true">${content}</a>`;
          offset = styles![rubyEnd - 1]!.end;
          continue;
        }
        if (authoredFonts && (style.legacyDropdown || style.documentField?.name === "form-checkbox")) {
          if (uri) { text += endLink; uri = undefined; citation = undefined; }
          text += escapeText(value.slice(offset, style.start), offset);
          // Carry an empty editable control through HTML normalization.
          const kind = style.legacyDropdown ? "dropdown" : "checkbox";
          text += `<a href="rtf-${kind}:${blockIndex}:${styleIndex}" data-rtf-${kind}="true">\ufffc</a>`;
          offset = style.end;
          continue;
        }
        const field = authoredFonts && (style.documentField?.name === "bookmark-page" || style.documentField?.name === "bookmark-ref" || style.documentField?.name === "sequence" || style.documentField?.name === "bibliography-mark" || style.documentField?.name === "form-text") ? style.documentField : undefined;
        if (!field && !style.image && !style.uri && !style.fontFamily && !style.size && !style.color && !style.highlight && !style.bold && !style.italic && style.underline !== 1 && style.strike !== true && style.verticalAlign !== "superscript" && style.verticalAlign !== "subscript") continue;
        if (uri && (style.start > offset || (field ? (field.name === "form-text" || field.name === "sequence") ? citation?.name !== field.name || citation.id !== field.id : field !== citation : citation || style.uri !== uri))) { text += endLink; uri = undefined; citation = undefined; }
        text += escapeText(value.slice(offset, style.start), offset);
        if ((field || style.uri) && !uri) {
          citation = field; uri = field ? `rtf-${field.name === "sequence" ? "sequence" : (field.name === "form-text" || field.name === "bookmark-ref") ? "formtext" : "citation"}:${blockIndex}:${styleIndex}${row === undefined ? "" : `:${row}:${column}`}` : style.uri!;
          endLink = "</a>";
          let appearance = field?.name === "bibliography-mark" && b.kind === "paragraph" ? b.paragraphFont : undefined;
          if (field?.name === "bibliography-mark" && paragraphs) {
            while (paragraphs[paragraphIndex] && style.start >= paragraphStart + paragraphs[paragraphIndex]!.text.length) {
              paragraphStart += paragraphs[paragraphIndex++]!.text.length;
              if (value[paragraphStart] === "\n") paragraphStart++;
              paragraphStyleIndex = 0;
            }
            const paragraph = paragraphs[paragraphIndex], local = style.start - paragraphStart;
            while (paragraph?.styles[paragraphStyleIndex] && paragraph.styles[paragraphStyleIndex]!.end <= local) paragraphStyleIndex++;
            const run = paragraph?.styles[paragraphStyleIndex];
            if (run && run.start <= local && run.documentField === field) appearance = paragraph!.paragraphFont;
          }
          if (appearance) {
            text += `<span${appearance.sourceFontFamily ? ` data-rtf-font-family="${escapeHtmlText(appearance.sourceFontFamily)}"` : ""}${appearance.size !== undefined ? ` data-rtf-font-size="${appearance.size}pt"` : ""}${appearance.color ? ` data-rtf-color="${appearance.color === "auto" ? "auto" : `#${appearance.color}`}"` : ""}${appearance.autoKerning !== undefined ? ` data-rtf-auto-kerning="${appearance.autoKerning}"` : ""}>${appearance.bold ? "<b>" : ""}${appearance.italic ? "<i>" : ""}`;
            endLink += `${appearance.italic ? "</i>" : ""}${appearance.bold ? "</b>" : ""}</span>`;
          }
          text += `<a href="${escapeHtmlText(uri)}"${field ? ` data-rtf-${field.name === "sequence" ? "sequence" : (field.name === "form-text" || field.name === "bookmark-ref") ? "formtext" : "citation"}="true"` : ""}>`;
          if (field?.name === "bookmark-ref" || field?.name === "form-text" || field?.name === "sequence") {
            let end = style.end;
            for (let at = styleIndex + 1; at < styles!.length && styles![at]!.documentField?.name === field.name && styles![at]!.documentField?.id === field.id && styles![at]!.start === end; at++) end = styles![at]!.end;
            // Keep empty fields through HTML normalization. The ODT writer
            // removes this owned placeholder when restoring the field marks.
            if (end === style.start) text += "\ufffc";
          }
        }
        if (field?.name === "bibliography-mark") {
          text += escapeText(value.slice(style.start, style.end), style.start, true); offset = style.end;
          continue;
        }
        if (style.image) {
          const {bytes, width, height} = style.image;
          if (authoredFonts && (b.kind === "paragraph" || b.kind === "table") && bytes[0] === 137) text += `<img src="rtf-image:${blockIndex}:${styleIndex}${row === undefined ? "" : `:${row}:${column}`}`;
          else {
            text += `<img src="data:image/${bytes[0] === 255 ? "jpeg" : "png"};base64,`;
            for (let at = 0; at < bytes.length; at += 12288) text += btoa(String.fromCharCode(...bytes.subarray(at, at + 12288)));
          }
          text += `" width="${width * 96 / 72}" height="${height * 96 / 72}">`;
          offset = style.end;
          continue;
        }
        // Restore the HTML base size before sup/sub applies its script scaling.
        const size = style.htmlEscapement?.size ?? style.size;
        const verticalAlign = style.htmlEscapement ? style.htmlEscapement.percent > 0 ? "superscript" : "subscript" : style.verticalAlign;
        const css = [style.caps === undefined ? "" : `text-transform:${style.caps ? "uppercase" : "none"}`, style.color ? `color:#${escapeHtmlText(style.color.toLowerCase())}` : "", style.highlight ? `background-color:#${typeof style.highlight === "string" ? escapeHtmlText(style.highlight) : "FFFF00"}` : "", size ? `font-size:${size}pt` : "", style.fontFamily ? `font-family:&quot;${escapeHtmlText(editableFontFamily(style.fontFamily)!)}&quot;` : ""].filter(Boolean).join(";");
        text += (css ? `<span${authoredFonts && style.rtfCharacterStyle ? ` data-rtf-character-style="RtfChar${style.rtfCharacterStyle.index}"${style.bold || style.characterBoldReset || style.rtfCharacterStyle.bold !== undefined ? ` data-rtf-character-weight="${style.bold ? "bold" : "normal"}"` : ""}` : ""}${authoredFonts && style.boldReset ? ' data-rtf-bold-reset="true"' : ""}${authoredFonts && style.pageField ? ` data-rtf-page-field="${style.pageField}"` : ""}${authoredFonts && style.italicCs !== undefined ? ` data-rtf-italic-cs="${style.italicCs}"` : ""}${authoredFonts && style.boldCs ? ` data-rtf-bold-cs="true"` : ""}${authoredFonts && style.sizeCs !== undefined ? ` data-rtf-font-size-cs="${style.sizeCs}pt"` : ""}${authoredFonts && style.fontFamilyCs ? ` data-rtf-font-family-cs="${escapeHtmlText(style.fontFamilyCs)}"` : ""}${authoredFonts && style.sourceFontFamily ? ` data-rtf-font-family="${escapeHtmlText(style.sourceFontFamily)}"` : ""}${authoredFonts && style.size !== undefined ? ` data-rtf-font-size="${style.size}pt"` : ""}${authoredFonts ? ` data-rtf-color="${style.color ? `#${escapeHtmlText(style.color)}` : "auto"}"` : ""}${authoredFonts && style.position ? ` data-rtf-position="${style.position * 50 / (style.size ?? 12)}% 100%"` : ""}${authoredFonts && style.hidden !== undefined ? ` data-rtf-hidden="${style.hidden}"` : ""}${authoredFonts && (style.border || style.borderNone) ? ` data-rtf-border="${style.borderNone ? noRunBorder : packRunBorder(style.border)}"` : ""}${authoredFonts && style.outline !== undefined ? ` data-rtf-outline="${style.outline}"` : ""}${authoredFonts && (style.highlight || style.shading !== undefined) ? ` data-rtf-highlight="${style.highlight ? `#${typeof style.highlight === "string" ? escapeHtmlText(style.highlight) : "ffff00"}` : style.shading ? `#${style.shading}` : "transparent"}"` : ""}${authoredFonts && style.smallCaps !== undefined ? ` data-rtf-small-caps="${style.smallCaps}"` : ""}${authoredFonts && style.languageCs ? ` data-rtf-language-cs="${escapeHtmlText(style.languageCs)}"` : ""}${authoredFonts && style.languageAsian ? ` data-rtf-language-asian="${escapeHtmlText(style.languageAsian)}"` : ""}${authoredFonts && style.language ? ` data-rtf-language="${escapeHtmlText(style.language)}"` : ""}${authoredFonts && style.caps !== undefined ? ` data-rtf-caps="${style.caps}"` : ""}${authoredFonts && style.horizontalScale !== undefined ? ` data-rtf-horizontal-scale="${style.horizontalScale}"` : ""}${authoredFonts && style.characterSpacing !== undefined ? ` data-rtf-character-spacing="${style.characterSpacing}"` : ""}${authoredFonts && style.imprint !== undefined ? ` data-rtf-imprint="${style.imprint}"` : ""}${authoredFonts && style.shadow !== undefined ? ` data-rtf-shadow="${style.shadow}"` : ""}${authoredFonts && style.autoKerning !== undefined ? ` data-rtf-auto-kerning="${style.autoKerning}"` : ""}${authoredFonts && b.kind !== "table" && (style.underline === 2 || style.underline === 3 || style.underline === 4 || style.start === style.end && style.underline !== undefined) ? ` data-rtf-underline="${style.underline}"` : ""}${authoredFonts && b.kind !== "table" && (style.strike === "double" || style.start === style.end && style.strike === true) ? ` data-rtf-strike="${style.strike === true ? "single" : "double"}"` : ""} style="${css}">` : "") + (verticalAlign === "superscript" ? "<sup>" : verticalAlign === "subscript" ? "<sub>" : "") + (style.bold ? "<b>" : "") + (style.italic ? "<i>" : "") + (style.underline === 1 ? "<u>" : "") + (style.strike === true ? "<s>" : "") +
          escapeText(value.slice(style.start, style.end), style.start, field?.name === "form-text" || field?.name === "sequence") +
          (style.strike === true ? "</s>" : "") + (style.underline === 1 ? "</u>" : "") + (style.italic ? "</i>" : "") + (style.bold ? "</b>" : "") + (verticalAlign === "superscript" ? "</sup>" : verticalAlign === "subscript" ? "</sub>" : "") + (css ? "</span>" : "");
        offset = style.end;
      }
      if (uri) text += endLink;
      text += escapeText(value.slice(offset), offset);
      return text;
    };
    // Match the retained DOCX HTML writer: named targets belong to their
    // existing paragraph, outside any clickable or styled text runs.
    const destinations = (b.bookmarks ?? []).filter(mark => mark.start).map(mark => `<a name="${escapeHtmlText(mark.name)}"></a>`).join("");
    const text = destinations + styledText(b.text ?? "", b.styles);
    const css = [
      b.alignment === "center" || b.alignment === "right" ? `text-align:${b.alignment}` : "",
      !authoredFonts && b.indent?.left ? `margin-left:${b.indent.left}pt` : "",
      !authoredFonts && b.indent?.right ? `margin-right:${b.indent.right}pt` : "",
      !authoredFonts && b.indent?.firstLine ? `text-indent:${b.indent.firstLine}pt` : "",
      b.spaceBefore === undefined ? "" : `margin-top:${b.spaceBefore}pt`,
      b.spaceAfter === undefined ? "" : `margin-bottom:${b.spaceAfter}pt`,
      b.kind === "paragraph" && b.bottomBorder ? `border-bottom:${b.bottomBorder.width}pt solid #${b.bottomBorder.color.toLowerCase()};padding-bottom:${b.bottomBorder.space}pt` : "",
      b.kind === "paragraph" && b.paragraphBox?.borders.top && b.paragraphBox.borders.top.style === undefined ? `border-top:${b.paragraphBox.borders.top.width}pt solid #${b.paragraphBox.borders.top.color.toLowerCase()};padding-top:${b.paragraphBox.padding.top ?? 0}pt` : "",
      b.kind === "paragraph" && b.paragraphBox?.borders.left && b.paragraphBox.borders.left.style === undefined ? `border-left:${b.paragraphBox.borders.left.width}pt solid #${b.paragraphBox.borders.left.color.toLowerCase()};padding-left:${b.paragraphBox.padding.left ?? 0}pt` : "",
      b.kind === "paragraph" && b.paragraphBox?.borders.right && b.paragraphBox.borders.right.style === undefined ? `border-right:${b.paragraphBox.borders.right.width}pt solid #${b.paragraphBox.borders.right.color.toLowerCase()};padding-right:${b.paragraphBox.padding.right ?? 0}pt` : "",
      rtf && (!b.lineSpacing || b.lineSpacing.rule === "auto") ? `line-height:${(b.lineSpacing?.line ?? 240) / 240 * 100}%` : rtf && b.lineSpacing?.rule === "atLeast" ? `line-height:${b.lineSpacing.line / 20}pt` : "",
      b.keepLines === undefined ? "" : `page-break-inside:${b.keepLines ? "avoid" : "auto"}`,
      b.keepNext === undefined ? "" : `page-break-after:${b.keepNext ? "avoid" : "auto"}`,
      b.kind === "paragraph" && blocks[blockIndex - 1]?.kind === "pageBreakBefore" ? "page-break-before:always" : "",
      b.widowControl === undefined ? "" : `widows:${b.widowControl ? 2 : 1};orphans:${b.widowControl ? 2 : 1}`,
      b.paragraphFill === undefined ? "" : `background-color:${b.paragraphFill ? `#${b.paragraphFill.toUpperCase()}` : "transparent"}`
    ].filter(Boolean).join(";");
    const style = `${authoredFonts && b.paragraphBox ? ` data-rtf-paragraph-borders="${escapeHtmlText(JSON.stringify(b.paragraphBox))}"` : ""}${authoredFonts && b.paragraphFill ? ` data-rtf-paragraph-fill="#${b.paragraphFill}"` : ""}${authoredFonts && b.paragraphMarkHidden ? ' data-rtf-hidden-mark="true"' : ""}${authoredFonts && b.direction === "rtl" ? ' data-rtf-direction="rtl"' : ""}${authoredFonts && b.keepNext !== undefined ? ` data-rtf-keep-next="${b.keepNext}"` : ""}${authoredFonts && b.keepLines !== undefined ? ` data-rtf-keep-lines="${b.keepLines}"` : ""}${authoredFonts && b.widowControl ? ' data-rtf-widows="2"' : ""}${authoredFonts && b.lineSpacing?.rule === "atLeast" ? ` data-rtf-minimum-line-height="${b.lineSpacing.line / 20}pt"` : ""}${authoredFonts && b.lineSpacing?.rule === "auto" ? ` data-rtf-line-height="${b.lineSpacing.line / 240 * 100}%"` : authoredFonts && b.lineSpacing?.rule === "exact" ? ` data-rtf-line-height="${b.lineSpacing.line / 20}pt"` : ""}${spacedBefore && b.kind === "paragraph" ? ` data-rtf-space-before="${b.spaceBefore ?? 0}pt"` : ""}${spacedAfter && b.kind === "paragraph" ? ` data-rtf-space-after="${b.spaceAfter ?? 0}pt"` : ""}${authoredFonts && b.alignment ? ` data-rtf-alignment="${b.alignment}"` : ""}${authoredFonts && (b.list || b.indent?.left) ? ` data-rtf-left-indent="${b.indent?.left ?? 0}pt"` : ""}${authoredFonts && (b.list || b.indent?.firstLine) ? ` data-rtf-first-line-indent="${b.indent?.firstLine ?? 0}pt"` : ""}${authoredFonts && b.indent?.right ? ` data-rtf-right-indent="${b.indent.right}pt"` : ""}${authoredFonts && b.kind === "paragraph" && b.tabStops?.length ? ` data-rtf-tab-stops="${b.tabStops.map(stop => `${stop.position},${stop.alignment},${stop.leader ?? ""}`).join(";")}"` : ""}${css ? ` style="${css}"` : ""}`;
    if (b.kind === "heading") {
      const level = b.outline?.level;
      const tag = `h${level && level <= 6 ? level : 1}`;
      html += `<${tag}${style}>${text}</${tag}>\n`;
    } else if (b.kind === "paragraph") {
      const tag = b.preformatted ? "pre" : "p";
      html += `<${tag}${style}>${text}</${tag}>\n`;
    } else if (b.kind === "table" && b.rows) {
      html += "<table>\n";
      for (const [row, cells] of b.rows.entries()) {
        html += `  <tr>${cells.map((cell, column) => `<td>${styledText(cell, b.cellStyles?.[row]?.[column], row, column)}</td>`).join("")}</tr>\n`;
      }
      html += "</table>\n";
    }
  }
  for (let level = listItems.length - 1; level >= 0; level--) html += `</li></${listItems[level]!.format === "bullet" ? "ul" : "ol"}>`;
  if (footnotesHtml) html += rtf ? footnotesHtml : `<section role="doc-endnotes"><ol>${footnotesHtml}</ol></section>`;
  html += footnotes + "</body></html>\n";
  return new TextEncoder().encode(html);
}

function* parseOdtBlocks(zipBytes: Uint8Array, signal: AbortSignal, pdf = false, plainText = false, html = false, encoded = false, inputPath?: string): Generator<() => Promise<void>, {blocks: DocBlock[]; title: string; author: string; subject: string; keywords: string}> {
  const entries = readZipArchiveEntries(zipBytes);
  const metadata = documentMetadata(pdf ? entries.get("meta.xml") : undefined, true);
  const contentXml = entries.get("content.xml");
  if (!contentXml) return {blocks: [{ kind: "paragraph", text: "" }], ...metadata};
  if (pdf) return {blocks: odtPdfBlocks(contentXml, entries, inputPath), ...metadata};
  const xml = new TextDecoder().decode(contentXml);
  if (html) {
    const blocks = odtHtmlBlocks(xml);
    if (blocks) return {blocks, ...metadata};
  }
  const blocks: DocBlock[] = [];
  if (plainText) {
    const root = parseXml(xml);
    const pageFields = new Map((encoded ? [...pptxElements(root, "page-number", "page-count")] : [])
      .filter(element => element.namespace === "urn:oasis:names:tc:opendocument:xmlns:text:1.0")
      .map(element => [element, element.text]));
    if (pageFields.size) yield async () => (await import("./odt-text-page-fields.js")).odtTextPageFields(zipBytes, contentXml, root, pageFields, signal);
    const textNamespace = "urn:oasis:names:tc:opendocument:xmlns:text:1.0";
    const styleNamespace = "urn:oasis:names:tc:opendocument:xmlns:style:1.0";
    const listStyles = new Map<string, XmlElement>();
    const definitions = entries.get("styles.xml");
    for (const owner of [...(definitions ? [parseXml(new TextDecoder().decode(definitions))] : []), root]) {
      for (const style of pptxElements(owner, "list-style")) {
        const name = style.attributes.find(attribute => attribute.namespace === styleNamespace && attribute.localName === "name")?.value;
        if (style.namespace === textNamespace && name) listStyles.set(name, style);
      }
    }
    const text = (element: XmlElement): string => {
      if (pageFields.has(element)) return pageFields.get(element)!;
      if ((element.localName === "ruby-text" || element.localName === "note-body") && element.namespace === "urn:oasis:names:tc:opendocument:xmlns:text:1.0") return "";
      if (element.localName === "annotation" && element.namespace === "urn:oasis:names:tc:opendocument:xmlns:office:1.0") return "";
      if (element.namespace === "urn:oasis:names:tc:opendocument:xmlns:text:1.0") {
        if (element.localName === "line-break") return "\n";
        if (element.localName === "tab") return "\t";
        if (element.localName === "s") {
          const count = Number(element.attributes.find(attribute => attribute.localName === "c" && attribute.namespace === element.namespace)?.value ?? 1);
          if (!Number.isSafeInteger(count) || count < 1 || count > 16384) throw new Error("ODF space count exceeds limit");
          return " ".repeat(count);
        }
      }
      return element.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" || part.kind === "cdata" ? part.text : "").join("");
    };
    const listNumber = (value: string | undefined, fallback: number) => {
      if (value === undefined) return fallback;
      const number = Number(value);
      if (value.length > 256 || !Number.isSafeInteger(number) || number < 0) throw new Error("Invalid ODT list number");
      return number;
    };
    const pending: Array<{element: XmlElement; depth: number; style: XmlElement | undefined; item: {labeled: boolean} | undefined; numbering: {rule: XmlElement; counter: number} | undefined}> = [{element: root, depth: 0, style: undefined, item: undefined, numbering: undefined}];
    while (pending.length) {
      const current = pending.pop()!, {element} = current;
      let {depth, style, item, numbering} = current;
      if (element.namespace === textNamespace) {
        if (element.localName === "list") {
          depth++;
          if (depth > 64) throw new Error("Unsupported ODT list nesting: more than 64 levels");
          const name = element.attributes.find(attribute => attribute.namespace === textNamespace && attribute.localName === "style-name")?.value;
          if (name !== undefined) style = listStyles.get(name);
          const rule = style?.children.find(level => level.namespace === textNamespace && level.localName === "list-level-style-number" &&
            listNumber(level.attributes.find(attribute => attribute.namespace === textNamespace && attribute.localName === "level")?.value, 1) === depth);
          numbering = rule ? {rule, counter: listNumber(rule.attributes.find(attribute => attribute.namespace === textNamespace && attribute.localName === "start-value")?.value, 1) - 1} : undefined;
          item = undefined;
        } else if (element.localName === "list-item" || element.localName === "list-header") {
          item = {labeled: element.localName === "list-header"};
          if (numbering && !item.labeled) numbering.counter = listNumber(element.attributes.find(attribute => attribute.namespace === textNamespace && attribute.localName === "start-value")?.value, numbering.counter + 1);
        }
      }
      if (element.namespace === "urn:oasis:names:tc:opendocument:xmlns:text:1.0" && (element.localName === "p" || element.localName === "h")) {
        let value = text(element);
        if (item && !item.labeled && numbering) {
          const {rule, counter} = numbering;
          const attribute = (name: string) => {
            const value = rule.attributes.find(attribute => attribute.namespace === styleNamespace && attribute.localName === name)?.value;
            if (value !== undefined && value.length > 256) throw new Error("Invalid ODT list attribute");
            return value;
          };
          const format = attribute("num-format");
          if (format === "1" || format === "a" || format === "A" || format === "I" || format === "i") {
            value = "    ".repeat(depth) + (attribute("num-prefix") ?? "") +
              formatCounter(counter, format === "I" ? "upperRoman" : format === "i" ? "lowerRoman" : format === "A" ? "upperLetter" : format === "a" ? "lowerLetter" : "decimal") + (attribute("num-suffix") ?? "") + " " + value;
          }
          item.labeled = true;
        }
        if (item && depth && style?.children.some(level => level.namespace === textNamespace && level.localName === "list-level-style-bullet" &&
            Number(level.attributes.find(attribute => attribute.namespace === textNamespace && attribute.localName === "level")?.value) === depth)) {
          // Writer normalizes authored bullet glyphs and indents continuations.
          value = "    ".repeat(depth) + (item.labeled ? " " : ["•", "◦", "▪"][(depth - 1) % 3]) + " " + value;
          item.labeled = true;
        }
        blocks.push({kind: element.localName === "h" ? "heading" : "paragraph", text: value});
      } else if (element.namespace === "urn:oasis:names:tc:opendocument:xmlns:table:1.0" && element.localName === "table") {
        const active = new Map<number, {end: number; span: number}>();
        const rows = [...pptxElements(element, "table-row")].map((row, rowNumber) => {
          const values: string[] = [];
          let column = 0, covered = 0;
          for (const cell of row.children) {
            if (cell.namespace !== element.namespace) continue;
            if (cell.localName === "covered-table-cell") {
              if (covered) { covered--; continue; }
              const owner = active.get(column);
              if (!owner || owner.end < rowNumber) { column++; continue; }
              covered = owner.span - 1;
              column += owner.span;
              values.push("");
            } else if (cell.localName === "table-cell") {
              const span = Number(cell.attributes.find(a => a.namespace === element.namespace && a.localName === "number-columns-spanned")?.value ?? 1);
              const height = Number(cell.attributes.find(a => a.namespace === element.namespace && a.localName === "number-rows-spanned")?.value ?? 1);
              if (!Number.isSafeInteger(span) || span < 1 || !Number.isSafeInteger(height) || height < 1 ||
                !Number.isSafeInteger(column + span) || !Number.isSafeInteger(rowNumber + height - 1)) throw new Error("Invalid ODT table span");
              if (height > 1) active.set(column, {end: rowNumber + height - 1, span});
              covered = span - 1;
              column += span;
              const paragraphs: string[] = [], pending = [cell];
              while (pending.length) {
                const element = pending.pop()!;
                if (element.namespace === "urn:oasis:names:tc:opendocument:xmlns:text:1.0" && (element.localName === "p" || element.localName === "h")) paragraphs.push(text(element));
                else pending.push(...[...element.children].reverse());
              }
              values.push(paragraphs.join("\n"));
            }
          }
          return values;
        }).filter(row => row.length);
        if (rows.length) blocks.push({kind: "table", rows});
      } else for (let index = element.children.length - 1; index >= 0; index--) {
        pending.push({element: element.children[index]!, depth, style, item, numbering});
      }
    }
    return {blocks: blocks.length ? blocks : [{kind: "paragraph", text: text(root).trim()}], ...metadata};
  }
  // Accept legacy fragments as well as namespaced OpenDocument packages.
  const root = parseXml(`<root xmlns:office="office" xmlns:text="text" xmlns:table="table" xmlns:style="style">${xml.startsWith("<?xml") ? xml.slice(xml.indexOf("?>") + 2) : xml}</root>`);
  const styles = new Map<string, XmlElement>();
  const definitions = entries.get("styles.xml");
  for (const owner of [...(definitions ? [parseXml(new TextDecoder().decode(definitions))] : []), root]) {
    for (const style of [...pptxElements(owner, "style"), ...pptxElements(owner, "default-style")]) {
      const family = style.attributes.find(a => a.localName === "family")?.value;
      if (family === "paragraph") styles.set(`paragraph:${style.attributes.find(a => a.localName === "name")?.value ?? ""}`, style);
    }
  }
  const text = (node: XmlElement): string => node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" || part.kind === "cdata" ? part.text : "").join("");
  const pending = [...root.children].reverse();
  while (pending.length) {
    const element = pending.pop()!;
    if (element.name === "text:p" || element.name === "text:h") {
      const value = text(element).trim();
      let name = element.attributes.find(a => a.localName === "style-name")?.value ?? "", remaining = styles.size + 1;
      let hyphenate: boolean | undefined;
      while (true) {
        if (!remaining--) throw new Error("Invalid ODT paragraph style inheritance cycle");
        const style = styles.get(`paragraph:${name}`);
        const flag = style?.children.find(child => child.localName === "text-properties")?.attributes.find(a => a.localName === "hyphenate")?.value;
        if (flag === "true" || flag === "1") hyphenate ??= true;
        else if (flag === "false" || flag === "0") hyphenate ??= false;
        if (!name) break;
        name = style?.attributes.find(a => a.localName === "parent-style-name")?.value ?? "";
      }
      if (value) blocks.push({kind: element.name === "text:h" ? "heading" : "paragraph", text: value, textAlignment: odtTextAlignment(element, styles), hyphenate: hyphenate ?? false});
    } else if (element.name === "table:table") {
      const rows = [...pptxElements(element, "table-row")].map(row =>
        [...pptxElements(row, "table-cell")].map(cell => text(cell).trim())).filter(row => row.length);
      if (rows.length) blocks.push({kind: "table", rows});
    } else pending.push(...[...element.children].reverse());
  }
  return {blocks: blocks.length ? blocks : [{kind: "paragraph", text: text(root).trim()}], ...metadata};
}

function parseRtfBlocks(rtfBytes: Uint8Array, pdf = false, html = false, editable?: "docx" | "odt", txt = false, referencePages?: ReadonlyMap<string, number>): {addParaTableSpacing: boolean; namedStyles: RtfStyle[]; trackRevisions: boolean; pageReferences: boolean; blocks: DocBlock[]; stories: DocxStories[]; notesXml: Record<"footnote" | "endnote", string>; footnotesHtml: string; comments: RtfDocxComments} {
  let addParaTableSpacing = true;
  let pageReferences = false;
  const comments = new RtfDocxComments();
  const notesXml = {footnote: "", endnote: ""};
  let noteKind: "footnote" | "endnote" = "footnote", footnotesHtml = "";
  let pdfNote: RtfPdfFootnote | undefined, paragraphNotes: FootnoteLine<Uint8Array>[] = [];
  let pdfEndnote: RtfPdfEndnote | undefined, endnotesStarted = false, endnoteCursor = 0;
  const endnoteText: ReturnType<RtfPdfEndnote["text"]>[] = [];
  const fontNames = new Map<number, string>();
  const fonts = new Map<number, number>(), colors = new Map<number, number>();
  const uris = new Map<number, string>();
  const paragraphStyles = new Map<number, RtfStyle>(), characterStyles = new Map<number, RtfStyle>();
  const fields = new Map<number, DocxDocumentField>();
  let uriText = "";
  const dropdownFields = new Map<number, {selection: number; choices: string[]}>();
  let choices: string[] = [], choice = "";
  const sequenceCounters = new Map<string, number>();
  const listState = new Map<number, number>();
  let list: RtfList | undefined;
  const referenceGroups: number[] = [], referenceLists = new Map<number, number>(), referenceFonts = new Set<number>();
  const referenceStarts = new Map<string, number>(), referenceTargets = new Map<string, {start: number; end: number}>();
  let referenceSource = "", referenceName = "", referenceValue = "";
  let trackRevisions = false;
  const revisionAuthors = new Map<number, string>();
  const groups: number[] = [], steps = rtfTextSteps(rtfBytes.length, pdf, editable, txt, html), blocks: DocBlock[] = [];
  let pageSize: DocxPageSize & {margins: DocxStories["margins"]; sectionIndex: number} = {width: 612, height: 792, margins: {left: 72, right: 72, top: 72, bottom: 72, header: 36, footer: 36}, sectionIndex: 0};
  let labelOffset = 0;
  const stories: DocxStories = {bodyFontMetrics: true, header: [], footer: [], margins: pageSize.margins};
  let story: DocxStoryContent | undefined, storyFirstLine = true, footerLineDescent = 0;
  let storyKind: "header" | "footer" = "header";
  let storyLineSpacing: DocxLineSpacing | undefined;
  let storyAlignment: "left" | "center" | "right" = "left";
  let leftIndent = 0, firstLineIndent = 0, rightIndent = 0;
  let textAlignment: DocBlock["textAlignment"];
  let pageBreakBefore = false, keepLines = false, keepNext = false, widowControl = false, outlineLevel = 0;
  let paragraphBox: DocBlock["paragraphBox"];
  let paragraphFill: string | undefined;
  let lineSpacing: DocBlock["lineSpacing"];
  let text = "", styles: NonNullable<DocBlock["styles"]> = [];
  let bookmarks: NonNullable<DocBlock["bookmarks"]> = [], bookmarkName = "";
  let spaceBefore = 0, spaceAfter = 0;
  let beforeAuto: boolean | undefined, afterAuto: boolean | undefined, contextualSpacing = false;
  let direction: "ltr" | "rtl" = "ltr";
  let alignment: "left" | "center" | "right" | "both" | "distribute" | undefined;
  let pageNumberStart: number | undefined;
  let defaultTabStop: number | undefined;
  let tabs: {stops: DocxTabStop[]; alignment: DocxTabStop["alignment"]; leader: DocxTabStop["leader"]; shared: boolean; style: number; bodyParagraph: boolean} = {stops: [], alignment: "left", leader: undefined, shared: false, style: 0, bodyParagraph: true};
  const tabGroups: typeof tabs[] = [];
  let paragraphTabs: DocxTabStop[] | undefined, emptyParagraphTabs: DocxTabStop[] | undefined, paragraphStyle: number | undefined;
  let table: DocBlock | undefined, inRow = false, edge = 0, cellParagraphStart = 0, cellStyleStart = 0;
  let row: string[] = [], rowStyles: NonNullable<DocBlock["styles"]>[] = [], widths: number[] = [];
  const paragraphAppearance = (): DocBlock["paragraphFont"] => {
    let selected: number | undefined = paragraphStyle;
    let appearance: Partial<Extract<RtfTextStep, {kind: "style-definition"}>> = {};
    const seen = new Set<number>();
    while (selected !== undefined && !seen.has(selected)) {
      const declaration = paragraphStyles.get(selected);
      if (!declaration) break;
      seen.add(selected); appearance = {...declaration, ...appearance};
      selected = declaration.basedOn;
    }
    const sourceFontFamily = appearance.font === undefined ? undefined : fontNames.get(appearance.font);
    const color = appearance.color === undefined ? "auto" : appearance.color === 0 ? "auto" : colors.get(appearance.color)?.toString(16).padStart(6, "0");
    return {size: appearance.size, bold: appearance.bold ?? false, italic: appearance.italic ?? false,
      fontFamily: appearance.font === undefined ? undefined : docxFontFamilies[fonts.get(appearance.font) ?? 0], sourceFontFamily, color, autoKerning: appearance.autoKerning ?? true};
  };
  const paragraph = (empty = false, paragraphMarkHidden = false) => {
    const value = pdf || txt || editable && !inRow ? text : text.trimEnd();
    const paragraphFont = editable === "odt" && styles.some(style => style.documentField?.name === "bibliography-mark") ? paragraphAppearance() : undefined;
    const image = !html && value === "\ufffc" ? styles[0]?.image : undefined;
    if (image && !(editable === "docx" && !inRow && !story && image.bytes[0] === 137) && !(editable === "odt" && !inRow && !table && !story && image.bytes[0] === 137)) {
      const previous = blocks.at(-1);
      if (previous?.kind === "paragraph") previous.spaceAfter = 0;
      blocks.push({kind: "image", pageSize, imageBytes: image.bytes, width: image.width, height: image.height, crop: image.crop,
        imageMargins: {left: 0, right: 0, top: -11, bottom: 11}, spaceAfter: 0});
    } else if (value || empty || bookmarks.length || comments.marks.has(blocks.length) || styles.some(style => style.documentField?.name === "bookmark-ref" || style.documentField?.name === "sequence" || style.documentField?.name === "form-text" || style.documentField?.name === "form-checkbox")) blocks.push({kind: "paragraph", spacingContext: {style: String(paragraphStyle ?? tabs.style), enabled: contextualSpacing}, paragraphStyle: editable && paragraphStyle !== undefined ? paragraphStyles.get(paragraphStyle) : undefined, list, text: value, ...(paragraphMarkHidden ? {paragraphMarkHidden} : {}), ...(bookmarks.length ? {bookmarks} : {}), ...(outlineLevel ? {outline: {level: outlineLevel, title: value.trim()}} : {}), ...(paragraphFont ? {paragraphFont} : {}), ...(paragraphTabs?.length ? {tabStops: paragraphTabs} : {}), pageSize, lineSpacing, pageBreakBefore, keepLines, keepNext, widowControl, textAlignment, paragraphFill, paragraphBox, indent: pdf || html || editable === "docx" || editable === "odt" ? {left: leftIndent / 20, firstLine: (firstLineIndent - labelOffset) / 20, right: rightIndent / 20} : undefined, direction, alignment, spaceBefore, ...(beforeAuto === undefined ? {} : {beforeAuto}), spaceAfter, ...(afterAuto === undefined ? {} : {afterAuto}),
      // RTF hyperlink ownership ends a Writer layout portion even when its
      // font properties are unchanged. Reuse the PDF painter's portion cursor.
      ...(pdf ? {defaultTabStop: defaultTabStop ?? 36, bodyGlyphOriginOffset: 0.1, portionBoundaries: styles.filter((style, index) => index > 0 && styles[index - 1]!.uri !== style.uri).map(style => style.start)} : {}),
      styles: styles.filter(style => empty && (pdf || editable === "docx") || style.start < value.length || style.documentField?.name === "bookmark-ref" || style.documentField?.name === "sequence" || style.documentField?.name === "form-text" || style.documentField?.name === "form-checkbox").map(style => ({...style, end: Math.min(style.end, value.length)})),
      ...(paragraphNotes.length ? {footnotes: paragraphNotes} : {}), ...(endnotesStarted ? {endnoteSeparator: 0} : {})});
    paragraphNotes = [];
    if (!blocks.length && paragraphTabs !== undefined) emptyParagraphTabs = paragraphTabs;
    labelOffset = 0;
    text = ""; styles = []; bookmarks = []; paragraphTabs = undefined; paragraphStyle = undefined; cellParagraphStart = cellStyleStart = 0;
  };
  let next = steps.next();
  while (!next.done || endnoteCursor < endnoteText.length) {
    if (next.done) {
      if (!endnotesStarted) {
        paragraph(); blocks.push({kind: "pageBreak"});
        const margin = Math.round(2 * 72 / 2.54 * 20) / 20;
        pageSize = {...pageSize, margins: {left: margin, right: margin, top: margin, bottom: margin, header: 0, footer: 0}};
        endnotesStarted = true;
      }
      next = {done: false, value: endnoteText[endnoteCursor++]!};
    }
    let step = next.value;
    const emptyParagraph = (pdf || editable === "docx") && !story && !inRow && !text && step.kind === "text" && step.paragraphEnd;
    if (pdf && step.kind === "text" && step.dropdown) {
      const dropdown = dropdownFields.get(step.dropdown);
      if (dropdown) step = {...step, value: dropdown.choices[dropdown.selection]!};
    }
    if (pdf || editable === "odt" || editable === "docx") {
      if (step.kind === "tab-control" && !story && (step.control === "pard" || step.control === "intbl")) tabs.bodyParagraph = step.control === "pard";
      if (step.kind === "tab-group") {
        if (step.active) {
          tabs.shared = true; tabGroups.push(tabs); tabs = {...tabs};
        } else tabs = tabGroups.pop()!;
      } else if (step.kind === "style-definition") (step.family === "character" ? characterStyles : paragraphStyles).set(step.index, {...step, sourceFontFamily: step.font === undefined ? undefined : fontNames.get(step.font), textColor: step.color === undefined ? undefined : step.color === 0 ? "auto" : colors.get(step.color)?.toString(16).padStart(6, "0")});
      else if (step.kind === "paragraph-style-select" && !story) tabs.style = step.index;
      else if (step.kind === "tab-control" && !story && step.control !== "intbl") {
        if (inRow) { if (step.control === "pard") tabs.style = 0; }
        else if (step.control === "pard") tabs = {stops: [], alignment: "left", leader: undefined, shared: false, style: 0, bodyParagraph: true};
        else if (step.control === "tldot") tabs.leader = "dot";
        else if (step.control === "tlul" || step.control === "tlth") tabs.leader = "underscore";
        else if (step.control === "tlhyph") tabs.leader = "hyphen";
        else if (step.control === "tlmdot") tabs.leader = "middleDot";
        else if (step.control !== "tx") tabs.alignment = step.control === "tqr" ? "right" : step.control === "tqc" ? "center" : "decimal";
        else {
          if (tabs.shared) { tabs.stops = tabs.stops.slice(); tabs.shared = false; }
          const position = step.value! / 20, stop = {position, alignment: tabs.alignment, leader: tabs.leader};
          const at = tabs.stops.findIndex(value => value.position >= position);
          if ((pdf || editable === "docx") && tabs.stops[at]?.position !== position && tabs.stops.length >= 64) throw new Error("Unsupported RTF tab stops: more than 64 stops");
          if (at < 0) tabs.stops.push(stop);
          else tabs.stops.splice(at, tabs.stops[at]!.position === position ? 1 : 0, stop);
          tabs.alignment = "left"; tabs.leader = undefined;
        }
      } else if ((step.kind === "text" || step.kind === "tab-content" || step.kind === "page-break" || step.kind === "column-break" || step.kind === "picture") && !story) {
        // First content fixes this paragraph; later definitions remain scoped for the next one.
        if (!inRow || step.kind !== "text" || !step.paragraphEnd) paragraphStyle ??= tabs.style;
        if (!inRow && step.kind !== "picture" && paragraphTabs === undefined) { paragraphTabs = tabs.stops; tabs.shared = true; }
      }
      if (editable === "odt" && !story && inRow && table && (step.kind === "cell-end" || step.kind === "text" && step.paragraphEnd)) {
        const rowParagraphs = table.cellParagraphs![table.rows!.length] ??= [];
        // Keep the last live run: subsequent text may extend it across PAR.
        while (cellStyleStart + 1 < styles.length && styles[cellStyleStart]!.end <= cellParagraphStart) cellStyleStart++;
        const spans = styles.slice(cellStyleStart).filter(style => style.end > cellParagraphStart).map(style => ({...style, start: Math.max(0, style.start - cellParagraphStart), end: style.end - cellParagraphStart}));
        const paragraphFont = spans.some(style => style.documentField?.name === "bibliography-mark") ? paragraphAppearance() : undefined;
        (rowParagraphs[row.length] ??= []).push({left: 0, top: 0, text: text.slice(cellParagraphStart), styles: spans, margins: [0, 0], ...(paragraphFont ? {paragraphFont} : {})});
        paragraphStyle = undefined;
      }
    }
    if (step.kind === "text" && !story) { list = step.list;
      if (list) for (const level of list.levels) if (level.font !== undefined) level.sourceFontFamily = fontNames.get(level.font);
      paragraphBox = rtfParagraphBox(step.paragraphBorders ?? 0, step.paragraphBorderWidths ?? [], step.paragraphBorderSpaces ?? [], step.paragraphBorderColors);
      paragraphFill = step.paragraphFill ? (step.paragraphFill - 1).toString(16).padStart(6, "0") : undefined;
      pageBreakBefore = step.pageBreakBefore; outlineLevel = step.outlineLevel; keepLines = step.keepLines; keepNext = step.keepNext; widowControl = step.widowControl; textAlignment = step.textAlignment; lineSpacing = step.lineSpacing; direction = step.direction; alignment = step.alignment; spaceBefore = step.before / 20; beforeAuto = step.beforeAuto; spaceAfter = step.after / 20; afterAuto = step.afterAuto; contextualSpacing = step.contextualSpacing ?? false; leftIndent = step.leftIndent; firstLineIndent = step.firstLineIndent; rightIndent = step.rightIndent; }
    if (step.kind === "sequence") {
      const value = step.restart ?? (sequenceCounters.get(step.name) ?? 0) + (step.repeat ? 0 : 1);
      sequenceCounters.set(step.name, value); next = steps.next(value);
    }
    else if (step.kind === "page-reference") {pageReferences = true; next = steps.next(referencePages ? referencePages.get(step.target) ?? 0 : undefined);}
    else if (step.kind === "track-revisions") {trackRevisions = true; next = steps.next();}
    else if (step.kind === "revision-author") {revisionAuthors.set(step.index, (revisionAuthors.get(step.index) ?? "") + step.value); next = steps.next();}
    else if (step.kind === "read") next = steps.next(rtfBytes[step.position]);
    else if (step.kind === "list-read") next = steps.next(listState.get(step.index));
    else if (step.kind === "style-read") {
      const value = (step.family === "character" ? characterStyles : paragraphStyles).get(step.index)?.[step.property];
      next = steps.next(value === undefined ? undefined : Number(value));
    }
    else if (step.kind === "group-read") next = steps.next(groups[step.index]);
    else if (step.kind === "color-read") next = steps.next(colors.get(step.index));
    else {
      if (step.kind === "reference-scan") {
        const part = step.step;
        if (part.kind === "read") {next = steps.next(rtfBytes[part.position]); continue;}
        if (part.kind === "group-read") {next = steps.next(referenceGroups[part.index]); continue;}
        if (part.kind === "list-read") {next = steps.next(referenceLists.get(part.index)); continue;}
        if (part.kind === "font-exists") {next = steps.next(Number(referenceFonts.has(part.index))); continue;}
        if (part.kind === "font-write") referenceFonts.add(part.index);
        else if (part.kind === "group-write") referenceGroups[part.index] = part.value;
        else if (part.kind === "list-write") referenceLists.set(part.index, part.value);
        else if (part.kind === "bookmark-text") referenceName += part.value;
        else if (part.kind === "bookmark-end") {
          if (part.start) referenceStarts.set(referenceName, referenceSource.length);
          else {
            const start = referenceStarts.get(referenceName);
            if (start !== undefined) referenceTargets.set(referenceName, {start, end: referenceSource.length});
          }
          referenceName = "";
        }
      } else if (step.kind === "reference-source") referenceSource += step.value;
      else if (step.kind === "reference-length") {
        const target = referenceTargets.get(step.name);
        referenceValue = target ? referenceSource.slice(target.start, target.end) : "";
        next = steps.next(target ? referenceValue.length : -1); continue;
      } else if (step.kind === "reference-character") {next = steps.next(referenceValue.charCodeAt(step.index)); continue;}
      else if (step.kind === "bookmark-text") bookmarkName += step.value;
      else if (step.kind === "bookmark-end") {
        if (inRow) throw new Error("Unsupported RTF bookmark in a table");
        if (bookmarkName) bookmarks.push({offset: text.length, name: bookmarkName, start: step.start});
        bookmarkName = "";
      } else if (step.kind === "comment-destination" || step.kind === "comment-text" || step.kind === "comment-date" || step.kind === "comment-paragraph") {
        comments.step(step, blocks.length, text.length);
      } else if (step.kind === "footnote-start" || step.kind === "footnote-text" || step.kind === "footnote-paragraph" || step.kind === "footnote-end") {
        if (pdf) {
          if (step.kind === "footnote-start") {
            if (inRow) throw new Error("Unsupported RTF footnote in a table");
            if (step.noteKind === "endnote") pdfEndnote = new RtfPdfEndnote(step.label!, step.anchor!);
            else pdfNote = new RtfPdfFootnote(step.label!, pageSize.width - pageSize.margins.left - pageSize.margins.right,
              pageSize.height - pageSize.margins.top - pageSize.margins.bottom - footnoteHeight(paragraphNotes));
            const fontFamily = docxFontFamilies[fonts.get(step.anchor?.font ?? 0) ?? 2]!;
            const bold = step.anchor?.bold ?? false, italic = step.anchor?.italic ?? false, marker = step.label!;
            styles.push({start: text.length, end: text.length + marker.length, bold, italic, fontFamily,
              ...rtfSuperscript(step.anchor?.size ?? 12, bold, italic, fontFamily)});
            text += marker;
          } else if (pdfEndnote) {
            endnoteText.push(pdfEndnote.text(step));
            if (step.kind === "footnote-end") pdfEndnote = undefined;
          } else if (step.kind === "footnote-text") pdfNote!.add(step, docxFontFamilies[fonts.get(step.style?.font ?? 0) ?? 2]!);
          else if (step.kind === "footnote-paragraph") pdfNote!.endParagraph();
          else { paragraphNotes.push(...pdfNote!.finish()); pdfNote = undefined; }
        } else {
          if (step.kind === "footnote-start") {
            noteKind = step.noteKind;
            styles.push({start: text.length, end: text.length + 1, bold: false, italic: false, noteId: step.id, noteKind});
            text += "\ufffc";
          }
          if (html) footnotesHtml += rtfHtmlNote(step);
          else if (editable === "odt") {
            if (step.kind === "footnote-start") footnotesHtml += `<li id="rtf-note-${step.id}"><p>`;
            else if (step.kind === "footnote-end") footnotesHtml += "</p></li>";
            else if (step.kind === "footnote-paragraph") footnotesHtml += "</p><p>";
            else footnotesHtml += escapeHtmlText(step.value).replaceAll(" ", "<code> </code>").replaceAll("\t", "<code>\t</code>").replaceAll("\n", "<br>");
          } else notesXml[noteKind] += rtfDocxNote(step, noteKind);
        }
      }
      else if (step.kind === "dropdown-text") choice += step.value;
      else if (step.kind === "dropdown-entry-end") { choices.push(choice); choice = ""; }
      else if (step.kind === "dropdown-end") {
        if (step.valid) dropdownFields.set(step.index, {selection: step.selection, choices});
        choices = []; choice = "";
      }
      else if (step.kind === "document-field") fields.set(step.field.id, step.field);
      else if (step.kind === "uri-text") uriText += step.value;
      else if (step.kind === "uri-end") { if (step.valid && uriText) uris.set(step.index, uriText); uriText = ""; }
      else if (step.kind === "list-write") listState.set(step.index, step.value);
      else if (step.kind === "group-write") groups[step.index] = step.value;
      else if (step.kind === "page-number-start") pageNumberStart = step.value;
      else if (step.kind === "html-auto-spacing") addParaTableSpacing = false;
      else if (step.kind === "default-tab-stop" && (pdf || editable === "odt")) {
        // Writer keeps its 1.25cm document default (709 twips) when RTF settings are not applied.
        defaultTabStop = step.value > 0 ? step.value : 709 / 20;
      }
      else if (step.kind === "section-end") {
        paragraph();
        pageSize = {...pageSize, margins: {...pageSize.margins}};
      }
      else if (step.kind === "section-start") {
        table = undefined;
        pageSize.sectionIndex++;
        if (step.type) pageSize.sectionType = step.type;
        else delete pageSize.sectionType;
        if (blocks.length) blocks.push({kind: "pageBreakBefore", pageSize});
      }
      else if (step.kind === "margin") pageSize.margins[step.side] = step.value;
      else if (step.kind === "page-size") Object.assign(pageSize, step.value);
      else if (step.kind === "font-exists") {next = steps.next(Number(fonts.has(step.index))); continue;}
      else if (step.kind === "font-write") { fonts.set(step.index, step.value); fontNames.set(step.index, step.name); }
      else if (step.kind === "color-write") colors.set(step.index, step.value);
      else if (step.kind === "header" || step.kind === "footer") {
        if (step.active) { story = new DocxStoryContent(612 - pageSize.margins.left - pageSize.margins.right, 792); storyKind = step.kind; storyAlignment = "left"; storyLineSpacing = undefined; storyFirstLine = true; footerLineDescent = 0;
          if (storyKind === "header") delete stories.headerAscent; else delete stories.footerDescent; }
        else if (story) { story.finish(); stories[storyKind] = story.parts; story = undefined; }
      }
      else if (story && step.kind === "text") {
        const alignment = step.alignment === "both" || step.alignment === "distribute" ? "left" : step.alignment ?? "left";
        if (storyAlignment !== alignment || storyLineSpacing?.line !== step.lineSpacing?.line || storyLineSpacing?.rule !== step.lineSpacing?.rule) {
          storyAlignment = alignment; storyLineSpacing = step.lineSpacing;
          story.align(storyAlignment, storyLineSpacing);
        }
        if (step.value === "\n") { story.endLine(); storyFirstLine = false; footerLineDescent = 0; }
        else {
          const fontFamily = step.font === -1 ? "Times-Roman" : docxFontFamilies[fonts.get(step.font) ?? 0]!;
          if (storyKind === "header" && storyFirstLine) stories.headerAscent = Math.max(stories.headerAscent ?? 0, docxParagraphAscent(step.size, step.bold, step.italic, fontFamily));
          if (storyKind === "footer") {
            footerLineDescent = Math.max(footerLineDescent, Math.round(docxFontDescent(step.size, step.bold, step.italic, fontFamily) * 20) / 20);
            stories.footerDescent = footerLineDescent;
          }
          const metrics = step.script ? (step.script === 1 ? rtfSuperscript : rtfSubscript)(step.size, step.bold, step.italic, fontFamily) : {size: step.size, baselineRise: step.baselineRise};
          const style = {...metrics, hidden: step.hidden, ...(step.caps === undefined ? {} : {caps: step.caps}), ...(step.outline === undefined ? {} : {outline: step.outline}), ...(editable ? {sourceFontFamily: fontNames.get(step.font) ?? "Times New Roman"} : {}), spaceExpansion: pdf && step.expandedSpace && fontFamily !== "Courier" ? metrics.size / 6 : 0, autoKerning: step.autoKerning, ...(step.shadow === undefined ? {} : {shadow: step.shadow}), ...(step.smallCaps === undefined ? {} : {smallCaps: step.smallCaps}), bold: step.bold, italic: step.italic, underline: step.underline, strike: step.strike, ...(step.imprint === undefined ? {} : {imprint: step.imprint}), ...(step.imprint === false ? {emboss: false} : {}), fontFamily, color: step.color.toString(16).padStart(6, "0")};
          if (step.pageField) {
            story.simple(step.pageField, style);
            const part = story.parts.at(-1)!;
            if (pdf && "field" in part) {
              if (part.field === "NUMPAGES") part.numberFormat = "section";
              if (step.pageFieldFormat) part.pageFieldFormat = step.pageFieldFormat;
            }
          }
          else story.add(!pdf && step.expandedSpace && fontFamily !== "Courier" ? "\u2006 " : step.value, style);
        }
      }
      else if (step.kind === "row-start") {
        paragraph(); inRow = true; row = []; rowStyles = []; widths = []; edge = 0;
        if (!table) { table = {kind: "table", rows: [], cellStyles: [], cellParagraphs: [], borders: {}, pageSize}; blocks.push(table); }
      }
      else if (step.kind === "cell-edge" && inRow) {
        if (step.value <= edge) throw new Error("Invalid RTF cell width");
        widths.push((step.value - edge) / 20); edge = step.value;
      }
      else if (step.kind === "cell-end" && inRow) {
        row.push(text); rowStyles.push(styles); text = ""; styles = []; cellParagraphStart = cellStyleStart = 0;
      }
      else if (step.kind === "row-end" && inRow && table) {
        if (!widths.length || row.length !== widths.length) throw new Error("Invalid RTF table row");
        if (table.columnWidths && table.columnWidths.length !== widths.length) throw new Error("Unsupported RTF changing table grid");
        table.columnWidths = widths; table.rows!.push(row); table.cellStyles!.push(rowStyles); inRow = false;
        if (editable !== "odt") table.cellParagraphs!.push(row.map((text, column) => [{left: 0, top: 0, text, styles: rowStyles[column]!, margins: [0, 0]}]));
      }
      else if (step.kind === "page-break" || step.kind === "column-break") {
        const currentTabs = paragraphTabs, currentStyle = paragraphStyle;
        table = undefined; paragraph(); blocks.push({kind: step.kind === "column-break" ? "columnBreak" : "pageBreak", pageSize});
        paragraphTabs = currentTabs; paragraphStyle = currentStyle;
      }
      else if (step.kind === "picture") {
        const inline = pdf || html || editable === "docx" && !story && step.format === "png" || editable === "odt" && (inRow || !table) && !story && step.format === "png";
        if (!inline) paragraph();
        if (step.position < 0 || !step.length) throw new Error("Empty RTF picture");
        const payload = rtfBytes.subarray(step.position, step.position + step.length);
        const decoded = step.binary ? {bytes: payload, nibble: -1} : rtfPictureHex(payload, -1);
        if (decoded.nibble >= 0) throw new Error("Truncated RTF picture");
        const pixels = step.format === "jpeg" ? decodeJpegImage(decoded.bytes) : decodePngImage(decoded.bytes);
        const dimensions = rtfPictureSize(pixels, step.width, step.height, step.scaleX, step.scaleY, step.crop);
        styles.push({bold: false, italic: false, ...styles.at(-1), start: text.length, end: text.length + 1,
          image: {bytes: decoded.bytes, ...dimensions}});
        text += "\ufffc";
        if (!inline) paragraph();
      }
      else if (step.kind === "text" && !emptyParagraph && step.value === "\n" && (!(pdf || html || editable) || step.paragraphEnd) && !inRow) {
        table = undefined;
        if (editable === "odt" && tabs.bodyParagraph && text.replaceAll(" ", "") === "" && !styles.some(style => style.documentField?.name === "bookmark-ref" || style.documentField?.name === "sequence" || style.documentField?.name === "form-text" || style.documentField?.name === "form-checkbox")) {
          blocks.push({kind: "paragraph", paragraphStyle: paragraphStyles.get(paragraphStyle ?? tabs.style), text, ...(step.paragraphMarkHidden ? {paragraphMarkHidden: true} : {}), ...(bookmarks.length ? {bookmarks} : {}), pageSize, lineSpacing, pageBreakBefore, keepLines, keepNext, widowControl, textAlignment, paragraphFill, paragraphBox,
            indent: {left: leftIndent / 20, firstLine: firstLineIndent / 20, right: rightIndent / 20}, alignment, spaceBefore, spaceAfter,
            ...(paragraphTabs?.length ? {tabStops: paragraphTabs} : {}),
            styles: [...styles, {languageCs: rtfLanguages[step.languageCsId], language: rtfLanguages[step.languageId], languageAsian: rtfLanguages[step.languageAsianId], start: text.length, end: text.length, ...(step.outline === undefined ? {} : {outline: step.outline}), bold: step.bold, italic: step.italic, ...(step.caps === undefined ? {} : {caps: step.caps}), size: step.size, sizeCs: step.sizeCs,
              autoKerning: step.autoKerning, smallCaps: step.smallCaps, underline: step.underline, strike: step.strike, imprint: step.imprint, emboss: step.imprint === false ? false : undefined, color: step.autoColor ? undefined : step.color.toString(16).padStart(6, "0"),
              fontFamilyCs: fontNames.get(step.fontCs) ?? "Noto Sans", fontFamily: docxFontFamilies[fonts.get(step.font) ?? 0]!, sourceFontFamily: fontNames.get(step.font)}]});
          text = ""; styles = []; bookmarks = [];
        }
        paragraph(txt && step.paragraphEnd || editable !== undefined && blocks.at(-1)?.kind === "pageBreak", step.paragraphMarkHidden);
      }
      else if (step.kind === "text" && (txt || fields.has(step.uri) || step.sequenceField || step.formField || text.length || step.value.trim() || (pdf || html || editable && !inRow) && step.value === "\n" || (pdf || editable) && !inRow && step.value === "\t" || (pdf || editable) && !inRow && step.value === " ")) {
        if (!inRow) table = undefined;
        const start = text.length;
        const sourceFontFamily = fontNames.get(step.font);
        const fontFamilyCs = fontNames.get(step.fontCs) ?? "Noto Sans";
        // Unauthored PDF body fonts use the bundled Times New Roman / Liberation Serif face.
        const fontFamily = docxFontFamilies[fonts.get(step.font) ?? (pdf ? 7 : 0)]!, color = editable && step.autoColor ? undefined : step.color.toString(16).padStart(6, "0");
        text += emptyParagraph ? "" : !pdf && !fields.has(step.uri) && step.expandedSpace && fontFamily !== "Courier" ? "\u2006 " : pdf && step.caps ? docxDisplayUppercase(step.value) : step.value;
        const verticalAlign = editable !== undefined && !inRow ? step.script === 1 ? "superscript" : step.script === 2 ? "subscript" : undefined : undefined;
        const {size, baselineRise} = step.position ? {size: step.size, ...docxPosition(step.position, step.size, step.bold, step.italic, fontFamily)} : step.script && !verticalAlign ? (step.script === 1 ? rtfSuperscript : rtfSubscript)(step.size, step.bold, step.italic, fontFamily) : {size: step.size, baselineRise: step.baselineRise};
        const spaceExpansion = pdf && step.expandedSpace && fontFamily !== "Courier" ? size / 6 : 0;
        const shading = step.shading > 1 ? (step.shading - 2).toString(16).padStart(6, "0") : step.shading === 1 ? false : undefined;
        const highlight = editable !== undefined && step.highlight ? (step.highlight - 1).toString(16).padStart(6, "0") : pdf ? shading || false : false;
        const language = rtfLanguages[step.languageId], languageAsian = rtfLanguages[step.languageAsianId];
        const trackedChange = step.trackedChange ? {kind: step.trackedChange.kind, id: step.trackedChange.id, author: revisionAuthors.get(step.trackedChange.author) ?? "", date: rtfRevisionDate(step.trackedChange.date)} : undefined;
        const previous = styles.at(-1), uri = pdf && step.pageReference ? `#${step.pageReference.target}` : uris.get(step.uri), documentField: DocxDocumentField | undefined = step.pageReference ? {name: "bookmark-page", fixed: false, ...step.pageReference} : step.sequenceField ?? step.formField ?? fields.get(step.uri);
        if (pdf && step.listLabel && list?.levels[list.level]?.alignment)
          labelOffset = Math.round(docxRunWidth(step.value.endsWith("\t") ? step.value.slice(0, -1) : step.value, size, step.bold, step.italic, fontFamily, step.autoKerning) * (list.levels[list.level]!.alignment === 1 ? 10 : 20));
        const border = unpackRunBorder(BigInt(step.border)), borderNone = BigInt(step.border) === noRunBorder;
        const rtfNoLigatures = pdf && !inRow ? !!step.characterSpacing : undefined;
        const legacyDropdown = !pdf && step.dropdown ? dropdownFields.get(step.dropdown) : undefined;
        if (previous?.rtfCharacterStyle?.index === step.characterStyle && previous?.characterBoldReset === step.characterBoldReset && previous?.boldReset === step.boldReset && previous?.shading === shading && previous?.italicCs === step.italicCs && previous?.boldCs === step.boldCs && previous?.sizeCs === step.sizeCs && previous?.fontFamilyCs === fontFamilyCs && previous?.horizontalScale === step.horizontalScale && previous?.characterSpacing === step.characterSpacing && previous?.shadow === step.shadow && previous?.languageCs === rtfLanguages[step.languageCsId] && sameRunBorder(previous?.border, border) && previous?.borderNone === borderNone && previous?.trackedChange?.id === trackedChange?.id && previous?.languageAsian === languageAsian && previous?.language === language && previous?.position === step.position && previous?.hidden === step.hidden && previous?.outline === step.outline && previous?.smallCaps === step.smallCaps && !previous?.noteId && previous?.ruby?.id === step.ruby?.id && previous?.ruby?.annotation === step.ruby?.annotation && !legacyDropdown && !previous?.legacyDropdown && previous?.verticalAlign === verticalAlign && previous?.documentField?.id === documentField?.id && previous?.documentField?.name === documentField?.name && previous?.rtfNoLigatures === rtfNoLigatures && previous?.caps === step.caps && previous?.autoKerning === (pdf && !inRow || editable !== undefined ? step.autoKerning : undefined) && previous?.spaceExpansion === spaceExpansion && !previous?.image && previous?.uri === uri && !step.pageField && previous?.pageField === step.pageField && previous?.baselineRise === baselineRise && previous?.bold === step.bold && previous.italic === step.italic && previous.imprint === step.imprint && previous.strike === (pdf && trackedChange?.kind === "deletion" ? true : step.strike) && previous.underline === (pdf && trackedChange?.kind === "insertion" ? 1 : step.underline) && previous.size === size && previous.fontFamily === fontFamily && previous.sourceFontFamily === sourceFontFamily && previous.color === color && previous.highlight === highlight) previous.end = text.length;
        else styles.push({rtfCharacterStyle: step.characterStyle === undefined ? undefined : characterStyles.get(step.characterStyle), characterBoldReset: step.characterBoldReset, boldReset: step.boldReset, hidden: step.hidden, languageCs: rtfLanguages[step.languageCsId], border, borderNone, trackedChange, revision: pdf && !!trackedChange, language, languageAsian, italicCs: step.italicCs, boldCs: step.boldCs, sizeCs: step.sizeCs, fontFamilyCs, position: step.position, horizontalScale: step.horizontalScale, characterSpacing: step.characterSpacing, ...(step.outline === undefined ? {} : {outline: step.outline}), ...pdf && documentField?.name === "form-checkbox" ? {checkbox: documentField.checked} : {}, ...(step.ruby ? {ruby: step.ruby} : {}), legacyDropdown, highlight, shading, shadow: step.shadow, verticalAlign, documentField, ...(step.caps === undefined ? {} : {caps: step.caps}), ...(rtfNoLigatures === undefined ? {} : {rtfNoLigatures}), ...(pdf && !inRow || editable !== undefined ? {autoKerning: step.autoKerning} : {}), spaceExpansion, preserveSpace: true, start, end: text.length, pageField: step.pageField, ...(step.pageFieldFormat ? {pageFieldFormat: step.pageFieldFormat} : {}), smallCaps: step.smallCaps, bold: step.bold, italic: step.italic, strike: pdf && trackedChange?.kind === "deletion" ? true : step.strike, imprint: step.imprint, emboss: step.imprint === false ? false : undefined, underline: pdf && trackedChange?.kind === "insertion" ? 1 : step.underline, size, baselineRise, fontFamily, sourceFontFamily, color, ...(uri ? {uri} : {})});
        if (emptyParagraph) paragraph(true, step.paragraphMarkHidden);
      }
      if (editable === "odt" && !story && inRow && step.kind === "text" && step.paragraphEnd) cellParagraphStart = text.length;
      next = steps.next();
    }
  }
  paragraph();
  if (!blocks.length) blocks.push({kind: "paragraph", text: "", pageSize, ...(emptyParagraphTabs?.length ? {tabStops: emptyParagraphTabs} : {})});
  if (pdf) for (const [index, block] of blocks.entries()) {
    const notes = comments.pdf(index);
    if (notes.length) block.comments = notes;
  }
  if (blocks[0] && pageNumberStart !== undefined) blocks[0].pageNumberStart = pageNumberStart;
  if (blocks[0] && defaultTabStop !== undefined && blocks.some(block => block.kind === "paragraph" || block.kind === "image" || block.kind === "pageBreak")) blocks[0].defaultTabStop = defaultTabStop;
  for (const kind of ["footnote", "endnote"] as const) if (notesXml[kind]) notesXml[kind] = docxNotesPrefix(kind) + notesXml[kind] + `</w:${kind}s>`;
  const storySections = Array.from({length: pageSize.sectionIndex + 1}, () => stories);
  for (const block of blocks) if ((block.pageSize?.columnCount ?? 1) > 1 && storySections[block.pageSize!.sectionIndex ?? 0] === stories)
    storySections[block.pageSize!.sectionIndex ?? 0] = {...stories, ...rtfColumns(block.pageSize!)};
  for (const [index, block] of blocks.entries()) {
    if (block.beforeAuto) block.spaceBefore = addParaTableSpacing ? 5 : index === 0 ? 0 : 14;
    if (block.afterAuto) block.spaceAfter = addParaTableSpacing ? 5 : 14;
  }
  return {addParaTableSpacing, namedStyles: [...paragraphStyles.values(), ...characterStyles.values()], trackRevisions, pageReferences, blocks, stories: storySections, notesXml, footnotesHtml, comments};
}

function buildDocxFromBlocks(blocks: readonly DocBlock[], rtf = false, stories?: DocxStories, notesXml?: Record<"footnote" | "endnote", string>, comments?: RtfDocxComments, trackRevisions = false, namedStyles?: readonly RtfStyle[]): Uint8Array {
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const metadata: Record<string, string> = {...rtf && blocks.some(block => block.kind !== "table" && block.text?.includes("\t")) ? docxTabMetadata : docxMetadata};
  const storyReferences = rtfDocxStories(rtf ? stories : undefined, metadata);
  const bodyParts: string[] = [];
  const hasSections = rtf && blocks.some(block => block.kind === "pageBreakBefore");
  const bookmarkIds = new Map<string, number>();
  let relationships = "", linkCount = 0, imageCount = 0;
  const media: Record<string, Uint8Array> = {};
  const styledRuns = (text: string, styles: DocBlock["styles"], textContent: (value: string, offset: number, opening: string) => string = esc): string | undefined => {
    if (rtf || !styles?.some(style => (style.uri || typeof style.highlight === "string" || style.fontFamily !== undefined || style.color !== undefined || style.size !== undefined || style.bold || style.italic || style.underline === 1 || style.underline === 0 || typeof style.strike === "boolean") && style.end > style.start)) return undefined;
    const plainOpening = '<w:r><w:t xml:space="preserve">';
    let runs = "", offset = 0;
    let uri: string | undefined;
    for (const style of styles) {
      if ((!style.uri && typeof style.highlight !== "string" && style.fontFamily === undefined && style.color === undefined && style.size === undefined && !style.bold && !style.italic && style.underline !== 1 && style.underline !== 0 && typeof style.strike !== "boolean") || style.end <= style.start) continue;
      const target = style.uri;
      if (uri && (uri !== target || style.start > offset)) {runs += "</w:hyperlink>"; uri = undefined;}
      if (style.start > offset) runs += `${plainOpening}${textContent(text.slice(offset, style.start), offset, plainOpening)}</w:t></w:r>`;
      if (target && !uri) {
        uri = target;
        if (uri.startsWith("#")) runs += `<w:hyperlink w:anchor="${escapeHtmlText(uri.slice(1)).replaceAll("\n", "&#10;").replaceAll("\r", "&#13;").replaceAll("\t", "&#9;")}">`;
        else {
          const id = `link${++linkCount}`;
          relationships += `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="${esc(uri).replaceAll('"', "&quot;")}"/>`;
          runs += `<w:hyperlink xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="${id}">`;
        }
      }
      const font = editableFontFamily(style.fontFamily);
      // HTML keeps 80% script height; DOCX stores size and displacement in whole half-points.
      const escapement = style.htmlEscapement;
      const size = escapement ? Math.round(escapement.size * 80 / 50) : style.size !== undefined ? style.size * 2 : undefined;
      const position = escapement ? Math.sign(escapement.percent) * Math.round(escapement.size * Math.abs(escapement.percent) / 50) : undefined;
      const opening = `<w:r><w:rPr>${font ? `<w:rFonts w:ascii="${font}" w:hAnsi="${font}"/>` : ""}${style.color !== undefined ? `<w:color w:val="${style.color}"/>` : ""}${position !== undefined ? `<w:position w:val="${position}"/>` : ""}${size !== undefined ? `<w:sz w:val="${size}"/>` : ""}${style.bold ? "<w:b/>" : ""}${style.italic ? "<w:i/>" : ""}${typeof style.strike === "boolean" ? `<w:strike w:val="${style.strike}"/>` : ""}${style.underline === 1 || style.underline === 0 ? `<w:u w:val="${style.underline ? "single" : "none"}"/>` : ""}${typeof style.highlight === "string" ? `<w:shd w:val="clear" w:fill="${style.highlight}"/>` : ""}</w:rPr><w:t xml:space="preserve">`;
      runs += `${opening}${textContent(text.slice(style.start, style.end), style.start, opening)}</w:t></w:r>`;
      offset = style.end;
    }
    if (uri) runs += "</w:hyperlink>";
    if (offset < text.length) runs += `${plainOpening}${textContent(text.slice(offset), offset, plainOpening)}</w:t></w:r>`;
    return runs;
  };
  for (let block = 0; block < blocks.length; block++) {
    const b = blocks[block]!;
    if (b.kind === "pageBreakBefore") continue;
    const section = rtf && blocks[block + 1]?.kind === "pageBreakBefore" ? rtfDocxSection(b.pageSize, stories, storyReferences, true) : "";
    let bookmarkIndex = 0, textTag = "t";
    const markedText = (value: string, offset: number, opening: string): string => {
      const body = (value: string, offset: number) => comments ? comments.text(block, value, offset, opening).replaceAll("<w:t ", `<w:${textTag} `).replaceAll("<w:t>", `<w:${textTag}>`).replaceAll("</w:t>", `</w:${textTag}>`)
        : esc(value).replaceAll("\n", rtf || !b.preformatted ? `</w:${textTag}><w:br/><w:${textTag} xml:space="preserve">` : "\n").replaceAll("\t", rtf ? `</w:${textTag}><w:tab/><w:${textTag} xml:space="preserve">` : "\t");
      let result = "", start = 0;
      while (b.bookmarks && bookmarkIndex < b.bookmarks.length && b.bookmarks[bookmarkIndex]!.offset <= offset + value.length) {
        const mark = b.bookmarks[bookmarkIndex++]!, end = Math.max(start, mark.offset - offset);
        let id = bookmarkIds.get(mark.name);
        if (mark.start) {id = bookmarkIds.size; bookmarkIds.set(mark.name, id);}
        if (id === undefined) continue;
        result += body(value.slice(start, end), offset + start) + `</w:${textTag}></w:r>`
          + (mark.start ? `<w:bookmarkStart w:id="${id}" w:name="${escapeHtmlText(mark.name).replaceAll("\n", "&#10;").replaceAll("\r", "&#13;").replaceAll("\t", "&#9;")}"/>` : `<w:bookmarkEnd w:id="${id}"/>`) + opening;
        start = end;
      }
      return result + body(value.slice(start), offset + start);
    };
    if (rtf && (b.kind === "pageBreak" || b.kind === "columnBreak")) {
      bodyParts.push(`<w:p><w:r><w:br w:type="${b.kind === "columnBreak" ? "column" : "page"}"/></w:r></w:p>`);
      continue;
    }
    if (b.kind === "table" && b.rows) {
      const widths = rtf ? b.columnWidths : undefined;
      const border = b.htmlBorder;
      const borders = border ? `<w:tcBorders>${["top", "left", "bottom", "right"].map(side => `<w:${side} w:val="${border.style}" w:sz="${Math.max(2, Math.min(96, Math.round(border.width * 8)))}" w:color="${border.color}"/>`).join("")}</w:tcBorders>` : "";
      const active = new Map<number, {span: number; end: number}>();
      const coveredCell = (span: number, merge: boolean) => `<w:tc><w:tcPr>${span > 1 ? `<w:gridSpan w:val="${span}"/>` : ""}${merge ? '<w:vMerge w:val="continue"/>' : ""}${borders}</w:tcPr><w:p/></w:tc>`;
      const trs = b.rows.map((row, rowIndex) => {
        let lastCovered = -1;
        for (const [column, cell] of active) {
          if (cell.end <= rowIndex) active.delete(column);
          else lastCovered = Math.max(lastCovered, column);
        }
        let gridColumn = 0;
        const covered = () => {
          let xml = "", cell;
          while ((cell = active.get(gridColumn))) {
            xml += coveredCell(cell.span, true);
            gridColumn += cell.span;
          }
          return xml;
        };
        let cells = row.map((cell, column) => {
          const before = covered();
          const text = (value: string) => esc(value).replaceAll("\n", rtf ? `</w:${textTag}><w:br/><w:${textTag} xml:space="preserve">` : "\n").replaceAll("\t", rtf ? `</w:${textTag}><w:tab/><w:${textTag} xml:space="preserve">` : "\t");
          let content = "", offset = 0;
          if (rtf) for (const style of b.cellStyles?.[rowIndex]?.[column] ?? []) {
            if (style.noteId) {
              content += text(cell.slice(offset, style.start)) + `</w:${textTag}></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:${style.noteKind}Reference w:id="${style.noteId}"/></w:r><w:r><w:${textTag} xml:space="preserve">`;
              offset = style.end; continue;
            }
            if (!style.image) continue;
            const id = ++imageCount;
            content += text(cell.slice(offset, style.start)) + `</w:${textTag}>` + docxInlinePicture(id, style.image.width, style.image.height) + `<w:${textTag} xml:space="preserve">`;
            media[`word/media/image${id}.png`] = style.image.bytes;
            relationships += `<Relationship Id="image${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${id}.png"/>`;
            offset = style.end;
          }
          content += text(cell.slice(offset));
          const runs = styledRuns(cell, b.cellStyles?.[rowIndex]?.[column]) ?? `<w:r><w:t${rtf ? ' xml:space="preserve"' : ""}>${content}</w:${textTag}></w:r>`;
          const span = b.cellColSpans?.[rowIndex]?.[column] ?? 1;
          const rowSpan = b.cellRowSpans?.[rowIndex]?.[column] ?? 1;
          if (rowSpan > 1) active.set(gridColumn, {span, end: rowIndex + rowSpan});
          gridColumn += span;
          const properties = (widths?.[column] === undefined ? "" : `<w:tcW w:w="${Math.round(widths[column]! * 20)}" w:type="dxa"/>`)
            + (span > 1 ? `<w:gridSpan w:val="${span}"/>` : "")
            + (rowSpan > 1 ? '<w:vMerge w:val="restart"/>' : "") + borders;
          return `${before}<w:tc>${properties ? `<w:tcPr>${properties}</w:tcPr>` : ""}<w:p>${runs}</w:p></w:tc>`;
        }).join("");
        while (gridColumn <= lastCovered) {
          if (active.has(gridColumn)) cells += covered();
          else {cells += coveredCell(1, false); gridColumn++;}
        }
        return `<w:tr>${cells}</w:tr>`;
      }).join("");
      const grid = widths ? `<w:tblPr><w:tblW w:w="${Math.round(widths.reduce((sum, width) => sum + width, 0) * 20)}" w:type="dxa"/><w:jc w:val="left"/><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${widths.map(width => `<w:gridCol w:w="${Math.round(width * 20)}"/>`).join("")}</w:tblGrid>` : "";
      bodyParts.push(`<w:tbl>${grid}${trs}</w:tbl>`);
    } else {
      const text = b.text ?? "";
      let runs = "", runOpening = `<w:r><w:${textTag} xml:space="preserve">`;
      if (rtf && b.styles?.some(style => style.border || style.borderNone || style.trackedChange || style.languageAsian || style.languageCs || style.language || style.sizeCs !== undefined || style.fontFamilyCs || style.horizontalScale !== undefined || style.characterSpacing !== undefined || style.imprint !== undefined || style.shadow !== undefined || style.position || style.hidden !== undefined || style.outline !== undefined || style.noteId || style.ruby || style.legacyDropdown || style.image || style.uri || style.pageField || style.shading !== undefined || style.highlight || (style.documentField?.name === "bookmark-page" || style.documentField?.name === "bookmark-ref" || style.documentField?.name === "sequence" || style.documentField?.name === "bibliography-mark" || style.documentField?.name === "form-text" || style.documentField?.name === "form-checkbox") || style.bold || style.italic || style.sourceFontFamily && style.sourceFontFamily !== "Calibri" || style.size !== undefined && style.size !== 11 || style.color || style.smallCaps !== undefined || style.caps !== undefined || style.autoKerning === false || style.underline === 1 || style.underline === 2 || style.underline === 3 || style.underline === 4 || style.strike === true || style.strike === "double" || style.verticalAlign)) {
        let languageAsian: string | undefined, language: string | undefined, languageCs: string | undefined;
        let pageField: "PAGE" | "NUMPAGES" | false | undefined;
        let uri: string | undefined;
        let documentField: DocxDocumentField | undefined;
        let highlight: string | undefined;
        let shading: string | false | undefined;
        let ruby: DocxRuby | undefined;
        let shadow: boolean | undefined, imprint: boolean | undefined;
      let characterSpacing: number | undefined;
      let horizontalScale: number | undefined;
      let familyCs: string | undefined;
        let sizeCs: number | undefined;
        let trackedChange: RtfRevision | undefined;
        let characterStyle: number | undefined, characterBoldReset: boolean | undefined;
        let boldReset: boolean | undefined;
        let borderXml = "";
        let hidden: boolean | undefined, position: number | undefined, outline: boolean | undefined, verticalAlign: "superscript" | "subscript" | undefined, strike: boolean | "double" | undefined, underline: number | undefined, autoKerning: boolean | undefined, caps: boolean | undefined, smallCaps: boolean | undefined, bold: boolean | undefined, boldCs: boolean | undefined, italic: boolean | undefined, italicCs: boolean | undefined, family: string | undefined, size: number | undefined, color: string | undefined;
        for (const style of b.styles) {
          if (trackedChange?.id !== style.trackedChange?.id) {
            if (bold !== undefined) runs += `</w:${textTag}></w:r>`;
            runs += docxRubyMarkup(ruby, undefined) + (pageField ? "</w:fldSimple>" : "") + (uri ? "</w:hyperlink>" : "")
              + (documentField ? '<w:r><w:fldChar w:fldCharType="end"/></w:r>' : "") + (trackedChange ? `</w:${trackedChange.kind === "deletion" ? "del" : "ins"}>` : "");
            bold = undefined; ruby = undefined; pageField = undefined; uri = undefined; documentField = undefined;
            trackedChange = style.trackedChange;
            textTag = trackedChange?.kind === "deletion" ? "delText" : "t";
            if (trackedChange) runs += `<w:${trackedChange.kind === "deletion" ? "del" : "ins"}${rtfRevisionAttributes(trackedChange)}>`;
          }
          if (style.legacyDropdown || style.noteId) {
            if (ruby) {runs += `</w:${textTag}></w:r>` + docxRubyMarkup(ruby, undefined); ruby = undefined; bold = undefined;}
            if (bold !== undefined) runs += `</w:${textTag}></w:r>`;
            if (documentField !== undefined) runs += '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
            bold = undefined; documentField = undefined;
            if (pageField) runs += "</w:fldSimple>";
            if (uri) runs += "</w:hyperlink>";
            pageField = undefined; uri = undefined;
            if (style.noteId) {
              runs += `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:${style.noteKind}Reference w:id="${style.noteId}"/></w:r>`;
              continue;
            }
            const {choices, selection} = style.legacyDropdown!;
            runs += `<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:ddList><w:result w:val="${selection}"/>`;
            for (const choice of choices) runs += `<w:listEntry w:val="${esc(choice).replaceAll('"', "&quot;").replaceAll("\t", "&#9;").replaceAll("\n", "&#10;").replaceAll("\r", "&#13;")}"/>`;
            runs += `</w:ddList></w:ffData></w:fldChar></w:r><w:r><w:instrText xml:space="preserve"> FORMDROPDOWN </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:${textTag} xml:space="preserve">${esc(choices[selection]!)}</w:${textTag}></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
            continue;
          }
          const field = (style.documentField?.name === "bookmark-page" || style.documentField?.name === "bookmark-ref" || style.documentField?.name === "sequence" || style.documentField?.name === "bibliography-mark" || style.documentField?.name === "form-text" || style.documentField?.name === "form-checkbox") ? style.documentField : undefined;
          const font = !b.paragraphStyle && !style.rtfCharacterStyle && style.sourceFontFamily === "Calibri" ? undefined : style.sourceFontFamily;
          const fontCs = style.fontFamilyCs;
          const fontSize = !b.paragraphStyle && !style.rtfCharacterStyle && !style.position && !style.ruby && style.size === 11 ? undefined : style.size;
          const textColor = style.color ?? (b.paragraphStyle || style.rtfCharacterStyle ? "auto" : undefined);
          const runUnderline = style.underline === 1 || style.underline === 2 || style.underline === 3 || style.underline === 4 ? style.underline : 0;
          const background = Object.entries(docxNoteHighlightColors).find(([, color]) => color === style.highlight)?.[0];
          if (characterStyle !== style.rtfCharacterStyle?.index || characterBoldReset !== style.characterBoldReset || boldReset !== style.boldReset || shading !== style.shading || sizeCs !== style.sizeCs || familyCs !== fontCs || horizontalScale !== style.horizontalScale || characterSpacing !== style.characterSpacing || imprint !== style.imprint || shadow !== style.shadow || languageCs !== style.languageCs || borderXml !== docxRunBorderXml(style.border, style.borderNone) || languageAsian !== style.languageAsian || language !== style.language || position !== style.position || hidden !== style.hidden || outline !== style.outline || ruby?.id !== style.ruby?.id || ruby?.annotation !== style.ruby?.annotation || uri !== style.uri || style.pageField || pageField || verticalAlign !== style.verticalAlign || highlight !== background || documentField?.id !== field?.id || documentField?.name !== field?.name || strike !== (style.strike === "double" ? "double" : style.strike === true) || underline !== runUnderline || autoKerning !== style.autoKerning || caps !== style.caps || smallCaps !== style.smallCaps || boldCs !== style.boldCs || bold !== style.bold || italic !== style.italic || italicCs !== style.italicCs || family !== font || size !== fontSize || color !== textColor) {
            if (bold !== undefined) runs += `</w:${textTag}></w:r>`;
            if (pageField) runs += "</w:fldSimple>";
            runs += docxRubyMarkup(ruby, ruby?.id === style.ruby?.id ? style.ruby : undefined);
            if (documentField?.id !== field?.id || documentField?.name !== field?.name) {
              if (documentField !== undefined) runs += '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
              if (field) runs += `<w:r><w:fldChar w:fldCharType="begin">${field.name === "form-text" ? `<w:ffData><w:enabled/><w:textInput/></w:ffData>` : field.name === "form-checkbox" ? `<w:ffData><w:enabled/><w:checkBox><w:sizeAuto/>${field.checked ? "<w:checked/>" : ""}</w:checkBox></w:ffData>` : ""}</w:fldChar></w:r><w:r><w:instrText xml:space="preserve">${field.name === "form-text" ? "FORMTEXT" : field.name === "form-checkbox" ? "FORMCHECKBOX" : field.name === "bookmark-ref" ? esc(` REF ${field.target.includes(" ") ? '"' + field.target + '"' : field.target} \\h `) : field.name === "bookmark-page" ? esc(` PAGEREF ${field.target.includes(" ") ? `"${field.target}"` : field.target} \\h `) : field.name === "sequence" ? esc(` SEQ ${field.sequence} \\* ${field.numberFormat === "I" ? "ROMAN" : field.numberFormat === "i" ? "roman" : field.numberFormat === "A" ? "ALPHABETIC" : field.numberFormat === "a" ? "alphabetic" : "ARABIC"} `) : esc(field.identifier)}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>`;
              documentField = field;
            }
            if (uri !== style.uri) {
              if (uri) runs += "</w:hyperlink>";
              uri = style.uri;
              if (uri?.startsWith("#")) runs += `<w:hyperlink w:anchor="${esc(uri.slice(1)).replaceAll('"', "&quot;")}">`;
              else if (uri) {
                const id = `link${++linkCount}`;
                relationships += `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="${esc(uri).replaceAll('"', "&quot;")}"/>`;
                runs += `<w:hyperlink xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="${id}">`;
              }
            }
            pageField = style.pageField;
            if (pageField) runs += `<w:fldSimple w:instr="${pageField}" w:dirty="true">`;
            if (ruby?.id !== style.ruby?.id) runs += docxRubyMarkup(undefined, style.ruby);
            ruby = style.ruby;
            const fonts = font || fontCs ? `<w:rFonts${font ? ` w:ascii="${esc(font).replaceAll('"', "&quot;")}" w:hAnsi="${esc(font).replaceAll('"', "&quot;")}"` : ""}${fontCs ? ` w:cs="${esc(fontCs).replaceAll('"', "&quot;")}"` : ""}/>` : "";
            borderXml = docxRunBorderXml(style.border, style.borderNone);
          runOpening = `<w:r>${style.rtfCharacterStyle || b.paragraphStyle && !style.rtfCharacterStyle && style.boldReset || b.paragraphStyle?.bold || b.paragraphStyle?.italic || borderXml || style.languageAsian || style.languageCs || style.language || style.sizeCs !== undefined || style.fontFamilyCs || style.horizontalScale !== undefined || style.characterSpacing !== undefined || style.imprint !== undefined || style.shadow !== undefined || style.position || style.hidden !== undefined || style.outline !== undefined || style.shading !== undefined || background || style.bold || style.italic || fonts || fontSize !== undefined || textColor || style.smallCaps !== undefined || style.caps !== undefined || style.autoKerning === false || style.underline === 1 || style.underline === 2 || style.underline === 3 || style.underline === 4 || style.strike === true || style.strike === "double" || style.verticalAlign ? `<w:rPr>${style.rtfCharacterStyle ? `<w:rStyle w:val="RtfChar${style.rtfCharacterStyle.index}"/>` : ""}${borderXml}${style.languageAsian || style.languageAsian || style.language || style.languageCs ? `<w:lang${style.language ? ` w:val="${esc(style.language).replaceAll('"', "&quot;")}"` : ""}${style.languageAsian ? ` w:eastAsia="${esc(style.languageAsian).replaceAll('"', "&quot;")}"` : ""}${style.languageCs ? ` w:bidi="${esc(style.languageCs).replaceAll('"', "&quot;")}"` : ""}/>` : ""}${style.horizontalScale === undefined ? "" : `<w:w w:val="${style.horizontalScale}"/>`}${style.characterSpacing === undefined ? "" : `<w:spacing w:val="${style.characterSpacing}"/>`}${style.imprint === undefined ? "" : style.imprint ? "<w:imprint/>" : '<w:emboss w:val="0"/><w:imprint w:val="0"/>'}${style.shadow === undefined ? "" : style.shadow ? "<w:shadow/>" : '<w:shadow w:val="0"/>'}${style.hidden === undefined ? "" : `<w:vanish w:val="${style.hidden}"/>`}${style.outline === undefined ? "" : `<w:outline w:val="${style.outline}"/>`}${style.position ? `<w:position w:val="${style.position}"/>` : ""}${fonts}${style.caps === undefined ? "" : `<w:caps w:val="${style.caps}"/>`}${style.boldCs ? "<w:bCs/>" : ""}${style.bold ? "<w:b/>" : (style.rtfCharacterStyle?.bold !== undefined || style.rtfCharacterStyle && style.characterBoldReset || b.paragraphStyle?.bold || b.paragraphStyle && !style.rtfCharacterStyle && style.boldReset) ? '<w:b w:val="0"/>' : ""}${style.italic ? "<w:i/>" : style.rtfCharacterStyle?.italic !== undefined || b.paragraphStyle?.italic ? '<w:i w:val="0"/>' : ""}${style.italicCs ? "<w:iCs/>" : ""}${textColor ? `<w:color w:val="${textColor}"/>` : ""}${fontSize !== undefined ? `<w:sz w:val="${fontSize * 2}"/>` : ""}${style.sizeCs === undefined ? "" : `<w:szCs w:val="${style.sizeCs * 2}"/>`}${style.smallCaps === undefined ? "" : `<w:smallCaps w:val="${style.smallCaps ? 1 : 0}"/>`}${style.autoKerning === false ? '<w:kern w:val="0"/>' : b.paragraphStyle || style.rtfCharacterStyle ? '<w:kern w:val="2"/>' : ""}${style.shading === undefined ? "" : `<w:shd w:val="clear" w:fill="${style.shading || "auto"}"/>`}${background ? `<w:highlight w:val="${background}"/>` : ""}${runUnderline ? `<w:u w:val="${runUnderline === 4 ? "wave" : runUnderline === 3 ? "words" : runUnderline === 2 ? "double" : "single"}"/>` : ""}${style.strike === "double" ? "<w:dstrike/>" : style.strike === true ? "<w:strike/>" : ""}${style.verticalAlign ? `<w:vertAlign w:val="${style.verticalAlign}"/>` : ""}</w:rPr>` : ""}<w:${textTag} xml:space="preserve">`;
            runs += runOpening;
            hidden = style.hidden; outline = style.outline;
            position = style.position; verticalAlign = style.verticalAlign;
            strike = style.strike === "double" ? "double" : style.strike === true;
            underline = runUnderline;
            horizontalScale = style.horizontalScale; characterSpacing = style.characterSpacing; languageAsian = style.languageAsian; language = style.language; languageCs = style.languageCs; autoKerning = style.autoKerning; caps = style.caps; shadow = style.shadow; imprint = style.imprint; smallCaps = style.smallCaps;
            characterStyle = style.rtfCharacterStyle?.index; characterBoldReset = style.characterBoldReset; boldReset = style.boldReset; boldCs = style.boldCs; bold = style.bold;
            italic = style.italic; italicCs = style.italicCs;
            sizeCs = style.sizeCs; familyCs = fontCs; family = font;
            size = fontSize;
            color = textColor;
            highlight = background; shading = style.shading;
          }
          if (style.image) {
            const id = ++imageCount;
            media[`word/media/image${id}.png`] = style.image.bytes;
            relationships += `<Relationship Id="image${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${id}.png"/>`;
            runs += `</w:${textTag}>` + docxInlinePicture(id, style.image.width, style.image.height) + `<w:${textTag} xml:space="preserve">`;
            continue;
          }
          runs += markedText(text.slice(style.start, style.end), style.start, runOpening);
        }
        if (bold !== undefined) runs += `</w:${textTag}></w:r>`;
        runs += docxRubyMarkup(ruby, undefined);
        if (pageField) runs += "</w:fldSimple>";
        if (uri) runs += "</w:hyperlink>";
        if (documentField !== undefined) runs += '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
        if (trackedChange) runs += `</w:${trackedChange.kind === "deletion" ? "del" : "ins"}>`;
      } else runs = styledRuns(text, b.styles, markedText) ?? `<w:r><w:t${b.bookmarks?.length ? ' xml:space="preserve"' : ""}>${markedText(text, 0, runOpening)}</w:${textTag}></w:r>`;
      if (rtf ? blocks[block + 1]?.kind === "pageBreak" || blocks[block + 1]?.kind === "columnBreak" : blocks[block + 1]?.kind === "pageBreakBefore") {
        runs += `<w:r><w:br w:type="${blocks[block + 1]!.kind === "columnBreak" ? "column" : "page"}"/></w:r>`;
        block++;
      }
      // RTF alignment is physical; Word serializes left/right relative to bidi.
      const rtl = rtf && b.direction === "rtl";
      const alignment = rtl && b.alignment === "left" ? "right" : rtl && b.alignment === "right" ? "left" : b.alignment, leftIndent = b.indent?.left, firstLineIndent = b.indent?.firstLine, rightIndent = !rtf || b.indent?.right ? b.indent?.right : undefined;
      const pageBreakBefore = rtf && b.pageBreakBefore;
      const keepNext = rtf && b.keepNext;
      const keepLines = rtf && b.keepLines;
      const contextualSpacing = rtf && b.spacingContext?.enabled;
      const beforeAuto = rtf ? b.beforeAuto : undefined, afterAuto = rtf ? b.afterAuto : undefined;
      const before = !beforeAuto && (!rtf || b.spaceBefore) ? b.spaceBefore : undefined, after = !afterAuto && (!rtf || b.spaceAfter) ? b.spaceAfter : undefined;
      const line = b.lineSpacing;
      const widowControl = rtf && b.widowControl;
      // DOCX stores eighth-point widths and rounds HTML's 1.4pt border clearance.
      const htmlBorders = ([
        ["top", b.paragraphBox?.borders.top?.style === undefined ? b.paragraphBox?.borders.top : undefined, b.paragraphBox?.padding.top],
        ["left", b.paragraphBox?.borders.left?.style === undefined ? b.paragraphBox?.borders.left : undefined, b.paragraphBox?.padding.left],
        ["bottom", b.bottomBorder, b.bottomBorder?.space],
        ["right", b.paragraphBox?.borders.right?.style === undefined ? b.paragraphBox?.borders.right : undefined, b.paragraphBox?.padding.right]
      ] as const).map(([side, border, space]) => border ? `<w:${side} w:val="single" w:sz="${Math.round(border.width * 8)}" w:space="${Math.round(space ?? 0)}" w:color="${border.color.toUpperCase()}"/>` : "").join("");
      const borders = htmlBorders ? `<w:pBdr>${htmlBorders}</w:pBdr>` : rtf ? rtfParagraphBordersXml(b.paragraphBox) : "";
      const fill = b.paragraphFill;
      const tabs = rtf ? (b.tabStops ?? []).map(stop => `<w:tab w:val="${stop.alignment}" w:pos="${Math.round(stop.position * 20)}"${stop.leader ? ` w:leader="${stop.leader}"` : ""}/>`).join("") : "";
      const mark = rtf && !text && b.styles?.length === 1 && !b.styles[0]!.documentField ? docxParagraphMark({...b.styles[0]!, hidden: b.paragraphMarkHidden}) : rtf && b.paragraphMarkHidden ? "<w:rPr><w:vanish/></w:rPr>" : "";
      bodyParts.push(`<w:p>${b.hyphenate !== undefined || b.textAlignment || contextualSpacing || section || b.paragraphStyle || borders || fill || rtl || tabs || b.list || mark || b.outline || b.kind === "heading" || widowControl || pageBreakBefore || keepNext || keepLines || alignment || leftIndent || firstLineIndent || rightIndent !== undefined || beforeAuto !== undefined || afterAuto !== undefined || before !== undefined || after !== undefined || line ? `<w:pPr>${b.hyphenate === undefined ? "" : `<w:suppressAutoHyphens w:val="${b.hyphenate ? 0 : 1}"/>`}${b.textAlignment ? `<w:textAlignment w:val="${b.textAlignment}"/>` : ""}${b.paragraphStyle ? `<w:pStyle w:val="RtfStyle${b.paragraphStyle.index}"/>` : ""}${borders}${fill ? `<w:shd w:val="clear" w:fill="${fill}"/>` : ""}${rtl ? '<w:bidi w:val="1"/>' : ""}${b.list ? `<w:numPr><w:ilvl w:val="${b.list.level}"/><w:numId w:val="${b.list.id}"/></w:numPr>` : ""}${b.kind === "heading" ? `<w:pStyle w:val="Heading${b.outline?.level ?? 1}"/>` : ""}${pageBreakBefore ? "<w:pageBreakBefore/>" : ""}${keepNext ? "<w:keepNext/>" : ""}${keepLines ? '<w:keepLines w:val="1"/>' : ""}${widowControl ? '<w:widowControl w:val="1"/>' : ""}${beforeAuto !== undefined || afterAuto !== undefined || before !== undefined || after !== undefined || line ? `<w:spacing${beforeAuto === undefined ? "" : ` w:beforeAutospacing="${beforeAuto ? 1 : 0}"`}${afterAuto === undefined ? "" : ` w:afterAutospacing="${afterAuto ? 1 : 0}"`}${before !== undefined ? ` w:before="${Math.round(before * 20)}"` : ""}${after !== undefined ? ` w:after="${Math.round(after * 20)}"` : ""}${line ? ` w:line="${line.line}" w:lineRule="${line.rule}"` : ""}/>` : ""}${contextualSpacing ? "<w:contextualSpacing/>" : ""}${alignment || b.paragraphStyle ? `<w:jc w:val="${alignment ?? "left"}"/>` : ""}${b.list || leftIndent || firstLineIndent || rightIndent !== undefined ? `<w:ind${b.list || leftIndent ? ` w:left="${Math.round((leftIndent ?? 0) * 20)}"` : ""}${b.list || firstLineIndent ? ` w:${(firstLineIndent ?? 0) < 0 ? "hanging" : "firstLine"}="${Math.round(Math.abs(firstLineIndent ?? 0) * 20)}"` : ""}${rightIndent !== undefined ? ` w:right="${Math.round(rightIndent * 20)}"` : ""}/>` : ""}${tabs ? `<w:tabs>${tabs}</w:tabs>` : ""}${b.outline ? `<w:outlineLvl w:val="${b.outline.level - 1}"/>` : ""}${mark}${section}</w:pPr>` : ""}${runs}</w:p>`);
    }
  }
  const headingLevels = new Set(blocks.filter(block => block.kind === "heading").map(block => block.outline?.level ?? 1));
  if (namedStyles?.length || headingLevels.size) {
    rtfDocxStyleMetadata(metadata);
    metadata["word/styles.xml"] = rtfDocxStylesPrefix + (namedStyles?.map(rtfDocxStyle).join("") ?? "")
      + [...headingLevels].map(level => `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:pPr><w:outlineLvl w:val="${level - 1}"/></w:pPr></w:style>`).join("") + "</w:styles>";
  }
  if (trackRevisions) docxRecordChanges(metadata);
  const lists = new Map(blocks.filter(block => block.list).map(block => [block.list!.id, block.list!]));
  if (lists.size) {
    rtfListMetadata(metadata);
    metadata["word/numbering.xml"] = '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' + [...lists.values()].map(rtfListDefinition).join("") + [...lists.keys()].map(id => `<w:num w:numId="${id}"><w:abstractNumId w:val="${id}"/></w:num>`).join("") + '</w:numbering>';
  }
  if (comments?.xml) {
    metadata["word/comments.xml"] = '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' + comments.xml + '</w:comments>';
    metadata["[Content_Types].xml"] = metadata["[Content_Types].xml"]!.replace("</Types>", '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/></Types>');
    relationships += '<Relationship Id="comments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>';
  }
  for (const kind of ["footnote", "endnote"] as const) if (notesXml?.[kind]) { docxNotesMetadata(metadata, kind); metadata[`word/${kind}s.xml`] = notesXml[kind]; }
  if (relationships) metadata["word/_rels/document.xml.rels"] = (metadata["word/_rels/document.xml.rels"] ?? '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>').replace("</Relationships>", relationships + "</Relationships>");
  bodyParts.push(rtfDocxSection(rtf ? blocks.at(-1)?.pageSize : undefined, stories, storyReferences, hasSections));
  const enc = new TextEncoder();
  return createStoredZipArchive({
    ...Object.fromEntries(Object.entries(metadata).map(([name, text]) => [name, enc.encode(text)])),
    ...media,
    "word/document.xml": enc.encode(docxDocumentPrefix + bodyParts.join("") + docxDocumentSuffix)
  });
}

function buildXlsxFromRows(rows: readonly (readonly string[])[], inferDates = false, numericCells?: ReadonlySet<string>, sheetName = "Sheet1"): Uint8Array {
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  let formulas: Map<string, string> | undefined;
  if (inferDates && rows.some(row => row.some(text => text.startsWith("=")))) {
    const calculation = calculateCsvFormulas(rows.flatMap((row, r) => row.map((text, c) =>
      csvFormulaCell(r, c, text, numericCells?.has(`${r}:${c}`) ?? false))), new AbortController().signal, sheetName);
    let step = calculation.next();
    while (!step.done) step = calculation.next();
    formulas = step.value;
  }
  const sheetRows = rows
    .map((row, rIdx) => {
      const cells = row
        .map((val, cIdx) => {
          if (inferDates && val === "") return "";
          let colLetter = "";
          for (let column = cIdx + 1; column > 0; column = Math.floor((column - 1) / 26)) {
            colLetter = String.fromCharCode(65 + (column - 1) % 26) + colLetter;
          }
          const formula = formulas?.get(`${rIdx}:${cIdx}`);
          if (formula !== undefined) return `<c r="${colLetter}${rIdx + 1}" ${formula}`;
          const serial = inferDates ? xlsxDateSerial(val) : undefined;
          if (serial !== undefined) return `<c r="${colLetter}${rIdx + 1}" s="1" t="n"><v>${serial}</v></c>`;
          if (numericCells?.has(`${rIdx}:${cIdx}`)) return `<c r="${colLetter}${rIdx + 1}" t="n"><v>${val}</v></c>`;
          return `<c r="${colLetter}${rIdx + 1}" t="inlineStr"><is><t>${esc(val)}</t></is></c>`;
        })
        .join("");
      return `<row r="${rIdx + 1}">${cells}</row>`;
    })
    .join("");
  const enc = new TextEncoder();
  return createStoredZipArchive({
    ...Object.fromEntries(Object.entries(xlsxMetadata(sheetName)).map(([name, text]) => [name, enc.encode(text)])),
    "xl/worksheets/sheet1.xml": enc.encode(xlsxDocumentPrefix + sheetRows + xlsxDocumentSuffix)
  });
}

function parseDelimitedRows(text: string, separator = ",", numericCells?: Set<string>): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false, wasQuoted = false;
  const cell = () => {
    if (!wasQuoted && isCsvNumber(field)) numericCells?.add(`${rows.length}:${row.length}`);
    row.push(field); field = ""; wasQuoted = false;
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (char === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (quoted || field.length === 0) {
        quoted = !quoted; wasQuoted = true;
      } else {
        field += char;
      }
    } else if (!quoted && char === separator) {
      cell();
    } else if (!quoted && (char === "\r" || char === "\n")) {
      cell();
      rows.push(row);
      row = [];
      field = "";
      if (char === "\r" && text[i + 1] === "\n") i++;
    } else {
      field += char;
    }
  }
  if (quoted) throw new Error("Invalid CSV: unterminated quoted field");
  if (text.length > 0 && (field.length > 0 || row.length > 0 || !["\r", "\n"].includes(text.at(-1)!))) {
    cell();
    rows.push(row);
  }
  return rows;
}

function* runSofficeSteps(
  argv: readonly string[],
  files: Map<string, Uint8Array>,
  cwd: string,
  signal: AbortSignal,
  env: Readonly<Record<string, string | undefined>>
): Generator<undefined | (() => Promise<Uint8Array | void>), SofficeCliResult, Uint8Array | void> {
  try {
    const parsed = parseSofficeArguments(argv, cwd);
    if ("exitCode" in parsed) return parsed;
    const { convertSpec, catMode, outdir, inputs } = parsed;

    if (catMode && !convertSpec && inputs.length > 0) {
      const chunks: string[] = [];
      for (const inputPath of inputs) {
      yield undefined;
      signal.throwIfAborted();
        let bytes = files.get(inputPath) ?? files.get(resolvePath(cwd, inputPath));
        if (!bytes) {
          return { exitCode: 1, stdout: "", stderr: `Error: source file could not be loaded: ${inputPath}\n` };
        }
        let lower = inputPath.toLowerCase();
        if (!lower.endsWith(".xls") && isBinaryWordInput(bytes)) throw new Error("Unsupported binary Word input; save as DOCX or RTF before converting");
        if (lower.endsWith(".xls")) {
          bytes = (yield () => convertSpreadsheet(bytes!, inputPath, "xlsx", undefined, signal, true))!;
          lower += "x";
        }
        if (lower.endsWith(".pdf")) {
          chunks.push(PdfDocument.load(bytes).extractText());
        } else if (isWordPackage(lower)) {
          chunks.push("\uFEFF" + parseDocxBlocks(bytes, undefined).blocks.map((b) => b.text ?? (b.rows?.map((r) => r.join("\t")).join("\n") ?? "")).join("\n"));
        } else if ([".odt", ".ods", ".odp"].some(ext => lower.endsWith(ext))) {
          chunks.push((yield* parseOdtBlocks(bytes, signal)).blocks.map((b) => b.text ?? (b.rows?.map((r) => r.join("\t")).join("\n") ?? "")).join("\n"));
        } else if (lower.endsWith(".xlsx")) {
          chunks.push(parseXlsxRows(bytes, signal).map(row => row.join("\t")).join("\n"));
        } else if (lower.endsWith(".pptx")) {
          chunks.push(parsePptxSlides(bytes).map(slide => [slide.title, ...slide.bullets].join("\n")).join("\n\n"));
        } else if (lower.endsWith(".html") || lower.endsWith(".htm")) {
          chunks.push(parseHtmlBlocks(new TextDecoder().decode(bytes)).filter(b => b.text || b.paragraphFont || b.rows).map((b) => b.text ?? (b.rows?.map((r) => r.join("\t")).join("\n") ?? "")).join("\n"));
        } else if (lower.endsWith(".rtf")) {
          chunks.push(parseRtfBlocks(bytes).blocks.filter(block => block.kind !== "image").map((b) => b.text ?? "").join("\n"));
        } else {
          chunks.push(new TextDecoder().decode(bytes));
        }
      }
      return { exitCode: 0, stdout: chunks.join("\n") + "\n", stderr: "" };
    }

    if (!convertSpec || inputs.length === 0) {
      return {
        exitCode: 1,
        stdout: "",
        stderr: "Error: --convert-to and at least one input file are required\n"
      };
    }

    const firstColon = convertSpec.indexOf(":");
    const secondColon = firstColon >= 0 ? convertSpec.indexOf(":", firstColon + 1) : -1;
    const targetExtRaw = firstColon >= 0 ? convertSpec.slice(0, firstColon) : convertSpec;
    const filterNameRaw =
      firstColon >= 0
        ? secondColon >= 0
          ? convertSpec.slice(firstColon + 1, secondColon)
          : convertSpec.slice(firstColon + 1)
        : undefined;
    const filterOpts = secondColon >= 0 ? convertSpec.slice(secondColon + 1) : undefined;
    const targetExt = (targetExtRaw ?? "pdf").toLowerCase();
    if (targetExt === "rtf" && !inputs.every(input => [".html", ".htm"].some(extension => input.toLowerCase().endsWith(extension))))
      return { exitCode: 1, stdout: "", stderr: "Error: RTF conversion requires the asynchronous runSofficeCli API\n" };
    let stdout = "";

    for (const inputPath of inputs) {
      yield undefined;
      signal.throwIfAborted();
      let inputBytes = files.get(inputPath) ?? files.get(resolvePath(cwd, inputPath));
      if (!inputBytes) {
        return {
          exitCode: 1,
          stdout,
          stderr: `Error: source file could not be loaded: ${inputPath}\n`
        };
      }

      const baseName = inputPath.split("/").pop() ?? "document";
      const stem = baseName.replace(/\.[^.]+$/, "");
      let lowerIn = baseName.toLowerCase();
      if (!lowerIn.endsWith(".xls") && isBinaryWordInput(inputBytes)) throw new Error("Unsupported binary Word input; save as DOCX or RTF before converting");
      if (lowerIn.endsWith(".fods")) {
        inputBytes = packagedSpreadsheet(inputBytes, signal);
        lowerIn = lowerIn.slice(0, -5) + ".ods";
      }
      if (lowerIn.endsWith(".xls") && !["pdf", "xls", "ods", "fods"].includes(targetExt)) {
        inputBytes = (yield () => convertSpreadsheet(inputBytes!, inputPath, "xlsx", undefined, signal, targetExt === "csv" || targetExt === "txt"))!;
        lowerIn += "x";
      }
      const outPath = resolvePath(cwd, outdir, `${stem}.${targetExt}`);

      const defaultFilter =
        targetExt === "pdf"
          ? [".xls", ".xlsx", ".csv", ".ods"].some(ext => lowerIn.endsWith(ext))
            ? "calc_pdf_Export"
            : [".pptx", ".odp"].some(ext => lowerIn.endsWith(ext))
              ? "impress_pdf_Export"
              : "writer_pdf_Export"
          : targetExt === "csv"
            ? "Text - txt - csv (StarCalc)"
            : targetExt === "ods" ? "calc8" : targetExt === "xls" ? "MS Excel 97"
              : targetExt === "fods" ? "OpenDocument Spreadsheet Flat XML"
              : targetExt === "pptx" ? "Impress MS PowerPoint 2007 XML" : targetExt === "odp" ? "impress8"
              : targetExt === "doc" ? "MS Word 97" : targetExt === "odt" ? "writer8" : targetExt === "rtf" ? "Rich Text Format" : `${targetExt}_Export`;
      const filterName = filterNameRaw || defaultFilter;

      let outBytes: Uint8Array;
      let odtHtml: ReturnType<typeof htmlOdtNotes>;
      let htmlLanguageBlocks: DocBlock[] | undefined;

      if (targetExt === "csv" && starCalcCsvOptions(filterOpts).sheet !== 0 && [".xlsx", ".ods"].some(extension => lowerIn.endsWith(extension))) {
        const outputs: { name: string; chunks: Uint8Array[] }[] = [];
        yield () => convertCsvSheets({ kind: "range", filename: lowerIn, source: { size: inputBytes.length, async read(offset, maximum) { return inputBytes.subarray(offset, offset + maximum); } } }, filterOpts, signal, name => {
          const chunks: Uint8Array[] = [];
          outputs.push({ name, chunks });
          return { async write(bytes) { chunks.push(bytes.slice()); } };
        }, { fs: createMemoryFuseFileSystem(), directory: "/" });
        stdout += `convert ${inputPath} -> ${outPath} using filter : ${filterName}\n`;
        for (const { name, chunks } of outputs) {
          const path = resolvePath(cwd, outdir, `${stem}-${name}.csv`);
          const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
          let offset = 0;
          for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
          files.set(path, bytes);
          stdout += `Writing sheet ${name} -> ${path}\n`;
        }
        continue;
      }
      if (targetExt === "odt" && lowerIn.endsWith(".odt")) {
        const content = readZipArchiveEntries(inputBytes).get("content.xml");
        if (!content) throw new Error("Invalid ODT: missing content.xml");
        parseXml(new TextDecoder().decode(content));
        outBytes = inputBytes.slice();
      } else if (["xls", "ods", "fods"].includes(targetExt)) {
        outBytes = (yield () => convertSpreadsheet(inputBytes!, lowerIn, targetExt === "xls" ? "xls" : "ods", filterOpts, signal))!;
        if (targetExt === "fods") outBytes = flatSpreadsheet(outBytes, signal);
      } else if (targetExt === "pptx" || targetExt === "odp") {
        const pptxSlides = lowerIn.endsWith(".pptx") ? parsePptxSlides(inputBytes) : undefined;
        const slides = pptxSlides ?? readOdpSlides(inputBytes, signal);
        if (targetExt === "pptx" && lowerIn.endsWith(".pptx") || targetExt === "odp" && lowerIn.endsWith(".odp")) outBytes = inputBytes.slice();
        else {
          if (pptxSlides?.some(slide => slide.images.length || slide.tables.length))
            throw new Error("Editable presentation export supports text slides; embedded objects are unsupported");
          outBytes = (yield () => writeEditableSlides(slides, targetExt, signal))!;
        }
      } else if ((lowerIn.endsWith(".csv") && targetExt === "pdf" && singlePageSheets(filterOpts)) || (lowerIn.endsWith(".xls") && targetExt === "pdf") || (lowerIn.endsWith(".ods") && (targetExt === "csv" || targetExt === "xlsx" || targetExt === "pdf" || targetExt === "html")) || (lowerIn.endsWith(".xlsx") && (targetExt === "xlsx" || targetExt === "ods" || targetExt === "pdf"))) {
        outBytes = (yield () => convertSpreadsheet(inputBytes!, lowerIn, targetExt, filterOpts, signal))!;
      } else if (isWordPackage(lowerIn) || [".odt", ".ods", ".odp", ".rtf"].some(ext => lowerIn.endsWith(ext))) {
        let docx = isWordPackage(lowerIn) ? parseDocxBlocks(inputBytes, targetExt === "pdf" || targetExt === "doc" || targetExt === "txt" || targetExt === "html" ? targetExt : undefined, resolvePath(cwd, inputPath)) : lowerIn.endsWith(".rtf") ? parseRtfBlocks(inputBytes, targetExt === "pdf", targetExt === "html", targetExt === "docx" || targetExt === "odt" ? targetExt : undefined, targetExt === "txt") : undefined;
        if (docx && "pageReferences" in docx && docx.pageReferences) {
          const referencePages = new Map<string, number>();
          let layout = parseRtfBlocks(inputBytes, true);
          for (let pass = 0; pass < 16; pass++) {
            const before = new Map(referencePages);
            yield* renderBlocksToPdf(layout.blocks, stem, {...layout, rtf: true, referencePages});
            if (pass && referencePages.size === before.size && [...referencePages].every(([name, page]) => before.get(name) === page)) break;
            if (pass === 15) throw new Error("RTF page references did not converge");
            layout = parseRtfBlocks(inputBytes, true, false, undefined, false, referencePages);
          }
          docx = targetExt === "pdf" ? layout : parseRtfBlocks(inputBytes, false, targetExt === "html", targetExt === "docx" || targetExt === "odt" ? targetExt : undefined, targetExt === "txt", referencePages);
        }
        const document = docx ?? (yield* parseOdtBlocks(inputBytes, signal, targetExt === "pdf" && [".odt", ".odp"].some(ext => lowerIn.endsWith(ext)), targetExt === "txt", targetExt === "html", filterNameRaw === "Text (encoded)", targetExt === "pdf" && lowerIn.endsWith(".odt") ? resolvePath(cwd, inputPath) : undefined));
        const blocks = document.blocks;
        if (targetExt === "pdf") {
          let skipEmptyPages = true, exportNotes = true, notesInMargin = false, exportNamedDestinations = false;
          try {
            const options = JSON.parse(filterOpts ?? "{}");
            const named = options.ExportBookmarksToPDFDestination?.value ?? options.ExportBookmarksToPDFDestination;
            exportNamedDestinations = named === true || named === "true";
            const margin = options.ExportNotesInMargin?.value ?? options.ExportNotesInMargin;
            notesInMargin = margin === true || margin === "true";
            const notes = options.ExportNotes?.value ?? options.ExportNotes;
            exportNotes = notes !== false && notes !== "false";
            const option = options.IsSkipEmptyPages;
            const value = option?.value ?? option;
            skipEmptyPages = value !== false && value !== "false";
          } catch { /* Malformed filters retain the default PDF export settings. */ }
          const margins = lowerIn.endsWith(".odt") ? blocks[0]?.pageSize?.margins : undefined;
          outBytes = yield* renderBlocksToPdf(blocks, (isWordPackage(lowerIn) || lowerIn.endsWith(".odt")) && "title" in document ? document.title : stem, {...docx,
            author: (isWordPackage(lowerIn) || lowerIn.endsWith(".odt")) && "author" in document ? document.author : undefined,
            subject: (isWordPackage(lowerIn) || lowerIn.endsWith(".odt")) && "subject" in document ? document.subject : undefined,
            keywords: (isWordPackage(lowerIn) || lowerIn.endsWith(".odt")) && "keywords" in document ? document.keywords : undefined,
            ...(margins ? {stories: [{header: [], footer: [], margins}]} : {}),
            ...(lowerIn.endsWith(".odt") ? {addParaTableSpacing: true} : {}),
            rtf: lowerIn.endsWith(".rtf"), writerPageGeometry: isWordPackage(lowerIn), odtFonts: lowerIn.endsWith(".odt"), skipEmptyPages, exportNotes, notesInMargin, exportNamedDestinations, tagged: useTaggedPdf(filterOpts)});
        } else if (targetExt === "html") {
          outBytes = renderBlocksToHtml(blocks, stem, lowerIn.endsWith(".rtf"), false, docx && "footnotesHtml" in docx ? docx.footnotesHtml : undefined);
        } else if (targetExt === "doc") {
          outBytes = writeWord97(blocks, signal, docx && "height" in docx ? docx.height : undefined, docx && "pageWidthTwips" in docx ? docx.pageWidthTwips : undefined, docx && "word97Header" in docx ? docx.word97Header : undefined, docx && "word97Footer" in docx ? docx.word97Footer : undefined);
        } else if (targetExt === "odt") {
          outBytes = renderBlocksToHtml(blocks, stem, false, lowerIn.endsWith(".rtf"), docx && "footnotesHtml" in docx ? docx.footnotesHtml : undefined);
          if (lowerIn.endsWith(".rtf")) {
            const html = outBytes;
            outBytes = (yield async () => (await import("./rtf-odt-fonts.js")).rtfOdtFonts(html, signal, blocks, docx?.stories?.[0], docx && "comments" in docx && docx.comments.xml ? inputBytes : undefined, docx && "trackRevisions" in docx ? docx.trackRevisions : false, docx && "namedStyles" in docx ? docx.namedStyles : undefined))!;
          }
        } else if (targetExt === "docx") {
          outBytes = lowerIn.endsWith(".docx") ? inputBytes.slice() : buildDocxFromBlocks(blocks, lowerIn.endsWith(".rtf"), docx?.stories?.[0], docx && "notesXml" in docx ? docx.notesXml : undefined, docx && "comments" in docx ? docx.comments : undefined, docx && "trackRevisions" in docx ? docx.trackRevisions : false, docx && "namedStyles" in docx ? docx.namedStyles : undefined);
        } else {
          outBytes = renderBlocksToText(blocks, (isWordPackage(lowerIn) || lowerIn.endsWith(".rtf") || lowerIn.endsWith(".odt")) && targetExt === "txt" ? "\n" : "\n\n");
          if ((isWordPackage(lowerIn) || (!filterNameRaw && lowerIn.endsWith(".odt"))) && targetExt === "txt") {
            const encoded = new Uint8Array(outBytes.length + 3);
            encoded.set([0xef, 0xbb, 0xbf]);
            encoded.set(outBytes, 3);
            outBytes = encoded;
          }
        }
      } else if (lowerIn.endsWith(".xlsx") && targetExt === "html") {
        const entries = readZipArchiveEntries(inputBytes), decoder = new TextDecoder();
        const sheets = xlsxSheets(entries.has("xl/workbook.xml") ? decoder.decode(entries.get("xl/workbook.xml")) : undefined,
          entries.has("xl/_rels/workbook.xml.rels") ? decoder.decode(entries.get("xl/_rels/workbook.xml.rels")) : undefined, entries.keys())
          .filter(sheet => sheet.state !== "hidden" && sheet.state !== "veryHidden");
        let html = `<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>${escapeHtmlText(stem)}</title></head><body>\n`;
        html += [...xlsxHtmlIndex(sheets.map(sheet => sheet.name))].join("");
        for (const [index, sheet] of sheets.entries()) {
          if (parseXml(decoder.decode(entries.get(sheet.path))).localName !== "worksheet")
            throw new Error("Unsupported non-worksheet sheet: export would lose workbook tabs, including chart sheets");
          const rightAlignedCells = new Set<string>();
          const rows = parseXlsxRows(inputBytes, signal, true, false, sheet.path, entries, undefined, rightAlignedCells);
          html += `<h1 id="sheet-${index + 1}">Sheet ${index + 1}: <em>${escapeHtmlText(sheet.name)}</em></h1>\n<table cellspacing="0">\n`;
          for (const row of xlsxHtmlRows(rows, sheet.path, entries, signal, rightAlignedCells)) html += row;
          html += "</table>\n";
        }
        outBytes = new TextEncoder().encode(html + "</body></html>\n");
      } else if (lowerIn.endsWith(".xlsx") || lowerIn.endsWith(".csv")) {
        const numericCells = ["xlsx", "csv"].includes(targetExt) && lowerIn.endsWith(".csv") ? new Set<string>() : undefined;
        const textCells = targetExt === "csv" ? new Set<string>() : undefined;
        const rows = lowerIn.endsWith(".xlsx")
          ? parseXlsxRows(inputBytes, signal, targetExt === "csv" ? starCalcCsvOptions(filterOpts).saveAsShown || "standard" : targetExt === "html" || targetExt === "pdf", targetExt === "csv" && starCalcCsvOptions(filterOpts).exportFormulas, undefined, undefined, textCells)
          : parseDelimitedRows(new TextDecoder().decode(inputBytes), ",", numericCells);
        if (targetExt === "csv") {
          if (numericCells) rows.forEach((row, r) => row.forEach((_, c) => {
            if (!numericCells.has(`${r}:${c}`)) textCells!.add(`${r}:${c}`);
          }));
          if (lowerIn.endsWith(".xlsx")) {
            const columns = rows.reduce((maximum, row) => Math.max(maximum, row.length), 0);
            for (const row of rows) while (row.length < columns) row.push("");
          }
          outBytes = formatStarCalcCsv(rows, filterOpts, textCells);
        } else if (targetExt === "xlsx") {
          outBytes = buildXlsxFromRows(rows, lowerIn.endsWith(".csv"), numericCells, lowerIn.endsWith(".csv") ? stem : undefined);
        } else if (targetExt === "docx") {
          outBytes = buildDocxFromBlocks([{ kind: "table", rows }]);
        } else if (targetExt === "html") {
          outBytes = renderBlocksToHtml([{ kind: "table", rows }], stem);
        } else if (targetExt === "pdf") {
          outBytes = yield* renderBlocksToPdf([{ kind: "table", rows }], stem, {tagged: useTaggedPdf(filterOpts)});
        } else {
          outBytes = new TextEncoder().encode(rows.map(row => row.join("\t")).join("\n") + "\n");
        }
      } else if (lowerIn.endsWith(".pptx")) {
        const slides = parsePptxSlides(inputBytes, targetExt === "pdf");
        if (targetExt === "pdf") {
          outBytes = renderSlidesToPdf(slides);
        } else if (targetExt === "html" || targetExt === "docx") {
          const blocks = slides.flatMap<DocBlock>(slide => [
            { kind: "heading", text: slide.title },
            ...slide.bullets.map((text): DocBlock => ({ kind: "paragraph", text }))
          ]);
          outBytes = targetExt === "html" ? renderBlocksToHtml(blocks, stem) : buildDocxFromBlocks(blocks);
        } else {
          const txt = slides.map((s) => `${s.title}\n${s.bullets.join("\n")}`).join("\n\n");
          outBytes = new TextEncoder().encode(txt + "\n");
        }
      } else if (lowerIn.endsWith(".pdf")) {
        const doc = PdfDocument.load(inputBytes);
        const extracted = doc.extractText();
        const tables = doc.extractTables();
        const sem = doc.toSemanticAst();
        const pdfBlocks: DocBlock[] = sem.map((node) => {
          if (node.kind === "heading") return { kind: "heading", text: node.text };
          if (node.kind === "table") {
            return {
              kind: "table",
              rows: [[...node.headers], ...node.rows.map((r) => [...r])]
            };
          }
          if (node.kind === "list") return { kind: "paragraph", text: node.items.join("\n") };
          return { kind: "paragraph", text: "text" in node ? node.text : "" };
        });
        if (pdfBlocks.length === 0 && extracted.trim()) {
          pdfBlocks.push({ kind: "paragraph", text: extracted.trim() });
        }
        if (targetExt === "html") {
          outBytes = renderBlocksToHtml(pdfBlocks, stem);
        } else if (targetExt === "docx") {
          outBytes = buildDocxFromBlocks(pdfBlocks);
        } else if (targetExt === "xlsx") {
          const rows = tables[0]
            ? [[...tables[0].headers], ...tables[0].rows.map((r) => [...r])]
            : extracted.trim().split(/\r?\n/).map((l) => l.split(/\s{2,}|\t/));
          outBytes = buildXlsxFromRows(rows);
        } else if (targetExt === "csv") {
          const rows = tables[0]
            ? [[...tables[0].headers], ...tables[0].rows.map((r) => [...r])]
            : extracted.trim().split(/\r?\n/).map((l) => l.split(/\s{2,}|\t/));
          outBytes = formatStarCalcCsv(rows, filterOpts);
        } else if (targetExt === "png") {
          outBytes = doc.getPage(0).renderToPng();
        } else if (targetExt === "pdf") {
          outBytes = doc.save();
        } else {
          outBytes = new TextEncoder().encode(extracted + "\n");
        }
      } else if (targetExt === "rtf") {
        const html = inputBytes;
        outBytes = (yield async () => {
          const result = await (await import("safe-bash-command-pandoc")).convert(
            [{bytes: html}], {from: "html", to: "rtf", lossy: true}, {signal});
          if (result.kind !== "text") throw new Error("RTF writer did not return text");
          return new TextEncoder().encode(result.text);
        })!;
      } else {
        // Plain text / Markdown / HTML input uses the selected document writer.
        const rawText = plainTextDecoder(inputBytes).decode(inputBytes);
        const preserveEmptyLines = targetExt === "pdf" && lowerIn.endsWith(".txt");
        const lines = rawText.split(/\r\n|[\r\n]/);
        if (preserveEmptyLines && lines.at(-1) === "") lines.pop();
        const isHtml = lowerIn.endsWith(".html") || lowerIn.endsWith(".htm");
        const htmlDocument = isHtml && targetExt === "txt" ? parseHtml(rawText) : undefined;
        if (htmlDocument) for (const {body} of htmlNoteElements(htmlDocument, ["footnote", "endnote"]).references.values()) body.childNodes = [];
        const htmlNotes = isHtml && (targetExt === "docx" || targetExt === "pdf") ? new Map<number, {kind: "footnote" | "endnote"; blocks: DocBlock[]}>() : undefined;
        odtHtml = isHtml && targetExt === "odt" ? htmlOdtNotes(rawText) : undefined;
        const blocks: DocBlock[] = odtHtml ? [] : isHtml ? parseHtmlBlocks(htmlDocument ?? rawText, targetExt === "pdf", htmlNotes, undefined, targetExt === "odt" ? "odt" : targetExt === "docx") : lines.filter(l => preserveEmptyLines || l.trim().length > 0).map((l) =>
          preserveEmptyLines
            ? { kind: "paragraph", text: l, spaceBefore: 0, spaceAfter: 0, styles: [{start: 0, end: l.length, bold: false, italic: false, fontFamily: "Courier", size: 10}] }
            : lowerIn.endsWith(".md") && l.startsWith("# ")
            ? { kind: "heading", text: l.slice(2).trim() }
            : { kind: "paragraph", text: l }
        );
        if (isHtml && (targetExt === "docx" || targetExt === "odt")) htmlLanguageBlocks = odtHtml ? parseHtmlBlocks(rawText, false, new Map(), undefined, "odt") : blocks;
        if (targetExt === "pdf") {
          if (isHtml) for (const block of blocks) {
            // Writer's 720dpi device offsets body glyph paint, not layout or drawings.
            block.bodyGlyphOriginOffset = 0.1;
            if (block.imageBytes) block.imageBytes = yield* renderHtmlSvg(block.imageBytes);
            for (const style of block.styles ?? []) if (style.image) style.image.bytes = yield* renderHtmlSvg(style.image.bytes);
            for (const row of block.cellParagraphs ?? []) for (const cell of row) for (const paragraph of cell) {
              if (paragraph.image) paragraph.image.bytes = yield* renderHtmlSvg(paragraph.image.bytes);
              for (const style of paragraph.styles) if (style.image) style.image.bytes = yield* renderHtmlSvg(style.image.bytes);
            }
          }
          // Writer HTML uses 2cm left and 1cm right/top/bottom page margins, in twips.
          const stories: DocxStories[] | undefined = isHtml ? [{header: [], footer: [],
            margins: {left: 1134 / 20, right: 567 / 20, top: 567 / 20, bottom: 567 / 20, header: 0, footer: 0}}] : preserveEmptyLines ? [plainTextStories] : undefined;
          if (htmlNotes?.size) {
            const layout = docxStoryLayout(612, 792, stories?.[0]);
            htmlPdfNotes(blocks, htmlNotes, layout.contentWidth, layout.top - layout.bottom);
          }
          if (!isHtml) for (const block of blocks) if (block.text?.includes("\t")) block.tabStops = plainTextTabStops(docxStoryLayout(612, 792, stories?.[0]).contentWidth);
          outBytes = yield* renderBlocksToPdf(blocks, stem, {stories, tagged: useTaggedPdf(filterOpts), twipSpacing: isHtml, addParaTableSpacing: isHtml});
        }
        else if (targetExt === "doc") outBytes = writeWord97(blocks, signal);
        else if (targetExt === "odt") outBytes = odtHtml?.html ?? renderBlocksToHtml(blocks, stem, false, false, "", isHtml);
        else if (targetExt === "docx") {
          const notesXml = {footnote: "", endnote: ""};
          for (const [id, {kind, blocks}] of htmlNotes ?? []) {
            notesXml[kind] += rtfDocxNote({kind: "footnote-start", id, noteKind: kind}, kind);
            for (const [index, block] of blocks.entries()) {
              const value = block.text ?? block.rows?.map(row => row.join("\t")).join("\n") ?? "";
              if (index) notesXml[kind] += rtfDocxNote({kind: "footnote-paragraph"}, kind);
              notesXml[kind] += rtfDocxNote({kind: "footnote-text", value}, kind);
            }
            notesXml[kind] += rtfDocxNote({kind: "footnote-end"}, kind);
          }
          for (const kind of ["footnote", "endnote"] as const) if (notesXml[kind]) notesXml[kind] = docxNotesPrefix(kind) + notesXml[kind] + `</w:${kind}s>`;
          outBytes = buildDocxFromBlocks(blocks, !!htmlNotes?.size, undefined, notesXml);
        }
        else if (targetExt === "html") outBytes = renderBlocksToHtml(blocks, stem);
        else if (targetExt === "xlsx" || targetExt === "csv") {
          const tableRows = isHtml
            ? blocks.filter(block => block.kind === "table").flatMap(block => block.rows ?? [])
            : lowerIn.endsWith(".md") ? parseMarkdownTableRows(rawText) : [];
          const rows = tableRows.length > 0 ? tableRows
            : isHtml ? blocks.map(block => [block.text ?? ""])
            : parseDelimitedRows(rawText, rawText.includes("\t") ? "\t" : ",");
          outBytes = targetExt === "xlsx" ? buildXlsxFromRows(rows, false, undefined, isHtml || lowerIn.endsWith(".md") ? undefined : stem) : formatStarCalcCsv(rows, filterOpts);
        } else outBytes = isHtml || lowerIn.endsWith(".md") ? renderBlocksToText(isHtml ? blocks.filter(block => block.text || block.paragraphFont || block.rows) : blocks, isHtml && targetExt === "txt" ? "\n" : "\n\n") : inputBytes;
      }

      if (targetExt === "txt" && (filterNameRaw === "Text" || !filterNameRaw && [".rtf", ".html", ".htm"].some(ext => lowerIn.endsWith(ext))) &&
        ![".pdf", ".xlsx", ".csv", ".ods", ".pptx", ".odp"].some(ext => lowerIn.endsWith(ext)) &&
        !(outBytes[0] === 0xef && outBytes[1] === 0xbb && outBytes[2] === 0xbf)) {
        const encoded = new Uint8Array(outBytes.length + 3);
        encoded.set([0xef, 0xbb, 0xbf]);
        encoded.set(outBytes, 3);
        outBytes = encoded;
      }

      if (targetExt === "odt" && !lowerIn.endsWith(".odt") && !lowerIn.endsWith(".rtf")) {
        const html = htmlLanguageBlocks ? htmlOdtScripts(outBytes, signal) : outBytes;
        outBytes = (yield async () => {
          if (odtHtml?.blocks) return (await import("./rtf-odt-fonts.js")).rtfOdtFonts(html, signal, odtHtml.blocks);
          const result = await (await import("safe-bash-command-pandoc")).convert([{ bytes: html }], { from: "html", to: "odt" }, { signal });
          if (result.kind !== "binary") throw new Error("ODT writer did not return a package");
          return result.bytes;
        })!;
      }
      if (htmlLanguageBlocks && (targetExt === "docx" || targetExt === "odt")) outBytes = htmlEditablePackage(outBytes, htmlLanguageBlocks, targetExt, signal);
      if (targetExt === "txt" && filterNameRaw === "Text (encoded)") outBytes = encodedTextEncoder(filterOpts)(outBytes, false);
      if (targetExt === "txt" && filterNameRaw === "Text") {
        const charset = filterOpts?.split(",")[0] ?? "", encoding = textEncodings[charset.toUpperCase()];
        if (encoding && encoding !== "76") outBytes = starCalcCsvEncoder(encoding).encode(new TextDecoder().decode(outBytes));
      }

      if (targetExt === "txt" && (!filterNameRaw || filterNameRaw === "Text") &&
        ![".pdf", ".xlsx", ".csv", ".ods", ".pptx", ".odp"].some(ext => lowerIn.endsWith(ext))) {
        const encode = localeTextEncoder(env, filterOpts);
        if (encode) outBytes = encode(outBytes, false);
      }

      if (targetExt === "pdf") outBytes = applyPdfFilter(outBytes, filterOpts, isWordPackage(lowerIn));

      signal.throwIfAborted();
      files.set(outPath, outBytes);
      stdout += `convert ${inputPath} -> ${outPath} using filter : ${filterName}\n`;
    }

    return { exitCode: 0, stdout, stderr: "" };
  } catch (error) {
    return { exitCode: 1, stdout: "", stderr: `Error: conversion failed: ${error instanceof Error ? error.message : String(error)}\n` };
  }
}

export function runSofficeCliSync(
  argv: readonly string[],
  files: Map<string, Uint8Array>,
  cwd = "/",
  options: { readonly env?: Readonly<Record<string, string | undefined>> } = {}
): SofficeCliResult {
  const parsed = parseSofficeArguments(argv, cwd);
  if (!("exitCode" in parsed) && parsed.convertSpec?.split(":")[0]?.toLowerCase() === "rtf")
    return { exitCode: 1, stdout: "", stderr: "Error: RTF conversion requires the asynchronous runSofficeCli API\n" };
  if (!("exitCode" in parsed) && parsed.convertSpec?.split(":")[0]?.toLowerCase() === "odt")
    return { exitCode: 1, stdout: "", stderr: "Error: ODT conversion requires the asynchronous runSofficeCli API\n" };
  if (!("exitCode" in parsed) && parsed.convertSpec?.split(":")[0]?.toLowerCase() === "txt") {
    for (const input of parsed.inputs.filter(isWordPackage)) {
      const bytes = files.get(input) ?? files.get(resolvePath(cwd, input));
      if (!bytes) continue;
      try {
        const document = readZipArchiveEntries(bytes).get("word/document.xml");
        if (!document) continue;
        const fields = new DocxBodyFields();
        for (const element of pptxElements(parseXml(new TextDecoder().decode(document)), "fldSimple", "fldChar", "instrText")) {
          const attribute = (name: string) => element.attributes.find(attr => attr.localName === name)?.value;
          if (element.localName === "instrText") { fields.addInstruction(element.text); continue; }
          const field = element.localName === "fldSimple" ? docxBodyField(attribute("instr") ?? "") : fields.marker(attribute("fldCharType"));
          const name = fields.document?.name === "word-count" ? "NUMWORDS" : fields.document?.name === "character-count" ? "NUMCHARS" : field;
          if (name === "NUMWORDS" || name === "NUMCHARS" || name === "NUMPAGES" || name === "PAGE" && parsed.convertSpec.split(":")[1] === "Text (encoded)") return {exitCode: 1, stdout: "", stderr: `Error: DOCX ${name} text conversion requires the asynchronous runSofficeCli API\n`};
        }
      } catch { /* The normal conversion reports invalid input. */ }
    }
  }
  if (!("exitCode" in parsed) && ["pdf", "txt", "docx"].includes(parsed.convertSpec?.split(":")[0]?.toLowerCase() ?? "")) {
    for (const input of parsed.inputs.filter(input => input.toLowerCase().endsWith(".odt"))) {
      const bytes = files.get(input) ?? files.get(resolvePath(cwd, input));
      if (!bytes) continue;
      try {
        const entries = readZipArchiveEntries(bytes);
        for (const name of ["content.xml", "styles.xml"]) {
          const xml = entries.get(name);
          if (!xml) continue;
          for (const field of pptxElements(parseXml(new TextDecoder().decode(xml)), "page-number", "page-count")) {
            if (field.localName === "page-count") {
              if (field.namespace === "urn:oasis:names:tc:opendocument:xmlns:text:1.0" && field.attributes.some(attribute => attribute.namespace === "urn:oasis:names:tc:opendocument:xmlns:style:1.0" && attribute.localName === "num-format"))
                return {exitCode: 1, stdout: "", stderr: "Error: formatted ODT total-page fields require the asynchronous runSofficeCli API\n"};
              continue;
            }
            if (parsed.convertSpec?.split(":")[0]?.toLowerCase() === "docx") continue;
            if (field.attributes.some(attribute => attribute.localName === "select-page" && attribute.value === "next"))
              return {exitCode: 1, stdout: "", stderr: "Error: ODT next-page fields require the asynchronous runSofficeCli API\n"};
            if (Number(field.attributes.find(attribute => attribute.localName === "page-adjust")?.value ?? 0) !== 0
              || field.attributes.some(attribute => attribute.localName === "select-page" && attribute.value === "previous"))
              return {exitCode: 1, stdout: "", stderr: "Error: adjusted ODT page fields require the asynchronous runSofficeCli API\n"};
          }
        }
      } catch { /* The normal conversion reports invalid input. */ }
    }
  }
  const steps = runSofficeSteps(argv, files, cwd, new AbortController().signal, options.env ?? {});
  let step = steps.next();
  while (!step.done && step.value === undefined) step = steps.next();
  if (step.done) return step.value;
  const result: SofficeCliResult = { exitCode: 1, stdout: "", stderr: "Error: this conversion requires the asynchronous runSofficeCli API\n" };
  steps.return(result);
  return result;
}

export async function runSofficeCli(
  argv: readonly string[],
  files: Map<string, Uint8Array>,
  cwd = "/",
  options: { readonly signal?: AbortSignal; readonly env?: Readonly<Record<string, string | undefined>> } = {}
): Promise<SofficeCliResult> {
  const signal = options.signal ?? new AbortController().signal;
  signal.throwIfAborted();
  const parsed = parseSofficeArguments(argv, cwd);
  if (!("exitCode" in parsed) && parsed.inputs.length && parsed.inputs.some(input => isWordPackage(input) ||
      !input.toLowerCase().endsWith(".xls") && ["txt", "pdf", "docx", "html", "rtf", "odt"].includes(parsed.convertSpec?.split(":")[0]?.toLowerCase() ?? "") &&
        isBinaryWordInput(files.get(input) ?? files.get(resolvePath(cwd, input)) ?? new Uint8Array()) ||
      input.toLowerCase().endsWith(".odt") && ["docx", "pdf", "txt", "rtf"].includes(parsed.convertSpec?.split(":")[0]?.toLowerCase() ?? "") ||
      input.toLowerCase().endsWith(".pptx") && parsed.convertSpec?.split(":")[0]?.toLowerCase() === "pdf") &&
      !(parsed.convertSpec?.startsWith("csv:") && starCalcCsvOptions(parsed.convertSpec.split(":").slice(2).join(":")).sheet !== 0) &&
      (parsed.convertSpec || parsed.inputs.every(isWordPackage))) {
    const fs = createMemoryFuseFileSystem();
    for (const [path, bytes] of files) {
      const absolute = resolvePath(cwd, path);
      await mkdirFusePath(fs, absolute.slice(0, absolute.lastIndexOf("/")) || "/", { recursive: true });
      await writeFuseFile(fs, absolute, bytes);
    }
    await mkdirFusePath(fs, resolvePath(cwd), { recursive: true });
    let stdout = "", stderr = "";
    const context = { fs, cwd, env: options.env ?? {}, signal,
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
    const result = parsed.catMode && !parsed.convertSpec
      ? await catRetainedText(parsed.inputs, context, context.stdout, resolveLimits({}), () => {})
      : await tryRetainedTextConversion(parsed, context, resolveLimits({}), () => {});
    if (result) {
      if (parsed.convertSpec) {
        const format = parsed.convertSpec.split(":")[0]!.toLowerCase();
        for (const input of parsed.inputs) {
          const basename = input.split("/").at(-1)!, dot = basename.lastIndexOf(".");
          const path = resolvePath(cwd, parsed.outdir, `${dot >= 0 && dot < basename.length - 1 ? basename.slice(0, dot) : basename}.${format}`);
          if (await statFusePath(fs,path).catch(() => undefined)) files.set(path, await readFuseFile(fs,path));
        }
      }
      return { exitCode: result.exitCode, stdout, stderr: "stderr" in result ? result.stderr : stderr };
    }
  }
  const steps = runSofficeSteps(argv, files, cwd, signal, options.env ?? {});
  try {
    let step = steps.next();
    while (!step.done) {
      try {
        await yieldTurn(signal);
        signal.throwIfAborted();
        step = steps.next(step.value ? await step.value() : undefined);
      } catch (error) { step = steps.throw(error); }
    }
    signal.throwIfAborted();
    return step.value;
  } finally { steps.return({ exitCode: 1, stdout: "", stderr: "" }); }
}
