import {retainDocxStyleReferences} from "./retained-docx-style-references.js";
import {RetainedEndnoteTable} from "./retained-docx-endnote-table.js";
import {resolveDocxLink} from "./retained-docx-link.js";
import {retainDocxNoteTables} from "./retained-docx-note-tables.js";
import {retainFootnoteTable, footnoteTableRow, type FootnoteCell} from "./docx-footnote-table.js";
import {docxTextBox, type RetainedTextBox} from "./docx-text-box.js";
import {retainedDocxTextFrame} from "./docx-text-frame.js";
import {htmlNoteAnchor} from "./html-note.js";
import type {RetainedImage} from "./retained-blocks.js";
import {docxWpsTextFrame} from "./docx-wps-text-frame.js";
import {docxParagraphProperties} from "./docx-paragraphs.js";
import {docxPageNumberFormats} from "./docx-page-size.js";
import { docxCombineBrackets } from "./docx-combine-brackets.js";
import { docxCellDirection } from "./docx-cell-direction.js";
import { docxRubyAlignment, docxRubyRuns, type DocxRuby } from "./docx-ruby.js";
import { runKerning } from "./pptx-kerning.js";
import { docxDisplayUppercase, docxSmallCaps } from "./docx-small-caps.js";
import { noRunBorder, unpackRunBorder } from "./docx-run-border.js";
import { docxCustomProperties, retainDocxCustomProperties } from "./retained-docx-custom-properties.js";
import { retainDocumentProperty } from "./retained-document-property.js";
import type { FootnoteLine } from "./docx-footnotes.js";
import { readBookmarkRanges, RetainedDocxBookmarks } from "./retained-docx-bookmarks.js";
import { RetainedDocxComments } from "./retained-docx-comments.js";
import { retainTextPdf } from "./retained-pdf.js";
import { retainDocxTableProperties } from "./retained-docx-table-properties.js";
import {docxTableAbove} from "./docx-table-above.js";
import {docxCellMargin} from "./docx-cell-lines.js";
import type {DocxCellVertical} from "./docx-cell-vertical.js";
import { docxLineAdvance, type DocxLineSpacing } from "./docx-line-spacing.js";
import { retainDocxCell } from "./retained-docx-cell.js";
import { docxSectionPagesInstruction, DocxBodyFields, docxSectionInstruction, docxNoteRefInstruction, docxIndexInstruction, docxAskInstruction, docxSetInstruction, docxReferenceInstruction, docxPageReferenceInstruction, docxBodyField, docxPageInstruction, docxConditionalInstruction, docxMergefieldInstruction, docxStyleReferenceInstruction, docxFillinInstruction, docxSequenceInstruction, docxSequenceFormulaInstruction, docxArithmeticInstruction, docxAutoNumInstruction, docxPropertyInstruction, docxHyperlinkInstruction } from "./docx-body-fields.js";
import { docxParagraphBorder, type DocxParagraphBorder } from "./docx-paragraph-borders.js";
import { docxPageEdges, docxPageBorder, docxPageBorderMargins, validateDocxPageBorders, type DocxPageBorders } from "./docx-page-borders.js";
import { docxTableBorder, resolveDocxTableBorder, type DocxTableBorders } from "./docx-table-borders.js";
import { DocxTableWidths } from "./docx-table-widths.js";
import { docxExactRowHeight } from "./docx-row-height.js";
import {docxIndexes} from "./retained-docx-toc.js";
import { retainDocxOutline } from "./retained-docx-outline.js";
import { readDocxTabStops, retainDocxParagraphProperties } from "./retained-docx-paragraph-properties.js";
import { retainDocxFonts } from "./retained-docx-fonts.js";
import { docxFontFamilies, docxRunFont, type DocxFontFamily } from "./docx-run-font.js";
import type { DocxIndent } from "./docx-indent.js";
import { docxRunUnderline, docxRunUnderlineColor } from "./docx-underline.js";
import { docxCharacterSpacing, docxRunSize, docxRunPosition, docxRunWidth } from "./docx-run-size.js";
import { docxFontHeight, docxParagraphAscent, docxPosition, docxScript } from "./docx-font-height.js";
import { retainDocxRunProperties } from "./retained-docx-run-properties.js";
import { docxRunHighlight, docxNoteHighlightColors } from "./docx-highlight.js";
import { docxRunStrike } from "./docx-strike.js";
import { docxRunColor, docxRunTextColor } from "./docx-color.js";
import { docxCellTextColor, docxShading } from "./docx-shading.js";
import { retainedDocxMath } from "./docx-math.js";
import { docxVisibleTokens } from "./docx-hidden-text.js";
import { docxCompatibilityTokens } from "./retained-docx-compatibility.js";
import { docxColumnGap, docxExplicitColumn, validateDocxColumnElement, validateDocxColumnImageElement } from "./docx-columns.js";
import { DocxStoryTable } from "./docx-story-table.js";
import { docxNoteSymbol, type DocxNoteLabel, formatNoteCounter, docxFootnoteParagraph, footnoteHeight, validateNoteComplexProperty, validateNoteElement, validateNotePictureElement, validateNoteSetting } from "./docx-footnotes.js";
import { DocxStoryContent, DocxStoryLines, validateDocxStoryImageElement, docxStoryMargin, docxStoryTarget, docxStoryLayout, retainedStoryWidth, type DocxStories, type DocxStoryStyle } from "./docx-stories.js";
import { retainedDocxImageAnchor } from "./docx-image-anchor.js";
import { docxImageFlip } from "./docx-image-flip.js";
import {docxImageColorReplacement} from "./docx-image-color-replacement.js";
import {docxImageEffects} from "./docx-image-effects.js";
import {docxImageBrightness} from "./docx-image-brightness.js";
import {docxImageContrast} from "./docx-image-contrast.js";
import {docxImageColorChange} from "./docx-image-color-change.js";
import { docxImageCrop } from "./docx-image-crop.js";
import { docxDefaultInlineDistance, docxImageDimension } from "./docx-image-size.js";
import {docxImageDuotone} from "./docx-image-duotone.js";
import {retainImageTone} from "./retained-image-tone.js";
import {docxImageThreshold} from "./docx-image-threshold.js";
import { docxImageRotation, docxInlineImageMargins } from "./docx-image-rotation.js";
import { docxImageOpacity } from "./docx-image-opacity.js";
import { docxPageBackground } from "./docx-page-background.js";
import { docxLineGrid } from "./docx-line-grid.js";
import { docxLineNumbering, docxMarginNames, type DocxPageSize, docxPageDimension, docxPageNumberStart } from "./docx-page-size.js";
import { DocxNumbering, formatCounter } from "./retained-docx-numbering.js";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import { retainLower } from "./retained-lower.js";
import { escapeHtmlText } from "./html.js";
import { docxDocumentPrefix, docxDocumentSuffix, wordMainContentTypes } from "./docx-parts.js";
import { yieldTurn } from "safe-bash-contracts/yield";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { createZipCodec } from "@poe-code/office-package/zip";
import { openRetainedXml, openRetainedXmlDocument, resolveOfficeResources, type XmlRange } from "@poe-code/office-xml";
import { RetainedSpans } from "./retained-spans.js";
import { retainXmlText } from "./retained-xml-text.js";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";

/** DOCX text extraction retains archive names, relationships, tokens and output. */
export async function retainDocxText(storage: PagedStorage, source: SofficeSnapshot, context: RetainedSofficeContext & {readonly inputPath?: string}, separator = "\n", markup?: { readonly format: "html" | "docx"; readonly title: string }, documentBlocks?: RetainedOfficeBlocks, paragraphPictures?: "inline" | "all", footnoteNumbers?: IntegerTable, defaultCompatibilityMode = 0, pdf = false, footerOrder?: {anchors: SpanMap; count: number; pass: number}, notePageCount = 1, bookmarkPages?: {values: SpanMap; pass: number}): Promise<SofficeSnapshot> {
  const { signal } = context, encoder = new TextEncoder(), names = new SpanMap(storage, signal), relationships = new SpanMap(storage, signal), hyperlinks = new SpanMap(storage, signal), linkTips = new SpanMap(storage, signal), linkFrames = new SpanMap(storage, signal);
  const retain = async (source: AsyncIterable<Uint8Array>): Promise<SofficeSnapshot> => {
    const position = storage.allocate(0); let size = 0;
    for await (const bytes of source) { signal.throwIfAborted(); await storage.append(bytes); size += bytes.length; }
    return { position, size };
  };
  const literal = async (text: string): Promise<SofficeSnapshot> => {
    const position = storage.allocate(0); let size = 0;
    for (let offset = 0; offset < text.length;) {
      signal.throwIfAborted(); let end = Math.min(text.length, offset + 4096);
      if (end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--;
      const bytes = encoder.encode(text.slice(offset, end)); await storage.append(bytes); size += bytes.length; offset = end;
    }
    return { position, size };
  };
  const hyperlink = async (value: AsyncIterable<Uint8Array>) => {
    const target = await retain(value);
    return pdf && context.inputPath ? resolveDocxLink(storage, target, context.inputPath, signal) : target;
  };
  async function* read(span: SofficeSnapshot) {
    for (let offset = 0; offset < span.size; offset += 16384) { signal.throwIfAborted(); if (offset % (64 * 16384) === 0) await yieldTurn(signal); yield new Uint8Array(await storage.read(span.position + offset, Math.min(16384, span.size - offset))); }
  }
  const open = async (span: SofficeSnapshot, visible = span === document) => {
    const xml = await openRetainedXml(read(span), { signal, workingStorage: { fs: context.fs, directory: context.cwd } });
    const indexed = new OfficeXml(xml, storage, signal);
    try {
      const tokens = documentBlocks ? docxCompatibilityTokens(xml, storage, context, pdf ? true : paragraphPictures === "all" ? "editable" : false) : xml.tokens();
      await indexed.retain(documentBlocks && visible && !(documentBlocks.preserveHiddenText && span === document) ? docxVisibleTokens(xml, tokens, styles, await names.get(await literal("word/settings.xml")), storage, context) : tokens);
      if (documentBlocks && (!pdf || span !== document))
        for await (const ignored of indexed.elements(0, indexed.count, ["chart"], true))
          throw new Error("Unsupported DOCX chart outside the PDF document body");
      return indexed;
    } catch (error) { await xml.close().catch(() => {}); throw error; }
  };
  let commentsPart: SofficeSnapshot | undefined;
  let fontTheme: SofficeSnapshot | undefined;
  let numbering: SofficeSnapshot | undefined;
  let document: SofficeSnapshot | undefined, rels: SofficeSnapshot | undefined, styles: SofficeSnapshot | undefined, contentTypes: SofficeSnapshot | undefined;
  const codec = createZipCodec(), limits = resolveOfficeResources({ archiveLimits: { chunkSize: 16384 } }).archiveLimits;
  await codec.readZipArchive({ size: source.size, read: (offset, maximum) => storage.read(source.position + offset, Math.min(16384, maximum, source.size - offset)) }, limits, signal, {
    storage, async onEntry(entry) {
      const selected = entry.name === "[Content_Types].xml" || entry.name === "word/numbering.xml" || entry.name === "word/settings.xml" || !!documentBlocks || markup?.format === "html" && (entry.name.endsWith(".xml") || entry.name.startsWith("word/media/")) || entry.name === "word/document.xml" || entry.name === "word/_rels/document.xml.rels" || entry.name === "word/styles.xml";
      const position = storage.allocate(0); let size = 0;
      for await (const bytes of codec.decodeZipEntry(entry, limits, signal)) if (selected) { await storage.append(bytes); size += bytes.length; }
      const span = { position, size };
      if (entry.name === "[Content_Types].xml") contentTypes = span;
      if (entry.name === "word/numbering.xml") numbering = span;
      if (entry.name === "word/document.xml") document = span;
      if (entry.name === "word/styles.xml") styles = span;
      if (entry.name === "word/_rels/document.xml.rels") rels = span;
      await names.set(await literal(entry.name), span);
    }
  });
  let customProperties: SpanMap | undefined;
  let listSeparator = ",", decimalSymbol = ".";
  if (documentBlocks) {
    documentBlocks.writerPageGeometry = true;
    documentBlocks.bodyTextOriginOffset = 0.1;
    const custom = await names.get(await literal("docProps/custom.xml"));
    documentBlocks.docxCustomProperties = custom;
    if (custom) documentBlocks.documentCustomProperties = await retainDocxCustomProperties(storage, custom, context);
    if (custom) {
      customProperties = new SpanMap(storage, signal);
      for await (const property of docxCustomProperties(storage, custom, context)) {
        const key = await retain(property.name);
        const value = typeof property.value === "string" ? undefined : await retain(property.value);
        await customProperties.set(key, await literal(JSON.stringify({type: property.type, value})));
      }
    }
    const core = await names.get(await literal("docProps/core.xml"));
    if (core) {
      documentBlocks.documentKeywords = await retainDocumentProperty(storage, core, context, "keywords", "http://schemas.openxmlformats.org/package/2006/metadata/core-properties");
      documentBlocks.documentRevision = await retainDocumentProperty(storage, core, context, "revision", "http://schemas.openxmlformats.org/package/2006/metadata/core-properties");
      documentBlocks.documentTitle = await retainDocumentProperty(storage, core, context, "title");
      documentBlocks.documentLanguage = await retainDocumentProperty(storage, core, context, "language");
      documentBlocks.documentCreated = await retainDocumentProperty(storage, core, context, "created", "http://purl.org/dc/terms/");
      documentBlocks.documentModified = await retainDocumentProperty(storage, core, context, "modified", "http://purl.org/dc/terms/");
      documentBlocks.documentLastPrinted = await retainDocumentProperty(storage, core, context, "lastPrinted", "http://schemas.openxmlformats.org/package/2006/metadata/core-properties");
      documentBlocks.documentSubject = await retainDocumentProperty(storage, core, context, "subject");
      documentBlocks.documentDescription = await retainDocumentProperty(storage, core, context, "description");
      documentBlocks.documentAuthor = await retainDocumentProperty(storage, core, context, "creator");
      documentBlocks.documentLastEditor = await retainDocumentProperty(storage, core, context, "lastModifiedBy", "http://schemas.openxmlformats.org/package/2006/metadata/core-properties");
    }
  }
  if (!document) throw new Error("Invalid Word package: missing word/document.xml");
  if (contentTypes) {
    // Validate declared packages without buffering XML or interpreting VBA parts.
    const short = async (source: AsyncIterable<Uint8Array>) => {
      let text = "";
      const decoder = new TextDecoder();
      for await (const bytes of source) {
        if (text.length + bytes.length > 256) return undefined;
        text += decoder.decode(bytes, {stream: true});
      }
      return text + decoder.decode();
    };
    const types = await openRetainedXmlDocument(read(contentTypes), {signal, workingStorage: {fs: context.fs, directory: context.cwd}});
    try {
      const namespace = "http://schemas.openxmlformats.org/package/2006/content-types";
      if (await short(types.raw(types.root.localName)) !== "Types" || await short(types.namespace(types.root)) !== namespace)
        throw new Error("Invalid Word package: invalid content types");
      let matches = 0;
      for await (const child of types.children(types.root)) {
        if (child.kind !== "element" || await short(types.raw(child.localName)) !== "Override" || await short(types.namespace(child)) !== namespace) continue;
        let part: string | undefined, type: string | undefined;
        for await (const attribute of types.attributes(child)) {
          const name = await short(types.raw(attribute.name));
          if (name === "PartName") part = await short(types.text(attribute));
          if (name === "ContentType") type = await short(types.text(attribute));
        }
        if (part !== "/word/document.xml") continue;
        if (++matches !== 1 || !wordMainContentTypes.includes(type ?? "")) throw new Error("Invalid Word package: invalid main content type");
      }
      if (!matches) throw new Error("Invalid Word package: missing main content type");
    } finally { await types.close(); }
    const main = await openRetainedXmlDocument(read(document), {signal, workingStorage: {fs: context.fs, directory: context.cwd}});
    try {
      let body = false;
      const namespace = await short(main.namespace(main.root));
      for await (const child of main.children(main.root))
        if (child.kind === "element" && await short(main.raw(child.localName)) === "body" && await short(main.namespace(child)) === namespace) body = true;
      if (await short(main.raw(main.root.localName)) !== "document" || !body) throw new Error("Invalid Word package: invalid word/document.xml");
    } finally { await main.close(); }
  }
  if (rels && document) {
    const xml = await open(rels);
    let failed = true;
    try {
      for await (const element of xml.elements(0, xml.count, ["Relationship"], true, true)) {
        const id = await xml.attribute(element, "Id"), target = await xml.attribute(element, "Target");
        if (!id?.length || !target?.length) continue;
        const key = await retain(xml.xml.read(id)), raw = await retain(xml.xml.read(target));
        let theme = false, comments = false;
        if (documentBlocks || markup?.format === "html") {
          const mode = await xml.attribute(element, "TargetMode"), type = await xml.attribute(element, "Type");
          let modeText = "", typeText = "";
          if (mode?.length === 8) for await (const bytes of xml.xml.read(mode)) modeText += new TextDecoder().decode(bytes);
          if (type && type.length < 128) for await (const bytes of xml.xml.read(type)) typeText += new TextDecoder().decode(bytes);
          if (modeText === "External" && typeText.endsWith("/chart")) continue;
          theme = typeText.endsWith("/theme");
          comments = Boolean(documentBlocks) && modeText !== "External" && typeText.endsWith("/comments");
          if (theme && (modeText === "External" || fontTheme)) throw new Error("Unsupported DOCX run font theme relationship");
          if (modeText === "External" && typeText.endsWith("/hyperlink"))
            await hyperlinks.set(await retain(xml.xml.value(id, true)), await hyperlink(xml.xml.value(target, true)));
        }
        let start = 0;
        for await (const bytes of read(raw)) { let index = 0; while (index < bytes.length && bytes[index] === 47) index++; start += index; if (index < bytes.length) break; }
        const tail = { position: raw.position + start, size: raw.size - start };
        const prefix = new TextDecoder().decode(await storage.read(tail.position, Math.min(5, tail.size)));
        const normalized = prefix.startsWith("../") ? { position: tail.position + 3, size: tail.size - 3 }
          : prefix.startsWith("word/") ? tail : await retain((async function* () { yield encoder.encode("word/"); yield* read(tail); })());
        await relationships.set(key, normalized);
        if (theme) fontTheme = await names.get(normalized);
        if (comments) commentsPart = await names.get(normalized);
      }
      failed = false;
    } finally { await xml.xml.close().catch(error => { if (!failed) throw error; }); }
  }
  const output = new RetainedSpans(storage, signal), inlineImages = new IntegerTable(storage);
  const gap = await literal(separator), newline = await literal("\n"), tab = await literal("\t");
  const xml = await open(document);
  const comments = new RetainedDocxComments(storage, signal);
  const bookmarks = new RetainedDocxBookmarks(storage, signal);
  // Writer chooses GetExpression only when a preceding SET created its master.
  // Retain identities in caller storage; editable exports keep the REF cache.
  const stringVariables = documentBlocks && !pdf ? new SpanMap(storage, signal) : undefined;
  const retainCharacterCount = documentBlocks && (documentBlocks.preserveTextCase || !pdf);
  // ASCII case changes classification only, never the authored name or value lookup.
  const stringVariableKey = (variable: string): string => {
    for (const character of variable) if (character.charCodeAt(0) > 127) return variable;
    return variable.toLowerCase();
  };
  const pdfStringReferences = pdf ? new SpanMap(storage, signal) : undefined;
  const pdfBookmarkReferences = pdf ? new SpanMap(storage, signal) : undefined;
  let pdfStyleReferences: IntegerTable | undefined;
  let hasStyleReferences = false;
  let pdfPageReferences: SpanMap | undefined;
  let hasStatistics = false, pdfWordCount: number | undefined, pdfCharacterCount: number | undefined;
  if (documentBlocks) {
    documentBlocks.bookmarkRanges = (snapshot, index) => bookmarks.read(snapshot.firstBlock + index);
    documentBlocks.bookmarks = async function* (snapshot, index) {
      for await (const bookmark of bookmarks.read(snapshot.firstBlock + index))
        if (bookmark.kind !== "bookmark-end") yield bookmark;
    };
  }
  let blocks = 0;
  const html = markup?.format === "html";
  const plainText = !documentBlocks && !markup && separator === "\n";
  const resolvedUserVariables = pdf || plainText ? new SpanMap(storage, signal) : undefined;
  const escaped = async (span: SofficeSnapshot): Promise<SofficeSnapshot> => {
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    const escape = (text: string) => html ? escapeHtmlText(text) : text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    return retain((async function* () {
      for await (const bytes of read(span)) for (let offset = 0; offset < bytes.length; offset += 4096)
        yield encoder.encode(escape(decoder.decode(bytes.subarray(offset, offset + 4096), { stream: true })));
      yield encoder.encode(escape(decoder.decode()));
    })());
  };
  const htmlParagraphStyle = async (element: OfficeElement | undefined, bodyParagraph: boolean) => {
    const alignment = element ? await paragraphProperties?.alignments.get(BigInt(element.first)) : undefined;
    const styles: string[] = [];
    if (alignment === 1n || alignment === 2n || alignment === 3n)
      styles.push(`text-align:${alignment === 1n ? "center" : alignment === 2n ? "right" : "justify"}`);
    const pointer = element ? await paragraphProperties?.indents.get(BigInt(element.first)) : undefined;
    if (pointer !== undefined) {
      const bytes = await storage.read(Number(pointer), 24);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const left = view.getFloat64(0), firstLine = view.getFloat64(8), right = view.getFloat64(16);
      if (left) styles.push(`margin-left:${left}pt`);
      if (right) styles.push(`margin-right:${right}pt`);
      if (firstLine) styles.push(`text-indent:${firstLine}pt`);
    }
    if (bodyParagraph && element) {
      const before = await paragraphProperties?.spacing.get(BigInt(element.first) * 4n);
      if (before !== undefined) styles.push(`margin-top:${Number(before - 1n) / 20}pt`);
      const after = await paragraphProperties?.spacing.get(BigInt(element.first) * 4n + 1n);
      styles.push(`margin-bottom:${Number((after ?? 1n) - 1n) / 20}pt`);
      const line = await paragraphProperties?.spacing.get(BigInt(element.first) * 4n + 2n);
      const rule = await paragraphProperties?.spacing.get(BigInt(element.first) * 4n + 3n);
      if (!rule) styles.push(`line-height:${Number(line ?? 240n) * 100 / 240}%`);
      else if (rule === 2n && line !== undefined) styles.push(`line-height:${Number(line) / 20}pt`);
    }
    const pageBreak = element ? await paragraphProperties?.paragraphBreaks.get(BigInt(element.first)) : undefined;
    if (pageBreak !== undefined) styles.push(`page-break-before:${pageBreak ? "always" : "auto"}`);
    const keepNext = element ? await paragraphProperties?.keepNext.get(BigInt(element.first)) : undefined;
    if (keepNext !== undefined) styles.push(`page-break-after:${keepNext ? "avoid" : "auto"}`);
    const keepLines = element ? await paragraphProperties?.keepLines.get(BigInt(element.first)) : undefined;
    if (keepLines !== undefined) styles.push(`page-break-inside:${keepLines ? "avoid" : "auto"}`);
    const widowControl = element ? await paragraphProperties?.widowControls.get(BigInt(element.first)) : undefined;
    if (widowControl !== undefined) styles.push(`widows:${widowControl ? 2 : 1}`, `orphans:${widowControl ? 2 : 1}`);
    const background = element ? await paragraphProperties?.backgrounds.get(BigInt(element.first)) : undefined;
    if (background !== undefined)
      styles.push(`background-color:${background === 0n ? "transparent" : `#${Number(background - 1n).toString(16).padStart(6, "0").toUpperCase()}`}`);
    for (const [edge, borders] of [["bottom", paragraphProperties?.bottomBorders], ["top", paragraphProperties?.topBorders], ["left", paragraphProperties?.leftBorders], ["right", paragraphProperties?.rightBorders]] as const) {
      const value = element ? await borders?.get(BigInt(element.first)) : undefined;
      if (value === 0n) styles.push(`border-${edge}:none`);
      else if (value !== undefined && value > 1n) {
        const border = value - 2n;
        styles.push(`border-${edge}:${Number(border >> 24n) / 8}pt solid #${Number(border & 0xffffffn).toString(16).padStart(6, "0").toUpperCase()}`);
      }
    }
    return styles.length ? ` style="${styles.join(";")}"` : "";
  };
  const addBlock = async (span: SofficeSnapshot, heading = false, image = false, element?: OfficeElement) => {
    if (documentBlocks) { if (!image) await documentBlocks.paragraph(span, heading); return; }
    if (!markup) { if (blocks++) await output.add(gap); await output.add(span); return; }
    if (html && image) return;
    const level = html && heading && element ? await outlineLevels?.get(BigInt(element.first)) : undefined;
    const tag = heading ? `h${level && level <= 6n ? level : 1}` : "p";
    await output.add(await literal(html ? `<${tag}${await htmlParagraphStyle(element, true)}>` : "<w:p>" + (heading ? '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' : "") + "<w:r><w:t>"));
    await output.add(html && element ? await inlineHtml(element, heading) : await escaped(span));
    await output.add(await literal(html ? `</${tag}>\n` : "</w:t></w:r></w:p>"));
  };
  const runStyle = async (run: OfficeElement) => {
    let bold = false, italic = false, strike: boolean | "double" = false, underline = 0, size: number | undefined;
    let color: string | undefined, underlineColor: string | undefined;
    let directHidden: boolean | undefined, directBold: boolean | undefined;
    let highlight: string | false = false;
    let verticalAlign: "superscript" | "subscript" | "baseline" | undefined;
    let position: number | undefined;
    for await (const properties of xml.elements(run.open + 1, run.end, ["rPr", "ruby"])) {
      if (await xml.name(properties.name) === "ruby") break;
      for await (const property of xml.elements(properties.open + 1, properties.end, ["b", "i", "u", "strike", "vertAlign", "sz", ...(documentBlocks ? ["highlight", "color", "dstrike", "position", "vanish", "rPrChange"] : [])], true)) {
        if (await xml.name(property.name) === "rPrChange") continue;
        const value = await xml.attribute(property, "val");
        if (await xml.name(property.name) === "u") {
          let setting: string | undefined;
          if (value) {
            if (value.length > 64) throw new Error("Unsupported DOCX run underline");
            setting = "";
            for await (const bytes of xml.xml.value(value, true)) setting += new TextDecoder().decode(bytes);
          }
          if (setting !== undefined) underline = docxRunUnderline(setting);
          underlineColor = undefined;
          if (underline) {
            const paint = await xml.attribute(property, "color");
            if (paint && paint.length > 64) throw new Error("Unsupported DOCX run underline color");
            let color: string | undefined;
            if (paint) {
              color = "";
              for await (const bytes of xml.xml.value(paint, true)) color += new TextDecoder().decode(bytes);
            }
            const themed = !!(await xml.attribute(property, "themeColor") || await xml.attribute(property, "themeTint") || await xml.attribute(property, "themeShade"));
            underlineColor = docxRunUnderlineColor(color, themed, pdf);
          }
          continue;
        }
        if (await xml.name(property.name) === "highlight") {
          let setting: string | undefined;
          if (value && value.length <= 64) {
            setting = "";
            for await (const bytes of xml.xml.value(value, true)) setting += new TextDecoder().decode(bytes);
          }
          highlight = docxRunHighlight(setting); continue;
        }
        if (await xml.name(property.name) === "color") {
          let setting: string | undefined;
          if (value && value.length <= 64) {
            setting = "";
            for await (const bytes of xml.xml.value(value, true)) setting += new TextDecoder().decode(bytes);
          }
          const themed = !!(await xml.attribute(property, "themeColor") || await xml.attribute(property, "themeTint") || await xml.attribute(property, "themeShade"));
          color = docxRunColor(setting, themed);
          continue;
        }
        if (await xml.name(property.name) === "position") {
          if (!value || value.length > 64) throw new Error("Invalid DOCX run position");
          let raw = "";
          for await (const bytes of xml.xml.value(value, true)) raw += new TextDecoder().decode(bytes);
          position = docxRunPosition(raw) || undefined; continue;
        }
        if (await xml.name(property.name) === "sz") {
          if (!documentBlocks) continue;
          if (!value || value.length > 64) throw new Error("Invalid DOCX run size");
          let raw = "";
          for await (const bytes of xml.xml.value(value, true)) raw += new TextDecoder().decode(bytes);
          size = docxRunSize(raw); continue;
        }
        let setting = "";
        if (value && value.length <= 11) for await (const bytes of xml.xml.read(value)) setting += new TextDecoder().decode(bytes);
        const name = await xml.name(property.name);
        if (name === "strike" || name === "dstrike") {
          const enabled = docxRunStrike(name, value ? setting : undefined);
          if (enabled) strike = enabled;
          continue;
        }
        const enabled = !value || setting === "1" || setting === "true" || setting === "on";
        if (await xml.name(property.name) === "b") bold = directBold = enabled;
        else if (await xml.name(property.name) === "i") italic = enabled;
        else if (name === "vanish") directHidden = enabled;
        else verticalAlign = setting === "superscript" || setting === "subscript" || setting === "baseline" ? setting : undefined;
      }
    }
    return {bold, italic, strike, underline, underlineColor, color, highlight, verticalAlign, size, position, directHidden, directBold};
  };
  let outlineLevels: Awaited<ReturnType<typeof retainDocxOutline>> | undefined;
  let tableProperties: Awaited<ReturnType<typeof retainDocxTableProperties>> | undefined;
  let paragraphProperties: Awaited<ReturnType<typeof retainDocxParagraphProperties>> | undefined;
  let autoHyphenation = false;
  let fonts: Awaited<ReturnType<typeof retainDocxFonts>>, defaultSourceFontFamily: string | undefined, defaultAsianFontFamily: string | undefined, eastAsiaThemeLanguage: string | undefined, complexThemeLanguage: string | undefined;
  let runProperties: Awaited<ReturnType<typeof retainDocxRunProperties>>;
  const storyCharacterStyles = new RetainedSpans(storage, signal);
  let segmentNotes: FootnoteLine<RetainedImage>[] = [], remainingNotes = 0, endnoteCount = 0, sectionEndnoteCount = 0;
  let defaultEndnotePosition = "docEnd", noteSeparatorHeight = 0;
  const endnotes = new SpanMap(storage, signal), endnoteStyles = new SpanMap(storage, signal);
  const endnoteBookmarks = new SpanMap(storage, signal);
  const endnoteTables = new SpanMap(storage, signal);
  const endnoteParagraphs = new SpanMap(storage, signal), endnoteReferences = new SpanMap(storage, signal);
  const emitEndnotes = async (sectionEnd: boolean) => {
    const count = sectionEnd ? sectionEndnoteCount : endnoteCount;
    if (!count) return;
    const firstEndnote = documentBlocks!.snapshot().count;
    for (let index = 0; index < count; index++) {
      const key = await literal(`${sectionEnd ? sectionIndex : "document"}:${index}`);
      const note = (await endnotes.get(key))!, styles = await endnoteStyles.get(key);
      const paragraphs = (await endnoteParagraphs.get(key))!;
      const marks = (await endnoteBookmarks.get(key))!;
      const tables = await endnoteTables.get(key);
      let tableOffset = 0, table: RetainedEndnoteTable | undefined;
      const tableEvents = async () => {
        while (tables && tableOffset < tables.size) {
          signal.throwIfAborted();
          const bytes = await storage.read(tables.position + tableOffset, 32), view = new DataView(bytes.buffer, bytes.byteOffset, 32);
          if (view.getFloat64(0) > paragraph) break;
          const kind = view.getFloat64(8);
          if (kind === 0) table = new RetainedEndnoteTable(JSON.parse(new TextDecoder().decode(await storage.read(view.getFloat64(16), view.getFloat64(24)))), storage, signal, documentBlocks!);
          else if (kind === 3) await table!.endCell();
          else if (kind === 4) await table!.endRow();
          else if (kind === 5) {await table!.finish(); table = undefined; first = documentBlocks!.snapshot().count;}
          tableOffset += 32;
        }
      };
      let markOffset = 0;
      let start = 0, offset = 0, paragraph = 0, first = documentBlocks!.snapshot().count;
      let tabbed = false, firstLine = true;
      for await (const bytes of read(note)) {
        for (let i = 0; i < bytes.length; i++) {
          if (bytes[i] === 9) tabbed = true;
          if (bytes[i] !== 11 && bytes[i] !== 12 && bytes[i] !== 30) continue;
          const end = offset + i;
          await tableEvents();
          const properties = await storage.read(paragraphs.position + paragraph * 104, 104), view = new DataView(properties.buffer, properties.byteOffset, 104);
          if (table) {
            if (bytes[i] !== 30) throw new Error("Unsupported DOCX endnote table page break");
            await table.paragraph({position: note.position + start, size: end - start}, styles, start, properties);
            paragraph++;
            start = end + 1; first = documentBlocks!.snapshot().count; tabbed = false; firstLine = true;
            continue;
          }
          const alignment = view.getFloat64(32);
          const tabStops = await readDocxTabStops(storage, view.getFloat64(64));
          const firstBlock = documentBlocks!.snapshot().count;
          if (end > start || bytes[i] === 30 && firstBlock === first)
            await documentBlocks!.paragraph({position: note.position + start, size: end - start}, false, styles, -start,
              alignment === 1 ? "center" : alignment === 2 ? "right" : alignment === 3 ? "both" : alignment === 4 ? "distribute" : undefined, {left: view.getFloat64(40), firstLine: firstLine ? view.getFloat64(48) : 0, right: view.getFloat64(56)}, tabStops.length ? tabStops : tabbed ? [{position: 36, alignment: "left"}] : []);
          const paragraphMarks = new RetainedSpans(storage, signal);
          while (markOffset < marks.size) {
            signal.throwIfAborted();
            const bytes = await storage.read(marks.position + markOffset, 32), view = new DataView(bytes.buffer, bytes.byteOffset, 32);
            if (view.getFloat64(0) > end) break;
            view.setFloat64(0, view.getFloat64(0) - start);
            await paragraphMarks.add({position: await storage.append(bytes), size: 32});
            markOffset += 32;
          }
          const points = await paragraphMarks.finish();
          if (points.size && documentBlocks!.snapshot().count > firstBlock) await bookmarks.attach(firstBlock, points, 0);
          await documentBlocks!.setDirection(firstBlock, documentBlocks!.snapshot().count, Boolean(properties[81]));
          if (documentBlocks!.snapshot().count > firstBlock) await documentBlocks!.setEndnoteSeparator(firstBlock, 0);
          await documentBlocks!.setParagraphFont(firstBlock, documentBlocks!.snapshot().count, view.getBigUint64(72),
            {position: view.getFloat64(88), size: view.getFloat64(96)});
          if (end > start) firstLine = false;
          tabbed = false;
          if (bytes[i] === 30) {
            paragraph++; firstLine = true;
            const before = view.getFloat64(0), after = view.getFloat64(8), line = view.getFloat64(16), rule = view.getFloat64(24);
            const end = documentBlocks!.snapshot().count;
            await documentBlocks!.setParagraphSpacing(first, end - 1, before ? (before - 1) / 20 : 0, after ? (after - 1) / 20 : 0);
            if (line) await documentBlocks!.setLineSpacing(first, end, {line, rule: rule === 1 ? "exact" : rule === 2 ? "atLeast" : "auto"});
            first = end;
          } else {
            const pageBreak = documentBlocks!.snapshot().count;
            await documentBlocks!.addPageBreak(bytes[i] === 11);
            await documentBlocks!.setEndnoteSeparator(pageBreak, 0);
            if (documentBlocks!.snapshot().count === first + 1) first++;
          }
          start = end + 1;
        }
        offset += bytes.length;
      }
      await tableEvents();
    }
    await documentBlocks!.setEndnoteSeparator(firstEndnote, noteSeparatorHeight);
    if (sectionEnd) sectionEndnoteCount = 0;
  };
  const tableNoteReferences = new SpanMap(storage, signal);
  const resolveNotes = new Map<string, (reference: OfficeElement, customMark?: DocxNoteLabel) => Promise<SofficeSnapshot>>();
  let fieldValues: IntegerTable | undefined;
  let sequenceValues: IntegerTable | undefined;
  let sequenceCounters: SpanMap | undefined;
  let storySequenceValues: SpanMap | undefined;
  const fieldValue = async (range: XmlRange | undefined, attribute = true) => {
    let value = range && range.length > 256 ? "\0" : "";
    if (range && range.length <= 256) for await (const bytes of xml.xml.value(range, attribute)) value += new TextDecoder().decode(bytes);
    return value;
  };
  const runText = async (owner: OfficeXml, element: OfficeElement): Promise<SofficeSnapshot> => {
    const span = await retainXmlText(storage, owner.xml.read(element.body), signal, false);
    if ((await owner.token(element.open)).preserveSpace) return span;
    // Trim only XML whitespace after decoding references, before recording run offsets.
    let first = -1, last = 0, offset = 0;
    for await (const bytes of read(span)) {
      for (const byte of bytes) {
        if (byte !== 32 && byte !== 9 && byte !== 10 && byte !== 13) {
          if (first < 0) first = offset;
          last = offset + 1;
        }
        offset++;
      }
    }
    return {position: span.position + Math.max(0, first), size: first < 0 ? 0 : last - first};
  };
  const setCache = async (first: number, end: number): Promise<SofficeSnapshot> => {
    const spans = new RetainedSpans(storage, signal);
    for await (const run of xml.elements(first, end, ["t", "tab", "br", "cr", "noBreakHyphen", "softHyphen"], true)) {
      const name = await xml.name(run.name);
      await spans.add(name === "t" ? await runText(xml, run) : name === "tab" ? tab
        : name === "noBreakHyphen" ? await literal("\u2011") : name === "softHyphen" ? await literal("\u00ad") : newline);
    }
    return spans.finish();
  };
  const autoNumberPdf = async (field: typeof DocxBodyFields.prototype.document, first: number, end: number): Promise<SofficeSnapshot | undefined> => {
    if (!pdf || field?.name !== "sequence" || !field.formulaFromCache) return;
    const decimal = field.numberFormat === undefined || field.numberFormat === "1";
    if (!decimal && field.numberFormat !== "I" && field.numberFormat !== "i" && field.numberFormat !== "A" && field.numberFormat !== "a") return;
    // Format the complete authored cache, never the AutoNr sequence counter.
    // Read signed caches incrementally across run/chunk boundaries.
    let value = 0, negative = false, digits = false;
    for await (const run of xml.elements(first, end, ["t", "fldChar", "fldSimple", "tab", "br", "cr", "sym", "noBreakHyphen", "softHyphen"], true)) {
      const name = await xml.name(run.name);
      if (name === "fldChar" && await fieldValue(await xml.attribute(run, "fldCharType")) === "end") break;
      if (name !== "t") return;
      for await (const bytes of read(await runText(xml, run))) for (const byte of bytes) {
        if (byte === 45 && !negative && !digits) { negative = true; continue; }
        if (byte < 48 || byte > 57) return;
        digits = true;
        value = value * 10 + (byte - 48);
        if (!Number.isSafeInteger(value)) return;
      }
    }
    if (decimal) return negative && digits ? literal("0") : undefined;
    if (digits && (negative || value === 0)) return literal("");
    if (value > 0) return literal(formatCounter(value, field.numberFormat === "I" ? "upperRoman" : field.numberFormat === "i" ? "lowerRoman" : field.numberFormat === "A" ? "upperLetter" : "lowerLetter"));
  };
  const customField = async (property: string | undefined, id: number, fixed: boolean): Promise<Extract<import("./docx-body-fields.js").DocxDocumentField, {name: "user-defined"}> | undefined> => {
    if (property === undefined || !customProperties) return;
    const record = await customProperties.get(await literal(property));
    if (!record) return;
    const {type, value} = JSON.parse(new TextDecoder().decode(await storage.read(record.position, record.size))) as {type: string; value?: SofficeSnapshot};
    return {name: "user-defined", property, id, fixed: fixed || type !== "string", dataStyle: type === "boolean" ? "N99" : "N0", value};
  };
  const text = async (element: OfficeElement, preserveStyles = false, linkScope = element, heading = false, table = false, automaticColor?: string, above?: {range: string; result: string}): Promise<SofficeSnapshot & { styles?: SofficeSnapshot; comments?: SofficeSnapshot; bookmarks?: SofficeSnapshot; hiddenAssignment?: boolean; variableReference?: boolean; formText?: boolean; indexMark?: boolean }> => {
    const runs = new RetainedSpans(storage, signal), styles = new RetainedSpans(storage, signal), points = new RetainedSpans(storage, signal);
    const marks = new RetainedSpans(storage, signal), bookmarkStarts = new SpanMap(storage, signal);
    const links = xml.elements(linkScope.open + 1, linkScope.end, ["hyperlink"])[Symbol.asyncIterator]();
    let hyperlinkBold = false;
    let link = preserveStyles ? await links.next() : undefined, linkedOwner = -1, uri: SofficeSnapshot | undefined, tooltip: SofficeSnapshot | undefined, targetFrame: SofficeSnapshot | undefined;
    const owners = docxRubyRuns(xml, linkScope)[Symbol.asyncIterator]();
    let fontFamily: DocxFontFamily | undefined, fontFamilyCs: string | undefined, fontFamilyAsian: string | undefined;
    let sourceFontPosition = 0, sourceFontSize = 0;
    let owner = preserveStyles || resolveNotes.size ? await owners.next() : undefined, bold = false, italic = false, strike: boolean | "double" = false, underline = 0, styledOwner = -1, length = 0;
    let size: number | undefined;
    let color: string | undefined, underlineColor: string | undefined;
    let directHidden: boolean | undefined, directBold: boolean | undefined, directBaselineReset = false;
    let highlight: string | false = false;
    let verticalAlign: "superscript" | "subscript" | "baseline" | undefined;
    let position: number | undefined;
    let propertiesEnd = -1;
    let pageBreaks = 0;
    const fields = new DocxBodyFields();
    let legacyCheckbox: {id: number; checked: boolean; field: Partial<Record<"name" | "Help" | "Hint", SofficeSnapshot>>} | undefined;
    let simpleDocument: typeof fields.document;
    let simpleLink: SofficeSnapshot | undefined, fieldLink: SofficeSnapshot | undefined;
    let setCacheStart: number | undefined;
    let hiddenAssignment = false, variableReference = false, formText = false;
    let indexMark = false;
    let evaluatedReference: number | undefined;
    let evaluatedStyleReference: number | undefined;
    let evaluatedConditional: number | undefined;
    let evaluatedFormula: number | undefined;
    let evaluatedSequence: number | undefined;
    let statisticField: number | undefined;
    let autoNumberDisplay: SofficeSnapshot | undefined;
    let customCache: {id: number; size: number; matches: boolean} | undefined;
    let fixedStyle: {id: number; position: number; start: number} | undefined;
    let customPdfStyles: {id: number; positions: IntegerTable; count: number} | undefined;
    let textControl: {value: SofficeSnapshot; description?: SofficeSnapshot | undefined; checked?: boolean | undefined} | undefined;
    let odtControl: import("./retained-blocks.js").RetainedTextControl | undefined;
    let contentControl: import("./retained-blocks.js").RetainedContentControl | undefined;
    let ruby: DocxRuby | undefined;
    async function* content(parent: OfficeElement): AsyncGenerator<OfficeElement> {
      for await (const run of xml.elements(parent.open + 1, parent.end, [...(pdf || documentBlocks?.preserveTextCase ? ["sdt"] : []), "pPr", "t", "sym", "tab", "br", "cr", "noBreakHyphen", "softHyphen", ...(paragraphPictures ? ["drawing", ...(paragraphPictures === "all" || pdf ? ["pict"] : [])] : []), ...(documentBlocks ? ["ruby", "oMath", "oMathPara", "commentRangeStart", "commentRangeEnd", "commentReference", "bookmarkStart", "bookmarkEnd"] : []), ...(plainText ? ["rt"] : []), ...(documentBlocks || plainText ? ["fldSimple", "fldChar", "instrText"] : []), ...resolveNotes.keys()], true)) {
        if (plainText && await xml.name(run.name) === "rt") continue;
        if (await xml.name(run.name) === "sdt") {
          const previous = contentControl, previousOdtControl = odtControl, previousTextControl = textControl;
          textControl = undefined;
          odtControl = undefined;
          if (documentBlocks?.preserveTextCase) {
            for await (const properties of xml.elements(run.open + 1, run.end, ["sdtPr"])) {
              const control: import("./retained-blocks.js").RetainedTextControl = {source: run.first, plain: false};
              let supported = true;
              for (let index = properties.open + 1; index < properties.end; index++) {
                signal.throwIfAborted();
                const token = await xml.token(index);
                if (token.kind !== "start-name") continue;
                const name = await xml.name(token.range);
                if (!["alias", "tag", "id", "checkbox", "comboBox", "dropDownList", "date", "picture", "text", "richText", "rPr", "lock", "placeholder", "showingPlcHdr", "dataBinding", "temporary", "color", "appearance", "tabIndex"].includes(name)) supported = false;
                for await (const property of xml.elements(index, properties.end, [name], true)) {
                  if (name === "text") control.plain = true;
                  if (name === "picture") control.picture = true;
                  if (name === "checkbox") {
                    control.checkbox = {checked: false};
                    for await (const state of xml.elements(property.open + 1, property.end, ["checked", "checkedState", "uncheckedState"], true)) {
                      const name = await xml.name(state.name), value = await fieldValue(await xml.attribute(state, "val"));
                      if (name === "checked") control.checkbox.checked = ["1", "true", "on"].includes(value);
                      else {
                        const point = Number(`0x${value}`);
                        if (Number.isInteger(point) && (point === 9 || point === 10 || point === 13 || point >= 32 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)))
                          control.checkbox[name === "checkedState" ? "checkedState" : "uncheckedState"] = String.fromCodePoint(point);
                      }
                    }
                  }
                  if (name === "comboBox" || name === "dropDownList") {
                    const entries = new RetainedSpans(storage, signal);
                    for await (const item of xml.elements(property.open + 1, property.end, ["listItem"], true)) {
                      const bytes = new Uint8Array(32), view = new DataView(bytes.buffer);
                      for (const [index, name] of ["displayText", "value"].entries()) {
                        const value = await xml.attribute(item, name);
                        const span = value ? await retain(xml.xml.value(value, true)) : await literal("");
                        view.setFloat64(index * 16, span.position); view.setFloat64(index * 16 + 8, span.size);
                      }
                      await entries.add({position: await storage.append(bytes), size: bytes.length});
                    }
                    control.listItems = await entries.finish();
                    control.combo = name === "comboBox";
                  }
                  if (name === "date") {
                    control.date = true;
                    const current = await xml.attribute(property, "fullDate");
                    if (current) control["current-date"] = await retain(xml.xml.value(current, true));
                    for await (const metadata of xml.elements(property.open + 1, property.end, ["dateFormat", "lid"], true)) {
                      const value = await xml.attribute(metadata, "val");
                      if (value) control[await xml.name(metadata.name) === "dateFormat" ? "date-format" : "date-rfc-language-tag"] = await retain(xml.xml.value(value, true));
                    }
                  }
                  if (name === "alias" || name === "tag" || name === "id") {
                    const value = await xml.attribute(property, "val");
                    if (value) control[name] = await retain(xml.xml.value(value, true));
                  }
                  index = property.end;
                  break;
                }
              }
              if (supported) odtControl = control;
            }
          }
          if (pdf) for await (const properties of xml.elements(run.open + 1, run.end, ["sdtPr"])) {
            let editable = true, description: SofficeSnapshot | undefined, checked: boolean | undefined;
            for await (const property of xml.elements(properties.open + 1, properties.end, ["alias", "checkBox", "checkbox", "comboBox", "dropDownList", "date", "picture", "docPartObj", "docPartList", "citation", "equation", "group", "repeatingSection", "repeatingSectionItem"], true)) {
              if (await xml.name(property.name) === "checkbox") {
                checked = false;
                for await (const state of xml.elements(property.open + 1, property.end, ["checked"], true)) {
                  const value = await fieldValue(await xml.attribute(state, "val"));
                  checked = value === "1" || value === "true" || value === "on";
                }
              } else if (await xml.name(property.name) !== "alias") editable = false;
              else {
                const label = await xml.attribute(property, "val");
                if (label) description = await retain(xml.xml.value(label, true));
              }
            }
            if (editable) for await (const child of xml.elements(run.open + 1, run.end, ["sdtContent"]))
              textControl = {value: await setCache(child.open + 1, child.end), description, checked};
            for await (const control of xml.elements(properties.open + 1, properties.end, ["comboBox", "dropDownList", "date"], true)) {
              const entries = new RetainedSpans(storage, signal), current = new RetainedSpans(storage, signal);
              for await (const item of xml.elements(control.open + 1, control.end, ["listItem"], true)) {
                const label = await xml.attribute(item, "displayText") ?? await xml.attribute(item, "value");
                const span = label ? await retain(xml.xml.value(label, true)) : await literal("");
                const bytes = new Uint8Array(16), view = new DataView(bytes.buffer);
                view.setFloat64(0, span.position); view.setFloat64(8, span.size);
                await entries.add({position: await storage.append(bytes), size: bytes.length});
              }
              for await (const content of xml.elements(run.open + 1, run.end, ["sdtContent"]))
                for await (const part of xml.elements(content.open + 1, content.end, ["t"])) await current.add(await runText(xml, part));
              let description: SofficeSnapshot | undefined;
              for await (const alias of xml.elements(properties.open + 1, properties.end, ["alias"], true)) {
                const label = await xml.attribute(alias, "val");
                if (label) description = await retain(xml.xml.value(label, true));
              }
              let dateFormat: SofficeSnapshot | undefined;
              if (await xml.name(control.name) === "date") {
                dateFormat = await literal("");
                for await (const format of xml.elements(control.open + 1, control.end, ["dateFormat"], true)) {
                  const value = await xml.attribute(format, "val");
                  if (value) dateFormat = await retain(xml.xml.value(value, true));
                }
              }
              contentControl = {value: await current.finish(), choices: dateFormat ? undefined : await entries.finish(), dateFormat, selectionOnly: await xml.name(control.name) === "dropDownList", description};
            }
          }
          const start = length;
          for await (const child of xml.elements(run.open + 1, run.end, ["sdtContent"])) yield* content(child);
          if (odtControl && length === start) {
            // An empty editable control still owns an ordered inline anchor.
            const bytes = new Uint8Array(120), view = new DataView(bytes.buffer);
            const payload = await literal(JSON.stringify({odtControl}));
            view.setFloat64(0, length); view.setFloat64(48, payload.position); view.setFloat64(56, payload.size);
            bytes[118] = 2;
            await styles.add({position: await storage.append(bytes), size: bytes.length});
            formText = true;
          }
          contentControl = previous;
          textControl = previousTextControl;
          odtControl = previousOdtControl;
          continue;
        }
        if (await xml.name(run.name) === "ruby") {
          if (ruby) throw new Error("Unsupported nested DOCX ruby");
          let alignment: DocxRuby["alignment"] = "center", annotationSize: number | undefined, baseSize: number | undefined;
          for await (const properties of xml.elements(run.open + 1, run.end, ["rubyPr"])) {
            for await (const property of xml.elements(properties.open + 1, properties.end, ["rubyAlign", "hps", "hpsBaseText"], true)) {
              const name = await xml.name(property.name), value = await fieldValue(await xml.attribute(property, "val"));
              if (name === "rubyAlign") alignment = docxRubyAlignment(value);
              else if (name === "hps") annotationSize = docxRunSize(value);
              else baseSize = docxRunSize(value);
            }
          }
          for await (const part of xml.elements(run.open + 1, run.end, ["rt", "rubyBase"])) {
            const annotation = await xml.name(part.name) === "rt";
            ruby = {id: run.first, annotation, alignment, size: annotation ? annotationSize : baseSize};
            yield* content(part);
          }
          ruby = undefined;
          continue;
        }
        if (await xml.name(run.name) === "fldSimple") {
          const instruction = await fieldValue(await xml.attribute(run, "instr"));
          const href = pdf || documentBlocks ? docxHyperlinkInstruction(instruction) : undefined;
          if (href) {
            const previous = simpleLink;
            simpleLink = await literal(href);
            yield* content(run);
            simpleLink = previous;
            continue;
          }
          const key = documentBlocks?.preserveTextCase ? docxIndexInstruction(instruction) : undefined;
          if (key !== undefined) {
            const previous = simpleDocument;
            simpleDocument = {name: "alphabetical-index-mark", id: run.first, fixed: false, key};
            yield run;
            simpleDocument = previous;
            yield* content(run);
            continue;
          }
          // TXT exports the empty sequence presentation, not the authored cache.
          if (plainText && docxAutoNumInstruction(instruction)) continue;
          const assignment = docxSetInstruction(instruction);
          if (assignment) {
            if (stringVariables) {
              const key = await literal(stringVariableKey(assignment.variable));
              await stringVariables.set(key, key);
            }
            if (documentBlocks) {
              const previous = simpleDocument;
              simpleDocument = {name: "variable-set", id: run.first, fixed: false, ...assignment};
              if (documentBlocks.preserveTextCase && assignment.value === "")
                simpleDocument.cache = await setCache(run.open + 1, run.end);
              // The hidden cache supplies its final style, never visible text.
              let anchor = run;
              for await (const cached of xml.elements(run.open + 1, run.end, ["t", "sym", "tab", "br", "cr"])) anchor = cached;
              yield anchor;
              simpleDocument = previous;
            }
            continue;
          }
          const input = plainText || stringVariables || pdf ? docxAskInstruction(instruction) : undefined;
          if (input) {
            if (stringVariables) {
              const key = await literal(stringVariableKey(input.variable));
              await stringVariables.set(key, key);
            }
            if (plainText || documentBlocks && !documentBlocks.preserveTextCase && !pdf) continue;
            const previous = simpleDocument;
            simpleDocument = {name: "variable-input", id: run.first, fixed: false, ...input};
            const start = length;
            // PDF already bound the saved answer; retain only its empty portion.
            if (!pdf) yield* content(run);
            if (length === start) yield run;
            simpleDocument = previous;
            continue;
          }
          const pageReference = documentBlocks || plainText ? docxPageReferenceInstruction(instruction) : undefined;
          if (pageReference !== undefined) {
            const previous = simpleDocument;
            simpleDocument = {name: "bookmark-page", id: run.first, fixed: false, target: pageReference};
            const start = length;
            yield* content(run);
            if (length === start) yield run;
            simpleDocument = previous;
            continue;
          }
          const variable = stringVariables || pdfStringReferences ? docxReferenceInstruction(instruction) : undefined;
          const assigned = variable !== undefined && (pdfStringReferences ? await pdfStringReferences.get(await literal(String(run.first))) : await stringVariables!.get(await literal(stringVariableKey(variable))));
          if (variable !== undefined) {
            const previous = simpleDocument;
            simpleDocument = assigned ? {name: "variable-get", id: run.first, fixed: false, variable}
              : {name: "bookmark-ref", id: run.first, fixed: false, target: variable};
            const start = length;
            yield* content(run);
            if (length === start) yield run;
            simpleDocument = previous;
            continue;
          }
          const userVariable = documentBlocks || pdf || plainText ? docxPropertyInstruction(instruction, "DOCVARIABLE") : undefined;
          if (userVariable !== undefined && (!resolvedUserVariables || await resolvedUserVariables.get(await literal(userVariable.toLowerCase())))) {
            const previous = simpleDocument;
            simpleDocument = {name: "user-field-get", id: run.first, fixed: false, variable: userVariable};
            const start = length;
            yield* content(run);
            if (length === start) yield run;
            simpleDocument = previous;
            continue;
          }
          const custom = documentBlocks ? await customField(docxPropertyInstruction(instruction), run.first, ["1", "true", "on"].includes(await fieldValue(await xml.attribute(run, "fldLock")))) : undefined;
          if (custom) {
            const previous = simpleDocument;
            simpleDocument = custom;
            yield* content(run);
            simpleDocument = previous;
            continue;
          }
          const section = documentBlocks ? docxSectionInstruction(instruction) : undefined;
          const noteref = documentBlocks ? docxNoteRefInstruction(instruction) : undefined;
          if (section !== undefined || noteref !== undefined) {
            formText = true;
            const previous = simpleDocument;
            simpleDocument = {name: noteref !== undefined ? "noteref" : "section", instruction: noteref ?? section!, id: run.first, fixed: false};
            const start = length;
            yield* content(run);
            if (length === start) yield run;
            simpleDocument = previous;
            continue;
          }
          const sectionPages = documentBlocks ? docxSectionPagesInstruction(instruction) : undefined;
          if (sectionPages !== undefined) {
            const previous = simpleDocument;
            simpleDocument = {name: "section-pages", id: run.first, fixed: false, instruction: sectionPages};
            formText = true;
            const start = length;
            yield* content(run);
            if (length === start) yield run;
            simpleDocument = previous;
            continue;
          }
          const field = docxBodyField(instruction);
          if (plainText && (field === "NUMWORDS" || field === "NUMCHARS")) { yield run; continue; }
          if (field === "NUMWORDS" && (documentBlocks || pdf) || field === "NUMCHARS" && (retainCharacterCount || pdf)) {
            const previous = simpleDocument;
            simpleDocument = {name: field === "NUMWORDS" ? "word-count" : "character-count", id: run.first, fixed: false};
            const start = length;
            yield* content(run);
            if (length === start) yield run;
            simpleDocument = previous;
            continue;
          }
          if (field === "CITATION" && documentBlocks) {
            const previous = simpleDocument;
            simpleDocument = {name: "bibliography-mark", id: run.first, fixed: false, identifier: instruction};
            const start = length;
            yield* content(run);
            if (length === start) yield run;
            simpleDocument = previous;
            continue;
          }
          if (field === "FILLIN" && documentBlocks) {
            formText = true;
            const previous = simpleDocument;
            simpleDocument = {name: "text-input", id: run.first, fixed: false, description: docxFillinInstruction(instruction)!};
            const start = length;
            yield* content(run);
            if (length === start) yield run;
            simpleDocument = previous;
            continue;
          }
          if (field === "MERGEFIELD" && documentBlocks) {
            const previous = simpleDocument;
            simpleDocument = {name: "database-display", id: run.first, fixed: false, column: docxMergefieldInstruction(instruction)!};
            yield* content(run);
            simpleDocument = previous;
            continue;
          }
          if (field === "STYLEREF" && documentBlocks) {
            formText = true;
            const previous = simpleDocument;
            simpleDocument = {name: "style-ref", id: run.first, fixed: false, style: docxStyleReferenceInstruction(instruction)!};
            const start = length;
            yield* content(run);
            if (length === start) yield run;
            simpleDocument = previous;
            continue;
          }
          const arithmetic = (documentBlocks || plainText && above) && (!table || above) ? docxArithmeticInstruction(instruction, listSeparator, decimalSymbol, above?.range) : undefined;
          if (arithmetic !== undefined) {
            const previous = simpleDocument;
            simpleDocument = {name: "table-formula", id: run.first, fixed: false, formula: arithmetic, ...(above ? {result: above.result} : {})};
            yield* content(run);
            simpleDocument = previous;
            continue;
          }
          const formula = docxSequenceFormulaInstruction(instruction);
          const sequence = documentBlocks || pdf && !table ? formula ?? docxAutoNumInstruction(instruction)
            : pdf ? formula : undefined;
          if ((field === "SEQ" || sequence) && documentBlocks) {
            const previous = simpleDocument;
            simpleDocument = {name: "sequence", id: run.first, fixed: false, ...(sequence ?? {sequence: docxSequenceInstruction(instruction)!})};
            const previousDisplay = autoNumberDisplay;
            autoNumberDisplay = await autoNumberPdf(simpleDocument, run.open + 1, run.end);
            yield* content(run);
            autoNumberDisplay = previousDisplay;
            simpleDocument = previous;
            continue;
          }
          if (field === "IF" && documentBlocks) {
            const previous = simpleDocument;
            simpleDocument = {name: "conditional-text", id: run.first, fixed: false, conditional: docxConditionalInstruction(instruction)!};
            yield* content(run);
            simpleDocument = previous;
            continue;
          }
          if ((field === "KEYWORDS" || field === "TITLE" || field === "SUBJECT" || field === "REVNUM" || field === "COMMENTS" || field === "AUTHOR" || field === "LASTSAVEDBY" || field === "DOCPROPERTY LASTSAVEDBY") && documentBlocks) {
            const previous = simpleDocument;
            simpleDocument = {name: field === "KEYWORDS" ? "keywords" : field === "TITLE" ? "title" : field === "SUBJECT" ? "subject" : field === "REVNUM" ? "editing-cycles" : field === "COMMENTS" ? "description" : field === "AUTHOR" ? "initial-creator" : "creator", id: run.first, fixed: field === "AUTHOR" || field === "LASTSAVEDBY" || ["1", "true", "on"].includes(await fieldValue(await xml.attribute(run, "fldLock")))};
            yield* content(run);
            simpleDocument = previous;
            continue;
          }
          if (!field || field === "NUMWORDS" || field === "NUMCHARS" || field === "CITATION" || field === "SEQ" || field === "MERGEFIELD" || field === "IF" || field === "KEYWORDS" || field === "TITLE" || field === "SUBJECT" || field === "REVNUM" || field === "COMMENTS" || field === "AUTHOR" || field === "LASTSAVEDBY" || field === "DOCPROPERTY LASTSAVEDBY" || !documentBlocks && field !== "PAGE" && field !== "NUMPAGES") { yield* content(run); continue; }
        }
        yield run;
      }
    }
    let paragraphCount = 0;
    async function* cellContent() {
      if (preserveStyles && await xml.name(element.name) === "tc") {
        for await (const paragraph of xml.elements(element.open + 1, element.end, ["p"])) {
          // Image-only paragraphs already advance through the cell image layout.
          let imageOnly = false;
          for await (const child of xml.elements(paragraph.open + 1, paragraph.end, ["t", "br", "cr", "drawing", "pict"])) {
            const name = await xml.name(child.name);
            if (name === "t" || name === "br" || name === "cr") { imageOnly = false; break; }
            imageOnly = true;
          }
          if (!imageOnly && paragraphCount++) { await runs.add(newline); length += newline.size; }
          yield* content(paragraph);
        }
      } else yield* content(element);
    }
    const contents = cellContent();
    let customMarkEnd = -1;
    for await (const run of contents) {
      if (run.first <= customMarkEnd) continue;
      const name = await xml.name(run.name);
      if (name === "bookmarkStart" || name === "bookmarkEnd") { await bookmarks.endpoint(xml, run, length, marks, bookmarkStarts); continue; }
      if (name === "commentRangeStart" || name === "commentRangeEnd" || name === "commentReference") { await comments.endpoint(xml, run, length, points); continue; }
      if (name === "pPr") { propertiesEnd = run.end; continue; }
      if (run.first <= propertiesEnd) continue;
      let pageField: false | "PAGE" | "NUMPAGES" = false;
      let textStatistic = false;
      let pageFieldFormat: string | undefined;
      let fieldEnd: typeof fields.document;
      let dropdownDisplay: SofficeSnapshot | undefined;
      let checkbox: boolean | undefined;
      let checkboxField: Partial<Record<"name" | "Help" | "Hint", SofficeSnapshot>> | undefined;
      if (name === "instrText") { fields.addInstruction(await fieldValue(run.body, false)); continue; }
      if (name === "fldChar") {
        const type = await fieldValue(await xml.attribute(run, "fldCharType"));
        if ((pdf && !table || documentBlocks?.preserveTextCase) && type === "begin") {
          legacyCheckbox = undefined;
          for await (const data of xml.elements(run.open + 1, run.end, ["ffData"])) {
            for await (const box of xml.elements(data.open + 1, data.end, ["checkBox"], true)) {
              let checked: boolean | undefined, fallback = false;
              for await (const state of xml.elements(box.open + 1, box.end, ["checked", "default"], true)) {
                const value = !["0", "false", "off"].includes(await fieldValue(await xml.attribute(state, "val")));
                if (await xml.name(state.name) === "checked") checked = value;
                else fallback = value;
              }
              const field: Partial<Record<"name" | "Help" | "Hint", SofficeSnapshot>> = {};
              if (documentBlocks?.preserveTextCase) for await (const property of xml.elements(data.open + 1, data.end, ["name", "helpText", "statusText"], true)) {
                const value = await xml.attribute(property, "val"), name = await xml.name(property.name);
                if (value) field[name === "name" ? "name" : name === "helpText" ? "Help" : "Hint"] = await retain(xml.xml.value(value, true));
              }
              legacyCheckbox = {id: run.first, checked: checked ?? fallback, field};
            }
          }
        }
        if (documentBlocks?.preserveTextCase && (type === "separate" || type === "end")) fieldEnd = fields.indexEntry;
        const previous = fields.document ?? (type === "end" ? fields.stringAssignment : undefined);
        pageField = fields.marker(type, run.first, ["1", "true", "on"].includes(await fieldValue(await xml.attribute(run, "fldLock"))));
        if (!fields.hyperlink) fieldLink = undefined;
        else if ((pdf || documentBlocks) && !fieldLink) fieldLink = await literal(fields.hyperlink);
        if (plainText && type === "separate" && (fields.document?.name === "word-count" || fields.document?.name === "character-count") && !fields.suppress) {
          textStatistic = true;
          fields.suppress = true;
        }
        if (type === "separate" && fields.dropdown !== undefined && documentBlocks && !pdf) {
          // Replay only the owning field. Lists and prompts remain in paged storage.
          for await (const begin of xml.elements(fields.dropdown, run.first, ["fldChar"], true)) {
            for await (const data of xml.elements(begin.open + 1, begin.end, ["ffData"])) {
              const form: Partial<Record<"name" | "Help" | "Hint", SofficeSnapshot>> = {};
              for await (const property of xml.elements(data.open + 1, data.end, ["name", "helpText", "statusText"], true)) {
                const value = await xml.attribute(property, "val");
                const name = await xml.name(property.name);
                if (value) form[name === "name" ? "name" : name === "helpText" ? "Help" : "Hint"] = await retain(xml.xml.value(value, true));
              }
              for await (const list of xml.elements(data.open + 1, data.end, ["ddList"], true)) {
                const entries = new RetainedSpans(storage, signal);
                let selected = 0;
                for await (const entry of xml.elements(list.open + 1, list.end, ["listEntry", "result"], true)) {
                  const value = await xml.attribute(entry, "val");
                  if (await xml.name(entry.name) === "result") {
                    const index = Number(await fieldValue(value));
                    if (Number.isSafeInteger(index) && index >= 0) selected = index;
                  } else {
                    const span = value ? await retain(xml.xml.value(value, true)) : {position: 0, size: 0};
                    const bytes = new Uint8Array(16), view = new DataView(bytes.buffer);
                    view.setFloat64(0, span.position); view.setFloat64(8, span.size);
                    await entries.add({position: await storage.append(bytes), size: bytes.length});
                  }
                }
                fieldEnd = {name: "form-dropdown", id: fields.dropdown, fixed: false, form, selected, entries: await entries.finish()};
                fields.suppress = true;
                formText = true;
              }
            }
            break;
          }
        }
        if (pdf && type === "separate" && fields.dropdown !== undefined && !fields.suppress) {
          // Read only this field's metadata; retain only the selected entry,
          // streaming its decoded value through the existing bounded storage.
          for await (const begin of xml.elements(fields.dropdown, run.first, ["fldChar"])) {
            for await (const data of xml.elements(begin.open + 1, begin.end, ["ffData"])) {
              for await (const list of xml.elements(data.open + 1, data.end, ["ddList"])) {
                let selected = 0;
                for await (const result of xml.elements(list.open + 1, list.end, ["result"], true))
                  selected = Number(await fieldValue(await xml.attribute(result, "val")));
                if (!Number.isSafeInteger(selected) || selected < 0) continue;
                let index = 0;
                for await (const entry of xml.elements(list.open + 1, list.end, ["listEntry"], true)) {
                  if (index++ !== selected) continue;
                  const value = await xml.attribute(entry, "val");
                  if (value) dropdownDisplay = await retain(xml.xml.value(value, true));
                  break;
                }
              }
            }
            break;
          }
          if (dropdownDisplay) fields.suppress = true;
        }
        if (type === "separate" && fields.document?.name === "form-text" && documentBlocks?.preserveTextCase) {
          const field = fields.document;
          // Replay the owning begin marker only after its instruction is known.
          // Attribute values stay in paged storage even for very large prompts.
          for await (const begin of xml.elements(field.id, run.first, ["fldChar"], true)) {
            for await (const data of xml.elements(begin.open + 1, begin.end, ["ffData"])) {
              const form: NonNullable<typeof field.form> = {};
              for await (const property of xml.elements(data.open + 1, data.end, ["name", "helpText", "statusText", "textInput"], true)) {
                const name = await xml.name(property.name);
                if (name === "textInput") {
                  for await (const input of xml.elements(property.open + 1, property.end, ["default", "type"], true)) {
                    const value = await xml.attribute(input, "val");
                    if (value) form[await xml.name(input.name) === "default" ? "Content" : "Type"] = await retain(xml.xml.value(value, true));
                  }
                } else {
                  const value = await xml.attribute(property, "val");
                  if (value) form[name === "name" ? "name" : name === "helpText" ? "Help" : "Hint"] = await retain(xml.xml.value(value, true));
                }
              }
              field.form = form;
            }
            break;
          }
        }
        if (documentBlocks?.preserveTextCase && type === "separate" && !previous && fields.document?.name === "variable-set" && fields.document.value === "")
          setCacheStart = run.end + 1;
        if (type === "end" && previous?.name === "variable-set" && !fields.document && setCacheStart !== undefined) {
          previous.cache = await setCache(setCacheStart, run.first);
          setCacheStart = undefined;
        }
        if (stringVariables && type === "end" && (previous?.name === "variable-set" || previous?.name === "variable-input") && !fields.document) {
          const key = await literal(stringVariableKey(previous.variable));
          await stringVariables.set(key, key);
        }
        // RTF keeps the legacy type with an empty result, regardless of state.
        if (type === "separate" && documentBlocks && !documentBlocks.preserveTextCase && !pdf && fields.legacyCheckbox !== undefined) {
          fieldEnd = {name: "form-checkbox", id: fields.legacyCheckbox, fixed: false};
          fields.suppress = true;
          formText = true;
        }
        if (type === "separate" && (plainText || documentBlocks && !documentBlocks.preserveTextCase) && fields.stringInput) fields.suppress = true;
        if (type === "separate" && (stringVariables || pdf) && fields.stringInput) fields.document = fields.stringInput;
        if (type === "separate" && (documentBlocks || plainText) && fields.pageReference) fields.document = fields.pageReference;
        const reference = type === "separate" && (stringVariables || pdfStringReferences) ? fields.stringReference : undefined;
        if (reference) {
          if (pdfStringReferences ? await pdfStringReferences.get(await literal(String(reference.id))) : await stringVariables!.get(await literal(stringVariableKey(reference.variable)))) fields.document = reference;
          else fields.document = {name: "bookmark-ref", id: reference.id, fixed: false, target: reference.variable};
        }
        const arithmetic = type === "separate" && (!table || above) && (documentBlocks || plainText && above) ? fields.arithmeticFormula(listSeparator, decimalSymbol, above) : undefined;
        if (arithmetic) fields.document = arithmetic;
        const sequence = fields.sequenceFormula;
        if (type === "separate" && sequence && (documentBlocks || pdf)) fields.document = sequence;
        if (type === "separate" && (documentBlocks || pdf && !table) && fields.autoNumber()) {
          fields.document = fields.autoNumber();
          autoNumberDisplay = await autoNumberPdf(fields.document, run.end + 1, element.end);
        }
        if (type === "separate" && plainText && fields.autoNumber()) fields.suppress = true;
        if (type === "separate" && plainText && fields.dropdown !== undefined) fields.suppress = true;
        if (type === "separate" && (documentBlocks || pdf || plainText) && fields.userVariable &&
          (!resolvedUserVariables || await resolvedUserVariables.get(await literal(fields.userVariable.variable.toLowerCase())))) fields.document = fields.userVariable;
        if (type === "separate" && fields.customProperty && documentBlocks) {
          const {property, id, fixed} = fields.customProperty;
          const custom = await customField(property, id, fixed);
          if (custom) { fields.document = custom; fields.suppress = false; }
        }
        if (type === "end" && previous?.name === "user-defined" && !fields.document && customPdfStyles?.id === previous.id) {
          // PopFieldContext inherits the final empty run. PDF changes only size;
          // keep cache paint and completed-field boundaries in their own records.
          const inherited = await runProperties?.runs.get(BigInt(run.name.start)) ?? 0n;
          const bytes = new Uint8Array(8);
          new DataView(bytes.buffer).setFloat64(0, Number((inherited >> 5n) & 2047n) / 2);
          for (let index = 0; index < customPdfStyles.count; index++) {
            signal.throwIfAborted();
            await storage.write(Number(await customPdfStyles.positions.get(BigInt(index))) + 72, bytes);
          }
          customPdfStyles = undefined;
        }
        if (type === "end" && (previous?.fixed || previous?.name === "word-count" || previous?.name === "character-count" || previous?.name === "bibliography-mark" || previous?.name === "conditional-text" || previous?.name === "database-display" || previous?.name === "style-ref" || previous?.name === "text-input" || previous?.name === "variable-input" || previous?.name === "sequence" || previous?.name === "user-defined" || previous?.name === "table-formula" || previous?.name === "variable-set" || previous?.name === "variable-get" || previous?.name === "user-field-get" || previous?.name === "bookmark-ref" || previous?.name === "bookmark-page") && !fields.document && (documentBlocks?.preserveTextCase || (previous.name === "bookmark-ref" || previous.name === "bookmark-page" || previous.name === "user-field-get") && !pdf || previous.name === "character-count" && retainCharacterCount)) fieldEnd = previous;
        if (type === "end" && plainText && previous?.name === "user-field-get" && !fields.document) fieldEnd = previous;
        if (type === "end" && pdf && (previous?.name === "bookmark-page" || previous?.name === "bookmark-ref" || previous?.name === "character-count" || previous?.name === "word-count" || previous?.name === "variable-get" || previous?.name === "user-field-get" || previous?.name === "variable-set" || previous?.name === "variable-input") && !fields.document) fieldEnd = previous;
        if (type === "end" && (previous?.name === "section-pages" || previous?.name === "style-ref" || previous?.name === "form-text" || previous?.name === "section" || previous?.name === "noteref" || previous?.name === "text-input") && !fields.document && documentBlocks) { fieldEnd = previous; formText = true; }
        if (type === "end" && previous?.name === "word-count" && !fields.document && documentBlocks && !pdf) fieldEnd = previous;
        pageFieldFormat = fields.numberFormat;
        if (type === "separate" && legacyCheckbox && fields.legacyCheckbox === legacyCheckbox.id) {
          checkbox = legacyCheckbox.checked;
          checkboxField = legacyCheckbox.field;
          fields.suppress = true;
        }
        if (!pageField && !textStatistic && !fieldEnd && checkbox === undefined && !dropdownDisplay && !(retainCharacterCount && fields.document?.name === "character-count")) continue;
      } else if (fields.suppress) continue;
      if (name === "fldSimple") {
        const instruction = await fieldValue(await xml.attribute(run, "instr"));
        const bodyField = docxBodyField(instruction);
        textStatistic = plainText && (bodyField === "NUMWORDS" || bodyField === "NUMCHARS");
        const field = docxPageInstruction(instruction);
        if (field) { pageField = field.field; pageFieldFormat = field.numberFormat; }
      }
      if (fields.document?.name === "word-count" && !documentBlocks && !pdf || fields.document?.name === "character-count" && !retainCharacterCount && !pdf) fields.document = undefined;
      const activeDocument = fieldEnd ?? simpleDocument ?? fields.document;
      const documentField = documentBlocks || activeDocument?.name === "table-formula" || plainText && (activeDocument?.name === "bookmark-page" || activeDocument?.name === "user-field-get") ? activeDocument : undefined;
      if (documentField?.name === "variable-get" || documentField?.name === "user-field-get" || documentField?.name === "bookmark-ref" || documentField?.name === "bookmark-page") variableReference = true;
      if (documentField?.name === "variable-input") hiddenAssignment = true;
      let textBox: RetainedTextBox | undefined;
      if (!pdf && paragraphPictures === "all" && (name === "drawing" || name === "pict")) {
        const box = await docxTextBox(xml, run);
        if (box) {
          const paragraphs = new RetainedSpans(storage, signal);
          for await (const paragraph of xml.elements(box.content.open + 1, box.content.end, ["p"], true)) {
            const nested = await text(paragraph, true);
            const bytes = new Uint8Array(32), view = new DataView(bytes.buffer);
            for (const [i, value] of [nested.position, nested.size, nested.styles?.position ?? 0, nested.styles?.size ?? 0].entries()) view.setFloat64(i * 8, value);
            await paragraphs.add({position: await storage.append(bytes), size: bytes.length});
          }
          const {content: ignoredContent, ...geometry} = box;
          textBox = {...geometry, paragraphs: await paragraphs.finish()};
        }
      }
      const imagePosition = (name === "drawing" || name === "pict") ? await inlineImages.get(BigInt(run.first * 2)) : undefined;
      const image = imagePosition === undefined ? undefined : {position: Number(imagePosition), size: Number(await inlineImages.get(BigInt(run.first * 2 + 1)))};
      if ((name === "drawing" || name === "pict") && image === undefined && !textBox) continue;
      const math = name === "oMath" || name === "oMathPara" ? await retainedDocxMath(xml, run) : undefined;
      if (math && !preserveStyles) throw new Error("Unsupported DOCX equation in table");
      let span: SofficeSnapshot | undefined;
      let bookmarkTarget: SofficeSnapshot | undefined;
      let customMark: DocxNoteLabel | undefined;
      // Direct TXT uses the initial statistic without a layout-driven update.
      if (textStatistic) span = await literal("0");
      // Resolve each conditional once before PDF measurement; editable/text exports keep the cache.
      else if (documentField?.name === "word-count" && (documentBlocks || pdf) || documentField?.name === "character-count" && (retainCharacterCount || pdf)) {
        // Count a live statistic as one numeric token, independent of a stale,
        // empty or split cache. Resolve PDF text before measurement; ODT keeps
        // the placeholder until its writer supplies the document-wide value.
        // RTF retains zero until its reader recalculates the live field.
        span = (!pdf && fieldEnd && documentBlocks?.preserveTextCase) || statisticField === documentField.id ? {position: 0, size: 0} : await literal(String((documentField.name === "character-count" ? pdfCharacterCount : pdfWordCount) ?? 0));
        statisticField = documentField.id;
      }
      else if (pdfStyleReferences && documentField?.name === "style-ref") {
        if (evaluatedStyleReference === documentField.id) continue;
        evaluatedStyleReference = documentField.id;
        span = {position: Number(await pdfStyleReferences.get(BigInt(documentField.id * 2))), size: Number(await pdfStyleReferences.get(BigInt(documentField.id * 2 + 1)))};
      }
      else if (dropdownDisplay) span = dropdownDisplay;
      else if (documentField?.name === "alphabetical-index-mark") { span = {position: 0, size: 0}; indexMark = true; }
      else if (documentField?.name === "variable-set") { span = {position: 0, size: 0}; hiddenAssignment = true; }
      else if (pdfStringReferences && documentField?.name === "variable-get") {
        if (evaluatedReference === documentField.id) continue;
        evaluatedReference = documentField.id;
        span = await pdfStringReferences.get(await literal(String(documentField.id)));
      }
      else if (resolvedUserVariables && documentField?.name === "user-field-get") {
        if (evaluatedReference === documentField.id) continue;
        evaluatedReference = documentField.id;
        span = await resolvedUserVariables.get(await literal(documentField.variable.toLowerCase()));
      }
      else if ((pdf || plainText) && documentField?.name === "bookmark-page" || pdfBookmarkReferences && documentField?.name === "bookmark-ref") {
        if (evaluatedReference === documentField.id) continue;
        evaluatedReference = documentField.id;
        if (plainText && !bookmarkPages) {
          // Only PAGEREF needs layout in TXT. Keep the normal text extraction
          // for all other fields, whitespace, and header/footer exclusion.
          bookmarkPages = {values: new SpanMap(storage, signal), pass: 0};
          const layout = new RetainedOfficeBlocks(storage, signal);
          await retainDocxText(storage, source, context, separator, undefined, layout, "inline", undefined,
            defaultCompatibilityMode, true, undefined, 1, bookmarkPages);
          await retainTextPdf(storage, layout, layout.snapshot(), undefined, context);
        }
        const pageReference = documentField.name === "bookmark-page", key = await literal(documentField.target);
        if (pdf && pageReference) await (pdfPageReferences ??= new SpanMap(storage, signal)).set(key, key);
        const found = pageReference ? await bookmarkPages?.values.get(key) : await pdfBookmarkReferences!.get(key);
        const pending = pageReference && !bookmarkPages;
        span = found ?? await literal(pending ? "1" : "Error: Reference source not found");
        const target = found || pending ? documentField.target : `\0ref:${documentField.id}`;
        if (pdf) bookmarkTarget = await literal(`#${target}`);
        if (pdf && !found && !pending) {
          // Writer's missing-reference link returns to the end of its error text.
          const name = await literal(target), bytes = new Uint8Array(32), view = new DataView(bytes.buffer);
          [length + span.size, name.position, name.size, 0].forEach((value, index) => view.setFloat64(index * 8, value));
          await marks.add({position: await storage.append(bytes), size: bytes.length});
        }
      }
      else if ((pdf || plainText) && documentField?.name === "table-formula" && documentField.result !== undefined) {
        if (evaluatedFormula === documentField.id) continue;
        evaluatedFormula = documentField.id;
        span = await literal(documentField.result);
      }
      else if (pdf && documentField?.name === "conditional-text") {
        if (evaluatedConditional === documentField.id) continue;
        evaluatedConditional = documentField.id;
        const {condition, whenTrue, whenFalse} = documentField.conditional;
        const greaterEqual = condition.includes(">=");
        const greater = condition.includes(">");
        const lessEqual = condition.includes("<=");
        const [left, right] = condition.split(greaterEqual ? ">=" : greater ? ">" : lessEqual ? "<=" : "<");
        span = await literal((greaterEqual ? Number(left) >= Number(right) : greater ? Number(left) > Number(right) : lessEqual ? Number(left) <= Number(right) : Number(left) < Number(right)) ? whenTrue : whenFalse);
      }
      else if (sequenceValues && documentField?.name === "sequence" && !documentField.formulaFromCache) {
        if (evaluatedSequence === documentField.id) continue;
        evaluatedSequence = documentField.id;
        span = {position: Number(await sequenceValues.get(BigInt(documentField.id * 2))), size: Number(await sequenceValues.get(BigInt(documentField.id * 2 + 1)))};
      }
      else if (autoNumberDisplay && documentField?.name === "sequence" && documentField.formulaFromCache) {
        if (evaluatedSequence === documentField.id) continue;
        evaluatedSequence = documentField.id;
        span = autoNumberDisplay;
      }
      else if (fieldEnd || name === "fldSimple" && (documentField?.name === "style-ref" || documentField?.name === "section-pages" || documentField?.name === "section" || documentField?.name === "noteref" || documentField?.name === "word-count" || documentField?.name === "character-count" || documentField?.name === "bibliography-mark" || documentField?.name === "text-input" || documentField?.name === "variable-input" || documentField?.name === "variable-get" || documentField?.name === "user-field-get" || documentField?.name === "bookmark-ref" || documentField?.name === "bookmark-page")) span = {position: 0, size: 0};
      else if (pageField) {
        const size = fieldValues ? Number(await fieldValues.get(BigInt(run.name.start * 2 + 1))) : 0;
        span = size ? {position: Number(await fieldValues!.get(BigInt(run.name.start * 2))), size} : await literal("1");
      }
      else if (checkbox !== undefined || textBox || math || image !== undefined) span = await literal("\ufffc");
      else if (name === "noBreakHyphen") span = await literal("\u2011");
      else if (name === "softHyphen") span = await literal("\u00ad");
      else if (resolveNotes.has(name)) {
        if (!plainText && ["1", "true", "on"].includes(await fieldValue(await xml.attribute(run, "customMarkFollows")))) {
          while (owner && !owner.done && owner.value.end < run.first) owner = await owners.next();
          const current = owner && !owner.done && owner.value.first < run.first ? owner.value : undefined;
          customMark = {text: ""};
          if (current) for await (const next of content({...current, open: run.end})) {
            const name = await xml.name(next.name);
            if (name === "sym" && !customMark.text) {
              customMark = docxNoteSymbol(await fieldValue(await xml.attribute(next, "font")), await fieldValue(await xml.attribute(next, "char")));
              customMarkEnd = next.end;
              break;
            }
            if (name !== "t") break;
            const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
            for await (const bytes of xml.xml.value(next.body, true)) {
              customMark.text += decoder.decode(bytes, {stream: true});
              if (customMark.text.length > 16384) throw new Error("DOCX note label exceeds supported size");
            }
            customMark.text += decoder.decode();
            if (customMark.text.length > 16384) throw new Error("DOCX note label exceeds supported size");
            customMarkEnd = next.end;
          }
          if (customMarkEnd < run.first) throw new Error(`Unsupported DOCX ${name === "footnoteReference" ? "footnote" : "endnote"} reference`);
          if (!customMark.text) throw new Error("Invalid DOCX custom note label");
        }
        // Cells retain both authored paragraphs and combined layout text.
        // Resolve each anchor once so the second traversal cannot consume another number.
        const key = table ? await literal(String(run.name.start)) : undefined;
        span = key ? await tableNoteReferences.get(key) : undefined;
        if (!span) {
          span = await resolveNotes.get(name)!(run, customMark);
          if (key) await tableNoteReferences.set(key, span);
        }
      }
      else if (name === "t" && run.end !== run.open) span = await runText(xml, run);
      else if (name !== "t" && name !== "sym" && run.end === run.open) span = name === "tab" ? tab : newline;
      if (!span) continue;
      if (documentField?.name === "user-defined") {
        if (customCache?.id !== documentField.id) customCache = {id: documentField.id, size: 0, matches: !documentField.fixed};
        const value = documentField.value;
        if (!value || customCache.size + span.size > value.size) customCache.matches = false;
        if (customCache.matches && value) {
          let at = 0;
          for await (const left of read(span)) {
            const right = await storage.read(value.position + customCache.size + at, left.length);
            if (!left.every((byte, index) => byte === right[index])) { customCache.matches = false; break; }
            at += left.length;
          }
        }
        customCache.size += span.size;
        documentField.fixed = !customCache.matches || customCache.size !== value?.size;
      }
      // Body hard breaks are handled by segments(); consumed breaks remain in
      // the text range so surrounding runs keep their paragraph and styles.
      if (documentBlocks && !table && name === "br" && ["page", "column"].includes(await fieldValue(await xml.attribute(run, "type")) ?? "")) continue;
      if (plainText && name === "br" && await fieldValue(await xml.attribute(run, "type")) === "page") pageBreaks++;
      const inherited = (dropdownDisplay || checkbox !== undefined || fieldEnd || name === "t" || table && (name === "br" || name === "cr") || math || resolveNotes.has(name)) ? await runProperties?.runs.get(BigInt(run.name.start)) ?? 0n : 0n;
      const caps = Boolean(inherited & 1n) && !resolveNotes.has(name);
      // Editable block writers serialize caps as formatting. PDF and text
      // projections still need display letters; other field policies stay separate.
      if (caps && (!documentBlocks || pdf)) {
        const turkishCase = Boolean(await runProperties?.turkishCase.get(BigInt(run.name.start)));
        const source = span, decoder = new TextDecoder("utf-8", {ignoreBOM: true});
        span = await retain((async function* () {
          for await (const bytes of read(source)) yield encoder.encode(docxDisplayUppercase(decoder.decode(bytes, {stream: true}), turkishCase));
          yield encoder.encode(docxDisplayUppercase(decoder.decode(), turkishCase));
        })());
      }
      if (preserveStyles) {
        while (owner && !owner.done && owner.value.end < run.first) owner = await owners.next();
        let current = owner && !owner.done && owner.value.first < run.first ? owner.value : undefined;
        if (name === "fldSimple") for await (const cached of xml.elements(run.open + 1, run.end, ["r"], true)) { current = cached; break; }
        if (math || (current?.first ?? -1) !== styledOwner) {
          directHidden = undefined; directBold = undefined; fontFamilyAsian = undefined; fontFamilyCs = undefined; bold = false; italic = false; strike = false; underline = 0; underlineColor = undefined; color = undefined; highlight = false; verticalAlign = undefined; size = undefined; position = undefined; styledOwner = current?.first ?? -1;
          fontFamily = (math || current) && fonts ? docxFontFamilies[Number(await fonts.runs.get(BigInt((math ? run : current!).first * 3))) - 1] : undefined;
          sourceFontPosition = current && fonts ? Number(await fonts.runs.get(BigInt(current.first * 3 + 1)) ?? 0n) : 0;
          sourceFontSize = current && fonts ? Number(await fonts.runs.get(BigInt(current.first * 3 + 2)) ?? 0n) : 0;
          if (current) ({bold, italic, strike, underline, underlineColor, color, highlight, verticalAlign, size, position, directHidden, directBold} = await runStyle(current));
          directBaselineReset = verticalAlign === "baseline";
          if (current && fonts) {
            const position = Number(await fonts.runsCs.get(BigInt(current.first * 2)) ?? 0n);
            const size = Number(await fonts.runsCs.get(BigInt(current.first * 2 + 1)) ?? 0n);
            if (size) fontFamilyCs = new TextDecoder().decode(await storage.read(position, size));
            const asianPosition = Number(await fonts.runsAsian.get(BigInt(current.first * 2)) ?? 0n);
            const asianSize = Number(await fonts.runsAsian.get(BigInt(current.first * 2 + 1)) ?? 0n);
            if (asianSize) fontFamilyAsian = new TextDecoder().decode(await storage.read(asianPosition, asianSize));
          }
        }
        const rgb = (inherited >> 17n) & 33554431n;
        if (inherited & 8n) {
          bold = Boolean(inherited & 2n); italic = Boolean(inherited & 4n);
          strike = await runProperties?.doubleStrikes.get(BigInt(run.name.start)) ? "double" : Boolean(inherited & (1n << 42n));
          const alignment = (inherited >> 48n & 3n);
          verticalAlign = alignment === 1n ? "superscript" : alignment === 2n ? "subscript" : alignment === 3n ? "baseline" : undefined;
          color = rgb === 0x1000001n ? automaticColor ?? "000000" : rgb ? (Number(rgb) - 1).toString(16).padStart(6, "0") : undefined;
        }
        if (documentBlocks && (table || inherited & 8n)) highlight = Object.values(docxNoteHighlightColors)[Number((inherited >> 43n) & 31n) - 1] ?? false;
        color ??= automaticColor;
        const decoration = await runProperties?.underlines.get(BigInt(run.name.start)) ?? 0n;
        underline = Number((decoration >> 25n) & 31n);
        const underlineRgb = decoration & 33554431n;
        underlineColor = underlineRgb ? (Number(underlineRgb) - 1).toString(16).padStart(6, "0") : undefined;
        if (!resolveNotes.has(name) && (inherited >> 5n) & 2047n) size ??= Number((inherited >> 5n) & 2047n) / 2;
        // Resolve the document default before cell measurement and paint share this span.
        if (pdf && table && !resolveNotes.has(name) && !math && !image) size ??= documentBlocks?.defaultFont?.size;
        // Adapt the inherited percentage to the retained half-point record only
        // after resolving the final run size; direct positions already own it.
        position ??= -Number(await runProperties?.positions.get(BigInt(run.name.start)) ?? 0n) * (size ?? (table ? 10 : heading ? 18 : 11)) / 50 || undefined;
        while (link && !link.done && link.value.end < run.first) link = await links.next();
        const linked = link && !link.done && link.value.first < run.first ? link.value : undefined;
        if ((linked?.first ?? -1) !== linkedOwner) {
          linkedOwner = linked?.first ?? -1; uri = undefined; tooltip = undefined; targetFrame = undefined;
          hyperlinkBold = false;
          if (pdf && documentBlocks && !table && linked) {
            // Keep one native link's final text owner, including trimmed spaces.
            // Empty/property-only runs do not replace the saved fallback.
            let last: OfficeElement | undefined;
            for await (const candidate of xml.elements(linked.open + 1, linked.end, ["r"]))
              for await (const part of xml.elements(candidate.open + 1, candidate.end, ["t"]))
                if (part.body.length) {last = candidate; break;}
            if (last) hyperlinkBold = (await runStyle(last)).directBold === true;
          }
          const id = linked && await xml.attribute(linked, "id");
          if (id) uri = await hyperlinks.get(await retain(xml.xml.value(id, true)));
          if (linked) {
            const frame = await xml.attribute(linked, "tgtFrame");
            if (frame?.length && documentBlocks?.preserveTextCase) {
              const value = await retain(xml.xml.value(frame, true));
              if (value.size) {
                targetFrame = await linkFrames.get(value);
                if (!targetFrame) {targetFrame = value; await linkFrames.set(value, value);}
              }
            }
            const tip = await xml.attribute(linked, "tooltip");
            if (tip?.length && documentBlocks?.preserveTextCase) {
              const value = await retain(xml.xml.value(tip, true));
              if (value.size) {
                tooltip = await linkTips.get(value);
                if (!tooltip) {tooltip = value; await linkTips.set(value, value);}
              }
            }
            const anchor = await xml.attribute(linked, "anchor"), target = uri;
            if (anchor && (target || anchor.length)) uri = await retain((async function* () {
              if (target) yield* read(target);
              yield encoder.encode("#");
              yield* xml.xml.value(anchor, true);
            })());
          }
        }
        const reference = resolveNotes.has(name);
        const spacing = !reference && !math ? await runProperties?.spacing.get(BigInt(run.name.start)) : undefined;
        const characterSpacing = spacing === undefined ? undefined : Number(spacing) - 2147483648;
        const borderKey = !reference && !math && !image && !pageField ? await runProperties?.borders.get(BigInt(run.name.start)) ?? 0n : 0n;
        const borderNone = borderKey === noRunBorder;
        let runBorder = unpackRunBorder(borderKey);
        if (table && (runBorder?.style === "thick" || runBorder?.style === "dotDotDash" || runBorder?.style === "dotDash")) runBorder = undefined;
        const shading = !reference && !math && !image && !pageField ? await runProperties?.shading.get(BigInt(run.name.start)) : undefined;
        const shadingNone = shading === 0n && !highlight;
        if (!table && shading && inherited & 8n && (rgb === 0n || rgb === 0x1000001n))
          color = docxRunTextColor(Number(shading - 1n));
        const imprint = !reference && !math && !image && Boolean(await runProperties?.imprints.get(BigInt(run.name.start)));
        const shadow = !reference && !math && !image && Boolean(await runProperties?.shadows.get(BigInt(run.name.start)));
        const retainedEmphasis = !reference && !math && !image ? await runProperties?.emphasis.get(BigInt(run.name.start)) : undefined;
        const emphasis = retainedEmphasis === 0n ? 5 : Number(retainedEmphasis ?? 0n);
        const combineLayout = await runProperties?.combineBrackets.get(BigInt(run.name.start));
        const combineBrackets = Object.keys(docxCombineBrackets)[Number(combineLayout ?? 1n) - 1];
        const combine = !reference && !math && !image && combineLayout !== undefined ? Boolean(inherited & (1n << 51n)) : undefined;
        const retainedRotation = !reference && !math && !image ? await runProperties?.rotations.get(BigInt(run.name.start)) : undefined;
        const rotation = retainedRotation === undefined ? undefined : retainedRotation === 2n;
        const horizontalScale = !reference && !math && !image ? Number((inherited >> 52n) & 1023n) : 0;
        const emboss = Boolean(inherited & (1n << 63n)) && !reference && !math && !image;
        const outline = !reference && !math && !image && Boolean(inherited & (1n << 62n));
        const boldCs = (!reference || name === "footnoteReference") && !math && !image && !pageField && Boolean(await runProperties?.boldsCs.get(BigInt(run.name.start)));
        const italicCs = (!reference || name === "footnoteReference") && !math && !image && Boolean(await runProperties?.italicsCs.get(BigInt(run.name.start)));
        const sizeCs = (!reference || name === "footnoteReference") && !math && !image && !pageField ? Number(await runProperties?.sizesCs.get(BigInt(run.name.start)) ?? 0n) / 2 : 0;
        const languagePosition = documentBlocks && (fieldEnd || name === "t" || name === "softHyphen") ? Number(await runProperties?.languages.get(BigInt(run.name.start)) ?? 0n) : 0;
        const languageAsianPosition = documentBlocks && (fieldEnd || name === "t" || name === "softHyphen") ? Number(await runProperties?.languagesAsian.get(BigInt(run.name.start)) ?? 0n) : 0;
        const languageComplexPosition = documentBlocks && (fieldEnd || name === "t" || name === "softHyphen") ? Number(await runProperties?.languagesComplex.get(BigInt(run.name.start)) ?? 0n) : 0;
        const language = languagePosition ? new TextDecoder().decode(await storage.read(languagePosition, (await storage.read(languagePosition - 1, 1))[0]!)) : undefined;
        const languageAsian = languageAsianPosition ? new TextDecoder().decode(await storage.read(languageAsianPosition, (await storage.read(languageAsianPosition - 1, 1))[0]!)) : undefined;
        const languageComplex = languageComplexPosition ? new TextDecoder().decode(await storage.read(languageComplexPosition, (await storage.read(languageComplexPosition - 1, 1))[0]!)) : undefined;
        const characterStyle = !reference && !math && !image
          ? Number(await runProperties?.characterStyles.get(BigInt(run.name.start)) ?? 0n) || undefined : undefined;
        // A direct reset separates PDF paint even when its resolved rise is zero.
        // Inherited baseline styles remain equivalent to the default baseline.
        const baselineReset = (documentBlocks?.preserveTextCase ? verticalAlign === "baseline"
          : pdf && !table && position === undefined && directBaselineReset) || undefined;
        if (pdf && !table && name === "t" && uri?.size && hyperlinkBold && directBold === undefined && !characterStyle && !documentField) bold = true;
        const namedFontPosition = characterStyle ? Number(await runProperties?.characterStyleFonts.get(BigInt(run.name.start)) ?? 0n) : 0;
        // Keep automatic formatting when mixed Latin slots resolve to a different
        // family than the named style; only remove genuinely inherited paint.
        const characterStyleFont = namedFontPosition && sourceFontSize
          ? new TextDecoder().decode(await storage.read(namedFontPosition, (await storage.read(namedFontPosition - 1, 1))[0]!)) === new TextDecoder().decode(await storage.read(sourceFontPosition, sourceFontSize)) : undefined;
        const namedAsianFontPosition = characterStyle ? Number(await runProperties?.characterStyleAsianFonts.get(BigInt(run.name.start)) ?? 0n) : 0;
        const characterStyleFontAsian = namedAsianFontPosition && fontFamilyAsian
          ? new TextDecoder().decode(await storage.read(namedAsianFontPosition, (await storage.read(namedAsianFontPosition - 1, 1))[0]!)) === fontFamilyAsian : undefined;
        const namedComplexFontPosition = characterStyle ? Number(await runProperties?.characterStyleComplexFonts.get(BigInt(run.name.start)) ?? 0n) : 0;
        const characterStyleFontCs = namedComplexFontPosition && fontFamilyCs
          ? new TextDecoder().decode(await storage.read(namedComplexFontPosition, (await storage.read(namedComplexFontPosition - 1, 1))[0]!)) === fontFamilyCs : undefined;
        const spacingOwner = characterStyle ? await runProperties?.characterStyleSpacings.get(BigInt(run.name.start)) : undefined;
        const characterStyleSpacing = spacingOwner === undefined ? undefined : spacingOwner === 1n;
        const embossOwner = characterStyle ? await runProperties?.characterStyleEmbosses.get(BigInt(run.name.start)) : undefined;
        const characterStyleEmboss = embossOwner === undefined ? undefined : embossOwner === 1n;
        const characterStyleEmphasis = characterStyle && !!await runProperties?.characterStyleEmphases.get(BigInt(run.name.start)) || undefined;
        const shadowOwner = characterStyle ? await runProperties?.characterStyleShadows.get(BigInt(run.name.start)) : undefined;
        const characterStyleShadow = shadowOwner === undefined ? undefined : shadowOwner === 1n;
        const smallCapsOwner = characterStyle ? await runProperties?.characterStyleSmallCaps.get(BigInt(run.name.start)) : undefined;
        const characterStyleSmallCaps = smallCapsOwner === undefined ? undefined : smallCapsOwner === 1n;
        const imprintOwner = characterStyle ? await runProperties?.characterStyleImprints.get(BigInt(run.name.start)) : undefined;
        const characterStyleImprint = imprintOwner === undefined ? undefined : imprintOwner === 1n;
        const capsOwner = characterStyle ? await runProperties?.characterStyleCaps.get(BigInt(run.name.start)) : undefined;
        const characterStyleCaps = capsOwner === undefined ? undefined : capsOwner === 1n;
        const characterStyleLanguage = characterStyle && !!await runProperties?.characterStyleLanguages.get(BigInt(run.name.start)) || undefined;
        const characterStyleLanguageAsian = characterStyle && !!await runProperties?.characterStyleLanguagesAsian.get(BigInt(run.name.start)) || undefined;
        const characterStyleLanguageComplex = characterStyle && !!await runProperties?.characterStyleLanguagesComplex.get(BigInt(run.name.start)) || undefined;
        const characterStyleStrike = characterStyle && !!await runProperties?.characterStyleStrikes.get(BigInt(run.name.start)) || undefined;
        const outlineOwner = characterStyle ? await runProperties?.characterStyleOutlines.get(BigInt(run.name.start)) : undefined;
        const characterStyleOutline = outlineOwner === undefined ? undefined : outlineOwner === 1n;
        const hiddenOwner = characterStyle ? await runProperties?.characterStyleHidden.get(BigInt(run.name.start)) : undefined;
        const characterStyleHidden = hiddenOwner === undefined ? undefined : hiddenOwner === 1n;
        // Keep editable visibility and PDF visible-reset portion boundaries explicit.
        const hidden = documentBlocks?.preserveHiddenText ? inherited & (1n << 50n) ? true : characterStyleHidden === false ? false : directHidden
          : pdf && directHidden === false ? false : undefined;
        const characterStyleRotation = characterStyle && !!await runProperties?.characterStyleRotations.get(BigInt(run.name.start)) || undefined;
        const characterStyleVerticalAlign = characterStyle && !!await runProperties?.characterStyleVerticalAligns.get(BigInt(run.name.start)) || undefined;
        const characterStyleBorder = characterStyle && !!await runProperties?.characterStyleBorders.get(BigInt(run.name.start)) || undefined;
        const characterStyleShading = characterStyle && !highlight && !!await runProperties?.characterStyleShadings.get(BigInt(run.name.start)) || undefined;
        const characterStyleCombine = characterStyle && !!await runProperties?.characterStyleCombines.get(BigInt(run.name.start)) || undefined;
        const characterStyleScale = characterStyle && !!await runProperties?.characterStyleScales.get(BigInt(run.name.start)) || undefined;
        const characterStyleKerning = characterStyle && !!await runProperties?.characterStyleKernings.get(BigInt(run.name.start)) || undefined;
        const characterStyleItalic = characterStyle && !!await runProperties?.characterStyleItalics.get(BigInt(run.name.start)) || undefined;
        const characterStyleItalicCs = characterStyle && !!await runProperties?.characterStyleItalicsCs.get(BigInt(run.name.start)) || undefined;
        const characterStyleBoldCs = characterStyle && !!await runProperties?.characterStyleBoldsCs.get(BigInt(run.name.start)) || undefined;
        const characterStyleBold = characterStyle && !!await runProperties?.characterStyleBolds.get(BigInt(run.name.start)) || undefined;
        const underlineOwner = characterStyle ? await runProperties?.characterStyleUnderlines.get(BigInt(run.name.start)) : undefined;
        const characterStyleUnderline = underlineOwner === undefined ? undefined : (underlineOwner & 3n) === 1n;
        const underlineWordMode = !!(decoration & (1n << 31n)) && !(underlineOwner !== undefined && (underlineOwner & 8n));
        const characterStyleUnderlineColor = underlineOwner !== undefined && !!(underlineOwner & 4n);
        const characterStyleSizeCs = characterStyle && !!await runProperties?.characterStyleSizesCs.get(BigInt(run.name.start)) || undefined;
        const characterStyleSize = characterStyle && Boolean(await runProperties?.characterStyleSizes.get(BigInt(run.name.start))) || undefined;
        const characterStyleColor = characterStyle && Boolean(await runProperties?.characterStyleColors.get(BigInt(run.name.start))) || undefined;
        // Keep editable automatic color separate from the resolved RGB used for painting.
        const automaticTextColor = documentBlocks?.preserveTextCase && !reference && !!(inherited & 8n) && (rgb === 0n || rgb === 0x1000001n) || undefined;
        const linkTarget = simpleLink ?? fieldLink ?? uri;
        if (textControl || odtControl || checkbox !== undefined || contentControl || textBox || heading || automaticTextColor || characterStyle || language || languageAsian || languageComplex || documentField || hidden !== undefined || caps || ruby || combine !== undefined || rotation !== undefined || fontFamilyAsian || fontFamilyCs || boldCs || italicCs || sizeCs || runBorder || borderNone || imprint || shadow || shading !== undefined || emboss || emphasis || outline || horizontalScale || characterSpacing !== undefined || inherited & (16n | 65536n) || fontFamily || bold || italic || strike || underline || color || highlight || verticalAlign || position !== undefined || size !== undefined || linkTarget?.size || math || image !== undefined || pageField || reference) {
          const equation = math ? await literal(JSON.stringify(math)) : image;
          const endnote = name === "endnoteReference" ? await endnoteReferences.get(await literal(String(span.position))) : undefined;
          // Storage positions identify automatic markers independently of their
          // displayed number (which can restart on each page). NUL cannot occur
          // in authored XML bookmark names, so these destinations cannot alias.
          const noteKind = name === "endnoteReference" ? "endnote" : "footnote";
          const noteAnchor = pdf && reference && !customMark ? await literal(`\0${noteKind}:${span.position}:body`) : undefined;
          const target = noteAnchor ? await literal(`#\0${noteKind}:${span.position}:note`) : bookmarkTarget ?? linkTarget;
          const bytes = new Uint8Array(120), view = new DataView(bytes.buffer);
          for (const [index, value] of [length, span.size, Number(bold), Number(italic), target?.position ?? 0, target?.size ?? 0, equation?.position ?? 0, equation?.size ?? 0, verticalAlign === "superscript" ? 1 : verticalAlign === "subscript" ? -1 : 0, ruby?.size ?? size ?? 0].entries()) view.setFloat64(index * 8, value);
          view.setInt32(112, characterSpacing ?? 0);
          view.setUint16(116, horizontalScale);
          // Editable exports keep authored letters and the resolved uppercase display setting.
          bytes[119] = (caps ? 128 : 0) | (combine ? 32 : 0) | (rotation ? 16 : 0) | Number(emboss) | (name === "footnoteReference" ? 2 : 0);
          // Authored zero tracking still separates layout portions from absent spacing.
          if (characterSpacing === 0) bytes[119] |= 64;
          bytes[118] = Number(outline);
          if (imprint) bytes[118] |= 8;
          if (shadow) bytes[118] |= 4;
          // The high nibble keeps 1–4 for marks and 5 for explicit none; 0 is unspecified.
          bytes[118] |= emphasis << 4;
          view.setFloat64(96, sourceFontPosition); view.setFloat64(104, sourceFontSize);
          bytes[91] = (pageField === "NUMPAGES" ? 2 : Number(!!pageField)) | ((pageFieldFormat ? docxPageNumberFormats.indexOf(pageFieldFormat) + 1 : 0) << 2);
          bytes[86] = strike === "double" ? 2 : Number(strike);
          bytes[87] = underline;
          bytes[88] = image ? 3 : 0;
          if (image && odtControl) {
            const payload = await literal(JSON.stringify({...JSON.parse(new TextDecoder().decode(await storage.read(image.position, image.size))), odtControl}));
            view.setFloat64(48, payload.position); view.setFloat64(56, payload.size);
            bytes[118] |= 2;
          }
          const hyperlinkSource = pdf && uri?.size && linkedOwner >= 0 ? linkedOwner : undefined;
          const background = highlight || (shading ? Number(shading - 1n).toString(16).padStart(6, "0") : undefined);
          if (!image && !math && (noteAnchor || textControl || odtControl || checkbox !== undefined || contentControl || textBox || hyperlinkSource !== undefined || automaticTextColor || underlineWordMode || targetFrame || tooltip || baselineReset || characterStyle || shadingNone || language || languageAsian || languageComplex || documentField || hidden !== undefined || combine === false || rotation === false || customMark || endnote || ruby || combine && combineBrackets !== "none" || runBorder || borderNone || sizeCs || italicCs || boldCs || fontFamilyAsian || fontFamilyCs || pageField && background)) {
            bytes[118] |= 2;
            const payload = await literal(JSON.stringify({noteAnchor, textControl, odtControl, contentControl, checkbox, checkboxField, textBox, hyperlinkSource: noteAnchor ? undefined : hyperlinkSource, automaticTextColor, targetFrame, tooltip, baselineReset, characterStyle, characterStyleColor, characterStyleSize, characterStyleSizeCs, characterStyleFont, characterStyleFontAsian, characterStyleFontCs, characterStyleUnderline, characterStyleUnderlineColor, underlineWordMode, characterStyleBold, characterStyleBoldCs, characterStyleItalic, characterStyleItalicCs, characterStyleKerning, characterStyleSpacing, characterStyleScale, characterStyleCombine, characterStyleStrike, characterStyleShading, characterStyleBorder, characterStyleHidden, characterStyleCaps, characterStyleImprint, characterStyleEmboss, characterStyleShadow, characterStyleEmphasis, characterStyleSmallCaps, characterStyleOutline, characterStyleRotation, characterStyleVerticalAlign, characterStyleLanguage, characterStyleLanguageAsian, characterStyleLanguageComplex, language, languageAsian, languageComplex, documentField, hidden, combine, rotation, customNoteLabel: customMark?.text, endnote: endnote ? {...JSON.parse(new TextDecoder().decode(await storage.read(endnote.position, endnote.size))), source: run.first} : undefined, ruby, combineBrackets, fontFamilyAsian, fontFamilyCs, boldCs, italicCs, sizeCs: sizeCs || undefined, border: runBorder, borderNone: borderNone || undefined, shadingNone: shadingNone || undefined, shading: background, pageFieldSource: pageField ? run.name.start : undefined}));
            view.setFloat64(48, payload.position); view.setFloat64(56, payload.size);
          }
          if (background && !image && !math && !(bytes[118] & 2)) {
            bytes[88] = 2;
            view.setUint32(48, parseInt(background, 16));
          }
          const anchorFamily = reference ? await fonts?.runs.get(BigInt(run.first * 3)) : undefined;
          bytes[89] = customMark?.fontFamily ? docxFontFamilies.indexOf(customMark.fontFamily) + 1 : anchorFamily !== undefined ? Number(anchorFamily) : fontFamily ? docxFontFamilies.indexOf(fontFamily) + 1 : 0;
          bytes[90] = Number(Boolean(inherited & 16n) && !(inherited & 1n) && !reference);
          // Small caps keep source text and carry the language to measurement and paint.
          if (name === "t" && bytes[90] && await runProperties?.turkishCase.get(BigInt(run.name.start))) bytes[88] |= 128;
          if (!reference && !math && !image && position !== undefined) {
            const runSize = size ?? (table ? 10 : heading ? 18 : 11);
            view.setFloat64(64, position);
            view.setFloat64(72, runSize);
            // Direct half-point offsets are distinct from automatic script alignment.
            bytes[88] |= 64;
          }
          // A baseline reset is a real body paint boundary, with no vertical shift.
          if (!table && !reference && !math && !image && position === undefined && verticalAlign === "baseline") bytes[90] |= 64;
          // Table script runs retain their source size for row layout.
          if (table && !reference && !math && !image && position === undefined && (verticalAlign === "superscript" || verticalAlign === "subscript")) bytes[88] |= 32;
          // Strike uses the low bits; keep automatic kerning in the high bit.
          if (inherited & 65536n) bytes[86] |= 128;
          if (reference) {
            // Retain the full citation font for line layout and automatic superscript sizing.
            bytes[88] |= 16;
            view.setFloat64(64, 0);
            view.setFloat64(72, Number((inherited >> 5n) & 2047n) / 2 || (size ?? 11));
          }
          if (pageField) {
            bytes[90] |= 8;
            // A style payload already owns this pointer; it carries the source above.
            if (!(bytes[118]! & 2)) view.setFloat64(48, run.name.start);
          }
          if (color) bytes.set(encoder.encode(color), 80);
          // Zero means text-color fallback; RGB+1 also preserves explicit black.
          if (underlineColor) view.setUint32(92, parseInt(underlineColor, 16) + 1);
          // Literal field caches have one outer ODT span. Resolve
          // its style at closure: the last simple cache run, or complex end marker.
          // Update the retained record in place so split caches stay bounded.
          if ((documentField?.fixed || documentField?.name === "word-count" || documentField?.name === "character-count" || documentField?.name === "bibliography-mark" || documentField?.name === "conditional-text" || documentField?.name === "database-display" || documentField?.name === "style-ref" || documentField?.name === "text-input" || documentField?.name === "variable-input" || documentField?.name === "sequence" || documentField?.name === "user-defined" || documentField?.name === "table-formula" || documentField?.name === "variable-set" || documentField?.name === "variable-get" || documentField?.name === "user-field-get" || documentField?.name === "bookmark-ref" || documentField?.name === "bookmark-page") && (documentBlocks?.preserveTextCase || documentField.name === "character-count" && retainCharacterCount)) {
            if (fixedStyle?.id !== documentField.id) {
              fixedStyle = {id: documentField.id, position: storage.allocate(120), start: length};
              await styles.add({position: fixedStyle.position, size: 120});
            }
            view.setFloat64(0, fixedStyle.start);
            view.setFloat64(8, length + span.size - fixedStyle.start);
            await storage.write(fixedStyle.position, bytes);
          } else {
            const stylePosition = storage.allocate(120); await storage.write(stylePosition, bytes); await styles.add({position: stylePosition, size: 120});
            if (pdf && !table && !simpleDocument && fields.document?.name === "user-defined") {
              if (customPdfStyles?.id !== fields.document.id) customPdfStyles = {id: fields.document.id, positions: new IntegerTable(storage), count: 0};
              await customPdfStyles.positions.set(BigInt(customPdfStyles.count++), BigInt(stylePosition));
            }
          }
        }
      }
      if (!fieldEnd || plainText && (documentField?.name === "bookmark-page" || documentField?.name === "user-field-get") || pdf && documentField?.name === "style-ref" || documentField?.name === "word-count" && span.size || pdf && (documentField?.name === "bookmark-page" || documentField?.name === "bookmark-ref" || documentField?.name === "character-count" || documentField?.name === "variable-get" || documentField?.name === "user-field-get" || documentField?.name === "word-count")) { await runs.add(span); length += span.size; }
    }
    const joined = await runs.finish();
    // A standalone page break already has its paragraph's text boundary.
    if (plainText && pageBreaks === 1 && joined.size === 1 && await xml.name(element.name) === "p") return {position: joined.position, size: 0};
    return {...joined, hiddenAssignment, variableReference, formText, indexMark, ...(preserveStyles ? {styles: await styles.finish(), comments: await points.finish(), bookmarks: await marks.finish()} : {})};
  };
  const htmlNoteBodies = new RetainedSpans(storage, signal);
  const htmlNotes = new Map<string, (reference: OfficeElement) => Promise<SofficeSnapshot>>();
  const inlineHtml = async (element: OfficeElement, heading = false): Promise<SofficeSnapshot> => {
    const runs = new RetainedSpans(storage, signal);
    // HTML destinations belong to the paragraph, not the DOCX character range.
    for await (const bookmark of xml.elements(element.open + 1, element.end, ["bookmarkStart"], true)) {
      const name = await xml.attribute(bookmark, "name");
      if (!name) continue;
      await runs.add(await literal('<a name="'));
      await runs.add(await escaped(await retain(xml.xml.value(name, true))));
      await runs.add(await literal('"></a>'));
    }
    const links = xml.elements(element.open + 1, element.end, ["hyperlink"])[Symbol.asyncIterator]();
    let link = await links.next(), linkedOwner = -1, anchorOpen = false, anchorReset = false;
    for await (const run of xml.elements(element.open + 1, element.end, ["r"])) {
      while (!link.done && link.value.end < run.first) link = await links.next();
      const linked = !link.done && link.value.first < run.first ? link.value : undefined;
      let {bold, italic, underline, strike, verticalAlign, size} = await runStyle(run);
      let color: string | undefined, shading: bigint | undefined;
      let smallCaps = false, resetUnderline = false;
      if (runProperties) for await (const content of xml.elements(run.open + 1, run.end, ["t", "tab", "br", "cr", "noBreakHyphen", "softHyphen"])) {
        const inherited = await runProperties.runs.get(BigInt(content.name.start));
        if (inherited !== undefined) {
          size = Number((inherited >> 5n) & 2047n) / 2 || size;
          bold = Boolean(inherited & 2n);
          italic = Boolean(inherited & 4n);
          smallCaps = Boolean(inherited & 16n) && !(inherited & 1n);
          strike = Boolean(inherited & (1n << 42n));
          const rgb = Number((inherited >> 17n) & 33554431n);
          color = rgb ? (rgb === 0x1000001 ? 0 : rgb - 1).toString(16).padStart(6, "0") : undefined;
          const alignment = (inherited >> 48n) & 3n;
          verticalAlign = alignment === 1n ? "superscript" : alignment === 2n ? "subscript" : undefined;
        }
        shading = await runProperties.shading.get(BigInt(content.name.start));
        const decoration = await runProperties.underlines.get(BigInt(content.name.start)) ?? 0n;
        underline = Number((decoration >> 25n) & 31n);
        resetUnderline = Boolean(decoration & (1n << 32n));
        break;
      }
      // An ancestor underline cannot be cleared on a child span; split the anchor at resets.
      if ((linked?.first ?? -1) !== linkedOwner || anchorOpen && resetUnderline !== anchorReset) {
        if (anchorOpen) await runs.add(await literal("</a>"));
        linkedOwner = linked?.first ?? -1;
        anchorReset = resetUnderline;
        const id = linked && await xml.attribute(linked, "id");
        const uri = id && await hyperlinks.get(await retain(xml.xml.value(id, true)));
        const fragment = !id && linked ? await xml.attribute(linked, "anchor") : undefined;
        anchorOpen = Boolean(uri?.size || fragment?.length);
        if (anchorOpen) {
          await runs.add(await literal('<a href="'));
          if (uri?.size) await runs.add(await escaped(uri));
          else if (fragment) {
            await runs.add(await literal("#"));
            await runs.add(await escaped(await retain(xml.xml.value(fragment, true))));
          }
          await runs.add(await literal(anchorReset ? '" style="text-decoration:none">' : '">'));
        }
      }
      const fontPosition = Number(await fonts?.runs.get(BigInt(run.first * 3 + 1)) ?? 0n);
      const fontLength = Number(await fonts?.runs.get(BigInt(run.first * 3 + 2)) ?? 0n);
      let family = "";
      if (fontLength) for (const character of new TextDecoder().decode(await storage.read(fontPosition, fontLength))) {
        const code = character.codePointAt(0)!;
        family += character === "\\" || character === '"' ? "\\" + character
          : code < 32 || code === 127 ? `\\${code.toString(16)} ` : character;
      }
      const style = [heading && !bold ? "font-weight:normal" : "", smallCaps ? "font-variant:small-caps" : "", shading ? `background-color:#${Number(shading - 1n).toString(16).padStart(6, "0").toUpperCase()}` : "", color ? `color:#${color}` : "", size ? `font-size:${size}pt` : "", family ? `font-family:${escapeHtmlText('"' + family + '"')}` : ""].filter(Boolean).join(";");
      await runs.add(await literal((style ? `<span style="${style}">` : "") + (verticalAlign === "superscript" ? "<sup>" : verticalAlign === "subscript" ? "<sub>" : "") + (bold ? "<b>" : "") + (italic ? "<i>" : "") + (underline === 1 ? "<u>" : "") + (strike === true ? "<s>" : "")));
      // Split text at drawings and wrapping breaks to retain their authored order.
      let open = run.open;
      for await (const content of xml.elements(run.open + 1, run.end, ["br", "cr", "drawing", ...htmlNotes.keys()], true)) {
        const name = await xml.name(content.name);
        if (htmlNotes.has(name)) {
          await runs.add(await escaped(await text({...run, open, end: content.first})));
          await runs.add(await htmlNotes.get(name)!(content));
        } else if (name === "br" || name === "cr") {
          const type = name === "br" ? await fieldValue(await xml.attribute(content, "type")) : undefined;
          if (type && type !== "textWrapping") continue;
          await runs.add(await escaped(await text({...run, open, end: content.first})));
          await runs.add(await literal("<br>"));
        } else {
          const inline = await xml.elements(content.open + 1, content.end, ["inline"]).next();
          if (inline.done) continue;
          await runs.add(await escaped(await text({...run, open, end: content.first})));
          for await (const blip of xml.elements(inline.value.open + 1, inline.value.end, ["blip"], true)) {
            const reference = await xml.attribute(blip, "embed");
            const target = reference && await relationships.get(await retain(xml.xml.read(reference)));
            const media = target && await names.get(target);
            if (!media?.size) throw new Error("Missing referenced DOCX image");
            const header = new Uint8Array(await storage.read(media.position, Math.min(8, media.size)));
            const type = [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => header[index] === byte) ? "png"
              : header[0] === 255 && header[1] === 216 && header[2] === 255 ? "jpeg" : undefined;
            if (!type) throw new Error("Unsupported DOCX HTML image: expected PNG or JPEG");
            await runs.add(await literal(`<img src="data:image/${type};base64,`));
            // Multiples of three keep padding confined to the final bounded chunk.
            for (let offset = 0; offset < media.size; offset += 12288) {
              signal.throwIfAborted();
              await yieldTurn(signal);
              const bytes = new Uint8Array(await storage.read(media.position + offset, Math.min(12288, media.size - offset)));
              await runs.add(await literal(btoa(String.fromCharCode(...bytes))));
            }
            await runs.add(await literal('"'));
            for await (const extent of xml.elements(inline.value.open + 1, inline.value.end, ["extent"], true)) {
              for (const [attribute, dimension] of [["cx", "width"], ["cy", "height"]] as const) {
                const value = await xml.attribute(extent, attribute);
                if (value) await runs.add(await literal(` ${dimension}="${docxImageDimension(await fieldValue(value), 0) * 96 / 72}"`));
              }
              break;
            }
            await runs.add(await literal(">"));
          }
        }
        open = content.end;
      }
      await runs.add(await escaped(await text({...run, open})));
      await runs.add(await literal((strike === true ? "</s>" : "") + (underline === 1 ? "</u>" : "") + (italic ? "</i>" : "") + (bold ? "</b>" : "") + (verticalAlign === "superscript" ? "</sup>" : verticalAlign === "subscript" ? "</sub>" : "") + (style ? "</span>" : "")));
    }
    if (anchorOpen) await runs.add(await literal("</a>"));
    return runs.finish();
  };
  const headingStyles = new SpanMap(storage, signal);
  const classify = async (span: SofficeSnapshot) => {
    let prefix = "", tail = "", section = false;
    for await (const bytes of read(span)) {
      const text = new TextDecoder().decode(bytes);
      if (prefix.length < 8) prefix += text.slice(0, 8 - prefix.length);
      section ||= (tail + text).includes("section"); tail = text.slice(-6);
    }
    return { heading: prefix.startsWith("heading"), title: !html && span.size === 5 && prefix === "title", subtitle: !html && span.size === 8 && prefix === "subtitle", normal: span.size === 6 && prefix === "normal", section };
  };
  const attributeIn = async (owner: OfficeXml, element: OfficeElement, tag: string, insensitive = false) => {
    for await (const child of owner.elements(element.open + 1, element.end, [tag], true, true, insensitive)) {
      const range = await owner.attribute(child, "val", insensitive); if (range?.length) return range;
    }
    return undefined;
  };
  const sections = xml.elements(0, xml.count, ["sectPr"])[Symbol.asyncIterator]();
  let currentSection!: IteratorResult<OfficeElement>, sectionIndex = 0;
  const sectionSize = async (section: OfficeElement | undefined) => {
    if (documentBlocks) {
      documentBlocks.pageNumberStart = undefined;
      documentBlocks.pageNumberFormat = "decimal";
      if (section) for await (const numbering of xml.elements(section.open + 1, section.end, ["pgNumType"], true)) {
        const format = await xml.attribute(numbering, "fmt");
        if (format && format.length <= 64) {
          const span = await retainXmlText(storage, xml.xml.read(format), signal, false);
          documentBlocks.pageNumberFormat = new TextDecoder().decode(await storage.read(span.position, span.size));
        }
        const range = await xml.attribute(numbering, "start");
        if (!range) continue;
        if (range.length > 64) throw new Error("Invalid DOCX page number start");
        let value = "";
        for await (const bytes of xml.xml.read(range)) value += new TextDecoder().decode(bytes);
        documentBlocks.pageNumberStart = docxPageNumberStart(value);
      }
    }
    const margins: DocxStories["margins"] = {top: 72, bottom: 72, left: 72, right: 72, header: 36, footer: 36};
    if (section) for await (const margin of xml.elements(section.open + 1, section.end, ["pgMar"], true)) {
      for (const name of docxMarginNames) {
        const range = await xml.attribute(margin, name);
        if (!range) continue;
        if (range.length > 64) throw new Error("Invalid DOCX page margin");
        let value = "";
        for await (const bytes of xml.xml.read(range)) value += new TextDecoder().decode(bytes);
        margins[name] = docxStoryMargin(value, margins[name]);
      }
    }
    docxPageBorderMargins(margins, await documentBlocks?.sectionPageBorders(sectionIndex));
    let dimensions: DocxPageSize = {width: 612, height: 792, ...(section ? {margins} : {})};
    if (section) for await (const size of xml.elements(section.open + 1, section.end, ["pgSz"], true)) {
      const dimension = async (name: string, fallback: number) => {
        const range = await xml.attribute(size, name);
        if (!range) return fallback;
        if (range.length > 64) throw new Error("Invalid DOCX page dimension");
        let value = "";
        for await (const bytes of xml.xml.read(range)) value += new TextDecoder().decode(bytes);
        return docxPageDimension(value, fallback);
      };
      dimensions = {width: await dimension("w", 612), height: await dimension("h", 792), margins};
      const orientation = await xml.attribute(size, "orient");
      if (orientation && orientation.length <= 16) {
        let value = "";
        for await (const bytes of xml.xml.read(orientation)) value += new TextDecoder().decode(bytes);
        if (value === "landscape" || value === "portrait") dimensions.orientation = value;
      }
    }
    if (section) for await (const type of xml.elements(section.open + 1, section.end, ["type"], true)) {
      const range = await xml.attribute(type, "val");
      if (!range || range.length > 64) continue;
      let value = "";
      for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
      if (value === "continuous" || value === "oddPage" || value === "evenPage") dimensions.sectionType = value;
    }
    if (section) for await (const numbering of xml.elements(section.open + 1, section.end, ["lnNumType"], true)) {
      const attributes: Record<string, string> = {};
      for (const name of ["countBy", "start", "restart", "distance"]) {
        const range = await xml.attribute(numbering, name);
        if (!range || range.length > 64) continue;
        let value = "";
        for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
        attributes[name] = value;
      }
      dimensions.lineNumbering = docxLineNumbering(attributes);
    }
    if (section) for await (const grid of xml.elements(section.open + 1, section.end, ["docGrid"], true)) {
      const attributes: Record<string, string> = {};
      for (const name of ["type", "linePitch", "charSpace"]) {
        if (name === "charSpace" && attributes.type === "lines") continue;
        if (name !== "type" && !["lines", "linesAndChars", "snapToChars"].includes(attributes.type ?? "")) break;
        const range = await xml.attribute(grid, name);
        if (!range) continue;
        if (range.length > 64) throw new Error("Invalid DOCX line grid pitch");
        let value = "";
        for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
        attributes[name] = value;
      }
      dimensions.lineGrid = docxLineGrid(attributes.type, attributes.linePitch, dimensions, attributes.charSpace, runProperties?.defaultAsianSize ?? 12);
    }
    dimensions.sectionIndex = sectionIndex;
    return dimensions;
  };
  let numberingXml: OfficeXml | undefined, numberingStyles: OfficeXml | undefined, settings: OfficeXml | undefined;
  let failed = true;
  try {
    const settingsPart = documentBlocks || plainText ? await names.get(await literal("word/settings.xml")) : undefined;
    settings = settingsPart ? await open(settingsPart) : undefined;
    // Story fields are laid out before the body, so load their shared definitions first.
    if (settings && (documentBlocks || plainText)) for await (const declarations of settings.elements(0, settings.count, ["docVars"]))
      for await (const variable of settings.elements(declarations.open + 1, declarations.end, ["docVar"], true)) {
        const name = await settings.attribute(variable, "name"), value = await settings.attribute(variable, "val");
        if (!name || !value) continue;
        const variables = documentBlocks ? documentBlocks.docxVariables ??= {values: new IntegerTable(storage), count: 0} : undefined;
        let key: SofficeSnapshot | undefined;
        for (const [field, range] of [name, value].entries()) {
          const span = await retain((async function* () {
            // The XML decoder strips a literal leading BOM; here it belongs to the value.
            if (range.length >= 3) for await (const bytes of settings.xml.read({start: range.start, length: 3}))
              if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) yield bytes;
            yield* settings.xml.value(range, true);
          })());
          if (variables) {
            await variables.values.set(BigInt(variables.count * 4 + field * 2), BigInt(span.position));
            await variables.values.set(BigInt(variables.count * 4 + field * 2 + 1), BigInt(span.size));
          }
          if (resolvedUserVariables) {
            if (field === 0) key = await retainLower(storage, read(span), signal);
            else await resolvedUserVariables.set(key!, span);
          }
        }
        if (variables) variables.count++;
      }
    if (pdfBookmarkReferences) {
      // Resolve whole ranges before layout, including targets after their REF.
      // Names and source positions stay in bounded caller storage.
      const starts = new SpanMap(storage, signal), names = new SpanMap(storage, signal);
      for await (const mark of xml.elements(0, xml.count, ["bookmarkStart", "bookmarkEnd"], true)) {
        const id = await xml.attribute(mark, "id");
        if (!id) continue;
        const key = await retain(xml.xml.value(id, true));
        if (await xml.name(mark.name) === "bookmarkStart") {
          const name = await xml.attribute(mark, "name");
          if (!name) continue;
          await names.set(key, await retain(xml.xml.value(name, true)));
          await starts.set(key, {position: mark.end + 1, size: 0});
        } else {
          const first = await starts.get(key), name = await names.get(key);
          if (first && name) await pdfBookmarkReferences.set(name, await setCache(first.position, mark.first));
        }
      }
    }
    if (pdfStringReferences) {
      // Tables and layout probes reread body text. Bind each REF once in source
      // order, retaining values in caller storage rather than the final assignment.
      const variables = new SpanMap(storage, signal), masters = new SpanMap(storage, signal), fields = new DocxBodyFields();
      let cacheStart: number | undefined;
      for await (const run of xml.elements(0, xml.count, ["fldSimple", "fldChar", "instrText"], true)) {
        const name = await xml.name(run.name);
        if (name === "instrText") { fields.addInstruction(await fieldValue(run.body, false)); continue; }
        let cache: SofficeSnapshot | undefined;
        let assignment: ReturnType<typeof docxSetInstruction> | ReturnType<typeof docxAskInstruction>, variable: string | undefined, id = run.first;
        if (name === "fldSimple") {
          if (fields.suppress) continue;
          const instruction = await fieldValue(await xml.attribute(run, "instr"));
          const statistic = docxBodyField(instruction);
          hasStatistics ||= statistic === "NUMWORDS" || statistic === "NUMCHARS";
          hasStyleReferences ||= statistic === "STYLEREF";
          assignment = docxSetInstruction(instruction) ?? docxAskInstruction(instruction);
          if (assignment && (!("value" in assignment) || assignment.value === "")) cache = await setCache(run.open + 1, run.end);
          variable = docxReferenceInstruction(instruction);
        } else {
          const type = await fieldValue(await xml.attribute(run, "fldCharType"));
          const previous = type === "end" ? fields.stringAssignment ?? fields.stringInput : undefined;
          const previousDocument = fields.document;
          fields.marker(type, run.first);
          hasStatistics ||= fields.document?.name === "word-count" || fields.document?.name === "character-count";
          hasStyleReferences ||= fields.document?.name === "style-ref";
          if (type === "separate" && fields.stringInput) { fields.document = fields.stringInput; fields.suppress = true; }
          if (type === "separate" && !previousDocument && (fields.document?.name === "variable-input" || fields.document?.name === "variable-set" && fields.document.value === ""))
            cacheStart = run.end + 1;
          if (previous && !fields.document) {
            assignment = previous;
            if (cacheStart !== undefined) cache = await setCache(cacheStart, run.first);
            cacheStart = undefined;
          }
          const reference = type === "separate" ? fields.stringReference : undefined;
          if (reference) { variable = reference.variable; id = reference.id; }
        }
        if (assignment) {
          // ASK uses its saved answer; only exactly empty SET Content adopts
          // the saved result. Keep both in the same bounded variable evaluator.
          const formula = cache ?? await literal("value" in assignment ? assignment.value : "");
          let first = -1, last = 0, offset = 0;
          for await (const bytes of read(formula)) for (const byte of bytes) {
            if (byte !== 32) { if (first < 0) first = offset; last = offset + 1; }
            offset++;
          }
          // Writer LookString strips only U+0020 for lookup, retaining the
          // complete original formula when no nonempty named value exists.
          const from = Math.max(0, first);
          const value = await variables.get({position: formula.position + from, size: last - from});
          // Capture an existing nonempty string now, before later SETs change it.
          await variables.set(await literal(assignment.variable), value?.size ? value : formula);
          const key = await literal(stringVariableKey(assignment.variable));
          await masters.set(key, key);
        }
        if (variable !== undefined) {
          const value = await variables.get(await literal(variable));
          // A known ASCII-case master classifies the REF, but only the exact
          // authored name resolves a value. Writer clears a mismatched cache.
          if (value || await masters.get(await literal(stringVariableKey(variable))))
            await pdfStringReferences.set(await literal(String(id)), value ?? {position: 0, size: 0});
        }
      }
    }
    if (hasStyleReferences) {
      const owner = styles ? await open(styles) : undefined;
      try { pdfStyleReferences = await retainDocxStyleReferences(xml, owner, storage, signal); }
      finally { await owner?.xml.close(); }
    }
    if (documentBlocks && commentsPart) {
      const owner = await open(commentsPart);
      try { await comments.import(owner, xml); } finally { await owner.xml.close(); }
      documentBlocks.docxComments = comments;
      documentBlocks.comments = (snapshot, index) => comments.read(snapshot.firstBlock + index);
    }
    let bodyEnds: IntegerTable | undefined, rowEnds: IntegerTable | undefined;
    let hasFooterSequences = false;
    let sequenceEnd = 0;
    const sequenceFields = new DocxBodyFields();
    const evaluateBodySequences = async (end: number) => {
      sequenceValues ??= new IntegerTable(storage);
      const counters = sequenceCounters ??= new SpanMap(storage, signal), fields = sequenceFields;
      for await (const run of xml.elements(sequenceEnd, end, ["fldSimple", "fldChar", "instrText"], true)) {
        const name = await xml.name(run.name);
        if (name === "instrText") { fields.addInstruction(await fieldValue(run.body, false)); continue; }
        let sequence: string | undefined, formula: string | undefined, numberFormat: string | undefined, id = run.first;
        if (name === "fldSimple") {
          const instruction = await fieldValue(await xml.attribute(run, "instr")), restart = docxSequenceFormulaInstruction(instruction);
          sequence = restart?.sequence ?? docxSequenceInstruction(instruction);
          formula = restart?.formula; numberFormat = restart?.numberFormat;
        }
        else {
          const type = await fieldValue(await xml.attribute(run, "fldCharType"));
          fields.marker(type, run.first);
          const field = fields.sequenceFormula ?? fields.document;
          if (type !== "separate" || field?.name !== "sequence") continue;
          sequence = field.sequence; formula = field.formula; numberFormat = field.numberFormat; id = field.id;
        }
        if (sequence === undefined) continue;
        const key = await literal(sequence), previous = await counters.get(key);
        const current = previous ? Number(new TextDecoder().decode(await storage.read(previous.position, previous.size))) : 0;
        const value = formula === sequence ? current : formula === undefined || formula === `${sequence}+1` ? current + 1 : Number(formula);
        if (!Number.isSafeInteger(value)) throw new Error("Unsupported DOCX sequence value");
        // Keep numeric state separate from each occurrence’s formatted display span.
        const numeric = await literal(String(value));
        await counters.set(key, numeric);
        const display = numberFormat ? await literal(value <= 0 ? "" : formatCounter(value, numberFormat === "I" ? "upperRoman" : numberFormat === "i" ? "lowerRoman" : numberFormat === "A" ? "upperLetter" : "lowerLetter")) : numeric;
        await sequenceValues.set(BigInt(id * 2), BigInt(display.position));
        await sequenceValues.set(BigInt(id * 2 + 1), BigInt(display.size));
      }
      sequenceEnd = end;
    };
    const evaluateStorySequences = async (parts: DocxStories<SofficeSnapshot>["header"], path: string, reuseOnly = false) => {
      const counters = sequenceCounters!, occurrences = storySequenceValues ??= new SpanMap(storage, signal);
      let sequenceIndex = 0;
      const evaluate = async (parts: DocxStories<SofficeSnapshot>["header"]): Promise<void> => {
        for (const part of parts) {
          signal.throwIfAborted();
          if ("row" in part) for (const cell of part.row) await evaluate(cell.parts);
          else if ("text" in part && part.sequence && !part.formulaFromCache) {
            // A part reused by page variants/sections is still one authored
            // set of fields, even though its story content is parsed again.
            const occurrence = await literal(`${path}:${sequenceIndex++}`);
            const assigned = await occurrences.get(occurrence);
            if (assigned) {
              part.sequenceValue = Number(new TextDecoder().decode(await storage.read(assigned.position, assigned.size)));
              continue;
            }
            if (reuseOnly) continue;
            const key = await literal(part.sequence), previous = await counters.get(key);
            const current = previous ? Number(new TextDecoder().decode(await storage.read(previous.position, previous.size))) : 0;
            part.sequenceValue = part.formula === part.sequence ? current : part.formula === undefined || part.formula === `${part.sequence}+1` ? current + 1 : Number(part.formula);
            if (!Number.isSafeInteger(part.sequenceValue)) throw new Error("Unsupported DOCX sequence value");
            const display = await literal(String(part.sequenceValue));
            await counters.set(key, display);
            await occurrences.set(occurrence, display);
          }
        }
      };
      await evaluate(parts);
    };
    if (plainText) {
      for (const kind of ["footnote", "endnote"] as const) {
        if ((await xml.elements(0, xml.count, [`${kind}Reference`], true).next()).done) continue;
        let start = 1, format = kind === "endnote" ? "lowerRoman" : "decimal", count = 0;
        const readNumbering = async (owner: OfficeXml, first: number, end: number) => {
          for await (const properties of owner.elements(first, end, [`${kind}Pr`], true)) {
            for await (const setting of owner.elements(properties.open + 1, properties.end, ["numStart", "numFmt"], true)) {
              const name = await owner.name(setting.name), range = await owner.attribute(setting, "val");
              let value: string | undefined;
              if (range && range.length <= 256) {
                const span = await retain(owner.xml.value(range, true));
                value = new TextDecoder().decode(await storage.read(span.position, span.size));
              }
              validateNoteSetting(name, value, kind);
              if (name === "numStart") start = Number(value);
              else if (owner === xml || value !== "none") format = value!;
            }
          }
        };
        const settings = await names.get(await literal("word/settings.xml"));
        if (settings) { const owner = await open(settings); try { await readNumbering(owner, 0, owner.count); } finally { await owner.xml.close(); } }
        const defaultStart = start, defaultFormat = format;
        const sections = xml.elements(0, xml.count, ["sectPr"]);
        let section = await sections.next(), numberedSection = -1;
        const used = new SpanMap(storage, signal);
        resolveNotes.set(`${kind}Reference`, async reference => {
          // The following authored text already contains a custom mark.
          if (["1", "true", "on"].includes(await fieldValue(await xml.attribute(reference, "customMarkFollows")))) return literal("");
          const key = await literal(await fieldValue(await xml.attribute(reference, "id"))), previous = await used.get(key);
          if (previous) return previous;
          while (!section.done && section.value.end < reference.first) section = await sections.next();
          if (!section.done && numberedSection !== section.value.first) {
            start = defaultStart; format = defaultFormat;
            await readNumbering(xml, section.value.open + 1, section.value.end);
            numberedSection = section.value.first;
          }
          const label = await literal(formatNoteCounter(start + count++, format));
          await used.set(key, label);
          return label;
        });
      }
      const fields = new DocxBodyFields();
      for await (const run of xml.elements(0, xml.count, ["fldSimple", "fldChar", "instrText"], true)) {
        const name = await xml.name(run.name);
        if (name === "instrText") { fields.addInstruction(await fieldValue(run.body, false)); continue; }
        const field = name === "fldSimple" ? docxBodyField(await fieldValue(await xml.attribute(run, "instr"))) : fields.marker(await fieldValue(await xml.attribute(run, "fldCharType")), run.first, ["1", "true", "on"].includes(await fieldValue(await xml.attribute(run, "fldLock"))));
        if (field !== "PAGE" && field !== "NUMPAGES") continue;
        const layout = new RetainedOfficeBlocks(storage, signal);
        await retainDocxText(storage, source, context, separator, undefined, layout, undefined, undefined, defaultCompatibilityMode, true);
        fieldValues = new IntegerTable(storage);
        await retainTextPdf(storage, layout, layout.snapshot(), "", context, undefined, 1, fieldValues);
        break;
      }
    }
    const value = async (owner: OfficeXml, element: OfficeElement, name: string): Promise<string | undefined> => {
      const range = await owner.attribute(element, name);
      if (!range) return undefined;
      if (range.length > 4096) throw new Error("Invalid DOCX header/footer attribute");
      const span = await retainXmlText(storage, owner.xml.read(range), signal, false);
      return new TextDecoder().decode(await storage.read(span.position, span.size));
    };
    const notePart = async (kind: "footnote" | "endnote") => {
      if (!rels) throw new Error(`Missing DOCX ${kind}s relationship`);
      const owner = await open(rels); let path: string | undefined;
      try {
        for await (const rel of owner.elements(0, owner.count, ["Relationship"], true)) {
          const type = await value(owner, rel, "Type");
          if (!type?.endsWith(`/${kind}s`)) continue;
          if (path) throw new Error(`Invalid duplicate DOCX ${kind}s relationship`);
          path = docxStoryTarget(`${kind}s`, type, await value(owner, rel, "Target"), await value(owner, rel, "TargetMode"));
        }
      } finally { await owner.xml.close(); }
      const part = path ? await names.get(await literal(path)) : undefined;
      if (!part) throw new Error(`Missing referenced DOCX ${kind}s part`);
      return {part, path: path!};
    };
    if (html) for (const kind of ["footnote", "endnote"] as const) {
      if ((await xml.elements(0, xml.count, [`${kind}Reference`], true).next()).done) continue;
      const {part} = await notePart(kind), owner = await open(part);
      const notes = new SpanMap(storage, signal), used = new SpanMap(storage, signal);
      try {
        if ((await owner.elements(0, owner.count, [`${kind}s`], true).next()).done) throw new Error(`Invalid DOCX ${kind}s part`);
        for await (const note of owner.elements(0, owner.count, [kind], true)) {
          if (["separator", "continuationSeparator", "continuationNotice"].includes(await value(owner, note, "type") ?? "")) continue;
          const id = await value(owner, note, "id"), key = await literal(id ?? "");
          if (!id || await notes.get(key)) throw new Error(`Invalid duplicate DOCX ${kind} id`);
          const paragraphs = new RetainedSpans(storage, signal);
          for await (const paragraph of owner.elements(note.open + 1, note.end, ["p"], true)) {
            await paragraphs.add(await literal("<p>"));
            for await (const run of owner.elements(paragraph.open + 1, paragraph.end, ["t", "tab", "br", "cr", "noBreakHyphen", "softHyphen"], true)) {
              const name = await owner.name(run.name);
              await paragraphs.add(name === "br" || name === "cr" ? await literal("<br>") : await escaped(name === "t" ? await runText(owner, run) : name === "tab" ? tab : await literal(name === "noBreakHyphen" ? "\u2011" : "\u00ad")));
            }
            await paragraphs.add(await literal("</p>"));
          }
          const body = await paragraphs.finish();
          await notes.set(key, body.size ? body : await literal("<p></p>"));
        }
      } finally {await owner.xml.close();}
      let count = 0;
      htmlNotes.set(`${kind}Reference`, async reference => {
        const id = await value(xml, reference, "id"), key = await literal(id ?? ""), body = await notes.get(key);
        if (!id || !body) throw new Error(`Missing referenced DOCX ${kind}`);
        if (await used.get(key)) throw new Error(`Unsupported DOCX ${kind} reference`);
        const number = ++count, label = formatNoteCounter(number, kind === "endnote" ? "lowerRoman" : "decimal");
        const anchor = await literal(htmlNoteAnchor(kind, number, label));
        await used.set(key, anchor);
        await htmlNoteBodies.add(await literal(`<div id="sd${kind}${number}"><p>${htmlNoteAnchor(kind, number, label, true)}`));
        await htmlNoteBodies.add({position: body.position + 3, size: body.size - 3});
        await htmlNoteBodies.add(await literal("</div>\n"));
        return anchor;
      });
    }
    if (documentBlocks) {
      currentSection = await sections.next();
      documentBlocks.pageSize = await sectionSize(currentSection.value);
      let sectionCount = 0, hasStories = false, hasColumns = false, hasBorders = false, hasOtherSectionType = false;
      for await (const section of xml.elements(0, xml.count, ["sectPr"], true)) {
        sectionCount++;
        for await (const ignoredBorder of xml.elements(section.open + 1, section.end, ["pgBorders"], true)) { hasBorders = true; break; }
        for await (const type of xml.elements(section.open + 1, section.end, ["type"], true)) {
          if (![undefined, "nextPage"].includes(await value(xml, type, "val"))) hasOtherSectionType = true;
        }
        let margins = 0;
        for await (const ignoredMargin of xml.elements(section.open + 1, section.end, ["pgMar"], true)) {
          if (++margins > 1) throw new Error("Invalid duplicate DOCX page margins");
        }
        for await (const ignoredReference of xml.elements(section.open + 1, section.end, ["headerReference", "footerReference"], true)) { hasStories = true; break; }
        let columns = 0;
        for await (const cols of xml.elements(section.open + 1, section.end, ["cols"], true)) {
          if (++columns > 1) throw new Error("Unsupported DOCX duplicate columns");
          let explicit = false;
          for await (const ignoredColumn of xml.elements(cols.open + 1, cols.end, ["col"], true)) { explicit = true; break; }
          const gap = docxColumnGap(await value(xml, cols, "num"), await value(xml, cols, "equalWidth"), await value(xml, cols, "sep"), await value(xml, cols, "space"), explicit);
          hasColumns ||= gap !== undefined;
        }
      }
      if (hasBorders && sectionCount > 1 && hasOtherSectionType)
        throw new Error("Unsupported DOCX page borders: sections must use nextPage");
      let borderIndex = 0;
      for await (const section of xml.elements(0, xml.count, ["sectPr"], true)) {
        let pageBorders: DocxPageBorders | undefined;
        for await (const border of xml.elements(section.open + 1, section.end, ["pgBorders"], true)) {
          if (pageBorders) throw new Error("Invalid duplicate DOCX page borders");
          pageBorders = {offsetFrom: validateDocxPageBorders(await value(xml, border, "offsetFrom"), await value(xml, border, "display"))};
          for (const edge of docxPageEdges) {
            let seen = false;
            for await (const side of xml.elements(border.open + 1, border.end, [edge], true)) {
              if (seen) throw new Error("Invalid duplicate DOCX page border");
              seen = true;
              const paint = docxPageBorder(await value(xml, side, "val"), await value(xml, side, "sz"), await value(xml, side, "color"), await value(xml, side, "space"), await value(xml, side, "shadow"));
              if (paint) pageBorders[edge] = paint;
            }
          }
        }
        if (pageBorders) await documentBlocks.setSectionPageBorders(borderIndex, pageBorders);
        borderIndex++;
      }
      docxPageBorderMargins(documentBlocks.pageSize.margins, await documentBlocks.sectionPageBorders(0));
      let hasExplicitColumns = false, sectionBidi = -1;
      {
        // DOCX defaults apply even without section or margin declarations.
        const stories: DocxStories<SofficeSnapshot> = {headerFontMetrics: true, header: [], footer: [], first: {header: [], footer: []}, margins: {top: 72, bottom: 72, left: 72, right: 72, header: 36, footer: 36}};
        let noColumnBalance = false, displayBackgroundShape = false;
        const settings = await names.get(await literal("word/settings.xml"));
        if (settings) {
          const owner = await open(settings);
          try {
            for await (const setting of owner.elements(0, owner.count, ["listSeparator", "decimalSymbol"], true)) {
              if (await owner.name(setting.name) === "decimalSymbol") decimalSymbol = await value(owner, setting, "val") ?? ".";
              else listSeparator = await value(owner, setting, "val") ?? ",";
            }
            for await (const setting of owner.elements(0, owner.count, ["noColumnBalance", "gutterAtTop", "mirrorMargins", "doNotUseHTMLParagraphAutoSpacing", "displayBackgroundShape", ...(hasStories ? ["evenAndOddHeaders"] : [])], true)) {
              if (["0", "false", "off"].includes(await value(owner, setting, "val") ?? "")) continue;
              if (await owner.name(setting.name) === "noColumnBalance") noColumnBalance = true;
              else if (await owner.name(setting.name) === "displayBackgroundShape") displayBackgroundShape = [undefined, "1", "true", "on"].includes(await value(owner, setting, "val"));
              else if (await owner.name(setting.name) === "gutterAtTop") stories.gutterAtTop = true;
              else if (await owner.name(setting.name) === "mirrorMargins") stories.mirrorMargins = true;
              else if (await owner.name(setting.name) === "doNotUseHTMLParagraphAutoSpacing") stories.addParaTableSpacing = [undefined, "1", "true", "on"].includes(await value(owner, setting, "val"));
              else stories.even = {header: [], footer: []};
            }
          } finally { await owner.xml.close(); }
        }
        if (displayBackgroundShape) for await (const background of xml.elements(0, xml.count, ["background"], true)) {
          documentBlocks.pageBackground = docxPageBackground(await value(xml, background, "color"));
          break;
        }
        let storyIndex = 0, sectionStart = 0;
        const storyPaths = new SpanMap(storage, signal);
        const paths: Partial<Record<`${"header" | "footer"}:${"default" | "first" | "even"}`, SofficeSnapshot>> = {};
        // Link events at source paragraph ends in caller storage. Headers precede
        // footers at equal anchors; each queue retains authored reference order.
        const eventHeads = new IntegerTable(storage), events = new IntegerTable(storage);
        let eventCount = 0;
        const schedule = async (anchor: number, kind: "header" | "footer", variant: string, path: SofficeSnapshot) => {
          const key = BigInt(anchor * 4 + (kind === "footer" ? 2 : 0)), event = BigInt(++eventCount * 5);
          const tail = await eventHeads.get(key + 1n);
          if (tail) await events.set(tail, event); else await eventHeads.set(key, event);
          await eventHeads.set(key + 1n, event);
          await events.set(event + 1n, BigInt(storyIndex));
          await events.set(event + 2n, BigInt(["default", "first", "even"].indexOf(variant)));
          await events.set(event + 3n, BigInt(path.position));
          await events.set(event + 4n, BigInt(path.size));
        };
        for await (const section of xml.elements(0, xml.count, ["sectPr"], true)) {
          let headerAnchor = xml.count;
          if (pdf) {
            // Writer GetBodyTextNode anchors a header at the end of its first
            // body text node; SetGetExpField sorts by node/content position.
            // Consume the whole paragraph, including multiple fields, first.
            for await (const paragraph of xml.elements(sectionStart, section.end, ["p"], true)) {
              headerAnchor = paragraph.end + 1;
              break;
            }
          }
          sectionStart = section.end + 1;
          if (storyIndex && !noColumnBalance) {
            for await (const type of xml.elements(section.open + 1, section.end, ["type"], true)) {
              if (await value(xml, type, "val") !== "continuous") continue;
              const previous = await documentBlocks.sectionStories(storyIndex - 1);
              if (previous && (previous.columnCount ?? 1) > 1) {
                previous.balanceColumns = true;
                await documentBlocks.setSectionStories(storyIndex - 1, previous);
              }
            }
          }
          let columnGap: number | undefined, columnCount = 1, columnSeparator = false, columnRtl = false;
          let explicitColumns: DocxStories["columns"];
          for await (const bidi of xml.elements(section.open + 1, section.end, ["bidi"], true)) {
            sectionBidi = bidi.open;
            columnRtl = !["0", "false", "off"].includes(await value(xml, bidi, "val") ?? "");
          }
          for await (const cols of xml.elements(section.open + 1, section.end, ["cols"], true)) {
            let explicit = false;
            for await (const child of xml.elements(cols.open + 1, cols.end, ["col"], true)) {
              explicit = true;
              explicitColumns ??= [];
              explicitColumns.push(docxExplicitColumn(await value(xml, child, "w"), await value(xml, child, "space")));
            }
            const gap = docxColumnGap(await value(xml, cols, "num"), await value(xml, cols, "equalWidth"), await value(xml, cols, "sep"), await value(xml, cols, "space"), explicit);
            if (gap !== undefined) { columnGap = gap; columnCount = explicitColumns?.length ?? Number(await value(xml, cols, "num")); columnSeparator = ["1", "true", "on"].includes(await value(xml, cols, "sep") ?? ""); }
          }
          if (sectionCount > 1 && (explicitColumns || columnGap !== undefined && columnRtl)) throw new Error("Unsupported DOCX section columns: explicit widths or RTL");
          hasExplicitColumns ||= !!explicitColumns;
          delete stories.columnGap; delete stories.columns;
          if (columnGap !== undefined) stories.columnGap = columnGap;
          if (explicitColumns) stories.columns = explicitColumns;
          stories.columnCount = columnCount; stories.columnSeparator = columnSeparator; stories.columnRtl = columnRtl;
          stories.titlePage = false;
          for await (const setting of xml.elements(section.open + 1, section.end, ["titlePg"], true)) {
            if (!["0", "false", "off"].includes(await value(xml, setting, "val") ?? "")) stories.titlePage = true;
          }
          stories.rtlGutter = false;
          for await (const setting of xml.elements(section.open + 1, section.end, ["rtlGutter"], true)) {
            if (!["0", "false", "off"].includes(await value(xml, setting, "val") ?? "")) stories.rtlGutter = true;
          }
          stories.gutter = 0;
          const margins: DocxStories["margins"] = {top: 72, bottom: 72, left: 72, right: 72, header: 36, footer: 36};
          for await (const margin of xml.elements(section.open + 1, section.end, ["pgMar"], true)) {
            for (const name of Object.keys(margins) as (keyof DocxStories["margins"])[])
              margins[name] = docxStoryMargin(await value(xml, margin, name), margins[name]);
            stories.gutter = docxStoryMargin(await value(xml, margin, "gutter"), 0);
          }
          docxPageBorderMargins(margins, await documentBlocks.sectionPageBorders(storyIndex));
          stories.margins = margins;
          const seen = new Set<string>();
          for await (const reference of xml.elements(section.open + 1, section.end, ["headerReference", "footerReference"], true)) {
            const kind = await xml.name(reference.name) === "headerReference" ? "header" : "footer";
            const variant = await value(xml, reference, "type");
            if ((variant !== "default" && variant !== "first" && variant !== "even") || seen.has(`${kind}-${variant}`)) throw new Error(`Unsupported DOCX ${kind} variant`);
            seen.add(`${kind}-${variant}`);
            const selected = variant === "default" ? stories : stories[variant];
            if (!selected) continue;
            const id = await value(xml, reference, "id");
            if (!id || !rels) throw new Error(`Missing DOCX ${kind} relationship`);
            const relationships = await open(rels);
            let path: string | undefined;
            try {
              for await (const rel of relationships.elements(0, relationships.count, ["Relationship"], true)) {
                if (await value(relationships, rel, "Id") !== id) continue;
                if (path) throw new Error(`Invalid duplicate DOCX ${kind} relationship`);
                path = docxStoryTarget(kind, await value(relationships, rel, "Type"), await value(relationships, rel, "Target"), await value(relationships, rel, "TargetMode"));
              }
            } finally { await relationships.xml.close(); }
            const part = path ? await names.get(await literal(path)) : undefined;
            if (!part) throw new Error(`Missing referenced DOCX ${kind}`);
            const story = await open(part, !documentBlocks.preserveHiddenText), lines = new DocxStoryContent<SofficeSnapshot>(documentBlocks.pageSize.width - stories.margins.left - stories.margins.right, documentBlocks.pageSize.height);
            const storyVariables = new SpanMap(storage, signal);
            const table = new DocxStoryTable(lines, documentBlocks.pageSize.width - stories.margins.left - stories.margins.right, documentBlocks.pageSize.height);
            try {
              const styleXml = styles ? await open(styles) : undefined;
              let properties: Awaited<ReturnType<typeof retainDocxParagraphProperties>>;
              let storyRuns: Awaited<ReturnType<typeof retainDocxRunProperties>>;
              let storyFonts: Awaited<ReturnType<typeof retainDocxFonts>>;
              try {
                properties = await retainDocxParagraphProperties(story, styleXml, storage, context, pdf);
                storyRuns = await retainDocxRunProperties(story, styleXml, storage, context, true, pdf);
                if (documentBlocks.preserveTextCase && storyRuns) await storyCharacterStyles.add(storyRuns.characterStyleDefinitions);
                const themeXml = fontTheme ? await open(fontTheme) : undefined;
                try { storyFonts = await retainDocxFonts(story, styleXml, storage, context, themeXml, undefined, undefined, eastAsiaThemeLanguage, complexThemeLanguage, pdf); }
                finally { await themeXml?.xml.close(); }
              }
              finally { await styleXml?.xml.close(); }
              const storyLinks = new SpanMap(storage, signal);
              const storyBookmarks = new RetainedDocxBookmarks(storage, signal), storyBookmarkStarts = new SpanMap(storage, signal);
              const relPath = path!.slice(0, path!.lastIndexOf("/") + 1) + "_rels/" + path!.slice(path!.lastIndexOf("/") + 1) + ".rels";
              const relPart = await names.get(await literal(relPath));
              if (relPart) {
                const linkRels = await open(relPart);
                try {
                  for await (const rel of linkRels.elements(0, linkRels.count, ["Relationship"], true)) {
                    if (await value(linkRels, rel, "TargetMode") !== "External" || !(await value(linkRels, rel, "Type"))?.endsWith("/hyperlink")) continue;
                    const id = await linkRels.attribute(rel, "Id"), target = await linkRels.attribute(rel, "Target");
                    if (id && target) await storyLinks.set(await retain(linkRels.xml.value(id, true)), await hyperlink(linkRels.xml.value(target, true)));
                  }
                } finally { await linkRels.xml.close(); }
              }
              let storyHref: SofficeSnapshot | undefined;
              let hyperlinkEnd = -1;
              let style: DocxStoryStyle = {};
              let fontFamily: DocxFontFamily | undefined;
              let ruby: DocxRuby | undefined, annotationSize: number | undefined, baseSize: number | undefined;
              let rubyRun: {style: DocxStoryStyle; fontFamily: DocxFontFamily | undefined} | undefined;
              const marker = async (content: DocxStoryContent<SofficeSnapshot>, type: string | undefined, style?: DocxStoryStyle, fixed = false) => {
                const target = type === "separate" ? content.hyperlink : undefined;
                const property = type === "separate" ? content.customProperty : undefined;
                const custom = property && await customField(property.property, 0, property.fixed);
                const sequence = content.sequenceFormula;
                const autoNum = content.autoNum;
                const variable = type === "separate" || type === "end" ? content.stringReference : undefined;
                const assigned = variable === undefined ? undefined : await storyVariables.get(await literal(variable));
                const bookmark = variable !== undefined && !assigned ? await pdfBookmarkReferences?.get(await literal(variable)) : undefined;
                content.marker(type, style, fixed, custom, autoNum ?? sequence, listSeparator, decimalSymbol,
                  assigned ? {variable: variable!, value: new TextDecoder().decode(await storage.read(assigned.position, assigned.size))} : undefined,
                  content.stringInput, (!pdf || bookmark) && !assigned ? variable : undefined,
                  content.userVariable,
                  target ? await literal(target) : undefined);
                const part = content.parts.at(-1);
                if (type === "end" && pdf && part && "text" in part && part.pageReference) {
                  const key = await literal(part.pageReference);
                  await (pdfPageReferences ??= new SpanMap(storage, signal)).set(key, key);
                  const found = await bookmarkPages?.values.get(key);
                  part.text = found ? new TextDecoder().decode(await storage.read(found.position, found.size))
                    : bookmarkPages ? "Error: Reference source not found" : "1";
                  if (found || !bookmarkPages) part.storyHref = await literal(`#${part.pageReference}`);
                }
                const resolved = type === "end" && pdf && part && "text" in part && part.userVariable
                  ? await resolvedUserVariables!.get(await literal(part.userVariable.variable.toLowerCase())) : bookmark;
                if (type === "end" && resolved && part && "text" in part && (part.userVariable || part.bookmarkReference)) {
                  // Share retained body values, bounding decoded text before accumulating
                  // a document-sized variable or bookmark in the story layout.
                  const bounds = new DocxStoryContent(documentBlocks.pageSize.width - stories.margins.left - stories.margins.right, documentBlocks.pageSize.height);
                  const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
                  part.text = "";
                  for await (const bytes of read(resolved)) {
                    const text = decoder.decode(bytes, {stream: true});
                    bounds.add(text, part); part.text += text;
                  }
                  const tail = decoder.decode(); bounds.add(tail, part); part.text += tail;
                  if (part.bookmarkReference) part.storyHref = await literal(`#${part.bookmarkReference}`);
                }
                const assignment = part && "text" in part ? part.assignment ?? part.input : undefined;
                if (type === "end" && assignment)
                  await storyVariables.set(await literal(assignment.variable), await literal(assignment.value));
                if (type === "end" && pdf && part && "text" in part && part.formulaFromCache) {
                  // Format the completed, page-bounded cache without advancing AutoNr.
                  const decimal = part.numberFormat === undefined || part.numberFormat === "1";
                  const value = Number(part.text);
                  const digits = part.text.startsWith("-") ? part.text.slice(1) : part.text;
                  if (!digits || !Number.isSafeInteger(value) || [...digits].some(character => character < "0" || character > "9")) {
                    if (!decimal) throw new Error("Unsupported DOCX header/footer AUTONUM cache");
                  } else if (!decimal || value < 0) part.sequenceValue = decimal ? 0 : value;
                }
                if (type !== "end" || !part || !("text" in part) || !part.custom || part.custom.fixed) return;
                // Story caches are page-bounded; compare against the shared retained
                // property without loading an unbounded metadata value into memory.
                const cache = new TextEncoder().encode(part.text), value = part.custom.value;
                part.custom.fixed = !value || cache.length !== value.size;
                for (let offset = 0; !part.custom.fixed && offset < cache.length; offset += 16384) {
                  signal.throwIfAborted();
                  const bytes = await storage.read(value!.position + offset, Math.min(16384, cache.length - offset));
                  part.custom.fixed = !bytes.every((byte, index) => byte === cache[offset + index]);
                }
              };
              let root = false, controlEnd = -1, controlContentEnd = -1;
              for (let index = 0; index < story.count; index++) {
                signal.throwIfAborted();
                if (index === controlContentEnd) {
                  index = controlEnd;
                  controlEnd = controlContentEnd = -1;
                  continue;
                }
                if (index > hyperlinkEnd) storyHref = undefined;
                const content = table.cell ?? lines;
                const token = await story.token(index);
                if (token.kind === "end-name") {
                  const name = await story.name(token.range);
                  if (name === "r") style = {};
                  if (name === "ruby") {
                    ruby = undefined;
                    if (rubyRun) ({style, fontFamily} = rubyRun);
                    rubyRun = undefined;
                  }
                  if (name === "fldSimple") await marker(content, "end");
                  if (name === "p") content.endLine();
                  table.close(name);
                  continue;
                }
                if (token.kind !== "start-name") continue;
                const name = await story.name(token.range);
                if (name === "r") {
                  fontFamily = docxFontFamilies[Number(await storyFonts?.runs.get(BigInt(index * 3))) - 1];
                  style = {ruby, storyHref, fontFamily, inheritedFamily: Boolean(await storyFonts?.inheritedFamilies.get(BigInt(index))), inheritedSize: Boolean(await storyRuns?.storyInheritedSizes.get(BigInt(token.range.start)))};
                  const csPosition = Number(await storyFonts?.runsCs.get(BigInt(index * 2)) ?? 0n);
                  const csLength = Number(await storyFonts?.runsCs.get(BigInt(index * 2 + 1)) ?? 0n);
                  if (csLength) style.fontFamilyCs = new TextDecoder().decode(await storage.read(csPosition, csLength));
                  const position = await storyFonts?.runs.get(BigInt(index * 3 + 1));
                  const size = await storyFonts?.runs.get(BigInt(index * 3 + 2));
                  if (position !== undefined && size !== undefined)
                    style.sourceFontFamily = new TextDecoder().decode(await storage.read(Number(position), Number(size)));
                }
                if (name === "ruby") {
                  if (ruby) throw new Error("Unsupported nested DOCX ruby");
                  ruby = {id: index, annotation: false, alignment: "center"};
                  rubyRun = {style, fontFamily};
                  annotationSize = undefined; baseSize = undefined;
                }
                if (ruby && ["ruby", "rubyPr", "rubyAlign", "hps", "hpsBaseText", "hpsRaise", "lid", "rt", "rubyBase"].includes(name)) {
                  for await (const element of story.elements(index, story.count, [name], true)) {
                    const setting = await value(story, element, "val");
                    if (name === "rubyAlign") ruby.alignment = docxRubyAlignment(setting);
                    if (name === "hps" && setting !== undefined) annotationSize = docxRunSize(setting);
                    if (name === "hpsBaseText" && setting !== undefined) baseSize = docxRunSize(setting);
                    if (name === "rt" || name === "rubyBase") ruby = {...ruby, annotation: name === "rt", size: name === "rt" ? annotationSize : baseSize};
                    if ((await story.token(element.open)).empty && name === "ruby") {ruby = undefined; rubyRun = undefined;}
                    break;
                  }
                  continue;
                }
                if (name === "p") {
                  const key = BigInt(index), spacingKey = key * 4n;
                  const before = await properties.spacing.get(spacingKey), after = await properties.spacing.get(spacingKey + 1n);
                  const line = await properties.spacing.get(spacingKey + 2n), rule = await properties.spacing.get(spacingKey + 3n);
                  const alignment = await properties.alignments.get(key);
                  const tabStops = await readDocxTabStops(storage, Number(await properties.tabStops.get(key) ?? -1n));
                  const paragraphRun = await storyRuns?.paragraphStyles.get(BigInt(token.range.start)) ?? 0n;
                  // paragraphStyles contains inherited fonts; direct paragraph-mark fonts live in runs.
                  const fontPosition = Number(await storyFonts?.paragraphStyles.get(key * 3n + 1n) ?? 0n);
                  const fontLength = Number(await storyFonts?.paragraphStyles.get(key * 3n + 2n) ?? 0n);
                  const paragraphSize = Number((paragraphRun >> 5n) & 2047n) / 2;
                  const paragraphContext = await properties.contexts.get(key);
                  const indentPosition = await properties.indents.get(key);
                  const indent = indentPosition === undefined ? undefined : await storage.read(Number(indentPosition), 24);
                  content.parts.push({
                    leftIndent: indent ? new DataView(indent.buffer, indent.byteOffset, indent.byteLength).getFloat64(0) : 0,
                    rightIndent: indent ? new DataView(indent.buffer, indent.byteOffset, indent.byteLength).getFloat64(16) : 0,
                    firstLineIndent: indent ? new DataView(indent.buffer, indent.byteOffset, indent.byteLength).getFloat64(8) : 0,
                    ...(paragraphContext === undefined ? {} : {context: {style: Number(paragraphContext / 2n), enabled: paragraphContext % 2n === 1n}}),
                    ...(paragraphSize || fontLength || (paragraphRun & 6n) ? {paragraphFont: {
                      ...(paragraphSize ? {size: paragraphSize, inheritedSize: true} : {}),
                      ...(fontLength ? {sourceFontFamily: new TextDecoder().decode(await storage.read(fontPosition, fontLength)), inheritedFamily: true} : {}),
                      bold: Boolean(paragraphRun & 2n), italic: Boolean(paragraphRun & 4n)
                    }} : {}),
                    direction: await properties.directions.get(key) === 1n ? "rtl" : "ltr",
                    alignment: alignment === 1n ? "center" : alignment === 2n ? "right" : alignment === 3n ? "both" : alignment === 4n ? "distribute" : "left",
                    ...(tabStops.length ? {tabStops} : {}),
                    ...(before === undefined ? {} : {before: Number(before - 1n) / 20}),
                    ...(after === undefined ? {} : {after: Number(after - 1n) / 20}),
                    ...(line === undefined ? {} : {lineSpacing: {line: Number(line), rule: rule === 1n ? "exact" : rule === 2n ? "atLeast" : "auto"}})
                  });
                }
                if (!root) {
                  if (name !== (kind === "header" ? "hdr" : "ftr")) throw new Error(`Invalid DOCX ${kind} part`);
                  root = true;
                }
                if (kind === "header" && name === "sdt") {
                  for await (const control of story.elements(index, story.count, [name], true)) {
                    let contents: OfficeElement | undefined, properties = 0, text = false;
                    for (let childIndex = control.open + 1; childIndex < control.end; childIndex++) {
                      signal.throwIfAborted();
                      const token = await story.token(childIndex);
                      if (token.kind !== "start-name") continue;
                      const childName = await story.name(token.range);
                      if (!["sdtPr", "sdtEndPr", "sdtContent"].includes(childName)) throw new Error("Unsupported DOCX header content: sdt");
                      for await (const child of story.elements(childIndex, control.end, [childName], true)) {
                        if (childName === "sdtPr") {
                          properties++;
                          for await (const ignoredProperty of story.elements(child.open + 1, child.end, ["text"], true)) {
                            text = true; break;
                          }
                        } else if (childName === "sdtContent") {
                          if (contents) throw new Error("Unsupported DOCX header content: sdt");
                          contents = child;
                        }
                        childIndex = child.end; break;
                      }
                    }
                    if (properties !== 1 || !text || !contents || controlEnd !== -1) throw new Error("Unsupported DOCX header content: sdt");
                    // Visit only the authored content; skip both property subtrees.
                    controlEnd = control.end;
                    controlContentEnd = contents.end;
                    index = contents.open;
                    if (contents.open === contents.end) { index = control.end; controlEnd = controlContentEnd = -1; }
                    break;
                  }
                } else if (name === "hyperlink") {
                  for await (const link of story.elements(index, story.count, [name], true)) {
                    const id = await story.attribute(link, "id");
                    storyHref = id ? await storyLinks.get(await retain(story.xml.value(id, true))) : undefined;
                    const anchor = !id ? await story.attribute(link, "anchor") : undefined;
                    if (anchor?.length) storyHref = await retain((async function* () {
                      yield encoder.encode("#");
                      yield* story.xml.value(anchor, true);
                    })());
                    if (!storyHref) throw new Error(`Unsupported DOCX ${kind} hyperlink: expected external relationship or bookmark anchor`);
                    hyperlinkEnd = link.end;
                    index = link.open;
                    break;
                  }
                } else if (name === "drawing") {
                  for await (const drawing of story.elements(index, story.count, ["drawing"], true)) {
                    let pagePosition = paragraphPictures === "all" || pdf ? await retainedDocxImageAnchor(story, drawing) : undefined;
                    if (pagePosition) {
                      if (pagePosition.horizontalRelativeFrom !== "page" || pagePosition.verticalRelativeFrom !== "page")
                        throw new Error("Unsupported DOCX header/footer image placement or effect");
                      // Admit only plain raster drawings; effects and alternate shapes stay explicit failures.
                      for (let at = drawing.open + 1; at < drawing.end; at++) {
                        const token = await story.token(at);
                        if (token.kind !== "start-name") continue;
                        const name = await story.name(token.range);
                        if (!["anchor", "simplePos", "positionH", "positionV", "posOffset", "wrapNone", "extent", "effectExtent", "docPr", "cNvGraphicFramePr", "graphicFrameLocks",
                          "graphic", "graphicData", "pic", "nvPicPr", "cNvPr", "cNvPicPr", "picLocks", "blipFill", "blip", "stretch", "fillRect", "srcRect", "spPr", "xfrm", "off", "ext", "prstGeom", "avLst"].includes(name))
                          throw new Error("Unsupported DOCX header/footer image placement or effect");
                      }
                      for await (const geometry of story.elements(drawing.open + 1, drawing.end, ["prstGeom"], true, true))
                        if (await value(story, geometry, "prst") !== "rect") throw new Error("Unsupported DOCX header/footer image placement or effect");
                      // Writer imports wrapNone story pictures as background for either behindDoc value.
                      pagePosition = {...pagePosition, behindText: true};
                    }
                    let inline = 0, blips = 0, rotation = 0, id: string | undefined;
                    let width = 432, height = 226.8, transforms = 0, flipHorizontal = false, flipVertical = false;
                    let margins: RetainedImage["margins"];
                    let colorMode: RetainedImage["colorMode"];
                    if (pdf || documentBlocks.preserveTextCase) for await (const blip of story.elements(drawing.open + 1, drawing.end, ["blip"]))
                      if (!(await story.elements(blip.open + 1, blip.end, ["grayscl"], true).next()).done) colorMode = "greyscale";
                    for await (const item of story.elements(drawing.open + 1, drawing.end, ["inline", "anchor", "blip", "extent", "xfrm", "srcRect", "fillRect", "tile"], true, true)) {
                      const name = await story.name(item.name);
                      if (name === "inline") {
                        inline++;
                        margins = {
                          left: await story.attribute(item, "distL") ? 0 : docxDefaultInlineDistance,
                          right: await story.attribute(item, "distR") ? 0 : docxDefaultInlineDistance
                        };
                      }
                      if (name === "blip") { blips++; id = await value(story, item, "embed"); }
                      if (name === "extent") {
                        width = docxImageDimension(await value(story, item, "cx"), 432);
                        height = docxImageDimension(await value(story, item, "cy"), 226.8);
                      }
                      const attributes: Record<string, string | undefined> = {};
                      for (const key of name === "xfrm" ? ["rot", "flipH", "flipV"] : ["srcRect", "fillRect"].includes(name) ? ["l", "t", "r", "b"] : [])
                        attributes[key] = await value(story, item, key);
                      if (name === "xfrm" && (pdf || paragraphPictures === "all") && !pagePosition) {
                        if (++transforms > 1) throw new Error("Unsupported DOCX image rotation or reflection: multiple transforms");
                        if (pdf || documentBlocks.preserveTextCase) rotation = docxImageRotation(attributes.rot);
                        flipHorizontal = docxImageFlip(attributes.flipH);
                        flipVertical = docxImageFlip(attributes.flipV);
                        attributes.flipV = undefined;
                        // PDF paints this reflection; ODT retains editable metadata.
                        // Keep other effects and consumers under story validation.
                        attributes.flipH = undefined;
                      }
                      // Inline PDF and editable ODT stories preserve source cropping.
                      if ((name !== "anchor" || !pagePosition) && (name !== "srcRect" || !pdf && !documentBlocks.preserveTextCase || pagePosition))
                        validateDocxStoryImageElement(name, key => attributes[key], (pdf || documentBlocks.preserveTextCase && !flipHorizontal && !flipVertical) && !pagePosition);
                    }
                    if (inline !== (pagePosition ? 0 : 1) || blips !== 1) throw new Error("Unsupported DOCX header/footer image: expected one inline or supported floating picture");
                    const relPath = path!.slice(0, path!.lastIndexOf("/") + 1) + "_rels/" + path!.slice(path!.lastIndexOf("/") + 1) + ".rels";
                    const relPart = await names.get(await literal(relPath));
                    if (!id || !relPart) throw new Error(`Missing DOCX ${kind} image relationship`);
                    const imageRels = await open(relPart);
                    let target: string | undefined;
                    try {
                      for await (const rel of imageRels.elements(0, imageRels.count, ["Relationship"], true)) {
                        if (await value(imageRels, rel, "Id") !== id) continue;
                        if (target) throw new Error(`Invalid duplicate DOCX ${kind} image relationship`);
                        target = docxStoryTarget("image", await value(imageRels, rel, "Type"), await value(imageRels, rel, "Target"), await value(imageRels, rel, "TargetMode"), path);
                      }
                    } finally { await imageRels.xml.close(); }
                    let media = target ? await names.get(await literal(target)) : undefined;
                    if (!media) throw new Error(`Missing referenced DOCX ${kind} image`);
                    if (documentBlocks.preserveTextCase) media = await docxImageColorChange(story, drawing, media, storage, signal);
                    const odtDuotone = !pdf && documentBlocks.preserveTextCase ? await docxImageDuotone(story, drawing) : undefined;
                    if (odtDuotone) media = await retainImageTone(storage, {...media, width, height}, signal, odtDuotone);
                    let name: SofficeSnapshot | undefined, title: SofficeSnapshot | undefined, description: SofficeSnapshot | undefined;
                    for await (const properties of story.elements(drawing.open + 1, drawing.end, ["docPr"], true, true)) {
                      const nameRange = await story.attribute(properties, "name");
                      if (nameRange) name = await retain(story.xml.value(nameRange, true));
                      const titleRange = await story.attribute(properties, "title"), descriptionRange = await story.attribute(properties, "descr");
                      if (titleRange) title = await retain(story.xml.value(titleRange, true));
                      if (descriptionRange) description = await retain(story.xml.value(descriptionRange, true));
                      break;
                    }
                    const crop = (pdf || documentBlocks.preserveTextCase) && !pagePosition ? await docxImageCrop(story, drawing) : undefined;
                    if (crop?.some(edge => edge < 0)) throw new Error("Unsupported DOCX header/footer image crop: negative source edge");
                    if (rotation && (crop?.some(edge => edge !== 0) || flipHorizontal || flipVertical)) throw new Error("Unsupported DOCX header/footer combined image effect and rotation");
                    const effects = (documentBlocks.preserveTextCase || pdf && !rotation) && !pagePosition && !flipHorizontal && !flipVertical
                      ? await docxImageEffects(story, drawing, 0) : undefined;
                    const shadow = effects?.shadow;
                    const monochromeThreshold = pdf || documentBlocks.preserveTextCase ? await docxImageThreshold(story, drawing) : undefined;
                    if (documentBlocks.preserveTextCase && monochromeThreshold !== undefined) colorMode = "mono";
                    const duotone = pdf ? await docxImageDuotone(story, drawing) : undefined;
                    const colorReplacement = pdf ? await docxImageColorReplacement(story, drawing) : undefined;
                    let brightness = await docxImageBrightness(story, drawing);
                    let contrast = await docxImageContrast(story, drawing);
                    // DrawingML washout uses Writer's watermark mode, not combined tone.
                    if (pdf && !colorMode && monochromeThreshold === undefined && brightness === 70000 && contrast === -70000) {
                      colorMode = "watermark";
                      brightness = contrast = 0;
                    }
                    content.addImage({...media, colorReplacement, duotone, monochromeThreshold, colorMode, brightness, contrast}, width, height, title, description, name, pagePosition, margins, crop, flipHorizontal, flipVertical, shadow?.blur === 0 ? shadow : undefined, rotation, effects?.softEdgeRadius, !rotation ? effects?.border : undefined, colorMode);
                    index = drawing.end; break;
                  }
                } else if (["pPr", "rPr", "t", "noBreakHyphen", "softHyphen", "fldSimple", "fldChar", "instrText"].includes(name)) {
                  for await (const element of story.elements(index, story.count, [name], true)) {
                    if (name === "rPr") for await (const property of story.elements(element.open + 1, element.end, ["b", "i", "u", "strike", "color", "sz", "position", "vanish", "rPrChange"], true, true)) {
                      const propertyName = await story.name(property.name);
                      // Revision history follows the current run properties.
                      if (propertyName === "rPrChange") break;
                      if (propertyName === "vanish") { if (documentBlocks.preserveHiddenText) style.hidden = !["0", "false", "off"].includes(await value(story, property, "val") ?? ""); continue; }
                      if (propertyName === "position") { style.position = docxRunPosition(await value(story, property, "val") ?? "") || undefined; continue; }
                      if (propertyName === "sz") { style.size = docxRunSize(await value(story, property, "val") ?? ""); continue; }
                      if (propertyName === "b") style.bold = !["0", "false", "off"].includes(await value(story, property, "val") ?? "");
                      else if (propertyName === "i") style.italic = !["0", "false", "off"].includes(await value(story, property, "val") ?? "");
                      else if (propertyName === "strike") style.strike = !["0", "false", "off"].includes(await value(story, property, "val") ?? "");
                      else if (propertyName === "u") {
                        const underline = await value(story, property, "val");
                        style.underline = underline === "words" ? 3 : underline === "double" ? 2 : underline === undefined || underline === "single";
                      }
                      else {
                        let themed = false;
                        for (const key of ["themeColor", "themeTint", "themeShade"]) if (await value(story, property, key) !== undefined) themed = true;
                        style.color = docxRunColor(await value(story, property, "val"), themed);
                      }
                    }
                    if (name === "fldSimple") {
                      await marker(content, "begin", style, ["1", "true", "on"].includes(await value(story, element, "fldLock") ?? ""));
                      content.instruction(await value(story, element, "instr") ?? "");
                      await marker(content, "separate");
                      if (element.open === element.end) await marker(content, "end");
                      index = element.open;
                      break;
                    }
                    if (name === "t" || name === "noBreakHyphen" || name === "softHyphen" || name === "instrText" || name === "fldChar") {
                      let painted = style;
                      if (name !== "instrText") {
                        style.characterStyle = Number(await storyRuns?.characterStyles.get(BigInt(element.name.start)) ?? 0n) || undefined;
                        const inherited = await storyRuns?.runs.get(BigInt(element.name.start));
                        if (inherited !== undefined) {
                          style.hidden = documentBlocks.preserveHiddenText ? inherited & (1n << 50n) ? true : style.hidden : undefined;
                          style.emboss = Boolean(inherited & (1n << 63n));
                          style.outline = Boolean(inherited & (1n << 62n));
                          style.caps = Boolean(inherited & 1n);
                          style.smallCaps = Boolean(inherited & 16n) && !style.caps;
                          style.bold = Boolean(inherited & 2n);
                          style.italic = Boolean(inherited & 4n);
                          const rgb = (inherited >> 17n) & 33554431n;
                          style.color = rgb ? ((Number(rgb) - 1) & 0xffffff).toString(16).padStart(6, "0") : undefined;
                        }
                        const underline = await storyRuns?.underlines.get(BigInt(element.name.start)) ?? 0n;
                        style.underline = Number((underline >> 25n) & 31n);
                        const underlineColor = underline & 33554431n;
                        style.underlineColor = underlineColor ? (Number(underlineColor) - 1).toString(16).padStart(6, "0") : undefined;
                        style.boldCs = Boolean(await storyRuns?.boldsCs.get(BigInt(element.name.start)));
                        style.italicCs = Boolean(await storyRuns?.italicsCs.get(BigInt(element.name.start)));
                        style.sizeCs = Number(await storyRuns?.sizesCs.get(BigInt(element.name.start)) ?? 0n) / 2 || undefined;
                        style.turkishCase = Boolean(await storyRuns?.turkishCase.get(BigInt(element.name.start)));
                        style.imprint = Boolean(await storyRuns?.imprints.get(BigInt(element.name.start)));
                        style.shadow = Boolean(await storyRuns?.shadows.get(BigInt(element.name.start)));
                        style.strike = await storyRuns?.doubleStrikes.get(BigInt(element.name.start)) ? "double" : Boolean((inherited ?? 0n) & (1n << 42n));
                        const borderKey = await storyRuns?.borders.get(BigInt(element.name.start)) ?? 0n;
                        style.border = unpackRunBorder(borderKey);
                        style.borderNone = borderKey === noRunBorder;
                        if (style.border?.style === "thick" || style.border?.style === "dotDotDash" || style.border?.style === "dotDash") style.border = undefined;
                        style.emphasis = Number(await storyRuns?.emphasis.get(BigInt(element.name.start)) ?? 0n) || undefined;
                        const shading = await storyRuns?.shading.get(BigInt(element.name.start)) ?? 0n;
                        style.highlight = Object.values(docxNoteHighlightColors)[Number(((inherited ?? 0n) >> 43n) & 31n) - 1]
                          ?? (shading ? Number(shading - 1n).toString(16).padStart(6, "0") : undefined);
                        const size = Number(((inherited ?? 0n) >> 5n) & 2047n) / 2;
                        if (size) style.size = size;
                        if (ruby?.size !== undefined) style.size = ruby.size;
                        style.autoKerning = Boolean((inherited ?? 0n) & 65536n);
                        const combineLayout = await storyRuns?.combineBrackets.get(BigInt(element.name.start));
                        style.combineBrackets = Object.keys(docxCombineBrackets)[Number(combineLayout ?? 1n) - 1];
                        style.combine = combineLayout !== undefined ? Boolean((inherited ?? 0n) & (1n << 51n)) : undefined;
                        style.horizontalScale = Number(((inherited ?? 0n) >> 52n) & 1023n) || undefined;
                        // Explicit zero tracking retains a layout portion; omitted tracking can coalesce.
                        const spacing = await storyRuns?.spacing.get(BigInt(element.name.start));
                        style.characterSpacing = spacing === undefined ? undefined : Number(spacing) - 2147483648;
                        const alignment = ((inherited ?? 0n) >> 48n & 3n);
                        style.baselineReset = documentBlocks.preserveTextCase && alignment === 3n || undefined;
                        const verticalAlign = alignment === 1n ? "superscript" : alignment === 2n ? "subscript" : undefined;
                        // Stored inherited positions are percentages; docxPosition consumes half-points.
                        style.position ??= -Number(await storyRuns?.positions.get(BigInt(element.name.start)) ?? 0n) * (style.size ?? 11) / 50 || undefined;
                        if (style.position !== undefined) painted = {...style, fontFamily,
                          baselineRise: docxPosition(style.position, style.size ?? 11, style.bold, style.italic, fontFamily).baselineRise};
                        else if (verticalAlign) painted = {...style, fontFamily, escapementSize: style.size ?? 11, ...docxScript(style.size ?? 11, verticalAlign, style.bold, style.italic, fontFamily, style.emphasis)};
                      }
                      if (name === "fldChar") {
                        await marker(content, await value(story, element, "fldCharType"), painted, ["1", "true", "on"].includes(await value(story, element, "fldLock") ?? ""));
                        index = element.end; break;
                      }
                      if (name === "noBreakHyphen" || name === "softHyphen") {
                        content.add(name === "softHyphen" ? "\u00ad" : "\u2011", painted);
                        index = element.end; break;
                      }
                      const add = (text: string) => name === "t" ? content.add(text, painted) : content.instruction(text);
                      const span = name === "t" ? await runText(story, element) : await retainXmlText(storage, story.xml.read(element.body), signal, false);
                      // This span is document text, so a leading FEFF is not a BOM.
                      const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
                      for await (const bytes of read(span)) add(decoder.decode(bytes, {stream: true}));
                      add(decoder.decode());
                    }
                    index = element.end; break;
                  }
                } else if (name === "bookmarkStart" || name === "bookmarkEnd") {
                  for await (const element of story.elements(index, story.count, [name], true)) {
                    const marks = new RetainedSpans(storage, signal);
                    await storyBookmarks.endpoint(story, element, index, marks, storyBookmarkStarts);
                    const bookmarks = await marks.finish();
                    if (bookmarks.size) content.parts.push({text: "", bookmarks});
                    index = element.end; break;
                  }
                } else if (["br", "cr", "tab"].includes(name)) {
                  for await (const element of story.elements(index, story.count, [name], true)) {
                    const type = await value(story, element, "type");
                    if (type && type !== "textWrapping") throw new Error(`Unsupported DOCX ${kind} break`);
                    content.add(name === "tab" ? "\t" : "\n", name === "tab" ? {...style, fontFamily} : style); index = element.end; break;
                  }
                } else {
                  for await (const element of story.elements(index, story.count, [name], true)) {
                    if (!table.open(name, await value(story, element, "w"), await value(story, element, "type")) && !["hdr", "ftr", "p", "r", "bookmarkStart", "bookmarkEnd", "proofErr"].includes(name))
                      throw new Error(`Unsupported DOCX ${kind} content: ${name}`);
                    break;
                  }
                  let opening = index;
                  while (++opening < story.count && (await story.token(opening)).kind !== "start-end") { /* Paragraph attributes. */ }
                  if ((await story.token(opening)).empty) {
                    if (name === "p") content.endLine();
                    table.close(name);
                  }
                }
              }
              if (!root) throw new Error(`Invalid DOCX ${kind} part`);
            } finally { await story.xml.close(); }
            lines.finish();
            if (storyVariables) {
              // Writer saves ODT presentations after the final SET. PDF keeps the
              // first occurrence positional; later occurrences see that final value.
              const present = async (parts: typeof lines.parts): Promise<void> => {
                for (const part of parts) {
                  signal.throwIfAborted();
                  if ("row" in part) for (const cell of part.row) await present(cell.parts);
                  else if ("text" in part && part.reference !== undefined) {
                    const value = (await storyVariables.get(await literal(part.reference)))!;
                    const presentation = new TextDecoder().decode(await storage.read(value.position, value.size));
                    if (pdf) part.repeatedReference = presentation;
                    else part.text = presentation;
                  }
                }
              };
              await present(lines.parts);
            }
            selected[kind] = lines.parts;
            if (pdf) {
              const references = (parts: typeof lines.parts): boolean => parts.some(part => "row" in part
                ? part.row.some(cell => references(cell.parts)) : "text" in part && !!part.styleReference);
              documentBlocks.hasStoryStyleReferences ||= references(lines.parts);
              const retainedPath = await literal(path!);
              paths[`${kind}:${variant}`] = retainedPath;
              const assigned = kind === "footer" ? await footerOrder?.anchors.get(retainedPath) : undefined;
              const anchor = kind === "header" ? headerAnchor : footerOrder
                ? assigned ? Number(new TextDecoder().decode(await storage.read(assigned.position, assigned.size))) : undefined : xml.count;
              if (anchor !== undefined) await schedule(anchor, kind, variant, retainedPath);
              if (kind === "footer") {
                const inspect = (parts: typeof lines.parts): boolean => parts.some(part => "row" in part
                  ? part.row.some(cell => inspect(cell.parts)) : "text" in part && !!part.sequence && !part.formulaFromCache);
                hasFooterSequences ||= inspect(lines.parts);
              }
            }
            selected[`${kind}Present`] = true;
          }
          // Editable output retains authored font names without PDF glyph shaping.
          if (!pdf) for (const page of [1, 2, 3]) docxStoryLayout(documentBlocks.pageSize.width, documentBlocks.pageSize.height, stories, page, 1, page, undefined, page, "decimal", signal, retainedStoryWidth);
          if (pdf) for (const [key, path] of Object.entries(paths))
            await storyPaths.set(await literal(`${storyIndex}:${key}`), path);
          await documentBlocks.setSectionStories(storyIndex++, stories);
        }
        if (pdf) {
          const evaluateAt = async (anchor: number) => {
            for (const [kindIndex, kind] of (["header", "footer"] as const).entries()) {
              let event = await eventHeads.get(BigInt(anchor * 4 + kindIndex * 2));
              if (!event) continue;
              await evaluateBodySequences(anchor);
              while (event) {
                signal.throwIfAborted();
                const index = Number(await events.get(event + 1n));
                const variant = ["default", "first", "even"][Number(await events.get(event + 2n))] as "default" | "first" | "even";
                const path = new TextDecoder().decode(await storage.read(Number(await events.get(event + 3n)), Number(await events.get(event + 4n))));
                const retained = (await documentBlocks.sectionStories(index))!;
                const selected = variant === "default" ? retained : retained[variant];
                if (selected) await evaluateStorySequences(selected[kind], path);
                await documentBlocks.setSectionStories(index, retained);
                event = await events.get(event);
              }
            }
          };
          for await (const paragraph of xml.elements(0, xml.count, ["p"], true)) await evaluateAt(paragraph.end + 1);
          await evaluateAt(xml.count);
          await evaluateBodySequences(xml.count);
          // Re-parsed/inherited variants reuse the authored occurrence assignment.
          for (let index = 0; index < storyIndex; index++) {
            const retained = (await documentBlocks.sectionStories(index))!;
            for (const kind of ["header", "footer"] as const) for (const variant of ["default", "first", "even"] as const) {
              const path = await storyPaths.get(await literal(`${index}:${kind}:${variant}`));
              const selected = variant === "default" ? retained : retained[variant];
              if (selected && path) await evaluateStorySequences(selected[kind], new TextDecoder().decode(await storage.read(path.position, path.size)), true);
            }
            for (const page of [1, 2, 3]) docxStoryLayout(documentBlocks.pageSize.width, documentBlocks.pageSize.height, retained, page, 1, page, undefined, page, "decimal", signal);
            await documentBlocks.setSectionStories(index, retained);
          }
          if (hasFooterSequences) {
            bodyEnds = new IntegerTable(storage); rowEnds = new IntegerTable(storage);
            documentBlocks.resolveFooterSequences = async pages => {
              const anchors = new SpanMap(storage, signal);
              let changed = !footerOrder, count = 0;
              for await (const {block, row, section, sectionPage, page} of pages) {
                const retained = (await documentBlocks.sectionStories(section))!;
                const variant = sectionPage === 1 && retained.titlePage !== false && retained.first ? "first" : page % 2 === 0 && retained.even ? "even" : "default";
                const path = await storyPaths.get(await literal(`${section}:footer:${variant}`));
                if (!path || await anchors.get(path)) continue;
                const body = await bodyEnds!.get(BigInt(block));
                const end = row < 0 ? body : body === undefined ? undefined : await rowEnds!.get(body + BigInt(row));
                if (!end) continue;
                await anchors.set(path, await literal(String(end)));
                count++;
                const previous = await footerOrder?.anchors.get(path);
                changed ||= !previous || Number(new TextDecoder().decode(await storage.read(previous.position, previous.size))) !== Number(end);
              }
              if (!changed && count === footerOrder?.count) return undefined;
              signal.throwIfAborted();
              if ((footerOrder?.pass ?? 0) >= 16) throw new Error("DOCX footer sequence pagination did not converge");
              const text = new RetainedOfficeBlocks(storage, signal);
              await retainDocxText(storage, source, context, separator, markup, text, paragraphPictures, footnoteNumbers, defaultCompatibilityMode, pdf, {anchors, count, pass: (footerOrder?.pass ?? 0) + 1}, notePageCount, bookmarkPages);
              return {text, snapshot: text.snapshot()};
            };
          }
        }
        documentBlocks.stories = await documentBlocks.sectionStories(0) ?? stories;
      }
      if (hasColumns) {
        for await (const element of xml.elements(0, xml.count, [...(hasExplicitColumns ? ["tbl"] : []), "tblpPr", "drawing", "pict", "object", "footnoteReference", "endnoteReference", "framePr", "bidi", "textDirection", "vAlign", "type", "br"], true)) {
          const name = await xml.name(element.name);
          if (hasExplicitColumns && ["tbl", "drawing", "footnoteReference", "endnoteReference"].includes(name))
            throw new Error(`Unsupported DOCX explicit columns: ${name}`);
          if (name === "drawing") {
            let inline = 0, blips = 0;
            for (let index = element.open + 1; index < element.end; index++) {
              const token = await xml.token(index);
              if (token.kind === "start-name") validateDocxColumnImageElement(await xml.name(token.range));
            }
            for await (const child of xml.elements(element.open + 1, element.end, ["inline", "blip"], true, true)) {
              const childName = await xml.name(child.name);
              if (childName === "inline") inline++;
              if (childName === "blip" && await value(xml, child, "embed")) blips++;
            }
            if (inline === 1 && blips === 1) continue;
          }
          if (sectionCount === 1 && element.open === sectionBidi) continue;
          validateDocxColumnElement(name, await value(xml, element, name === "br" ? "type" : "val"));
        }
      }
      for (const kind of ["footnote", "endnote"] as const) {
        let referenceCount = 0, resolvedNotes = 0, defaultNoteStart = 1;
        let defaultNoteRestart = "continuous";
        let defaultNoteFormat = kind === "endnote" ? "lowerRoman" : "decimal";
        for await (const ignored of xml.elements(0, xml.count, [`${kind}Reference`], true)) referenceCount++;
        if (!referenceCount) continue;
        remainingNotes += referenceCount;
        if (kind === "footnote" && sectionCount > 1) throw new Error(`Unsupported DOCX ${kind}s in multiple sections`);
        const validateSettings = async (owner: OfficeXml) => {
          for await (const properties of owner.elements(0, owner.count, [`${kind}Pr`], true)) {
            for (let index = properties.open + 1; index < properties.end; index++) {
              const token = await owner.token(index);
              if (token.kind !== "start-name") continue;
              const name = await owner.name(token.range);
              for await (const child of owner.elements(index, properties.end, [name], true)) {
                const setting = await value(owner, child, "val");
                validateNoteSetting(name, setting, kind);
                if (owner !== xml) {
                  if (name === "pos") defaultEndnotePosition = setting!;
                  if (name === "numStart") defaultNoteStart = Number(setting);
                  // Unnumbered endnotes apply only through section properties.
                  if (name === "numFmt" && setting !== "none") defaultNoteFormat = setting!;
                  if (name === "numRestart") defaultNoteRestart = setting!;
                }
                index = child.end; break;
              }
            }
          }
        };
        await validateSettings(xml);
        const settings = await names.get(await literal("word/settings.xml"));
        if (settings) { const owner = await open(settings); try { await validateSettings(owner); } finally { await owner.xml.close(); } }
        const {part, path} = await notePart(kind);
        const noteLinks = new SpanMap(storage, signal), noteImages = new SpanMap(storage, signal);
        const relPath = path!.slice(0, path!.lastIndexOf("/") + 1) + "_rels/" + path!.slice(path!.lastIndexOf("/") + 1) + ".rels";
        const relPart = await names.get(await literal(relPath));
        if (relPart) {
          const linkRels = await open(relPart);
          try {
            for await (const rel of linkRels.elements(0, linkRels.count, ["Relationship"], true)) {
              if (pdf && (await value(linkRels, rel, "Type"))?.endsWith("/image")) {
                const id = await linkRels.attribute(rel, "Id");
                const target = docxStoryTarget("image", await value(linkRels, rel, "Type"), await value(linkRels, rel, "Target"), await value(linkRels, rel, "TargetMode"), path);
                if (!id) throw new Error(`Missing DOCX ${kind} image relationship id`);
                const key = await retain(linkRels.xml.value(id, true));
                if (await noteImages.get(key)) throw new Error(`Invalid duplicate DOCX ${kind} image relationship`);
                await noteImages.set(key, await literal(target));
                continue;
              }
              if (await value(linkRels, rel, "TargetMode") !== "External" || !(await value(linkRels, rel, "Type"))?.endsWith("/hyperlink")) continue;
              const id = await linkRels.attribute(rel, "Id"), target = await linkRels.attribute(rel, "Target");
              if (id && target) await noteLinks.set(await retain(linkRels.xml.value(id, true)), await hyperlink(linkRels.xml.value(target, true)));
            }
          } finally { await linkRels.xml.close(); }
        }
        const tableCells = new IntegerTable(storage);
        const noteParagraphs = new SpanMap(storage, signal), noteBookmarks = new SpanMap(storage, signal), noteTables = new SpanMap(storage, signal);
        const tableElements = new IntegerTable(storage);
        const notes = new SpanMap(storage, signal), noteStyles = new SpanMap(storage, signal), used = new SpanMap(storage, signal), noteXml = await open(part, !documentBlocks.preserveHiddenText);
        let noteFonts: Awaited<ReturnType<typeof retainDocxFonts>>, noteRuns: Awaited<ReturnType<typeof retainDocxRunProperties>>;
        const labelComplexStyles = new SpanMap(storage, signal);
        const labelRuns = new IntegerTable(storage), labelFamilies = new IntegerTable(storage), labelDoubleStrikes = new IntegerTable(storage);
        let noteProperties: Awaited<ReturnType<typeof retainDocxParagraphProperties>> | undefined;
        try {
          const styleXml = styles ? await open(styles) : undefined;
          try {
            const themeXml = fontTheme ? await open(fontTheme) : undefined;
            try {
              noteFonts = await retainDocxFonts(noteXml, styleXml, storage, context, themeXml, undefined, undefined, eastAsiaThemeLanguage, complexThemeLanguage, pdf);
              noteRuns = await retainDocxRunProperties(noteXml, styleXml, storage, context, true, pdf);
              if (documentBlocks.preserveTextCase && noteRuns) await storyCharacterStyles.add(noteRuns.characterStyleDefinitions);
              noteProperties = await retainDocxParagraphProperties(noteXml, styleXml, storage, context, pdf);
            }
            finally { await themeXml?.xml.close(); }
          } finally { await styleXml?.xml.close(); }
          const dedicatedColor = (noteRuns?.noteLabelFonts[kind].active ?? 0n) & (33554431n << 17n);
          const dedicatedSize = (noteRuns?.noteLabelFonts[kind].active ?? 0n) & (2047n << 5n);
          let root = false;
          for await (const ignored of noteXml.elements(0, noteXml.count, [`${kind}s`], true)) { root = true; break; }
          if (!root) throw new Error(`Invalid DOCX ${kind}s part`);
          for await (const note of noteXml.elements(0, noteXml.count, [kind], true)) {
            if (["separator", "continuationSeparator", "continuationNotice"].includes(await value(noteXml, note, "type") ?? "")) continue;
            const id = await value(noteXml, note, "id"), key = await literal(id ?? "");
            if (!id || await notes.get(key)) throw new Error(`Invalid duplicate DOCX ${kind} id`);
            if (documentBlocks.preserveTextCase && !pdf || kind === "endnote" && pdf) {
              const tables = await retainDocxNoteTables(noteXml, note, storage, signal, tableElements, documentBlocks.pageSize.width - (documentBlocks.pageSize.margins?.left ?? 72) - (documentBlocks.pageSize.margins?.right ?? 72));
              if (tables.size) await noteTables.set(key, tables);
            }
            const content = new RetainedSpans(storage, signal), styles = new RetainedSpans(storage, signal), paragraphs = new RetainedSpans(storage, signal);
            const noteMarks = new RetainedSpans(storage, signal), noteStarts = new SpanMap(storage, signal);
            const noteRanges = new RetainedDocxBookmarks(storage, signal);
            let field: {instruction: string; result: boolean; emitted: boolean; simple?: OfficeElement} | undefined;
            let footnoteTableEnd = -1;
            let markers = 0, length = 0, family = 0, labelRun = 0n, labelFamily = 0, labelDoubleStrike = false;
            let labelComplex: Pick<DocxStoryStyle, "fontFamilyCs" | "sizeCs" | "boldCs" | "italicCs"> = {};
            let runPropertiesEnd = -1, hyperlinkEnd = -1;
            let noteHref: SofficeSnapshot | undefined;
            let directHidden: boolean | undefined;
            let directColor = false, directSize = false;
            let ruby: DocxRuby | undefined, annotationSize: number | undefined, baseSize: number | undefined;
            let generatedMarker = -1, runPosition: number | undefined, fontFamilyCs: string | undefined;
            let rubyRun: {family: number; runPosition: number | undefined; fontFamilyCs: string | undefined} | undefined;
            const paragraph = (await noteXml.elements(note.open + 1, note.end, ["p"], true).next()).value;
            if (!paragraph) throw new Error(`Invalid DOCX ${kind} marker`);
            // The internal reference supplies label formatting, not its text position.
            // Insert after first-paragraph properties, before any authored note text.
            generatedMarker = paragraph.open === paragraph.end ? paragraph.first : paragraph.end;
            const paragraphPropertiesEnd = (await noteXml.elements(paragraph.open + 1, paragraph.end, ["pPr"]).next()).value?.end ?? paragraph.open;
            for await (const element of noteXml.elements(paragraphPropertiesEnd + 1, paragraph.end, ["t", "tab", "cr", "br", "noBreakHyphen", "softHyphen", `${kind}Ref`], true)) {
              if (await noteXml.name(element.name) === "br" && await value(noteXml, element, "type") === "page") continue;
              generatedMarker = element.first; break;
            }
            if ((await noteXml.elements(note.open + 1, note.end, [`${kind}Ref`], true).next()).done) {
              labelRun = await noteRuns?.paragraphStyles.get(BigInt(paragraph.name.start)) ?? 0n;
              if (dedicatedColor) labelRun = (labelRun & ~(33554431n << 17n)) | dedicatedColor;
              if (dedicatedSize) labelRun = (labelRun & ~(2047n << 5n)) | dedicatedSize;
              labelDoubleStrike = Boolean(await noteRuns?.doubleStrikes.get(BigInt(paragraph.name.start)));
              const csPosition = Number(await noteFonts?.runsCs.get(BigInt(paragraph.first * 2)) ?? 0n);
              const csLength = Number(await noteFonts?.runsCs.get(BigInt(paragraph.first * 2 + 1)) ?? 0n);
              labelComplex = {fontFamilyCs: csLength ? new TextDecoder().decode(await storage.read(csPosition, csLength)) : undefined,
                sizeCs: Number(await noteRuns?.sizesCs.get(BigInt(paragraph.name.start)) ?? 0n) / 2 || undefined,
                boldCs: Boolean(await noteRuns?.boldsCs.get(BigInt(paragraph.name.start))),
                italicCs: Boolean(await noteRuns?.italicsCs.get(BigInt(paragraph.name.start)))};
              const fontPosition = Number(await noteFonts?.paragraphStyles.get(BigInt(paragraph.first * 3 + 1)) ?? 0n);
              const fontLength = Number(await noteFonts?.paragraphStyles.get(BigInt(paragraph.first * 3 + 2)) ?? 0n);
              if (fontLength) labelFamily = docxFontFamilies.indexOf(docxRunFont(new TextDecoder().decode(await storage.read(fontPosition, fontLength)))!) + 1;
              labelFamily = Number(await noteFonts?.noteLabels.get(BigInt(paragraph.first)) ?? labelFamily);
            }
            for (let index = note.open + 1; index < note.end; index++) {
              if (index > hyperlinkEnd) noteHref = undefined;
              if (kind === "endnote" && index === generatedMarker) { await content.add(await literal("\0")); length++; }
              const token = await noteXml.token(index);
              const simpleEnd = field?.simple?.end === index;
              if (token.kind === "end-name" && await noteXml.name(token.range) === "ruby") {
                ruby = undefined;
                if (rubyRun) ({family, runPosition, fontFamilyCs} = rubyRun);
                rubyRun = undefined;
              }
              if (token.kind === "end-name" && await noteXml.name(token.range) === "p") { await content.add(await literal("\x1e")); length++; }
              if (token.kind !== "start-name" && !simpleEnd) continue;
              const name = await noteXml.name(token.range);
              const tableElement = await tableElements.get(BigInt(index));
              if (tableElement !== undefined) {index = Number(tableElement); continue;}
              if (name === "rPr") runPropertiesEnd = (await noteXml.elements(index, note.end, ["rPr"], true).next()).value!.end;
              for await (const element of simpleEnd ? [field!.simple!] : noteXml.elements(index, note.end, [name], true, name !== "t" && name !== "tabs" && name !== "hyperlink" && name !== "drawing" && name !== "tbl" && name !== "fldSimple" && name !== "instrText")) {
                let pageField: ReturnType<typeof docxPageInstruction>;
                if ((pdf || documentBlocks.preserveTextCase) && ["fldSimple", "fldChar", "instrText"].includes(name)) {
                  const type = simpleEnd ? "end" : name === "fldSimple" ? "begin" : name === "fldChar" ? await value(noteXml, element, "fldCharType") : "instruction";
                  if (type === "begin" && !field) {
                    field = {instruction: name === "fldSimple" ? await value(noteXml, element, "instr") ?? "" : "", result: name === "fldSimple", emitted: false,
                      ...(name === "fldSimple" ? {simple: element} : {})};
                    if (field.simple) {
                      const parsed = docxPageInstruction(field.instruction);
                      if (!parsed) throw new Error(`Unsupported DOCX ${kind} field`);
                      if (element.open === element.end) {pageField = parsed; field = undefined;}
                    }
                  } else if (type === "instruction" && field && !field.result) {
                    if (element.body.length > 1024) throw new Error(`Invalid DOCX ${kind} field instruction`);
                    const instruction = await retain(noteXml.xml.value(element.body, false));
                    field.instruction += new TextDecoder().decode(await storage.read(instruction.position, instruction.size));
                    if (field.instruction.length > 256) throw new Error(`Invalid DOCX ${kind} field instruction`);
                  } else if (type === "separate" && field && !field.result) {
                    if (!docxPageInstruction(field.instruction)) throw new Error(`Unsupported DOCX ${kind} field`);
                    field.result = true;
                  } else if (type === "end" && field) {
                    const parsed = docxPageInstruction(field.instruction);
                    if (!parsed) throw new Error(`Unsupported DOCX ${kind} field`);
                    if (!field.emitted) pageField = parsed;
                    field = undefined;
                  } else throw new Error(`Invalid or nested DOCX ${kind} field`);
                  if (!pageField) {index = name === "fldSimple" && !simpleEnd ? element.open : element.end; break;}
                }
                const setting = await value(noteXml, element, name === "br" ? "type" : "val");
                if (name === "tbl" && kind === "footnote" && pdf) {
                  const width = documentBlocks.pageSize.width - (documentBlocks.pageSize.margins?.left ?? 90) - (documentBlocks.pageSize.margins?.right ?? 90);
                  await retainFootnoteTable(noteXml, element, storage, signal, width, tableCells);
                  footnoteTableEnd = element.end; index = element.open; break;
                }
                if (index < footnoteTableEnd && ["tblPr", "tblGrid", "tcPr", "tr", "tc"].includes(name)) {
                  index = ["tblPr", "tblGrid", "tcPr"].includes(name)
                    ? (await noteXml.elements(index, footnoteTableEnd, [name], true).next()).value!.end : element.open;
                  break;
                }
                if (name === "hyperlink") {
                  const id = await noteXml.attribute(element, "id");
                  noteHref = id ? await noteLinks.get(await retain(noteXml.xml.value(id, true))) : undefined;
                  const anchor = !id && (pdf || documentBlocks.preserveTextCase) ? await noteXml.attribute(element, "anchor") : undefined;
                  if (anchor?.length) noteHref = await retain((async function* () {
                    yield encoder.encode("#");
                    yield* noteXml.xml.value(anchor, true);
                  })());
                  if (!noteHref) throw new Error(`Unsupported DOCX ${kind} hyperlink: expected external relationship`);
                  hyperlinkEnd = element.end;
                  index = element.open;
                  break;
                }
                if (name === "bookmarkStart" || name === "bookmarkEnd") {
                  await noteRanges.endpoint(noteXml, element, length, noteMarks, noteStarts);
                  index = element.end; break;
                }
                if (name === "drawing" && (pdf ? kind === "endnote" : documentBlocks.preserveTextCase)) {
                  let inline = 0, blips = 0, width = 432, height = 226.8, id: string | undefined;
                  const margins = {left: docxDefaultInlineDistance, right: docxDefaultInlineDistance};
                  for await (const item of noteXml.elements(element.open + 1, element.end, ["inline", "anchor", "blip", "extent", "xfrm", "srcRect", "fillRect", "tile"], true, true)) {
                    const name = await noteXml.name(item.name);
                    if (name === "inline") {
                      inline++;
                      if (await noteXml.attribute(item, "distL")) margins.left = 0;
                      if (await noteXml.attribute(item, "distR")) margins.right = 0;
                    }
                    if (name === "blip") {
                      blips++; id = await value(noteXml, item, "embed");
                      const blip = (await noteXml.elements(item.first, element.end, ["blip"], true).next()).value!;
                      for (let child = blip.open + 1; child < blip.end; child++)
                        if ((await noteXml.token(child)).kind === "start-name") throw new Error(`Unsupported DOCX ${kind} image effect`);
                    }
                    if (name === "extent") {
                      width = docxImageDimension(await value(noteXml, item, "cx"), 432);
                      height = docxImageDimension(await value(noteXml, item, "cy"), 226.8);
                    }
                    const attributes: Record<string, string | undefined> = {};
                    for (const key of name === "xfrm" ? ["rot", "flipH", "flipV"] : ["l", "t", "r", "b"])
                      attributes[key] = await value(noteXml, item, key);
                    validateDocxStoryImageElement(name, key => attributes[key]);
                  }
                  if (inline !== 1 || blips !== 1) throw new Error(`Unsupported DOCX ${kind} image: expected one inline picture`);
                  if (!id || !relPart) throw new Error(`Missing DOCX ${kind} image relationship`);
                  const imageRels = await open(relPart);
                  let target: string | undefined;
                  try {
                    for await (const rel of imageRels.elements(0, imageRels.count, ["Relationship"], true)) {
                      if (await value(imageRels, rel, "Id") !== id) continue;
                      if (target) throw new Error(`Invalid duplicate DOCX ${kind} image relationship`);
                      target = docxStoryTarget("image", await value(imageRels, rel, "Type"), await value(imageRels, rel, "Target"), await value(imageRels, rel, "TargetMode"), path);
                    }
                  } finally { await imageRels.xml.close(); }
                  const media = target ? await names.get(await literal(target)) : undefined;
                  if (!media) throw new Error(`Missing referenced DOCX ${kind} image`);
                  // Use the same retained image run as body pictures. Its marker keeps
                  // the authored position, including paragraphs containing only a picture.
                  const image = await literal(JSON.stringify({...media, width, height, margins}));
                  const span = await literal("\ufffc"), bytes = new Uint8Array(120), view = new DataView(bytes.buffer);
                  view.setFloat64(0, length); view.setFloat64(8, span.size);
                  view.setFloat64(48, image.position); view.setFloat64(56, image.size); bytes[88] = 3;
                  await styles.add({position: await storage.append(bytes), size: bytes.length});
                  await content.add(span); length += span.size;
                  index = element.end; break;
                }
                if (name === "drawing" && pdf) {
                  let inline = 0, blips = 0, width = 432, height = 226.8, id: string | undefined;
                  let margins: RetainedImage["margins"];
                  for (let at = element.open + 1; at < element.end; at++) {
                    const token = await noteXml.token(at);
                    if (token.kind !== "start-name") continue;
                    const name = await noteXml.name(token.range);
                    const item = (await noteXml.elements(at, element.end, [name], true, true).next()).value!;
                    const attributes: Record<string, string | undefined> = {};
                    for (const key of ["rot", "flipH", "flipV", "l", "t", "r", "b", "prst"]) attributes[key] = await value(noteXml, item, key);
                    validateNotePictureElement(name, attributes);
                    if (name === "inline") {inline++; margins = {left: await noteXml.attribute(item, "distL") ? 0 : docxDefaultInlineDistance, right: await noteXml.attribute(item, "distR") ? 0 : docxDefaultInlineDistance};}
                    if (name === "blip") {blips++; id = await value(noteXml, item, "embed");}
                    if (name === "extent") {width = docxImageDimension(await value(noteXml, item, "cx"), width); height = docxImageDimension(await value(noteXml, item, "cy"), height);}
                  }
                  if (inline !== 1 || blips !== 1 || !id) throw new Error(`Unsupported DOCX ${kind} picture: expected one inline picture`);
                  const target = await noteImages.get(await literal(id)), media = target ? await names.get(target) : undefined;
                  if (!media) throw new Error(`Missing referenced DOCX ${kind} image`);
                  const signature = await storage.read(media.position, Math.min(media.size, 8));
                  if (![137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => signature[index] === byte)) throw new Error(`Unsupported DOCX ${kind} picture: expected PNG`);
                  const image = {...media, width, height, margins};
                  const payload = await literal(JSON.stringify(kind === "endnote" ? image : {image}));
                  const placeholder = await literal(kind === "endnote" ? "\ufffc" : "\0");
                  const bytes = new Uint8Array(120), view = new DataView(bytes.buffer);
                  view.setFloat64(0, length); view.setFloat64(8, placeholder.size); view.setFloat64(48, payload.position); view.setFloat64(56, payload.size);
                  if (kind === "endnote") bytes[88] = 3; else bytes[118] = 2;
                  await styles.add({position: await storage.append(bytes), size: bytes.length});
                  await content.add(placeholder); length += placeholder.size;
                  index = element.end; break;
                }
                if (!pageField && (name !== "vanish" || !documentBlocks.preserveHiddenText)) validateNoteElement(name, kind, setting);
                if (name === "ruby") {
                  if (ruby) throw new Error("Unsupported nested DOCX ruby");
                  ruby = {id: element.first, annotation: false, alignment: "center"};
                  rubyRun = {family, runPosition, fontFamilyCs};
                  annotationSize = baseSize = undefined;
                }
                if (ruby) {
                  if (name === "rubyAlign") ruby.alignment = docxRubyAlignment(setting);
                  if (name === "hps") annotationSize = docxRunSize(setting ?? "");
                  if (name === "hpsBaseText") baseSize = docxRunSize(setting ?? "");
                  if (name === "rt" || name === "rubyBase") ruby = {...ruby, annotation: name === "rt", size: name === "rt" ? annotationSize : baseSize};
                }
                if (name === "tabs") { index = element.end; break; }
                if (name === "p" && (await noteXml.token(element.open)).empty) { await content.add(await literal("\x1e")); length++; }
                if (kind === "footnote" && name === "spacing") for (let attribute = element.first + 1; attribute < element.open; attribute++) {
                  const token = await noteXml.token(attribute);
                  if (token.kind === "attribute-name" && !(index < runPropertiesEnd ? ["val"] : ["before", "after", "line", "lineRule"]).includes(await noteXml.name(token.range)))
                    validateNoteElement(`spacing:${await noteXml.name(token.range)}`, kind);
                }
                if (name === "p" && noteProperties) {
                  const bytes = new Uint8Array(104), view = new DataView(bytes.buffer);
                  view.setBigUint64(72, await noteRuns?.runs.get(BigInt(element.name.start)) ?? 0n);
                  bytes[80] = Number(await noteFonts?.runs.get(BigInt(element.first * 3)) ?? 0n);
                  bytes[81] = Number(await noteProperties.directions.get(BigInt(element.first)) ?? 0n);
                  view.setFloat64(88, Number(await noteFonts?.runs.get(BigInt(element.first * 3 + 1)) ?? 0n));
                  view.setFloat64(96, Number(await noteFonts?.runs.get(BigInt(element.first * 3 + 2)) ?? 0n));
                  view.setFloat64(64, Number(await noteProperties.tabStops.get(BigInt(element.first)) ?? -1n));
                  const indent = await noteProperties.indents.get(BigInt(element.first));
                  if (indent !== undefined) bytes.set(await storage.read(Number(indent), 24), 40);
                  view.setFloat64(32, Number(await noteProperties.alignments.get(BigInt(element.first)) ?? 0n));
                  for (let field = 0; field < 4; field++) view.setFloat64(field * 8, Number(await noteProperties.spacing.get(BigInt(element.first * 4 + field))));
                  const cell = await tableCells.get(BigInt(element.first * 2));
                  if (cell !== undefined) {
                    // PDF cell descriptors use the source-font slots needed only by editable exports.
                    bytes[82] = 1;
                    view.setFloat64(88, Number(cell));
                    view.setFloat64(96, Number(await tableCells.get(BigInt(element.first * 2 + 1))));
                  }
                  await paragraphs.add({position: await storage.append(bytes), size: bytes.length});
                }
                // XML cannot contain these control bytes: retain authored breaks in bounded storage.
                if (kind === "endnote" && (name === "br" && setting === "page" || name === "pageBreakBefore" && [undefined, "1", "true", "on"].includes(setting))) {
                  await content.add(await literal(name === "br" ? "\f" : "\v")); length++;
                }
                if (name === "r") {
                  family = Number(await noteFonts?.runs.get(BigInt(element.first * 3)) ?? 0n);
                  runPosition = undefined; directHidden = undefined; directColor = false; directSize = false;
                  const position = Number(await noteFonts?.runsCs.get(BigInt(element.first * 2)) ?? 0n);
                  const size = Number(await noteFonts?.runsCs.get(BigInt(element.first * 2 + 1)) ?? 0n);
                  fontFamilyCs = size ? new TextDecoder().decode(await storage.read(position, size)) : undefined;
                }
                if (name === "color" && index < runPropertiesEnd) directColor = true;
                if (name === "sz" && index < runPropertiesEnd) directSize = true;
                if (name === "position") runPosition = docxRunPosition(setting ?? "");
                if (name === "vanish") directHidden = !["0", "false", "off"].includes(setting ?? "");
                const properties = await noteRuns?.runs.get(BigInt(element.name.start)) ?? 0n;
                const shading = await noteRuns?.shading.get(BigInt(element.name.start)) ?? 0n;
                const highlight = Object.values(docxNoteHighlightColors)[Number((properties >> 43n) & 31n) - 1]
                  ?? (shading ? Number(shading - 1n).toString(16).padStart(6, "0") : undefined);
                const halfPoints = Number((properties >> 5n) & 2047n);
                if (name === `${kind}Ref`) {
                  markers++; labelRun = properties; labelFamily = Number(await noteFonts?.noteLabels.get(BigInt(element.first)) ?? family); labelDoubleStrike = Boolean(await noteRuns?.doubleStrikes.get(BigInt(element.name.start)));
                  // An automatic superscript placeholder uses the note paragraph's label size.
                  if (kind === "endnote" && !dedicatedSize && (properties >> 48n & 3n) === 1n)
                    labelRun = (labelRun & ~(2047n << 5n)) | ((await noteRuns?.paragraphStyles.get(BigInt(paragraph.name.start)) ?? 0n) & (2047n << 5n));
                  if (dedicatedColor && !directColor) labelRun = (labelRun & ~(33554431n << 17n)) | dedicatedColor;
                  if (dedicatedSize && !directSize) labelRun = (labelRun & ~(2047n << 5n)) | dedicatedSize;
                  labelComplex = {fontFamilyCs, sizeCs: Number(await noteRuns?.sizesCs.get(BigInt(element.name.start)) ?? 0n) / 2 || undefined,
                    boldCs: Boolean(await noteRuns?.boldsCs.get(BigInt(element.name.start))),
                    italicCs: Boolean(await noteRuns?.italicsCs.get(BigInt(element.name.start)))};
                }
                if (pageField || name === "t" || name === "noBreakHyphen" || name === "softHyphen" || name === "tab" || name === "cr" || name === "br" && setting !== "page") {
                  if (field) {
                    if (!field.result || field.emitted) {index = element.end; break;}
                    pageField = docxPageInstruction(field.instruction);
                    field.emitted = true;
                  }
                  const turkishCase = Boolean(await noteRuns?.turkishCase.get(BigInt(element.name.start)));
                  let span = pageField ? await literal("1") : name === "t" ? await runText(noteXml, element) : name === "noBreakHyphen" ? await literal("\u2011") : name === "softHyphen" ? await literal("\u00ad") : name === "tab" ? tab : newline;
                  if (name === "t") {
                    const property = await noteRuns?.italicsCs.get(BigInt(element.name.start)) ? "iCs"
                      : await noteRuns?.boldsCs.get(BigInt(element.name.start)) ? "bCs"
                        : await noteRuns?.sizesCs.get(BigInt(element.name.start)) ? "szCs" : undefined;
                    // Validate active complex properties against note shaping support.
                    if (property) {
                      const decoder = new TextDecoder();
                      for await (const bytes of read(span)) validateNoteComplexProperty(decoder.decode(bytes, {stream: true}), kind, property);
                    }
                  }
                  if (name === "t" && properties & 1n) {
                    const source = span, decoder = new TextDecoder("utf-8", {ignoreBOM: true});
                    span = await retain((async function* () {
                      for await (const bytes of read(source)) yield encoder.encode(docxDisplayUppercase(decoder.decode(bytes, {stream: true}), turkishCase));
                      yield encoder.encode(docxDisplayUppercase(decoder.decode(), turkishCase));
                    })());
                  }
                  const bytes = new Uint8Array(120), view = new DataView(bytes.buffer);
                  // Note runs share the body field representation and ODT writer.
                  if (pageField) bytes[91] = (pageField.field === "NUMPAGES" ? 2 : 1) | ((pageField.numberFormat ? docxPageNumberFormats.indexOf(pageField.numberFormat) + 1 : 0) << 2);
                  view.setFloat64(32, noteHref?.position ?? 0); view.setFloat64(40, noteHref?.size ?? 0);
                  const underline = await noteRuns?.underlines.get(BigInt(element.name.start)) ?? 0n;
                  view.setUint32(92, Number(underline & 33554431n));
                  view.setFloat64(0, length); view.setFloat64(8, span.size); view.setFloat64(16, Number(Boolean(properties & 2n))); view.setFloat64(24, Number(Boolean(properties & 4n))); view.setFloat64(72, ruby?.size ?? halfPoints / 2); bytes[89] = family; bytes[87] = Number((underline >> 25n) & 31n);
                  bytes[86] = await noteRuns?.doubleStrikes.get(BigInt(element.name.start)) ? 2 : Number(Boolean(properties & (1n << 42n)));
                  bytes[86]! |= Number(Boolean(properties & 65536n)) << 7;
                  bytes[90] = Number(Boolean(properties & 16n) && !(properties & 1n));
                  if (bytes[90] && turkishCase) bytes[88]! |= 128;
                  const rotation = await noteRuns?.rotations.get(BigInt(element.name.start));
                  bytes[119] = Number(Boolean(properties & (1n << 63n))) | (rotation === 2n ? 16 : 0);
                  if (properties & (1n << 51n)) bytes[119]! |= 32;
                  view.setUint16(116, Number((properties >> 52n) & 1023n));
                  bytes[118] = Number(Boolean(properties & (1n << 62n))) | Number(await noteRuns?.shadows.get(BigInt(element.name.start)) ?? 0n) << 2 | Number(await noteRuns?.imprints.get(BigInt(element.name.start)) ?? 0n) << 3 | Number(await noteRuns?.emphasis.get(BigInt(element.name.start)) ?? 0n) << 4;
                  view.setInt32(112, Number(await noteRuns?.spacing.get(BigInt(element.name.start)) ?? 2147483648n) - 2147483648);
                  const alignment = (properties >> 48n & 3n);
                  if (runPosition !== undefined) {
                    view.setFloat64(72, halfPoints / 2 || (kind === "endnote" ? 12 : 11));
                    view.setFloat64(64, runPosition); bytes[88]! |= 64;
                  } else if (alignment === 1n || alignment === 2n) {
                    if (kind === "endnote") {
                      // Keep automatic scripts in source units for ordinary paragraph layout.
                      view.setFloat64(72, halfPoints / 2 || 12);
                      view.setFloat64(64, alignment === 1n ? 1 : -1);
                    } else {
                      const script = docxScript(halfPoints / 2 || 11, alignment === 1n ? "superscript" : "subscript", Boolean(properties & 2n), Boolean(properties & 4n), docxFontFamilies[family - 1], bytes[118] >> 4);
                      view.setFloat64(104, halfPoints / 2 || 11); bytes[88]! |= 4;
                      view.setFloat64(72, script.size); view.setFloat64(64, script.baselineRise); bytes[90]! |= 64;
                    }
                  }
                  if ((properties >> 17n) & 33554431n) bytes.set(encoder.encode(((Number((properties >> 17n) & 33554431n) - 1) & 0xffffff).toString(16).padStart(6, "0")), 80);
                  if (highlight) { bytes[88]! |= 2; view.setUint32(48, parseInt(highlight, 16)); }
                  const border = unpackRunBorder(await noteRuns?.borders.get(BigInt(element.name.start)) ?? 0n);
                  const complex = {
                    fontFamilyCs,
                    sizeCs: Number(await noteRuns?.sizesCs.get(BigInt(element.name.start)) ?? 0n) / 2 || undefined,
                    boldCs: Boolean(await noteRuns?.boldsCs.get(BigInt(element.name.start))),
                    italicCs: Boolean(await noteRuns?.italicsCs.get(BigInt(element.name.start)))
                  };
                  const combineLayout = await noteRuns?.combineBrackets.get(BigInt(element.name.start));
                  const combineBrackets = Object.keys(docxCombineBrackets)[Number(combineLayout ?? 1n) - 1];
                  const combine = combineLayout !== undefined ? Boolean(properties & (1n << 51n)) : undefined;
                  const supportedBorder = border && border.style !== "thick" && border.style !== "dotDotDash" && border.style !== "dotDash" ? border : undefined;
                  const hidden = documentBlocks.preserveHiddenText ? properties & (1n << 50n) ? true : directHidden : undefined;
                  const characterStyle = Number(await noteRuns?.characterStyles.get(BigInt(element.name.start)) ?? 0n) || undefined;
                  const shadingNone = (properties >> 43n & 31n) === 17n || undefined;
                  if (shadingNone || characterStyle || hidden !== undefined || combine === false || rotation === 1n || ruby || combineBrackets !== "none" || supportedBorder || complex.fontFamilyCs || complex.sizeCs || complex.boldCs || complex.italicCs) {
                    bytes[118]! |= 2; bytes[88]! &= ~2;
                    const payload = await literal(JSON.stringify({shadingNone, characterStyle, hidden, combine, rotation: rotation === undefined ? undefined : rotation === 2n, ruby, combineBrackets, border: supportedBorder, shading: highlight, ...complex}));
                    view.setFloat64(48, payload.position); view.setFloat64(56, payload.size);
                  }
                  if (name === "tab" && bytes[87]) bytes[88]! |= 8;
                  const position = await storage.append(bytes); await styles.add({position, size: bytes.length});
                  await content.add(span); length += span.size;
                }
                index = element.end; break;
              }
            }
            if (field) throw new Error(`Unterminated DOCX ${kind} field`);
            if (markers > 1) throw new Error(`Invalid DOCX ${kind} marker`);
            const span = await content.finish();
            await notes.set(key, span); await labelRuns.set(BigInt(span.position), labelRun);
            await labelComplexStyles.set(key, await literal(JSON.stringify(labelComplex)));
            if (labelDoubleStrike) await labelDoubleStrikes.set(BigInt(span.position), 1n);
            await labelFamilies.set(BigInt(span.position), BigInt(labelFamily));
            await noteStyles.set(key, await styles.finish());
            await noteParagraphs.set(key, await paragraphs.finish());
            await noteBookmarks.set(key, await noteMarks.finish());
          }
        } finally { await noteXml.xml.close(); }
        const layout = docxStoryLayout(documentBlocks.pageSize.width, documentBlocks.pageSize.height, documentBlocks.stories, 1, 1, 1, documentBlocks.pageSize.margins, 1, "decimal", signal, pdf ? undefined : retainedStoryWidth);
        resolveNotes.set(`${kind}Reference`, async (reference, customMark) => {
          const id = await value(xml, reference, "id"), key = await literal(id ?? ""), note = await notes.get(key);
          if (!id || !note) throw new Error(`Missing referenced DOCX ${kind}`);
          const previous = await used.get(key);
          if (kind === "footnote" && previous) throw new Error(`Unsupported DOCX ${kind} reference`);
          remainingNotes--;
          if (previous) return previous;
          let start = defaultNoteStart, format = defaultNoteFormat, restart = defaultNoteRestart;
          if (!currentSection.done) for await (const properties of xml.elements(currentSection.value.open + 1, currentSection.value.end, [`${kind}Pr`])) {
            for await (const setting of xml.elements(properties.open + 1, properties.end, ["numStart"], true)) start = Number(await value(xml, setting, "val"));
            for await (const numbering of xml.elements(properties.open + 1, properties.end, ["numFmt"], true)) format = (await value(xml, numbering, "val"))!;
            for await (const numbering of xml.elements(properties.open + 1, properties.end, ["numRestart"], true)) restart = (await value(xml, numbering, "val"))!;
          }
          documentBlocks.noteNumbering[kind] = {format, start, restart};
          const eachPage = customMark === undefined && kind === "footnote" && restart === "eachPage";
          const number = start + (customMark === undefined ? resolvedNotes++ : resolvedNotes);
          const resolved = eachPage ? Number(await footnoteNumbers?.get(BigInt(reference.name.start * 3)) ?? BigInt(start)) : number;
          const marker = customMark?.text ?? formatNoteCounter(resolved, format), markerSpan = await literal(marker);
          await used.set(key, markerSpan);
          const labelRun = (await labelRuns.get(BigInt(note.position)))!;
          const labelComplexSpan = (await labelComplexStyles.get(key))!;
          const labelComplex = JSON.parse(new TextDecoder().decode(await storage.read(labelComplexSpan.position, labelComplexSpan.size)));
          const labelFont = noteRuns?.noteLabelFonts[kind].active ?? 0n;
          const labelStrike = await labelDoubleStrikes.get(BigInt(note.position)) ? "double" : Boolean((customMark ? labelRun : labelFont) & (1n << 42n));
          const labelUnderline = noteRuns?.noteLabelFonts[kind].inheritedUnderline ?? 0n;
          const labelUnderlineKind = Number((labelUnderline >> 25n) & 31n);
          const labelUnderlineRgb = Number(labelUnderline & 33554431n);
          const labelUnderlineColor = labelUnderlineRgb ? (labelUnderlineRgb - 1).toString(16).padStart(6, "0") : undefined;
          // Writer resets an automatic superscript placeholder to the paragraph
          // size unless the dedicated note-number style supplies its own size.
          const paragraphBytes = await storage.read((await noteParagraphs.get(key))!.position + 72, 8);
          const paragraphLabelRun = new DataView(paragraphBytes.buffer, paragraphBytes.byteOffset, 8).getBigUint64(0);
          const labelSizeRun = kind === "footnote" && customMark === undefined && ((labelRun >> 48n) & 3n) === 1n && !(labelFont & (2047n << 5n)) ? paragraphLabelRun : labelRun;
          const labelSize = Number((labelSizeRun >> 5n) & 2047n) / 2, labelBold = Boolean(labelFont & 2n), labelItalic = Boolean(labelFont & 4n);
          const labelFamily = customMark?.fontFamily ? docxFontFamilies.indexOf(customMark.fontFamily) + 1 : Number(await labelFamilies.get(BigInt(note.position)));
          const labelRgb = (labelRun >> 17n) & 33554431n;
          const labelColor = labelRgb ? ((Number(labelRgb) - 1) & 0xffffff).toString(16).padStart(6, "0") : undefined;
          const labelHighlight = Object.values(docxNoteHighlightColors)[Number((labelRun >> 43n) & 31n) - 1];
          if (kind === "endnote") {
            let markerOffset = 0;
            const content = await retain((async function* () {
              let offset = 0;
              for await (const bytes of read(note)) {
                const index = bytes.indexOf(0);
                if (index < 0) yield bytes;
                else { markerOffset = offset + index; yield bytes.subarray(0, index); yield encoder.encode(marker); yield bytes.subarray(index + 1); }
                offset += bytes.length;
              }
            })());
            let placement = defaultEndnotePosition;
            if (!currentSection.done) for await (const properties of xml.elements(currentSection.value.open + 1, currentSection.value.end, ["endnotePr"]))
              for await (const position of xml.elements(properties.open + 1, properties.end, ["pos"], true)) placement = (await value(xml, position, "val"))!;
            const sectionEnd = placement === "sectEnd";
            const key = await literal(`${sectionEnd ? sectionIndex : "document"}:${sectionEnd ? sectionEndnoteCount++ : endnoteCount++}`), source = (await noteStyles.get(await literal(id)))!;
            const shifted = new RetainedSpans(storage, signal), label = new Uint8Array(120), labelView = new DataView(label.buffer);
            labelView.setFloat64(0, markerOffset); labelView.setFloat64(8, markerSpan.size); labelView.setFloat64(16, Number(labelBold)); labelView.setFloat64(24, Number(labelItalic)); labelView.setFloat64(72, labelSize); label[89] = labelFamily; label[86] = (labelStrike === "double" ? 2 : Number(labelStrike)) | Number(Boolean(labelRun & 65536n)) << 7;
            label[119] = 8; label[118] = 2; label[87] = labelUnderlineKind; labelView.setUint32(92, labelUnderlineRgb);
            const noteAnchor = pdf && !customMark ? {...await literal(`\0endnote:${markerSpan.position}:note`), atEnd: true} : undefined;
            if (noteAnchor) {
              const target = await literal(`#\0endnote:${markerSpan.position}:body`);
              labelView.setFloat64(32, target.position); labelView.setFloat64(40, target.size);
            }
            const payload = await literal(JSON.stringify({...labelComplex, shading: labelHighlight, noteAnchor}));
            labelView.setFloat64(48, payload.position); labelView.setFloat64(56, payload.size);
            if (labelColor) label.set(encoder.encode(labelColor), 80);
            const labelSpan = {position: await storage.append(label), size: label.length};
            let labelAdded = false;
            for (let offset = 0; offset < source.size; offset += 120) {
              signal.throwIfAborted();
              const bytes = await storage.read(source.position + offset, 120), view = new DataView(bytes.buffer, bytes.byteOffset, 120);
              // Style readers advance in text order, including text before the marker.
              if (!labelAdded && view.getFloat64(0) >= markerOffset) {
                await shifted.add(labelSpan); labelAdded = true;
              }
              view.setFloat64(0, view.getFloat64(0) + (view.getFloat64(0) > markerOffset ? markerSpan.size - 1 : 0));
              await shifted.add({position: await storage.append(bytes), size: 120});
            }
            if (!labelAdded) await shifted.add(labelSpan);
            const styles = await shifted.finish(), paragraphs = (await noteParagraphs.get(await literal(id)))!;
            await endnotes.set(key, content); await endnoteStyles.set(key, styles);
            await endnoteParagraphs.set(key, paragraphs);
            const tables = await noteTables.get(await literal(id));
            if (pdf && tables) await endnoteTables.set(key, tables);
            const marks = (await noteBookmarks.get(await literal(id)))!, shiftedMarks = new RetainedSpans(storage, signal);
            for (let offset = 0; offset < marks.size; offset += 32) {
              signal.throwIfAborted();
              const bytes = await storage.read(marks.position + offset, 32), view = new DataView(bytes.buffer, bytes.byteOffset, 32);
              if (view.getFloat64(0) > markerOffset) view.setFloat64(0, view.getFloat64(0) + markerSpan.size - 1);
              await shiftedMarks.add({position: await storage.append(bytes), size: 32});
            }
            const shiftedBookmarks = await shiftedMarks.finish();
            await endnoteBookmarks.set(key, shiftedBookmarks);
            await endnoteReferences.set(await literal(String(markerSpan.position)), await literal(JSON.stringify({id: markerSpan.position, text: content, styles, paragraphs, bookmarks: shiftedBookmarks, tables: await noteTables.get(await literal(id))})));
            return markerSpan;
          }
          if (!pdf && documentBlocks.preserveTextCase) {
            // Editable ODT keeps authored paragraphs, tables and inline objects;
            // PDF line measurement is unnecessary here.
            const tables = await noteTables.get(key);
            segmentNotes.push({height: 0, runs: [], content: {text: note, styles: (await noteStyles.get(key))!, paragraphs: (await noteParagraphs.get(key))!, bookmarks: (await noteBookmarks.get(key))!, ...(tables ? {tables} : {})}});
            return markerSpan;
          }
          const noteStart = segmentNotes.length;
          // Each reference retains its citation, final page number and page format.
          const notePage = Number(await footnoteNumbers?.get(BigInt(reference.name.start * 3 + 1)) ?? 1n);
          const notePageFormat = docxPageNumberFormats[Number(await footnoteNumbers?.get(BigInt(reference.name.start * 3 + 2)) ?? 0n)]!;
          let hasPageFields = false;
          let lines = new DocxStoryLines<RetainedImage>(layout.contentWidth, documentBlocks.pageSize.height);
          lines.roundFootnotePortions = true;
          lines.defaultTabStop = documentBlocks.defaultTabStop;
          lines.doNotExpandShiftReturn = documentBlocks.doNotExpandShiftReturn ?? false;
          try {
            const paragraphs = (await noteParagraphs.get(key))!;
            const alignmentBytes = await storage.read(paragraphs.position + 32, 40);
            const indentView = new DataView(alignmentBytes.buffer, alignmentBytes.byteOffset, 40);
            lines.tabStops = await readDocxTabStops(storage, indentView.getFloat64(32));
            lines.setIndent({left: indentView.getFloat64(8), firstLine: indentView.getFloat64(16), right: indentView.getFloat64(24)});
            const alignment = indentView.getFloat64(0);
            lines.alignment = alignment === 1 ? "center" : alignment === 2 ? "right" : alignment === 3 ? "both" : alignment === 4 ? "distribute" : "left";
            const noteAnchor = pdf && !customMark ? await literal(`\0footnote:${markerSpan.position}:note`) : undefined;
            const storyHref = noteAnchor ? {...await literal(`#\0footnote:${markerSpan.position}:body`), anchor: {...noteAnchor, atEnd: true}} : undefined;
            lines.addParagraphText(marker, {...labelComplex, storyHref, noteLabel: true, underline: labelUnderlineKind, underlineColor: labelUnderlineColor, autoKerning: Boolean(labelRun & 65536n), color: labelColor, highlight: labelHighlight, bold: labelBold, italic: labelItalic, strike: labelStrike, fontFamily: docxFontFamilies[labelFamily - 1], ...(labelSize ? {size: labelSize} : {})});
            const styles = (await noteStyles.get(key))!;
            const marks = readBookmarkRanges(storage, signal, (await noteBookmarks.get(key))!);
            let bookmark = await marks.next();
            let cursor = 0, paragraph = 0, firstLine = 0;
            let rowCells: FootnoteLine<RetainedImage>[][] = [];
            const finishParagraph = async () => {
              const bytes = await storage.read(paragraphs.position + paragraph++ * 104, 104), view = new DataView(bytes.buffer, bytes.byteOffset, 104);
              lines.direction = bytes[81] ? "rtl" : "ltr";
              const paragraphFont = {size: Number((view.getBigUint64(72) >> 5n) & 2047n) / 2 || 11,
                bold: Boolean(view.getBigUint64(72) & 2n), italic: Boolean(view.getBigUint64(72) & 4n),
                fontFamily: docxFontFamilies[bytes[80]! - 1]};
              lines.endParagraph(signal, paragraphFont);
              const before = view.getFloat64(0), after = view.getFloat64(8), line = view.getFloat64(16), rule = view.getFloat64(24);
              const cell: FootnoteCell | undefined = bytes[82] ? JSON.parse(new TextDecoder().decode(await storage.read(view.getFloat64(88), view.getFloat64(96)))) : undefined;
              const target = cell ? rowCells[cell.column] ??= [] : segmentNotes;
              target.push(...docxFootnoteParagraph(lines.lines.slice(firstLine),
                line ? {line, rule: rule === 1 ? "exact" : rule === 2 ? "atLeast" : "auto"} : undefined,
                before ? (before - 1) / 20 : 0, after ? (after - 1) / 20 : 0, noteSeparatorHeight,
                paragraphFont));
              if (footnoteHeight(target) > documentBlocks.pageSize.height) throw new Error("DOCX footnote cell does not fit on page");
              if (cell?.end && cell.column === cell.widths.length - 1) {
                segmentNotes.push(footnoteTableRow(rowCells, cell)); rowCells = [];
              }
              if (paragraph * 104 < paragraphs.size) {
                const next = await storage.read(paragraphs.position + paragraph * 104, 104), nextView = new DataView(next.buffer, next.byteOffset, 104);
                const nextCell: FootnoteCell | undefined = next[82] ? JSON.parse(new TextDecoder().decode(await storage.read(nextView.getFloat64(88), nextView.getFloat64(96)))) : undefined;
                lines = new DocxStoryLines<RetainedImage>(nextCell ? nextCell.widths[nextCell.column]! - 10.8 : layout.contentWidth, documentBlocks.pageSize.height);
                lines.roundFootnotePortions = true; lines.defaultTabStop = documentBlocks.defaultTabStop;
                lines.doNotExpandShiftReturn = documentBlocks.doNotExpandShiftReturn ?? false;
                const bytes = await storage.read(paragraphs.position + paragraph * 104 + 32, 40);
                const indentView = new DataView(bytes.buffer, bytes.byteOffset, 40);
                lines.tabStops = await readDocxTabStops(storage, indentView.getFloat64(32));
                lines.setIndent({left: indentView.getFloat64(8), firstLine: indentView.getFloat64(16), right: indentView.getFloat64(24)});
                const alignment = indentView.getFloat64(0);
                lines.alignment = alignment === 1 ? "center" : alignment === 2 ? "right" : alignment === 3 ? "both" : alignment === 4 ? "distribute" : "left";
              }
              firstLine = 0;
              if (footnoteHeight(segmentNotes) > documentBlocks.pageSize.height) throw new Error("DOCX footnotes do not fit on page");
            };
            const add = async (start: number, size: number, fontFamily?: DocxFontFamily, fontSize = 0, underline = 0, bold = false, italic = false, color?: string, strike: boolean | "double" = false, highlight?: string, baselineRise = 0, escapementSize?: number, position?: number, characterSpacing = 0, horizontalScale?: number, outline = false, emphasis = 0, shadow = false, emboss = false, imprint = false, smallCaps = false, border?: import("./docx-run-border.js").DocxRunBorder, turkishCase = false, complex?: Pick<DocxStoryStyle, "ruby" | "combineBrackets" | "sizeCs" | "fontFamilyCs" | "boldCs" | "italicCs">, autoKerning = false, underlineColor?: string, rotation = false, combine = false, storyHref?: SofficeSnapshot, pageFieldFormat?: string, totalPages = false) => {
              const decoder = new TextDecoder("utf-8", {ignoreBOM: true}), style = {...complex, storyHref, combine, rotation, underlineColor, autoKerning, smallCaps, turkishCase, border, imprint, emboss, shadow, emphasis, outline, horizontalScale, characterSpacing, position: position || undefined, escapementSize, ...(escapementSize === undefined ? {} : {layoutSize: docxScript(escapementSize, "superscript", bold, italic, fontFamily).layoutSize}), baselineRise: position === undefined ? baselineRise : docxPosition(position, fontSize || 11, bold, italic, fontFamily).baselineRise, bold, italic, strike, fontFamily, underline, underlineTab: underline === 1 || underline === 2, color, highlight, ...(fontSize ? {size: fontSize} : {})};
              if (pageFieldFormat) {
                hasPageFields = true;
                lines.addParagraphText(formatCounter(totalPages ? notePageCount : notePage, pageFieldFormat), {...style, smallCaps: false});
                return;
              }
              for (let offset = start; offset < start + size;) {
                while (!bookmark.done && bookmark.value.offset <= offset) {
                  lines.endParagraphPortion();
                  bookmark = await marks.next();
                }
                const end = Math.min(start + size, bookmark.done ? start + size : bookmark.value.offset);
                for await (const bytes of read({position: note.position + offset, size: end - offset})) {
                  const parts = decoder.decode(bytes, {stream: true}).split("\x1e");
                  for (const [index, part] of parts.entries()) {
                    if (index) await finishParagraph();
                    lines.addParagraphText(part, style);
                  }
                }
                offset = end;
              }
              lines.addParagraphText(decoder.decode(), style);
            };
            for (let offset = 0; offset < styles.size; offset += 120) {
              signal.throwIfAborted();
              const bytes = await storage.read(styles.position + offset, 120), view = new DataView(bytes.buffer, bytes.byteOffset, 120);
              const start = view.getFloat64(0), size = view.getFloat64(8);
              const payload = bytes[118]! & 2 ? JSON.parse(new TextDecoder().decode(await storage.read(view.getFloat64(48), view.getFloat64(56)))) : undefined;
              await add(cursor, start - cursor);
              if (payload?.image) {
                const image: RetainedImage = payload.image;
                lines.addParagraphImage(image, image.width, image.height, image.margins);
                cursor = start + size;
                continue;
              }
              await add(start, size, docxFontFamilies[bytes[89]! - 1], view.getFloat64(72), bytes[87]!, Boolean(view.getFloat64(16)), Boolean(view.getFloat64(24)), bytes[80] ? new TextDecoder().decode(bytes.subarray(80, 86)) : undefined, (bytes[86]! & 127) === 2 ? "double" : Boolean(bytes[86]! & 127), payload?.shading ?? ((bytes[88]! & 3) === 2 ? view.getUint32(48).toString(16).padStart(6, "0") : undefined), view.getFloat64(64), bytes[88]! & 4 ? view.getFloat64(104) : undefined, bytes[88]! & 64 ? view.getFloat64(64) : undefined, view.getInt32(112), view.getUint16(116) || undefined, Boolean(bytes[118]! & 1), bytes[118]! >> 4, Boolean(bytes[118]! & 4), Boolean(bytes[119]! & 1), Boolean(bytes[118]! & 8), Boolean(bytes[90]! & 1), payload?.border, Boolean(bytes[88]! & 128), payload, Boolean(bytes[86]! & 128), view.getUint32(92) ? (view.getUint32(92) - 1).toString(16).padStart(6, "0") : undefined, Boolean(bytes[119]! & 16), Boolean(bytes[119]! & 32), view.getFloat64(40) ? {position: view.getFloat64(32), size: view.getFloat64(40)} : undefined, bytes[91]! & 3 ? bytes[91]! >> 2 ? docxPageNumberFormats[(bytes[91]! >> 2) - 1] : (bytes[91]! & 3) === 2 ? "decimal" : notePageFormat : undefined, (bytes[91]! & 3) === 2);
              cursor = start + size;
            }
            await add(cursor, note.size - cursor);
            // Paragraph endings already flush the last line.
            if (!lines.lines.length) await finishParagraph();
          } catch (error) {
            signal.throwIfAborted();
            throw new Error(`Unsupported DOCX ${kind}: note does not fit on page`, {cause: error});
          }
          const first = segmentNotes[noteStart];
          // Editable exports need authored paragraphs, not the PDF's wrapped lines.
          if (first && typeof first !== "string") first.content = {text: note, styles: (await noteStyles.get(key))!, paragraphs: (await noteParagraphs.get(key))!, bookmarks: (await noteBookmarks.get(key))!};
          if (eachPage && first && typeof first !== "string") first.numbering = {source: reference.name.start, value: resolved, start};
          if (hasPageFields && first && typeof first !== "string") first.pageField = {source: reference.name.start, value: notePage, format: notePageFormat};
          if (eachPage || hasPageFields) documentBlocks.renumberFootnotes ??= async (numbers, pageCount) => {
            const text = new RetainedOfficeBlocks(storage, signal);
            await retainDocxText(storage, source, context, separator, markup, text, paragraphPictures, numbers, defaultCompatibilityMode, pdf, footerOrder, pageCount, bookmarkPages);
            return {text, snapshot: text.snapshot()};
          };
          return markerSpan;
        });
        if (!documentBlocks.retainTableNotes) for await (const table of xml.elements(0, xml.count, ["tbl"]))
          for await (const ignored of xml.elements(table.open + 1, table.end, [`${kind}Reference`], true)) throw new Error(`Unsupported DOCX ${kind} in table`);
      }
    }
    numberingXml = numbering ? await open(numbering) : undefined;
    numberingStyles = numberingXml && styles ? await open(styles) : undefined;
    const lists = numberingXml ? new DocxNumbering(numberingXml, storage, signal, numberingStyles) : undefined;
    await lists?.retain();
    const htmlLists: { id: number; level: number; ordered: boolean }[] = [];
    const closeLists = async (level = -1) => {
      while (htmlLists.length && htmlLists.at(-1)!.level > level) {
        const list = htmlLists.pop()!;
        await output.add(await literal(`</li>\n</${list.ordered ? "ol" : "ul"}>\n`));
      }
    };
    const theme = (documentBlocks || html) && fontTheme ? await open(fontTheme) : undefined;
    try {
      if (settings && documentBlocks) for await (const option of settings.elements(0, settings.count, ["autoHyphenation"], true)) {
        const val = await settings.attribute(option, "val");
        let value = "";
        if (val && val.length <= 16) for await (const bytes of settings.xml.value(val, true)) value += new TextDecoder().decode(bytes);
        autoHyphenation = !val || ["1", "true", "on"].includes(value);
      }
      if (settings && documentBlocks) for await (const language of settings.elements(0, settings.count, ["themeFontLang"], true)) {
        for (const slot of ["eastAsia", "bidi"] as const) {
          const range = await settings.attribute(language, slot);
          if (!range) continue;
          if (range.length > 128) throw new Error("Unsupported DOCX theme font language");
          let value = "";
          for await (const bytes of settings.xml.value(range, true)) value += new TextDecoder().decode(bytes);
          if (slot === "eastAsia") eastAsiaThemeLanguage = value;
          else complexThemeLanguage = value;
        }
      }
      if (documentBlocks) {
        // Importing settings defaults to 720 twips; absent settings retain the Matbee Writer preference.
        documentBlocks.defaultTabStop = settingsPart ? 36 : 709 / 20;
        documentBlocks.tabOverMargin = true;
        documentBlocks.paintHellOverHeaderFooter = true;
        documentBlocks.addParaTableSpacing = false;
        if (settings) for await (const stop of settings.elements(0, settings.count, ["defaultTabStop"], true)) {
          const val = await settings.attribute(stop, "val");
          let value = "";
          if (val && val.length <= 16) for await (const bytes of settings.xml.value(val, true)) value += new TextDecoder().decode(bytes);
          const twips = Number(value);
          if (Number.isSafeInteger(twips) && twips > 0) documentBlocks.defaultTabStop = twips / 20;
        }
      }
      if (settings && documentBlocks) for await (const compat of settings.elements(0, settings.count, ["compat"], true))
        for await (const option of settings.elements(compat.open + 1, compat.end, ["doNotExpandShiftReturn", "doNotUseHTMLParagraphAutoSpacing"], true)) {
          const val = await settings.attribute(option, "val");
          let value = "";
          if (val && val.length <= 16) for await (const bytes of settings.xml.value(val, true)) value += new TextDecoder().decode(bytes);
          const enabled = !val || ["1", "true", "on"].includes(value);
          if (await settings.name(option.name) === "doNotUseHTMLParagraphAutoSpacing") documentBlocks.addParaTableSpacing = enabled;
          else documentBlocks.doNotExpandShiftReturn = enabled;
        }
      if (settings && documentBlocks) for await (const compat of settings.elements(0, settings.count, ["compat"], true))
        for await (const option of settings.elements(compat.open + 1, compat.end, ["compatSetting"], true)) {
          const values: string[] = [];
          for (const name of ["name", "uri", "val"]) {
            const range = await settings.attribute(option, name);
            let value = "";
            if (range && range.length <= 128) for await (const bytes of settings.xml.value(range, true)) value += new TextDecoder().decode(bytes);
            values.push(value);
          }
          if (values[0] === "compatibilityMode" && values[1] === "http://schemas.microsoft.com/office/word") {
            documentBlocks.justifyLinesWithShrinking = Number(values[2]) >= 15;
            documentBlocks.tabOverMargin = Number(values[2]) <= 14;
          }
        }
      if (html && !styles) {
        outlineLevels = await retainDocxOutline(xml, undefined, storage, context);
        tableProperties = await retainDocxTableProperties(xml, undefined, storage, context, settings, defaultCompatibilityMode, pdf);
        paragraphProperties = await retainDocxParagraphProperties(xml, undefined, storage, context, pdf);
        runProperties = await retainDocxRunProperties(xml, undefined, storage, context);
        fonts = await retainDocxFonts(xml, undefined, storage, context, theme);
      }
      if (documentBlocks && !styles) {
        tableProperties = await retainDocxTableProperties(xml, undefined, storage, context, settings, defaultCompatibilityMode, pdf);
        paragraphProperties = await retainDocxParagraphProperties(xml, undefined, storage, context, pdf, documentBlocks.addParaTableSpacing, lists);
        outlineLevels = await retainDocxOutline(xml, undefined, storage, context);
        runProperties = await retainDocxRunProperties(xml, undefined, storage, context, !!documentBlocks, pdf);
        fonts = await retainDocxFonts(xml, undefined, storage, context, theme, lists, undefined, eastAsiaThemeLanguage, complexThemeLanguage, pdf);
      }
      if ((markup || documentBlocks) && document && styles) {
        const owner = await open(styles); let styleFailed = true;
        try {
          if (documentBlocks) {
            tableProperties = await retainDocxTableProperties(xml, owner, storage, context, settings, defaultCompatibilityMode, pdf);
            paragraphProperties = await retainDocxParagraphProperties(xml, owner, storage, context, pdf, documentBlocks.addParaTableSpacing, lists, tableProperties.paragraphAlignments, tableProperties.overrideTableStyleFontSize, tableProperties.paragraphAfterSpacings, tableProperties.paragraphBefore, tableProperties.paragraphLineSpacing, tableProperties.paragraphRightIndents, tableProperties.paragraphHangingIndents, tableProperties.paragraphLeftIndents, tableProperties.paragraphFirstLineIndents, tableProperties.paragraphTabStops);
            outlineLevels = await retainDocxOutline(xml, owner, storage, context);
            runProperties = await retainDocxRunProperties(xml, owner, storage, context, !!documentBlocks, pdf, tableProperties?.bolds, tableProperties.colors, tableProperties.sizes, tableProperties.overrideTableStyleFontSize, tableProperties.italics, tableProperties.strikes, tableProperties.underlines, tableProperties.doubleStrikes, tableProperties.shadows, tableProperties.smallCaps, tableProperties.outlines, tableProperties.verticalAligns, tableProperties.caps, tableProperties.spacings, tableProperties.scales, tableProperties.highlights, tableProperties.imprints, tableProperties.embosses, tableProperties.runShadings, tableProperties.emphases);
            fonts = await retainDocxFonts(xml, owner, storage, context, theme, lists, tableProperties.fonts, eastAsiaThemeLanguage, complexThemeLanguage, pdf);
            if (documentBlocks.preserveTextCase) {
              defaultSourceFontFamily = await fonts?.defaultFontFamily();
              defaultAsianFontFamily = await fonts?.defaultAsianFontFamily();
            }
          }
          if (html) {
            outlineLevels ??= await retainDocxOutline(xml, owner, storage, context);
            tableProperties ??= await retainDocxTableProperties(xml, owner, storage, context, settings, defaultCompatibilityMode, pdf);
            paragraphProperties = await retainDocxParagraphProperties(xml, owner, storage, context, pdf);
            runProperties = await retainDocxRunProperties(xml, owner, storage, context);
            fonts = await retainDocxFonts(xml, owner, storage, context, theme);
          }
          for await (const style of owner.elements(0, owner.count, ["style"])) {
            const id = await owner.attribute(style, "styleId"); if (!id?.length) continue;
            const key = await retainLower(storage, owner.xml.read(id), signal), idKind = await classify(key);
            if (idKind.normal) continue;
            const name = await attributeIn(owner, style, "name"), nameKind = name ? await classify(await retainLower(storage, owner.xml.read(name), signal)) : undefined;
            if (idKind.heading || idKind.title || nameKind?.heading || nameKind?.section || nameKind?.title || nameKind?.subtitle)
              await headingStyles.set(key, { position: 0, size: 0 });
          }
          styleFailed = false;
        } finally { await owner.xml.close().catch(error => { if (!styleFailed) throw error; }); }
      }
    } finally { await theme?.xml.close(); }
    if (documentBlocks) {
      documentBlocks.paragraphStyleDefinitions = paragraphProperties?.styleDefinitions;
      if (documentBlocks.preserveTextCase) {
        if (runProperties) await storyCharacterStyles.add(runProperties.characterStyleDefinitions);
      }
      const font = await runProperties?.runs.get(0n) ?? 0n, family = Number(await fonts?.runs.get(0n) ?? 0n);
      const size = Number((font >> 5n) & 2047n) / 2 || 11;
      documentBlocks.defaultFont = {size, fontFamilyAsian: defaultAsianFontFamily, sourceFontFamily: defaultSourceFontFamily, fontFamily: docxFontFamilies[family - 1], bold: !!(font & 2n), italic: !!(font & 4n)};
      noteSeparatorHeight = docxLineAdvance(docxFontHeight(size, !!(font & 2n), !!(font & 4n), docxFontFamilies[family - 1]), undefined);
      // The first section is read before styles; resolve its character width
      // once the default Asian height is available, just like later sections.
      if (documentBlocks.pageSize.lineGrid?.character) documentBlocks.pageSize.lineGrid = (await sectionSize(currentSection.value)).lineGrid;
    }
    const heading = async (block: OfficeElement) => {
      if (!markup && !documentBlocks) return false;
      if (html && await outlineLevels?.get(BigInt(block.first))) return true;
      const style = await attributeIn(xml, block, "pstyle", true);
      if (style) {
        const key = await retainLower(storage, xml.xml.read(style), signal), kind = await classify(key);
        if (kind.heading || kind.title || kind.subtitle || await headingStyles.get(key)) return true;
      }
      return false;
    };
    if (markup) await output.add(await literal(html ? `<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>${escapeHtmlText(markup.title)}</title></head><body>\n` : docxDocumentPrefix));
    const addImages = async (element: OfficeElement, inCell = false, textOffset = 0, paragraphEnd = element.end, inline = false, cellParagraph = 0) => {
      let previous = element.open;
      for await (const drawing of xml.elements(element.open + 1, element.end, ["drawing", "pict"])) {
        if (inCell) {
          // Prefix scans revisit the same cell anchors as the paragraph/layout reads.
          textOffset += (await text({...element, open: previous, end: drawing.first}, false, element, false, true)).size;
          previous = drawing.end;
        }
        let reference: XmlRange | undefined;
        for (let index = drawing.first; index < drawing.end; index++) {
          const token = await xml.token(index);
          if (token.kind === "attribute-name" && await xml.name(token.range) === "embed") {
            const value = await xml.token(index + 1);
            if (value.kind === "attribute-value") reference = value.range;
            if (reference) break;
          }
        }
        let chart = false;
        if (documentBlocks && pdf) for await (const occurrence of xml.elements(drawing.open + 1, drawing.end, ["chart"], true, true)) {
          if (chart || reference) throw new Error("Unsupported DOCX drawing with multiple chart or picture objects");
          chart = true;
          reference = await xml.attribute(occurrence, "id");
          if (!reference) throw new Error("Missing referenced DOCX chart relationship");
        }
        if (reference) {
          const target = await relationships.get(await retain(xml.xml.read(reference))), source = target ? await names.get(target) : undefined;
          let media = source && chart ? {...source, chart: {theme: fontTheme}} : source;
          if (!media && documentBlocks) throw new Error(chart ? "Missing referenced DOCX chart" : "Missing referenced DOCX image");
          if (media && documentBlocks) {
            if (documentBlocks.preserveTextCase) media = await docxImageColorChange(xml, drawing, media, storage, signal);
            const pagePosition = await retainedDocxImageAnchor(xml, drawing);
            if (inCell && pagePosition?.verticalRelativeFrom === "paragraph") throw new Error("Unsupported DOCX floating picture: paragraph-relative table image");
            if (inCell && pagePosition?.horizontalRelativeFrom === "margin") throw new Error("Unsupported DOCX floating picture: margin-relative table image");
            if (inCell && pagePosition?.behindText) throw new Error("Unsupported DOCX floating picture: behind-text table image");
            if (pdf && pagePosition?.behindText) throw new Error("Unsupported DOCX floating picture: behind-text PDF export");
            let margins: RetainedImage["margins"], continues = false;
            if (!pagePosition && (!inCell || pdf)) {
              for await (const inline of xml.elements(drawing.open + 1, drawing.end, ["inline"], true, true)) {
                // Inline distance values are ignored by Writer; presence clears the default.
                margins = {
                  left: await xml.attribute(inline, "distL") ? 0 : docxDefaultInlineDistance,
                  right: await xml.attribute(inline, "distR") ? 0 : docxDefaultInlineDistance
                };
                break;
              }
              if (margins && !inCell) for await (const next of xml.elements(drawing.end + 1, paragraphEnd, ["inline", "anchor", "pict", "t", "tab", "br", "cr", "oMath", "fldChar", "fldSimple", "sym"], true, true)) {
                continues = await xml.name(next.name) === "inline";
                break;
              }
            }
            let width = 432, height = 226.8;
            extent: for (const name of ["extent", "ext"]) {
              for await (const extent of xml.elements(drawing.open + 1, drawing.end, [name], true, true)) {
                const dimension = async (name: string, fallback: number) => {
                  const range = await xml.attribute(extent, name);
                  if (!range) return fallback;
                  if (range.length > 64) throw new Error("Invalid DOCX image dimension");
                  let value = "";
                  for await (const bytes of xml.xml.read(range)) value += new TextDecoder().decode(bytes);
                  return docxImageDimension(value, fallback);
                };
                width = await dimension("cx", 432); height = await dimension("cy", 226.8);
                break extent;
              }
            }
            let rotation = 0, transforms = 0, flipHorizontal = false, flipVertical = false;
            for await (const transform of xml.elements(drawing.open + 1, drawing.end, ["xfrm"], true, true)) {
              transforms++;
              const range = await xml.attribute(transform, "rot");
              if (range) {
                if (range.length > 64) throw new Error("Invalid DOCX image rotation");
                let value = "";
                for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
                rotation = docxImageRotation(value);
              }
              for (const name of ["flipH", "flipV"]) {
                const range = await xml.attribute(transform, name);
                let value: string | undefined;
                if (range) {
                  if (range.length > 64) throw new Error("Unsupported DOCX image reflection");
                  value = "";
                  for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
                }
                if (name === "flipH") flipHorizontal = docxImageFlip(value);
                else flipVertical = docxImageFlip(value);
              }
            }
            if (transforms > 1) throw new Error("Unsupported DOCX image rotation: multiple transforms");
            // Unrotated Writer pictures ignore alphaModFix; rotated pictures use Draw opacity.
            let opacity: number | undefined;
            if (pdf && rotation && !pagePosition)
              for await (const blip of xml.elements(drawing.open + 1, drawing.end, ["blip"]))
                for await (const effect of xml.elements(blip.open + 1, blip.end, ["alphaModFix"], true)) {
                  const range = await xml.attribute(effect, "amt");
                  let value: string | undefined;
                  if (range) {
                    if (range.length > 64) throw new Error("Invalid DOCX picture opacity");
                    value = "";
                    for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
                  }
                  opacity = docxImageOpacity(value);
                }
            const contentWidth = docxStoryLayout(documentBlocks.pageSize.width, documentBlocks.pageSize.height, documentBlocks.stories, 1, 1, 1, documentBlocks.pageSize.margins, 1, "decimal", signal, pdf ? undefined : retainedStoryWidth).contentWidth;
            if (!pagePosition && width > contentWidth) { height *= contentWidth / width; width = contentWidth; }
            const odtDuotone = !pdf && documentBlocks.preserveTextCase ? await docxImageDuotone(xml, drawing) : undefined;
            if (odtDuotone) media = await retainImageTone(storage, {...media, width, height}, signal, odtDuotone);
            if (pdf) margins = docxInlineImageMargins(width, height, rotation, margins);
            const alternative = new RetainedSpans(storage, signal);
            let name: SofficeSnapshot | undefined, title: SofficeSnapshot | undefined, description: SofficeSnapshot | undefined;
            for await (const properties of xml.elements(drawing.open + 1, drawing.end, ["docPr"], true, true)) {
              const nameRange = await xml.attribute(properties, "name");
              if (nameRange) name = await retain(xml.xml.value(nameRange, true));
              for (const name of ["title", "descr"]) {
                const range = await xml.attribute(properties, name);
                if (!range) continue;
                const value = await retain(xml.xml.value(range, true));
                if (!value.size) continue;
                if (name === "title") title = value;
                else description = value;
                if (alternative.count) await alternative.add(await literal(" - "));
                await alternative.add(value);
              }
              break;
            }
            const alt = alternative.count ? await alternative.finish() : undefined;
            const crop = await docxImageCrop(xml, drawing);
            const duotone = pdf ? await docxImageDuotone(xml, drawing) : undefined;
            const colorReplacement = pdf ? await docxImageColorReplacement(xml, drawing) : undefined;
            let brightness = await docxImageBrightness(xml, drawing);
            let contrast = await docxImageContrast(xml, drawing);
            const monochromeThreshold = pdf || documentBlocks.preserveTextCase ? await docxImageThreshold(xml, drawing) : undefined;
            let colorMode: RetainedImage["colorMode"];
            for await (const blip of xml.elements(drawing.open + 1, drawing.end, ["blip"]))
              for await (const effect of xml.elements(blip.open + 1, blip.end, ["grayscl", "biLevel"], true))
                colorMode = await xml.name(effect.name) === "biLevel" ? "mono" : "greyscale";
            // DrawingML washout uses Writer's watermark mode, not combined tone.
            if (pdf && !colorMode && monochromeThreshold === undefined && brightness === 70000 && contrast === -70000) {
              colorMode = "watermark";
              brightness = contrast = 0;
            }
            const effects = documentBlocks.preserveTextCase && !pagePosition && !flipHorizontal && !flipVertical ? await docxImageEffects(xml, drawing, rotation) : undefined;
            if (inline && (margins || pagePosition)) {
              const image = await literal(JSON.stringify({...media, opacity, colorReplacement, duotone, monochromeThreshold, brightness, contrast, name, width, height, rotation, flipHorizontal, flipVertical, crop, colorMode, ...effects, pagePosition, margins: margins ?? {left: 0, right: 0}, alt, title, description}));
              await inlineImages.set(BigInt(drawing.first * 2), BigInt(image.position));
              await inlineImages.set(BigInt(drawing.first * 2 + 1), BigInt(image.size));
            } else await documentBlocks.addImage({...media, name, colorReplacement, duotone, monochromeThreshold, brightness, contrast, opacity: effects?.opacity ?? opacity}, width, height, rotation, flipHorizontal, flipVertical, crop, inCell ? undefined : pagePosition, inCell ? textOffset : undefined, margins, continues, alt, title, description, cellParagraph, drawing.first, effects?.shadow, effects?.softEdgeRadius, effects?.glow, effects?.border, effects?.stroke, colorMode);
          } else if (media) await addBlock({ position: 0, size: 0 }, false, true);
        }
      }
    };
    if (pdf && hasStatistics) {
      // Read the same visible paragraph model used by layout, with one numeric
      // token per live statistic. Cached field text and app.xml are not counts.
      let words = 0, characters = 0;
      for await (const paragraph of xml.elements(0, xml.count, ["p"], true)) {
        const span = await text(paragraph, true);
        const decoder = new TextDecoder();
        let inWord = false;
        for await (const bytes of read(span)) {
          for (const character of decoder.decode(bytes, {stream: true})) {
            characters++;
            if (!character.trim()) inWord = false;
            else if (!inWord) { words++; inWord = true; }
          }
          await yieldTurn(signal);
        }
      }
      pdfWordCount = words;
      pdfCharacterCount = characters;
    }
    let firstInSection = true;
    async function* blocks() {
      // Word stores the initial in a separate paragraph. Keep only its XML
      // range until the body paragraph arrives; run styles retain source offsets.
      let pending: {block: OfficeElement; lines: number; length: number; distance: number} | undefined;
      for await (const block of xml.elements(0, xml.count, ["p", "tbl"], !!documentBlocks || plainText)) {
        let cap: {lines: number; length: number; distance: number} | undefined;
        if (documentBlocks && (documentBlocks.preserveTextCase || pdf) && await xml.name(block.name) === "p") {
          for await (const properties of docxParagraphProperties(xml, block))
            for await (const frame of xml.elements(properties.open + 1, properties.end, ["framePr"], true)) {
              const kind = await fieldValue(await xml.attribute(frame, "dropCap"));
              if (kind !== "drop" && kind !== "margin") continue;
              const lines = Number(await fieldValue(await xml.attribute(frame, "lines")));
              const distance = Number(await fieldValue(await xml.attribute(frame, "hSpace")));
              if (!Number.isSafeInteger(lines) || lines < 0 || !Number.isSafeInteger(distance) || distance < 0)
                throw new Error("Invalid DOCX drop-cap properties");
              let length = 0;
              for await (const run of xml.elements(block.open + 1, block.end, ["t"], true)) {
                const decoder = new TextDecoder();
                for await (const bytes of read(await runText(xml, run))) length += [...decoder.decode(bytes, {stream: true})].length;
                length += [...decoder.decode()].length;
              }
              if (length) cap = {lines, length, distance: distance / 20};
            }
        }
        if (pending && (cap || await xml.name(block.name) !== "p" || !currentSection.done && block.first > currentSection.value.end)) {
          yield {block: pending.block, dropCap: undefined, frame: undefined, frameId: undefined, frameFirst: false};
          pending = undefined;
          firstInSection = false;
        }
        if (documentBlocks) while (!currentSection.done && block.first > currentSection.value.end) {
          await emitEndnotes(true);
          sectionIndex++;
          firstInSection = true;
          documentBlocks.stories = await documentBlocks.sectionStories(sectionIndex);
          currentSection = await sections.next();
          documentBlocks.pageSize = await sectionSize(currentSection.value);
        }

        if (documentBlocks && await xml.name(block.name) === "tbl" && await paragraphProperties?.breaks.get(BigInt(block.first)))
          await documentBlocks.addPageBreak(true);
        if (cap) {pending = {block, ...cap}; continue;}
        yield {block, dropCap: pending, frame: undefined, frameId: undefined, frameFirst: false};
        if (pdf && documentBlocks) for await (const drawing of xml.elements(block.open + 1, block.end, ["drawing", "pict"], true)) {
          const content = await xml.elements(drawing.open + 1, drawing.end, ["txbxContent"], true).next();
          if (content.done) continue;
          const frame = await retainedDocxTextFrame(xml, drawing);
          if (!frame) continue;
          let frameFirst = true;
          for await (const paragraph of xml.elements(content.value.open + 1, content.value.end, ["p"], true)) {
            yield {block: paragraph, dropCap: undefined, frame, frameId: drawing.first, frameFirst};
            frameFirst = false;
          }
        }
        pending = undefined;
        firstInSection = false;
      }
      if (pending) yield {block: pending.block, dropCap: undefined, frame: undefined, frameId: undefined, frameFirst: false};
    }
    async function* framedBlocks() {
      for await (const entry of blocks()) {
        const {block} = entry;
        let first = block.open;
        if (!pdf && paragraphPictures !== "all" && documentBlocks && await xml.name(block.name) === "p") {
          for await (const drawing of xml.elements(block.open + 1, block.end, ["drawing"])) {
            const retained = await docxWpsTextFrame(xml, drawing);
            if (!retained) continue;
            if (drawing.first > first + 1) yield {...entry, block: {...block, open: first, end: drawing.first}, wpsFrame: undefined};
            for await (const paragraph of xml.elements(retained.content.open + 1, retained.content.end, ["p", "tbl"], true)) {
              yield {block: paragraph, dropCap: undefined, frame: undefined, frameId: undefined, frameFirst: false, wpsFrame: retained.frame};
              retained.frame.first = false;
            }
            first = drawing.end;
          }
        }
        if (first < block.end || (documentBlocks || pdf || plainText || paragraphPictures === "all") && block.open === block.end && await xml.name(block.name) === "p") yield {...entry, block: first === block.open ? block : {...block, open: first}, wpsFrame: undefined};
      }
    }
    const contents = documentBlocks?.preserveTextCase ? docxIndexes(xml) : undefined;
    let content = await contents?.next(), contentStart = 0, contentTitleEnd = 0;
    for await (const {block, dropCap, frame, frameId, frameFirst, wpsFrame} of framedBlocks()) {
      const pdfFrame: import("./retained-blocks.js").RetainedTextFrame | undefined = frame ? {
        x: frame.x, y: frame.y, width: frame.width, height: frame.height, first: frameFirst, rotation: 0,
        word: {id: frameId!, anchor: frame.inline ? "inline" : "floating", horizontalRelativeFrom: "page", verticalRelativeFrom: "page",
          insets: {left: frame.insets[0], top: frame.insets[1], right: frame.insets[2], bottom: frame.insets[3]}}
      } : undefined;
      if (await xml.name(block.name) === "tbl") {
        await closeLists();
        const table = new RetainedSpans(storage, signal); let rows = 0;
        const geometry = documentBlocks ? new DocxTableWidths() : undefined;
        let columnWidths: number[] | undefined;
        let tableColumns = 0;
        const tableAttribute = async (element: OfficeElement, name: string) => {
          const range = await xml.attribute(element, name);
          if (!range) return undefined;
          if (range.length > 64) throw new Error("Invalid DOCX fixed table width");
          let value = "";
          for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
          return value;
        };
        if (geometry) {
          for await (const grid of xml.elements(block.open + 1, block.end, ["tblGrid", "tr"])) {
            if (await xml.name(grid.name) === "tr") break;
            for await (const width of xml.elements(grid.open + 1, grid.end, ["gridCol"], true)) {
              geometry.add("gridCol", await tableAttribute(width, "w"));
            }
          }
          for await (const properties of xml.elements(block.open + 1, block.end, ["tblPr", "tr"])) {
            if (await xml.name(properties.name) === "tr") break;
            for await (const width of xml.elements(properties.open + 1, properties.end, ["tblW", "tblLayout"], true))
              geometry.add(await xml.name(width.name), await tableAttribute(width, "w"), await tableAttribute(width, "type"));
          }
        }
        if (bodyEnds) await bodyEnds.set(BigInt(documentBlocks!.snapshot().count), BigInt(block.first));
        documentBlocks?.beginTable();
        const borderPosition = await tableProperties?.borders.get(BigInt(block.first * 2));
        const borderSize = await tableProperties?.borders.get(BigInt(block.first * 2 + 1));
        const borders: DocxTableBorders = borderSize ? JSON.parse(new TextDecoder().decode(await storage.read(Number(borderPosition), Number(borderSize)))) : {};
        const tableFill = await tableProperties?.fills.get(BigInt(block.first));
        const tableBackground = tableFill ? (Number(tableFill) - 1).toString(16).padStart(6, "0") : undefined;
        const tableVertical: DocxCellVertical = {top: 0, bottom: 0, left: 5.4, right: 5.4};
        const marginPointer = await tableProperties?.cellMargins.get(BigInt(block.first));
        if (marginPointer !== undefined) {
          const bytes = await storage.read(Number(marginPointer), 32), view = new DataView(bytes.buffer, bytes.byteOffset, 32);
          tableVertical.top = view.getFloat64(0); tableVertical.bottom = view.getFloat64(8);
          tableVertical.left = view.getFloat64(16); tableVertical.right = view.getFloat64(24);
        }
        const emptyMergeParagraphs = new IntegerTable(storage);
        // Keep just one group descriptor; all text remains in bounded caller storage.
        async function* horizontalCells(row: OfficeElement, widths = false) {
          let group: {cell: OfficeElement; content: OfficeElement; colSpan: number; restart: boolean; verticalMerge: string | undefined} | undefined;
          for await (const cell of xml.elements(row.open + 1, row.end, ["tc"])) {
            let colSpan = 1, merge: string | undefined, verticalMerge: string | undefined;
            for await (const properties of xml.elements(cell.open + 1, cell.end, ["tcPr", "p", "tbl"], true)) {
              if (await xml.name(properties.name) !== "tcPr") break;
              for await (const property of xml.elements(properties.open + 1, properties.end, ["gridSpan", "hMerge", "vMerge"], true)) {
                const value = await tableAttribute(property, "val");
                if (await xml.name(property.name) === "hMerge") merge = value ?? "continue";
                else if (await xml.name(property.name) === "vMerge") verticalMerge = value ?? "continue";
                else if (Number.isSafeInteger(Number(value)) && Number(value) > 1) colSpan = Number(value);
              }
              if (widths && geometry) for await (const width of xml.elements(properties.open + 1, properties.end, ["tcW"], true))
                geometry.add("tcW", await tableAttribute(width, "w"), await tableAttribute(width, "type"));
            }
            if (widths) geometry?.endCell(colSpan);
            if (documentBlocks && group?.restart && merge === "continue") {
              group.colSpan += colSpan;
              group.content = {...group.content, end: cell.end};
              if (widths) {
                let onlyParagraph: OfficeElement | undefined, count = 0;
                for await (const child of xml.elements(cell.open + 1, cell.end, ["p", "tbl"], true)) {
                  if (++count > 1) break;
                  if (await xml.name(child.name) === "p") onlyParagraph = child;
                }
                if (count === 1 && onlyParagraph && (await text(onlyParagraph, true, onlyParagraph, false, true)).size === 0)
                  await emptyMergeParagraphs.set(BigInt(onlyParagraph.first), 1n);
              }
            } else {
              if (group) yield group;
              group = {cell, content: cell, colSpan, restart: merge === "restart", verticalMerge};
            }
          }
          if (group) yield group;
        }
        // Resolve vertical spans before emitting cells; indexes stay in caller storage.
        const rowSpans = new IntegerTable(storage);
        if (documentBlocks || html) {
          const active = new IntegerTable(storage);
          let rowIndex = 0;
          for await (const row of xml.elements(block.open + 1, block.end, ["tr"])) {
            let gridColumn = 0;
            for await (const {cell, colSpan, verticalMerge} of horizontalCells(row)) {
              const key = BigInt(gridColumn) * 3n, first = BigInt(cell.first);
              if (verticalMerge === "restart") {
                await active.set(key, first);
                await active.set(key + 1n, BigInt(rowIndex));
                await active.set(key + 2n, BigInt(colSpan));
              } else if (verticalMerge === "continue" && await active.get(key + 1n) === BigInt(rowIndex - 1) && await active.get(key + 2n) === BigInt(colSpan)) {
                const anchor = (await active.get(key))!;
                await rowSpans.set(anchor, (await rowSpans.get(anchor) ?? 1n) + 1n);
                await rowSpans.set(first, 0n);
                await active.set(key + 1n, BigInt(rowIndex));
              }
              gridColumn += colSpan;
            }
            rowIndex++;
          }
        }
        // Read only one edge at a time from each adjoining row, including grid spans.
        async function* rowBorders(row: OfficeElement | undefined, side: "top" | "bottom") {
          if (!row) return;
          for await (const {cell, colSpan} of horizontalCells(row)) {
            const position = await tableProperties?.inheritedCellBorders.get(BigInt(cell.first * 2));
            const size = await tableProperties?.inheritedCellBorders.get(BigInt(cell.first * 2 + 1));
            const inherited: import("./odp-cell-borders.js").OdpCellBorders = size ? JSON.parse(new TextDecoder().decode(await storage.read(Number(position), Number(size)))) : {};
            let border = inherited[side];
            for await (const properties of xml.elements(cell.open + 1, cell.end, ["tcPr", "p", "tbl"], true)) {
              if (await xml.name(properties.name) !== "tcPr") break;
              for await (const group of xml.elements(properties.open + 1, properties.end, ["tcBorders"], true))
                for await (const edge of xml.elements(group.open + 1, group.end, [side], true))
                  border = docxTableBorder(await tableAttribute(edge, "val"), await tableAttribute(edge, "sz"), await tableAttribute(edge, "color")) ?? null;
            }
            for (let column = 0; column < colSpan; column++) {
              signal?.throwIfAborted();
              yield border;
            }
          }
        }
        let tableSpacing = 0;
        for await (const properties of xml.elements(block.open + 1, block.end, ["tblPr", "tr"])) {
          if (await xml.name(properties.name) === "tr") break;
          for await (const spacing of xml.elements(properties.open + 1, properties.end, ["tblCellSpacing"], true))
            tableSpacing = Number(await tableAttribute(spacing, "w"));
        }
        let previousRow: OfficeElement | undefined, sourceRow = 0;
        for await (const row of xml.elements(block.open + 1, block.end, ["tr"])) {
          if (rowEnds) {
            let end = 0;
            for await (const paragraph of xml.elements(row.open + 1, row.end, ["p"], true)) end = paragraph.end + 1;
            await rowEnds.set(BigInt(block.first + sourceRow++), BigInt(end));
          }
          let rowTopBorder = 0, rowTopMargin = 0, rowSpacing = tableSpacing;
          for await (const properties of xml.elements(row.open + 1, row.end, ["trPr"], true))
            for await (const spacing of xml.elements(properties.open + 1, properties.end, ["tblCellSpacing"], true))
              rowSpacing = Number(await tableAttribute(spacing, "w"));
          if (documentBlocks) {
            const above = rowBorders(previousRow, "bottom");
            for await (const top of rowBorders(row, "top")) {
              const bottom = await above.next();
              rowTopBorder = Math.max(rowTopBorder, resolveDocxTableBorder(borders[previousRow ? "insideH" : "top"], top, bottom.done ? undefined : bottom.value, previousRow !== undefined)?.width ?? 0);
            }
            await above.return();
          }
          let cells = 0, bottomMargin = 0, hideEmptyRowMarks = true;
          for await (const {cell, content, colSpan, verticalMerge} of horizontalCells(row, true)) {
            if (documentBlocks) {
              const vertical = {...tableVertical};
              const inheritedTop = await tableProperties?.cellTopMargins.get(BigInt(cell.first));
              if (inheritedTop !== undefined) vertical.top = Number(inheritedTop) / 20;
              const inheritedBottom = await tableProperties?.cellBottomMargins.get(BigInt(cell.first));
              if (inheritedBottom !== undefined) vertical.bottom = Number(inheritedBottom) / 20;
              const leftMargin = await tableProperties?.cellLeftMargins.get(BigInt(cell.first));
              if (leftMargin !== undefined) vertical.left = Number(leftMargin) / 20;
              const rightMargin = await tableProperties?.cellRightMargins.get(BigInt(cell.first));
              if (rightMargin !== undefined) vertical.right = Number(rightMargin) / 20;
              const position = await tableProperties?.inheritedCellBorders.get(BigInt(cell.first * 2));
              const size = await tableProperties?.inheritedCellBorders.get(BigInt(cell.first * 2 + 1));
              const cellBorders: import("./odp-cell-borders.js").OdpCellBorders = size ? JSON.parse(new TextDecoder().decode(await storage.read(Number(position), Number(size)))) : {};
              for await (const properties of xml.elements(cell.open + 1, cell.end, ["tcPr", "p", "tbl"], true)) {
                if (await xml.name(properties.name) !== "tcPr") break;
                for await (const group of xml.elements(properties.open + 1, properties.end, ["tcBorders"], true)) {
                  for (const side of ["top", "right", "bottom", "left"] as const) {
                    const logical = side === "left" ? "start" : side === "right" ? "end" : side;
                    for await (const edge of xml.elements(group.open + 1, group.end, [side, logical], true)) {
                      const style = await tableAttribute(edge, "val");
                      if (style !== "single" && style !== "dotted" && style !== "dashed" && style !== "double" && style !== "nil" && style !== "none") throw new Error("Unsupported DOCX cell border style");
                      cellBorders[side] = docxTableBorder(style, await tableAttribute(edge, "sz"), await tableAttribute(edge, "color")) ?? null;
                      if (await xml.name(edge.name) === logical) break;
                    }
                  }
                }
              }
              for await (const properties of xml.elements(cell.open + 1, cell.end, ["tcPr", "p", "tbl"], true)) {
                if (await xml.name(properties.name) !== "tcPr") break;
                for await (const margins of xml.elements(properties.open + 1, properties.end, ["tcMar"], true))
                  for await (const edge of xml.elements(margins.open + 1, margins.end, ["top", "bottom", "left", "right", "start", "end"], true)) {
                    const name = await xml.name(edge.name);
                    const side = (name === "start" ? "left" : name === "end" ? "right" : name) as "top" | "bottom" | "left" | "right";
                    vertical[side] = docxCellMargin(await tableAttribute(edge, "w"), 0);
                  }
              }
              const inheritedAlignment = await tableProperties?.cellAlignments.get(BigInt(cell.first));
              if (inheritedAlignment === 1n || inheritedAlignment === 2n) vertical.alignment = inheritedAlignment === 1n ? "center" : "bottom";
              let hideMark = false;
              const inheritedCellFill = await tableProperties?.fills.get(BigInt(cell.first)) ?? await tableProperties?.fills.get(BigInt(row.first));
              let cellBackground = inheritedCellFill ? (Number(inheritedCellFill) - 1).toString(16).padStart(6, "0") : undefined;
              const inheritedFill = inheritedCellFill ?? tableFill;
              let fill = inheritedFill ? (Number(inheritedFill) - 1).toString(16).padStart(6, "0") : undefined;
              const inheritedDirection = await tableProperties?.directions.get(BigInt(cell.first));
              let direction: "tbRl" | "btLr" | undefined = inheritedDirection === 1n ? "tbRl" : inheritedDirection === 2n ? "btLr" : undefined;
              for await (const properties of xml.elements(cell.open + 1, cell.end, ["tcPr", "p", "tbl"], true)) {
                if (await xml.name(properties.name) !== "tcPr") break;
                for await (const property of xml.elements(properties.open + 1, properties.end, ["hideMark"], true)) {
                  const value = await tableAttribute(property, "val");
                  hideMark = value === undefined || ["1", "true", "on"].includes(value);
                }
                for await (const property of xml.elements(properties.open + 1, properties.end, ["vAlign"], true)) {
                  const value = await tableAttribute(property, "val");
                  if (value === "center" || value === "bottom") vertical.alignment = value;
                  else delete vertical.alignment;
                }
                for await (const property of xml.elements(properties.open + 1, properties.end, ["textDirection"], true)) {
                  const value = await tableAttribute(property, "val");
                  direction = docxCellDirection(value);
                }
                for await (const shading of xml.elements(properties.open + 1, properties.end, ["shd"], true)) {
                  const attribute = async (name: string) => {
                    const range = await xml.attribute(shading, name);
                    if (!range) return undefined;
                    if (range.length > 64) throw new Error("Unsupported DOCX cell shading: oversized attribute");
                    let value = "";
                    for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
                    return value;
                  };
                  let themed = false;
                  for (const name of ["themeFill", "themeFillTint", "themeFillShade", "themeColor", "themeTint", "themeShade"])
                    if (await xml.attribute(shading, name)) themed = true;
                  const value = await attribute("val"), background = await attribute("fill"), color = await attribute("color");
                  fill = docxShading(value, background, color, themed, "cell", fill, tableBackground);
                  cellBackground = docxShading(value, background, color, themed, "cell", cellBackground);
                }
              }
              const above = documentBlocks.preserveTextCase || pdf ? await docxTableAbove(xml, block, cell, cells) : undefined;
              const paragraphs = new RetainedSpans(storage, signal);
              let cellTextOffset = 0;
              const retainParagraph = async (paragraph: OfficeElement, nested = false) => {
                segmentNotes = [];
                const span = await text(paragraph, true, paragraph, false, true, docxCellTextColor(fill), above), bytes = new Uint8Array(232), view = new DataView(bytes.buffer);
                if (await emptyMergeParagraphs.get(BigInt(paragraph.first))) return span;
                view.setFloat64(216, span.comments?.position ?? 0); view.setFloat64(224, span.comments?.size ?? 0);
                view.setBigUint64(208, await paragraphProperties?.contexts.get(BigInt(paragraph.first)) ?? 0n);
                const spacingIndex = BigInt(paragraph.first) * 4n;
                [span.position, span.size, span.styles?.position ?? 0, span.styles?.size ?? 0,
                  Number(await paragraphProperties?.alignments.get(BigInt(paragraph.first)) ?? 0n),
                  Number(await paragraphProperties?.spacing.get(spacingIndex + 2n) ?? 0n),
                  Number(await paragraphProperties?.spacing.get(spacingIndex + 3n) ?? 0n),
                  Number(await paragraphProperties?.spacing.get(spacingIndex) ?? 0n),
                  Number(await paragraphProperties?.spacing.get(spacingIndex + 1n) ?? 0n),
                  Number(((await runProperties?.runs.get(BigInt(paragraph.name.start)) ?? 0n) >> 5n) & 2047n) / 2,
                  Number(await fonts?.runs.get(BigInt(paragraph.first * 3 + 1)) ?? 0n),
                  Number(await fonts?.runs.get(BigInt(paragraph.first * 3 + 2)) ?? 0n)].forEach((value, index) => view.setFloat64(index * 8, value));
                const paragraphRun = await runProperties?.paragraphStyles.get(BigInt(paragraph.name.start)) ?? 0n;
                const paragraphFamily = docxFontFamilies[Number(await fonts?.paragraphStyles.get(BigInt(paragraph.first * 3)) ?? 0n) - 1];
                // Nested layout records use nominal paragraph size for terminal leading;
                // flat cells retain their existing physical paragraph-font height.
                const paragraphSize = Number((paragraphRun >> 5n) & 2047n) / 2 || 11;
                view.setFloat64(96, nested ? paragraphSize : docxFontHeight(paragraphSize, Boolean(paragraphRun & 2n), Boolean(paragraphRun & 4n), paragraphFamily));
                view.setFloat64(104, Number(await paragraphProperties?.directions.get(BigInt(paragraph.first)) ?? 0n));
                const markRun = await runProperties?.runs.get(BigInt(paragraph.name.start)) ?? 0n;
                const markFamily = docxFontFamilies[Number(await fonts?.runs.get(BigInt(paragraph.first * 3)) ?? 0n) - 1];
                const markSize = Number((markRun >> 5n) & 2047n) / 2 || 11;
                view.setFloat64(112, docxParagraphAscent(markSize, Boolean(markRun & 2n), Boolean(markRun & 4n), markFamily));
                view.setFloat64(120, docxFontHeight(markSize, Boolean(markRun & 2n), Boolean(markRun & 4n), markFamily));
                view.setFloat64(128, Number(await paragraphProperties?.tabStops.get(BigInt(paragraph.first)) ?? -1n));
                if (segmentNotes.length) {
                  const notes = await literal(JSON.stringify(segmentNotes));
                  view.setFloat64(136, notes.position); view.setFloat64(144, notes.size);
                  segmentNotes = [];
                }
                view.setFloat64(152, span.bookmarks?.position ?? 0); view.setFloat64(160, span.bookmarks?.size ?? 0);
                const indentPointer = await paragraphProperties?.indents.get(BigInt(paragraph.first));
                if (indentPointer !== undefined) {
                  bytes.set(await storage.read(Number(indentPointer) + 16, 8), 168);
                  bytes.set(await storage.read(Number(indentPointer), 16), 176);
                }
                const list = await lists?.next(xml, paragraph, pdf);
                if (list && (list.ordered || list.format === "bullet")) {
                  const rgb = (markRun >> 17n) & 33554431n;
                  const marker = (list.caps ?? Boolean(markRun & 1n))
                    ? docxDisplayUppercase(list.marker, list.turkishCase ?? Boolean(await runProperties?.turkishCase.get(BigInt(paragraph.name.start)))) : list.marker;
                  const fontPosition = await fonts?.markers.get(BigInt(paragraph.first * 3 + 1));
                  const fontLength = await fonts?.markers.get(BigInt(paragraph.first * 3 + 2));
                  const metadata = await literal(JSON.stringify({
                    fontFamily: fontLength ? new TextDecoder().decode(await storage.read(Number(fontPosition), Number(fontLength))) : undefined,
                    id: list.id, level: list.level, number: list.number, initialStarts: list.initialStarts, levelFormats: list.levelFormats, isLegal: list.isLegal,
                    format: list.format, template: list.format === "bullet" ? marker : list.template,
                    suffix: list.suffix, alignment: list.alignment, bold: list.bold, italic: list.italic, size: list.size, prefixBytes: 0,
                    indent: {left: view.getFloat64(176), firstLine: view.getFloat64(184), right: view.getFloat64(168)},
                    markerStyle: {bold: list.bold ?? Boolean(markRun & 2n), italic: list.italic ?? Boolean(markRun & 4n),
                      // Implicit bullet sizes inherit from the item text in ODF.
                      size: list.size ?? (list.format === "bullet" ? undefined : markSize), color: list.color ?? (rgb ? ((Number(rgb) - 1) & 0xffffff).toString(16).padStart(6, "0") : undefined),
                      fontFamily: docxFontFamilies[Number(await fonts?.markers.get(BigInt(paragraph.first * 3)) ?? 0n) - 1]}
                  }));
                  view.setFloat64(192, metadata.position); view.setFloat64(200, metadata.size);
                }
                // Equal cell text offsets can belong to different (even empty) paragraphs.
                await addImages(paragraph, true, cellTextOffset, paragraph.end, false, paragraphs.count);
                cellTextOffset += span.size;
                await paragraphs.add({position: await storage.append(bytes), size: bytes.length});
                return span;
              };
              vertical.paddingTop = vertical.top;
              if (direction !== "btLr") vertical.top += rowTopBorder;
              rowTopMargin = Math.max(rowTopMargin, vertical.top);
              const layout = direction ? undefined : await retainDocxCell(xml, content, storage, signal, vertical, paragraphProperties?.alignments, retainParagraph, paragraphProperties?.indents, emptyMergeParagraphs);
              if (!layout) for await (const paragraph of xml.elements(content.open + 1, content.end, ["p"], true)) await retainParagraph(paragraph);
              await documentBlocks.setCellParagraphs(await paragraphs.finish());
              const cellText = await text(content, true, content, false, true, docxCellTextColor(fill), above);
              hideEmptyRowMarks &&= hideMark && verticalMerge === undefined && paragraphs.count <= 1 && cellText.size === 0;
              bottomMargin = Math.max(bottomMargin, vertical.bottom);
              await documentBlocks.cell(cellText, false, true, fill, direction, layout, vertical, colSpan, cellBorders, Number(await rowSpans.get(BigInt(cell.first)) ?? 1n), cellBackground ?? null); cells += colSpan;
            } else if (markup) {
              if (!cells) {
                if (!rows) await table.add(await literal(html ? `<table${tableFill ? ` style="background-color:#${Number(tableFill - 1n).toString(16).padStart(6, "0").toUpperCase()}"` : ""}>\n` : "<w:tbl>"));
                rows++; await table.add(await literal(html ? "  <tr>" : "<w:tr>"));
              }
              cells++;
              const rowSpan = html ? await rowSpans.get(BigInt(cell.first)) ?? 1n : 1n;
              if (rowSpan === 0n) continue;
              let background: string | undefined;
              if (html) {
                const inherited = await tableProperties?.fills.get(BigInt(cell.first)) ?? await tableProperties?.fills.get(BigInt(row.first)) ?? tableFill;
                let fill = inherited ? (Number(inherited) - 1).toString(16).padStart(6, "0") : undefined;
                if (inherited !== undefined) background = fill ? `#${fill.toUpperCase()}` : "transparent";
                for await (const properties of xml.elements(cell.open + 1, cell.end, ["tcPr", "p", "tbl"], true)) {
                  if (await xml.name(properties.name) !== "tcPr") break;
                  for await (const shading of xml.elements(properties.open + 1, properties.end, ["shd"], true)) {
                    let themed = false;
                    for (const name of ["themeFill", "themeFillTint", "themeFillShade", "themeColor", "themeTint", "themeShade"])
                      if (await xml.attribute(shading, name)) themed = true;
                    fill = docxShading(await tableAttribute(shading, "val"), await tableAttribute(shading, "fill"), await tableAttribute(shading, "color"), themed, "cell", fill);
                    background = fill ? `#${fill.toUpperCase()}` : "transparent";
                  }
                }
              }
              await table.add(await literal(html ? `<td${colSpan > 1 ? ` colspan="${colSpan}"` : ""}${rowSpan > 1n ? ` rowspan="${rowSpan}"` : ""}${background ? ` style="background-color:${background}"` : ""}>` : "<w:tc><w:p><w:r><w:t>"));
              if (html) {
                for await (const paragraph of xml.elements(cell.open + 1, cell.end, ["p"], true)) {
                  const content = await inlineHtml(paragraph);
                  await table.add(await literal(`<p${await htmlParagraphStyle(paragraph, false)}>`));
                  await table.add(content.size ? content : await literal("<br>"));
                  await table.add(await literal("</p>"));
                }
              } else await table.add(await escaped(await text(cell)));
              await table.add(await literal(html ? "</td>" : "</w:t></w:r></w:p></w:tc>"));
            } else {
              const above = plainText ? await docxTableAbove(xml, block, cell, cells) : undefined;
              if (cells++) await table.add(tab); else if (rows++) await table.add(newline);
              if (plainText) {
                let paragraphs = 0;
                for await (const paragraph of xml.elements(cell.open + 1, cell.end, ["p"], true)) {
                  if (paragraphs++) await table.add(newline);
                  await table.add(await text(paragraph, false, paragraph, false, true, undefined, above));
                }
              } else await table.add(await text(cell, false, cell, false, true, undefined, above));
            }
          }
          if (documentBlocks) {
            geometry?.endRow();
            tableColumns = cells;
            let repeatHeader = false, exactHeight: number | undefined, minimumHeight: number | undefined;
            for await (const properties of xml.elements(row.open + 1, row.end, ["trPr", "tc"])) {
              if (await xml.name(properties.name) !== "trPr") break;
              for await (const height of xml.elements(properties.open + 1, properties.end, ["trHeight"], true)) {
                const attribute = async (name: string) => {
                  const range = await xml.attribute(height, name);
                  if (!range) return undefined;
                  if (range.length > 64) throw new Error("Invalid DOCX row height");
                  let value = "";
                  for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
                  return value;
                };
                const value = await attribute("val"), rule = await attribute("hRule");
                const effectiveRule = cells > 0 && hideEmptyRowMarks ? "exact" : rule;
                exactHeight = docxExactRowHeight(value, effectiveRule);
                minimumHeight = effectiveRule === undefined || effectiveRule === "atLeast" ? docxExactRowHeight(value, "exact")! / 20 : undefined;
              }
              for await (const header of xml.elements(properties.open + 1, properties.end, ["tblHeader"], true)) {
                const value = await xml.attribute(header, "val");
                let setting = "";
                if (value && value.length <= 5) for await (const bytes of xml.xml.read(value)) setting += new TextDecoder().decode(bytes);
                repeatHeader = !value || ["1", "true", "on"].includes(setting);
              }
            }
            await documentBlocks.endRow(undefined, repeatHeader, exactHeight, minimumHeight, rowSpacing > 0 ? undefined : rowTopMargin, rowSpacing > 0 ? undefined : bottomMargin);
          }
          previousRow = row;
          if (markup && cells) await table.add(await literal(html ? "</tr>\n" : "</w:tr>"));
        }
        if (documentBlocks) {
          columnWidths = geometry?.finish(tableColumns,
            docxStoryLayout(documentBlocks.pageSize.width, documentBlocks.pageSize.height, documentBlocks.stories, 1, 1, 1, documentBlocks.pageSize.margins, 1, "decimal", signal, pdf ? undefined : retainedStoryWidth).contentWidth);
          const pointer = await tableProperties?.indents.get(BigInt(block.first));
          const bytes = pointer === undefined ? undefined : await storage.read(Number(pointer), 8);
          const indent = bytes ? new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0) : 0;
          await documentBlocks.endTable(false, undefined, columnWidths, borders, indent, await tableProperties?.alignments.get(BigInt(block.first)), await tableProperties?.bidiVisuals.get(BigInt(block.first)) === 1n, tableBackground);
        }
        if (rows) {
          if (markup) { await table.add(await literal(html ? "</table>\n" : "</w:tbl>")); await output.add(await table.finish()); }
          else await addBlock(await table.finish());
        }
      } else {
        let keepNext = false;
        let bottomBorder: DocxParagraphBorder | undefined;
        const spacing = paragraphProperties?.spacing, spacingIndex = BigInt(block.first) * 4n;
        const before = await spacing?.get(spacingIndex), after = await spacing?.get(spacingIndex + 1n);
        const line = await spacing?.get(spacingIndex + 2n), rule = await spacing?.get(spacingIndex + 3n);
        const spaceBefore = before ? Number(before - 1n) / 20 : undefined, spaceAfter = after ? Number(after - 1n) / 20 : undefined;
        const lineSpacing: DocxLineSpacing | undefined = line ? {line: Number(line), rule: rule === 2n ? "atLeast" : rule === 1n ? "exact" : "auto"} : undefined;
        if (documentBlocks) {
          for await (const properties of docxParagraphProperties(xml, block)) {
            for await (const borders of xml.elements(properties.open + 1, properties.end, ["pBdr"], true)) {
              for await (const bottom of xml.elements(borders.open + 1, borders.end, ["bottom"], true)) {
                const values: (string | undefined)[] = [];
                for (const name of ["val", "sz", "color", "space"]) {
                  const range = await xml.attribute(bottom, name);
                  if (range && range.length > 64) throw new Error("Invalid DOCX paragraph border attribute");
                  let value: string | undefined;
                  if (range) {
                    value = "";
                    for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
                  }
                  values.push(value);
                }
                bottomBorder = docxParagraphBorder(values[0], values[1] ?? (pdf ? "6" : undefined), values[2], values[3]);
              }
            }
            for await (const keep of xml.elements(properties.open + 1, properties.end, ["keepNext"], true)) {
              const range = await xml.attribute(keep, "val");
              let value = "";
              if (range && range.length <= 5) for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
              keepNext = !range || ["1", "true", "on"].includes(value);
            }
          }
        }
        let paragraphFill: string | undefined;
        let keepLines = false;
        if (documentBlocks) for await (const properties of docxParagraphProperties(xml, block)) {
          for await (const shading of xml.elements(properties.open + 1, properties.end, ["shd"], true)) {
            const attribute = async (name: string) => {
              const range = await xml.attribute(shading, name);
              if (!range) return undefined;
              if (range.length > 64) throw new Error("Unsupported DOCX paragraph shading: oversized attribute");
              let value = "";
              for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
              return value;
            };
            let themed = false;
            for (const name of ["themeFill", "themeFillTint", "themeFillShade", "themeColor", "themeTint", "themeShade"])
              if (await xml.attribute(shading, name)) themed = true;
            paragraphFill = docxShading(await attribute("val"), await attribute("fill"), await attribute("color"), themed, "paragraph");
          }
          for await (const keep of xml.elements(properties.open + 1, properties.end, ["keepLines"], true)) {
            const range = await xml.attribute(keep, "val");
            let value = "";
            if (range && range.length <= 5) for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
            keepLines = !range || ["1", "true", "on"].includes(value);
          }
        }
        const paragraphHeading = await heading(block);
        const paragraphList = await lists?.next(xml, block, pdf);
        let indent: DocxIndent | undefined;
        const indentPosition = await paragraphProperties?.indents.get(BigInt(block.first));
        if (indentPosition !== undefined) {
          const bytes = await storage.read(Number(indentPosition), 24);
          const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          indent = {left: view.getFloat64(0), firstLine: view.getFloat64(8), right: view.getFloat64(16)};
        }
        const tabStops = documentBlocks ? await readDocxTabStops(storage, Number(await paragraphProperties?.tabStops.get(BigInt(block.first)) ?? -1n)) : [];
        if (documentBlocks && paragraphList?.marker && paragraphList.suffix === "\t" && !tabStops.length)
          tabStops.push({position: 36, alignment: "left"});
        const justification = await paragraphProperties?.alignments.get(BigInt(block.first));
        const alignment = justification === 1n ? "center" : justification === 2n ? "right" : justification === 3n ? "both" : justification === 4n ? "distribute" : undefined;
        if (documentBlocks && await paragraphProperties?.breaks.get(BigInt(block.first))) await documentBlocks.addPageBreak(true);
        const firstBlock = documentBlocks?.snapshot().count;
        if (content && !content.done) {
          if (block.first === content.value.first) contentStart = firstBlock!;
          if (block.first === content.value.cache) contentTitleEnd = firstBlock!;
        }
        // A page float has no flow height, but its empty owning paragraph does.
        // Retain that line before the pictures so pagination moves them together.
        let anchorOnly = false;
        if (pdf && documentBlocks && !paragraphList) for await (const item of xml.elements(block.open + 1, block.end,
          ["anchor", "inline", "pict", "t", "tab", "br", "cr", "oMath", "oMathPara", "sym", "noBreakHyphen", "softHyphen", "fldSimple", "fldChar", "commentReference", "commentRangeEnd", "bookmarkStart", "bookmarkEnd", ...resolveNotes.keys()], true)) {
          const name = await xml.name(item.name);
          if (name === "t" && !item.body.length) continue;
          if (name !== "anchor") { anchorOnly = false; break; }
          anchorOnly = true;
        }
        if (anchorOnly) await documentBlocks!.paragraph({position: 0, size: 0}, paragraphHeading, undefined, 0, alignment, indent, tabStops);
        async function* segments() {
          if (!documentBlocks) { yield {element: block, pageBreak: undefined}; return; }
          let first = dropCap?.block.open ?? block.open;
          let pending: {first: number; end: number; type: string} | undefined;
          for await (const item of xml.elements(first + 1, block.end, ["drawing", "pict", "br", "cr", "oMathPara", "oMath", "t", "tab", "sym", "noBreakHyphen", "softHyphen", "fldSimple", "fldChar", ...resolveNotes.keys()], true)) {
            const name = await xml.name(item.name);
            if (name === "br" || name === "cr") {
              const type = await fieldValue(await xml.attribute(item, "type"));
              if (type === "page" || type === "column") {
                // Keep one deferred hard break; page takes precedence over column.
                pending = {first: pending?.first ?? item.first, end: item.end, type: pending?.type === "page" ? "page" : type};
              } else pending = undefined; // A soft line consumes only pending hard breaks.
              continue;
            }
            if (name === "t" && !item.body.length) continue;
            if (pending) {
              if (pending.first > first + 1) yield {element: {...block, open: first, end: pending.first}, pageBreak: undefined};
              yield {element: {...block, open: pending.first - 1, end: pending.end + 1}, pageBreak: pending.type};
              first = pending.end;
              pending = undefined;
            }
            if (name !== "drawing" && name !== "pict" && name !== "oMathPara") continue;
            if (pdf && name !== "oMathPara") {
              const content = await xml.elements(item.open + 1, item.end, ["txbxContent"], true).next();
              if (!content.done) {
                const geometry = await retainedDocxTextFrame(xml, item);
                if (geometry) {
                  if (geometry.inline) {
                    const image = await literal(JSON.stringify({position: 0, size: 0, width: geometry.width, height: geometry.height, margins: {left: 0, right: 0}, textFrame: item.first}));
                    await inlineImages.set(BigInt(item.first * 2), BigInt(image.position));
                    await inlineImages.set(BigInt(item.first * 2 + 1), BigInt(image.size));
                  }
                  continue;
                }
              }
            }
            if (!pdf && paragraphPictures === "all" && name === "pict" && await docxTextBox(xml, item)) continue;
            if (paragraphPictures && name === "drawing") {
              let inline = false;
              for await (const ignored of xml.elements(item.open + 1, item.end, ["inline"])) { inline = true; break; }
              if (inline || paragraphPictures === "all") continue;
            }
            if (item.first > first + 1) yield {element: {...block, open: first, end: item.first}, pageBreak: undefined};
            let textBox = false;
            if (name === "pict") for await (const box of xml.elements(item.open + 1, item.end, ["txbxContent"])) {
              // Keep authored paragraphs as separate retained blocks. A line
              // break would render two lines but flatten editable paragraph structure.
              for await (const paragraph of xml.elements(box.open + 1, box.end, ["p"], true)) {
                textBox = true;
                yield {element: paragraph, pageBreak: undefined};
              }
            }
            if (!textBox) yield {element: {...block, open: item.first - 1, end: item.end + 1}, pageBreak: undefined};
            first = item.end;
          }
          if (pending) {
            if (pending.first > first + 1) yield {element: {...block, open: first, end: pending.first}, pageBreak: undefined};
            yield {element: {...block, open: pending.first - 1, end: pending.end + 1}, pageBreak: pending.type, paragraphEnd: true};
            first = pending.end;
          }
          if (first < block.end) yield {element: {...block, open: first}, pageBreak: undefined};
        }
        let firstSegment = true;
        for await (const segment of segments()) {
          if (segment.pageBreak) {
            // Keep an empty source paragraph before its deferred page break in ODT.
            if (segment.pageBreak === "page" && (firstInSection || !pdf && paragraphPictures === "all" && "paragraphEnd" in segment) && documentBlocks!.snapshot().count === firstBlock)
              await documentBlocks!.paragraph({position: 0, size: 0}, paragraphHeading, undefined, 0, alignment, indent, tabStops);
            await documentBlocks!.addParagraphBreak(firstBlock!, segment.pageBreak === "column");
            continue;
          }
          const element = segment.element;
          segmentNotes = [];
          let mixedPictures = false, hasText = false, floatingPicture = false;
          if (paragraphPictures) for await (const run of xml.elements(element.open + 1, element.end, ["t", "inline", ...(paragraphPictures === "all" ? ["anchor"] : [])], true)) {
            const name = await xml.name(run.name);
            if (name === "anchor") floatingPicture = true;
            else if (name === "inline") mixedPictures = true;
            else if (run.body.length) hasText = true;
            if (floatingPicture || mixedPictures && hasText) break;
          }
          mixedPictures = floatingPicture || mixedPictures && (paragraphPictures === "all" || hasText);
          if (mixedPictures) await addImages(element, false, 0, block.end, true);
          const value = await text(element, !!documentBlocks, dropCap ? {...block, open: dropCap.block.open} : block, paragraphHeading), list = firstSegment ? paragraphList : undefined;
          firstSegment = false;
          if (html && list) {
            await closeLists(list.level);
            const current = htmlLists.at(-1);
            if (current?.level === list.level && (current.id !== list.id || current.ordered !== list.ordered)) await closeLists(list.level - 1);
            if (htmlLists.at(-1)?.level === list.level) await output.add(await literal("</li>\n"));
            else {
              const type = new Map([["lowerLetter", "a"], ["upperLetter", "A"], ["lowerRoman", "i"], ["upperRoman", "I"]]).get(list.format);
              await output.add(await literal(list.ordered ? `<ol start="${list.number}"${type ? ` type="${type}"` : ""}>\n` : "<ul>\n"));
              htmlLists.push(list);
            }
            await output.add(await literal(list.ordered ? `<li value="${list.number}">` : "<li>"));
            await output.add(await inlineHtml(block));
          } else {
            await closeLists();
            let emptyEndnote = false;
            if (!value.size && value.styles?.size) {
              for await (const reference of xml.elements(element.open + 1, element.end, ["endnoteReference"], true)) {
                emptyEndnote = await xml.name(reference.name) === "endnoteReference";
                if (emptyEndnote) break;
              }
            }
            if (value.size || element.first !== block.first || value.formText || value.indexMark || (documentBlocks?.preserveTextCase && value.hiddenAssignment || documentBlocks && !pdf && value.variableReference) || emptyEndnote || value.comments?.size || value.bookmarks?.size || list || plainText ||
              html && !(await xml.elements(block.open + 1, block.end, ["bookmarkStart", "inline", ...htmlNotes.keys()], true).next()).done) {
              const inherited = await runProperties?.runs.get(BigInt(block.name.start)) ?? 0n;
              const marker = plainText && list?.format === "bullet" ? ["•", "◦", "▪"][list.level % 3] : documentBlocks && list?.marker && (list.caps ?? Boolean(inherited & 1n))
                ? docxDisplayUppercase(list.marker, list.turkishCase ?? Boolean(await runProperties?.turkishCase.get(BigInt(block.name.start)))) : list?.marker;
              const prefix = encoder.encode(marker ? (plainText ? "    ".repeat(list!.level + 1) : "") + marker + (documentBlocks ? list!.suffix : " ") : "");
              const marked = prefix.length ? await retain((async function* () { yield prefix; yield* read(value); })()) : value;
              if (documentBlocks) {
                if (list && (list.ordered || list.format === "bullet")) {
                  const fontPosition = await fonts?.markers.get(BigInt(block.first * 3 + 1));
                  const fontLength = await fonts?.markers.get(BigInt(block.first * 3 + 2));
                  await documentBlocks.setDocxList({
                    fontFamily: fontLength ? new TextDecoder().decode(await storage.read(Number(fontPosition), Number(fontLength))) : undefined,
                    id: list.id, level: list.level, number: list.number, initialStarts: list.initialStarts, levelFormats: list.levelFormats, isLegal: list.isLegal, format: list.format, template: list.format === "bullet" ? marker! : list.template,
                    suffix: list.suffix, alignment: list.alignment, bold: list.bold, italic: list.italic, size: list.size, prefixBytes: prefix.length, indent
                  });
                }
                if (list?.marker) {
                  const label = new Uint8Array(120), view = new DataView(label.buffer);
                  // Body styles keep their existing prefix shift; the label starts before it.
                  view.setFloat64(0, -prefix.length);
                  view.setFloat64(8, prefix.length);
                  const inheritedAlignment = (inherited >> 48n & 3n);
                  const verticalAlign = list.verticalAlign ?? (inheritedAlignment === 1n ? "superscript" : inheritedAlignment === 2n ? "subscript" : "baseline");
                  view.setFloat64(64, verticalAlign === "superscript" ? 1 : verticalAlign === "subscript" ? -1 : 0);
                  view.setFloat64(24, Number(list.italic ?? Boolean(inherited & 4n)));
                  view.setFloat64(16, Number(list.bold ?? Boolean(inherited & 2n)));
                  view.setInt32(112, list.characterSpacing ?? (Number(await runProperties?.spacing.get(BigInt(block.name.start)) ?? 2147483648n) - 2147483648));
                  view.setFloat64(72, list.size ?? (Number((inherited >> 5n) & 2047n) / 2 || (paragraphHeading ? 18 : 11)));
                  const rgb = (inherited >> 17n) & 33554431n;
                  const color = list.color ?? (rgb ? ((Number(rgb) - 1) & 0xffffff).toString(16).padStart(6, "0") : undefined);
                  if (color) label.set(encoder.encode(color), 80);
                  // Numbering underline comes from the level, never the paragraph.
                  label[87] = list.underline;
                  if (list.underlineColor) view.setUint32(92, parseInt(list.underlineColor, 16) + 1);
                  // Single/double generated suffixes use the numbering-font blank painter.
                  if (list.underline >= 4) label[88]! |= 8;
                  label[86] = (list.doubleStrike ?? Boolean(await runProperties?.doubleStrikes.get(BigInt(block.name.start))))
                    ? 2 : Number(list.strike ?? Boolean(inherited & (1n << 42n)));
                  if (list.autoKerning ?? Boolean(inherited & 65536n)) label[86]! |= 128;
                  label[118] = Number(list.outline ?? Boolean(inherited & (1n << 62n)));
                  label[118] |= (list.emphasis ?? Number(await runProperties?.emphasis.get(BigInt(block.name.start)) ?? 0n)) << 4;
                  label[119] = Number(list.emboss ?? Boolean(inherited & (1n << 63n)));
                  if (list.shadow ?? Boolean(await runProperties?.shadows.get(BigInt(block.name.start)))) label[118] |= 4;
                  if (list.imprint ?? Boolean(await runProperties?.imprints.get(BigInt(block.name.start)))) label[118]! |= 8;
                  label[89] = Number(await fonts?.markers.get(BigInt(block.first * 3)) ?? 0n);
                  const smallCaps = (list.smallCaps ?? Boolean(inherited & 16n)) && !(list.caps ?? Boolean(inherited & 1n));
                  const turkishCase = list.turkishCase ?? Boolean(await runProperties?.turkishCase.get(BigInt(block.name.start)));
                  label[90] = Number(smallCaps);
                  if (smallCaps && turkishCase) label[88]! |= 128;
                  const markerSize = docxScript(view.getFloat64(72), verticalAlign === "superscript" || verticalAlign === "subscript" ? verticalAlign : undefined, !!view.getFloat64(16), !!view.getFloat64(24), docxFontFamilies[label[89]! - 1]).size;
                  const markerWidth = (text: string, small: boolean, turkish: boolean) => {
                    let width = 0, previous = "";
                    for (const part of small ? docxSmallCaps(text, markerSize, turkish) : [{text, size: markerSize}])
                      for (const character of part.text) {
                        const tracking = docxCharacterSpacing(view.getInt32(112), part.size);
                        width += docxRunWidth(character, part.size, !!view.getFloat64(16), !!view.getFloat64(24), docxFontFamilies[label[89]! - 1])
                          + (label[86]! & 128 ? runKerning(previous, character, !!view.getFloat64(16), !!view.getFloat64(24), docxFontFamilies[label[89]! - 1]) * part.size : 0)
                          + (previous ? tracking : Math.max(0, tracking));
                        previous = character;
                      }
                    return width;
                  };
                  if (list.alignment === "center" || list.alignment === "right" || list.alignment === "end") {
                    // Align the label and its space suffix, then resume the original
                    // paragraph indent on wrapped lines. Tabs retain their own stops.
                    const text = marker! + (list.suffix === " " ? " " : "");
                    const size = markerSize;
                    let lastSize = size;
                    if (smallCaps) for (const part of docxSmallCaps(text, size, turkishCase)) lastSize = part.size;
                    // Alignment excludes the positive terminal advance retained for body placement.
                    const width = markerWidth(text, smallCaps, turkishCase) - Math.max(0, docxCharacterSpacing(view.getInt32(112), lastSize));
                    indent = {...indent, left: indent?.left ?? 0, firstLine: (indent?.firstLine ?? 0) - width / (list.alignment === "center" ? 2 : 1)};
                  }
                  // Writer measures the label advance with the first body run's casing,
                  // while painting the level's independently resolved capitals.
                  if (list.suffix !== "\t") {
                    let bodyProperties = inherited, bodyTurkish = Boolean(await runProperties?.turkishCase.get(BigInt(block.name.start)));
                    for await (const run of xml.elements(block.open + 1, block.end, ["t"], true)) {
                      bodyProperties = await runProperties?.runs.get(BigInt(run.name.start)) ?? inherited;
                      bodyTurkish = Boolean(await runProperties?.turkishCase.get(BigInt(run.name.start)));
                      break;
                    }
                    const bodyCaps = Boolean(bodyProperties & 1n);
                    const measured = bodyCaps ? docxDisplayUppercase(list.marker, bodyTurkish) : list.marker;
                    const advance = markerWidth(measured, !bodyCaps && Boolean(bodyProperties & 16n), bodyTurkish)
                      - markerWidth(marker!, smallCaps, turkishCase);
                    label[119]! |= 4; view.setFloat64(48, advance);
                  }
                  const highlight = list.highlight ?? Object.values(docxNoteHighlightColors)[Number((inherited >> 43n) & 31n) - 1];
                  const inheritedShading = await runProperties?.shading.get(BigInt(block.name.start));
                  const shading = list.shading ?? (inheritedShading ? Number(inheritedShading - 1n).toString(16).padStart(6, "0") : undefined);
                  const border = list.border ?? unpackRunBorder(await runProperties?.borders.get(BigInt(block.name.start)) ?? 0n);
                  if (border || highlight || shading) {
                    const payload = await literal(JSON.stringify({border: border || undefined, shading: highlight || shading, tabShading: shading || undefined, markerAdvance: label[119]! & 4 ? view.getFloat64(48) : undefined}));
                    label[118]! |= 2;
                    view.setFloat64(48, payload.position); view.setFloat64(56, payload.size);
                  }
                  const bodyStyles = value.styles;
                  value.styles = await retain((async function* () { yield label; if (bodyStyles) yield* read(bodyStyles); })());
                }
                await documentBlocks.addFootnotes(segmentNotes);
                if (value.comments?.size) await comments.attach(documentBlocks.snapshot().count, value.comments, prefix.length, marked.size);
                if (value.bookmarks?.size) await bookmarks.attach(documentBlocks.snapshot().count, value.bookmarks, prefix.length);
                if (element.first !== block.first) {
                  const index = documentBlocks.snapshot().count;
                  await documentBlocks.setParagraphSpacing(index, index, undefined, spaceAfter ?? 0);
                }
                if (wpsFrame) await documentBlocks.setTextFrame(wpsFrame);
                if (pdfFrame) await documentBlocks.setTextFrame(pdfFrame);
                await documentBlocks.paragraph(marked, paragraphHeading, value.styles, prefix.length, alignment, indent, tabStops);
                if (wpsFrame) wpsFrame.first = false;
                if (indent) indent = {...indent, firstLine: 0};
              }
              else await addBlock(marked, await heading(block), false, block);
            }
          }
          if (!mixedPictures) await addImages(element, false, 0, block.end);
        }
        if (documentBlocks && documentBlocks.snapshot().count === firstBlock) {
          // A section-only carrier is not another paragraph unless its section is empty.
          if (!pdf && paragraphPictures === "all" && !firstInSection && !currentSection.done) {
            const properties = await docxParagraphProperties(xml, block).next();
            if (!properties.done && properties.value.first === block.open + 1 && properties.value.end + 1 === block.end &&
                currentSection.value.first === properties.value.open + 1 && currentSection.value.end + 1 === properties.value.end) continue;
          }
          if (wpsFrame) await documentBlocks.setTextFrame(wpsFrame);
          if (pdfFrame) await documentBlocks.setTextFrame(pdfFrame);
          await documentBlocks.paragraph({position: 0, size: 0}, paragraphHeading, undefined, 0, alignment, indent, tabStops);
        }
        if (documentBlocks && dropCap && dropCap.lines >= 2) await documentBlocks.setDropCap(firstBlock!, dropCap);
        if (bodyEnds) for (let index = firstBlock!; index < documentBlocks!.snapshot().count; index++)
          await bodyEnds.set(BigInt(index), BigInt(block.end + 1));
        if (documentBlocks) await documentBlocks.setParagraphFont(firstBlock!, documentBlocks.snapshot().count,
          await runProperties?.runs.get(BigInt(block.name.start)) ?? 0n,
          {position: Number(await fonts?.runs.get(BigInt(block.first * 3 + 1)) ?? 0n), size: Number(await fonts?.runs.get(BigInt(block.first * 3 + 2)) ?? 0n)});
        if (documentBlocks && justification) await documentBlocks.setImageAlignment(firstBlock!, documentBlocks.snapshot().count, justification);
        if (documentBlocks) await documentBlocks.setOutline(firstBlock!, documentBlocks.snapshot().count, Number(await outlineLevels?.get(BigInt(block.first)) ?? 0n));
        if (documentBlocks && keepNext) await documentBlocks.setKeepNext(firstBlock!, documentBlocks.snapshot().count);
        if (documentBlocks && keepLines) await documentBlocks.setKeepLines(firstBlock!, documentBlocks.snapshot().count);
        if (documentBlocks && (await paragraphProperties?.hyphenation.get(BigInt(block.first)) ?? BigInt(autoHyphenation)) === 1n)
          await documentBlocks.setHyphenation(firstBlock!, documentBlocks.snapshot().count);
        const hangingPunctuation = await paragraphProperties?.hangingPunctuation.get(BigInt(block.first));
        if (documentBlocks && hangingPunctuation !== undefined)
          await documentBlocks.setHangingPunctuation(firstBlock!, documentBlocks.snapshot().count, hangingPunctuation === 1n);
        if (documentBlocks && await paragraphProperties?.unsnapped.get(BigInt(block.first)))
          await documentBlocks.setUnsnapped(firstBlock!, documentBlocks.snapshot().count);
        if (documentBlocks && await paragraphProperties?.suppressedLineNumbers.get(BigInt(block.first)))
          await documentBlocks.setSuppressLineNumbers(firstBlock!, documentBlocks.snapshot().count);
        if (documentBlocks && await paragraphProperties?.widows.get(BigInt(block.first)))
          await documentBlocks.setWidowControl(firstBlock!, documentBlocks.snapshot().count);
        if (documentBlocks) await documentBlocks.setLineSpacing(firstBlock!, documentBlocks.snapshot().count, lineSpacing);
        if (documentBlocks) await documentBlocks.setTextAlignment(firstBlock!, documentBlocks.snapshot().count,
          await paragraphProperties?.textAlignments.get(BigInt(block.first)));
        if (documentBlocks) await documentBlocks.setDirection(firstBlock!, documentBlocks.snapshot().count,
          await paragraphProperties?.directions.get(BigInt(block.first)) === 1n);
        if (documentBlocks) await documentBlocks.setParagraphFill(firstBlock!, documentBlocks.snapshot().count, paragraphFill);
        const lastParagraphBlock = anchorOnly ? firstBlock! : documentBlocks ? documentBlocks.snapshot().count - 1 : 0;
        if (documentBlocks) await documentBlocks.setParagraphSpacing(firstBlock!, lastParagraphBlock, spaceBefore, spaceAfter ?? (pdf && !paragraphHeading ? 0 : undefined), await paragraphProperties?.contexts.get(BigInt(block.first)));
        if (documentBlocks && bottomBorder) await documentBlocks.setBottomBorder(lastParagraphBlock, bottomBorder);
        if (documentBlocks && content && !content.done && block.first === content.value.end) {
          const settings = content.value;
          const category = settings.kind === "illustration" ? await literal(settings.category) : undefined;
          const records = settings.kind === "bibliography"
            ? documentBlocks.bibliographies ??= new IntegerTable(storage)
            : settings.kind === "illustration"
            ? documentBlocks.illustrationIndexes ??= new IntegerTable(storage)
            : settings.kind === "alphabetical"
            ? documentBlocks.alphabeticalIndexes ??= new IntegerTable(storage)
            : documentBlocks.tablesOfContents ??= new IntegerTable(storage);
          const values = settings.kind === "bibliography"
            ? [documentBlocks.snapshot().count]
            : settings.kind === "illustration"
            ? [documentBlocks.snapshot().count, category!.position, category!.size]
            : settings.kind === "alphabetical"
            ? [documentBlocks.snapshot().count, Number(settings.separators), Number(settings.runIn)]
            : [documentBlocks.snapshot().count, contentTitleEnd, settings.level, Number(settings.marks)];
          for (const [index, value] of values.entries())
            await records.set(BigInt(contentStart * values.length + index), BigInt(value));
          content = await contents!.next();
        }
      }
    }
    if (remainingNotes) throw new Error("Unsupported DOCX footnote/endnote reference location");
    await emitEndnotes(true);
    await emitEndnotes(false);
    if (documentBlocks?.preserveTextCase) documentBlocks.characterStyleDefinitions = await storyCharacterStyles.finish();
    await closeLists();
    if (html) await output.add(await htmlNoteBodies.finish());
    if (markup) await output.add(await literal(html ? "</body></html>\n" : docxDocumentSuffix));
    // Resolve after final bookmark placement, then reflow the replacement text.
    // Names and labels stay in bounded storage like the existing destinations.
    if (pdfPageReferences && documentBlocks) {
      const values = new SpanMap(storage, signal);
      let changed = !bookmarkPages;
      documentBlocks.recordBookmarkPage = async (name, _page, label) => {
        if (!await pdfPageReferences!.get(name)) return;
        const previous = await bookmarkPages?.values.get(name);
        changed ||= !previous || new TextDecoder().decode(await storage.read(previous.position, previous.size)) !== label;
        await values.set(name, await literal(label));
      };
      documentBlocks.resolveBookmarkReferences = async () => {
        if (!changed) return;
        signal.throwIfAborted();
        if ((bookmarkPages?.pass ?? 0) >= 16) throw new Error("DOCX bookmark reference pagination did not converge");
        // Share the final labels with the TXT caller across pagination passes.
        bookmarkPages ??= {values, pass: 0};
        bookmarkPages.values = values;
        bookmarkPages.pass++;
        const text = new RetainedOfficeBlocks(storage, signal);
        await retainDocxText(storage, source, context, separator, markup, text, paragraphPictures, footnoteNumbers,
          defaultCompatibilityMode, pdf, footerOrder, notePageCount, bookmarkPages);
        return {text, snapshot: text.snapshot()};
      };
    }
    const result = await output.finish(); failed = false; return result;
  } finally {
    try { await numberingXml?.xml.close().catch(error => { if (!failed) throw error; }); }
    finally {
      try { await numberingStyles?.xml.close().catch(error => { if (!failed) throw error; }); }
      finally {
        try { await settings?.xml.close().catch(error => { if (!failed) throw error; }); }
        finally { await xml.xml.close().catch(error => { if (!failed) throw error; }); }
      }
    }
  }
}
