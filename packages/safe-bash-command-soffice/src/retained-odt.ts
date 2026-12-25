import { odtScriptSpans } from "./retained-odt-scripts.js";
import {docxTextAlignments} from "./docx-text-alignment.js";
import {docxPageNumberFormats} from "./docx-page-size.js";
import {retainOdtHtml} from "./retained-odt-html.js";
import { odtDocxRubyAlignments } from "./retained-odt-docx-ruby.js";
import { retainOdtDocxSections } from "./retained-odt-docx-sections.js";
import {retainOdtSectionColumns} from "./retained-odt-section-columns.js";
import { retainOdtDocxTextFrames } from "./retained-odt-docx-text-frames.js";
import { retainOdtImageProperties } from "./retained-odt-image-properties.js";
import {retainOdtChapters} from "./retained-odt-chapters.js";
import { retainOdtDocxSettings } from "./retained-odt-docx-settings.js";
import { odtDocumentStatistics } from "./retained-odt-statistics.js";
import { retainOdtCustomFieldValues } from "./retained-odt-custom-fields.js";
import { retainOdtCustomProperties } from "./retained-odt-custom-properties.js";
import { retainOdtDateFields } from "./retained-odt-createdate.js";
import { retainOdtDocxInsertions } from "./retained-odt-docx-insertions.js";
import { retainOdtDocxTableWidths } from "./retained-odt-docx-table-widths.js";
import { odtNames, retainOdtNames } from "./retained-odt-names.js";
import { retainOdtDocxCellProperties } from "./retained-odt-docx-cell-properties.js";
import { retainOdtDocxPictureStyles } from "./retained-odt-docx-picture-styles.js";
import { docxPageEdges } from "./docx-page-borders.js";
import { odtExportLineSpacing } from "./retained-odt-spacing.js";
import { odtCapitalize } from "./odt-capitalize.js";
import { retainDocumentProperty } from "./retained-document-property.js";
import { retainTextPdf } from "./retained-pdf.js";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { OdtDocxParts } from "./retained-odt-docx-parts.js";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import {retainOdtIndexMarks} from "./retained-odt-index-marks.js";
import { retainOdtReferenceMarks } from "./retained-odt-reference-marks.js";
import { retainOdtSequenceReferences } from "./retained-odt-sequence-references.js";
import { retainOdtLists } from "./retained-odt-lists.js";
import { retainOdtBlocks } from "./retained-odt-blocks.js";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import { docxDocumentPrefix, docxDocumentSuffix } from "./docx-parts.js";
import { createZipCodec } from "@poe-code/office-package/zip";
import { openRetainedXml, resolveOfficeResources, type RetainedXml, type XmlLexicalToken } from "@poe-code/office-xml";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { escapeHtmlText } from "./html.js";
import { retainXmlText } from "./retained-xml-text.js";
import { retainOdtDocxLists } from "./retained-odt-docx-lists.js";
import { retainOdtDocxParagraphProperties } from "./retained-odt-docx-paragraph-properties.js";
import { retainOdtHeader } from "./retained-odt-header.js";
import { renderDocxStory, retainedStoryWidth } from "./docx-stories.js";
import { retainOdtDocxRuns, type OdtDocxRuns } from "./retained-odt-docx-runs.js";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";

interface OdtOutput { readonly paragraphSeparator?: string; readonly plainText?: boolean; readonly htmlTitle?: string; readonly docx?: OdtDocxParts; readonly blocks?: RetainedOfficeBlocks; readonly bodyFontSize?: number; readonly filterOptions?: string | undefined; readonly inputPath?: string | undefined }

/** ODT/ODS/ODP text, HTML and WordprocessingML: values and output spans stay in caller storage. */
export async function retainOdtText(storage: PagedStorage, source: SofficeSnapshot, context: RetainedSofficeContext, options: OdtOutput = {}): Promise<SofficeSnapshot> {
  const { signal } = context, codec = createZipCodec();
  const limits = resolveOfficeResources({ archiveLimits: { chunkSize: 16384 } }).archiveLimits;
  let metadata: SofficeSnapshot | undefined;
  let content: SofficeSnapshot | undefined, styles: SofficeSnapshot | undefined, settings: SofficeSnapshot | undefined;
  const resources = new SpanMap(storage, signal);
  await codec.readZipArchive({ size: source.size, read: (offset, maximum) => storage.read(source.position + offset, Math.min(16384, maximum, source.size - offset)) }, limits, signal, {
    storage, async onEntry(entry) {
      const position = storage.allocate(0);
      let size = 0;
      for await (const bytes of codec.decodeZipEntry(entry, limits, signal)) {
        signal.throwIfAborted();
        if (entry.name === "content.xml" || options.plainText && entry.name === "styles.xml" || options.blocks || options.docx) { await storage.append(bytes); size += bytes.length; }
      }
      if ((options.blocks || options.docx) && entry.name === "settings.xml") settings = {position, size};
      if ((options.blocks || options.docx) && entry.name === "meta.xml") metadata = { position, size };
      if (entry.name === "content.xml") content = { position, size };
      if ((options.plainText || options.blocks || options.docx) && entry.name === "styles.xml") styles = { position, size };
      if (options.blocks || options.docx) {
        const name = new TextEncoder().encode(entry.name);
        await resources.set({position: await storage.append(name), size: name.length}, {position, size});
      }
    }
  });
  const open = (retained: SofficeSnapshot) => openRetainedXml((async function* () {
    for (let offset = 0; offset < retained.size; offset += 16384) {
      signal.throwIfAborted();
      yield new Uint8Array(await storage.read(retained.position + offset, Math.min(16384, retained.size - offset)));
    }
  })(), { signal, workingStorage: { fs: context.fs, directory: context.cwd } });
  const xml = await open(content ?? { position: storage.allocate(0), size: 0 });
  let failed = true;
  try {
    if (options.htmlTitle !== undefined) {
      if (content?.size === 0) throw new Error("Invalid XML: incomplete document");
      const result = await retainOdtHtml(xml, storage, signal, options.htmlTitle);
      if (result) {failed = false; return result;}
    }
    let tabsRelativeToIndent = true;
    if (options.blocks || options.docx) {
      // New documents keep the Writer default. Importing configuration settings
      // resets an omitted property to false, independently of page/font defaults.
      if (options.blocks) options.blocks.propLineSpacingShrinksFirstLine = true;
      if (settings) {
        const settingsXml = await open(settings);
        try {
          const configuration = new OfficeXml(settingsXml, storage, signal);
          await configuration.retain();
          const attribute = async (element: OfficeElement, name: string) => {
            const range = await configuration.attribute(element, name);
            if (!range || range.length > 64) return undefined;
            let value = "";
            for await (const bytes of settingsXml.value(range, true)) value += new TextDecoder().decode(bytes);
            return value;
          };
          for await (const set of configuration.elements(0, configuration.count, ["config-item-set"], true)) {
            if (await attribute(set, "name") !== "ooo:configuration-settings") continue;
            if (options.blocks) {
              options.blocks.propLineSpacingShrinksFirstLine = false;
              options.blocks.addExternalLeading = false;
            }
            // xmlimp.cxx enables this legacy override only for imported settings.
            let forceZeroExternalLeading = true;
            for await (const item of configuration.elements(set.open + 1, set.end, ["config-item"], true)) {
              const name = await attribute(item, "name");
              if (name !== "TabsRelativeToIndent" && name !== "TabOverSpacing" && name !== "TabOverMargin" && name !== "PropLineSpacingShrinksFirstLine" && name !== "AddExternalLeading" && name !== "UnxForceZeroExtLeading" && name !== "IgnoreTabsAndBlanksForLineCalculation" && name !== "ApplyTextAttrToEmptyLineAtEndOfParagraph" && name !== "AlignTabStopPosition" || await attribute(item, "type") !== "boolean" || item.body.length > 64) continue;
              let value = "";
              for await (const bytes of settingsXml.value(item.body, true)) value += new TextDecoder().decode(bytes);
              if (name === "TabsRelativeToIndent") tabsRelativeToIndent = value.trim() !== "false" && value.trim() !== "0";
              else if (!options.blocks) continue;
              else if (name === "TabOverSpacing") options.blocks.tabOverSpacing = value.trim() === "true" || value.trim() === "1";
              else if (name === "TabOverMargin") options.blocks.tabOverMargin = value.trim() === "true" || value.trim() === "1";
              else if (name === "AddExternalLeading") options.blocks.addExternalLeading = value.trim() !== "false" && value.trim() !== "0";
              else if (name === "UnxForceZeroExtLeading") forceZeroExternalLeading = value.trim() === "true" || value.trim() === "1";
              else if (name === "IgnoreTabsAndBlanksForLineCalculation") options.blocks.ignoreTabsAndBlanksForLineCalculation = value.trim() === "true" || value.trim() === "1";
              else if (name === "ApplyTextAttrToEmptyLineAtEndOfParagraph") options.blocks.applyTextAttrToEmptyLineAtEndOfParagraph = value.trim() !== "false" && value.trim() !== "0";
              else if (name === "AlignTabStopPosition") options.blocks.alignTabStopPosition = value.trim() !== "false" && value.trim() !== "0";
              else options.blocks.propLineSpacingShrinksFirstLine = value.trim() === "true" || value.trim() === "1";
            }
            // Select the existing physical metric once, regardless of item order.
            if (options.blocks) options.blocks.addExternalLeading = options.blocks.addExternalLeading !== false && !forceZeroExternalLeading;
          }
        } finally { await settingsXml.close(); }
      }
    }
    if (options.blocks) {
      if (metadata) {
        options.blocks.documentKeywords = await retainDocumentProperty(storage, metadata, context, "keyword", "urn:oasis:names:tc:opendocument:xmlns:meta:1.0", ", ");
        options.blocks.documentRevision = await retainDocumentProperty(storage, metadata, context, "editing-cycles", "urn:oasis:names:tc:opendocument:xmlns:meta:1.0");
        options.blocks.documentLastEditor = await retainDocumentProperty(storage, metadata, context, "creator");
        options.blocks.documentModified = await retainDocumentProperty(storage, metadata, context, "date");
        options.blocks.documentTitle = await retainDocumentProperty(storage, metadata, context, "title");
        options.blocks.documentSubject = await retainDocumentProperty(storage, metadata, context, "subject");
        options.blocks.documentDescription = await retainDocumentProperty(storage, metadata, context, "description");
        options.blocks.documentAuthor = await retainDocumentProperty(storage, metadata, context, "initial-creator", "urn:oasis:names:tc:opendocument:xmlns:meta:1.0");
      }
      const styleXml = styles ? await open(styles) : undefined;
      try {
        if (styleXml) options.blocks.pageSize.margins = await retainOdtHeader(xml, styleXml, storage, signal, options.blocks, resources);
        options.blocks.pageNumberFormat = options.blocks.pageSize.pageNumberFormat;
        const sections = await retainOdtSectionColumns(xml, styleXml, storage, context, options.blocks);
        await retainOdtBlocks(xml, storage, signal, options.blocks, resources, styleXml, options.bodyFontSize, options.filterOptions, sections, options.inputPath, tabsRelativeToIndent);
      } finally { await styleXml?.close(); }
      failed = false;
      return {position: storage.allocate(0), size: 0};
    }
    let chapters: Awaited<ReturnType<typeof retainOdtChapters>> | undefined;
    let wordCount = 0;
    let section = "", sectionReferences = "", sectionColumns = "", sectionGrid = "", documentPrefix = docxDocumentPrefix;
    let bodySections: Awaited<ReturnType<typeof retainOdtDocxSections>> | undefined;
    let paragraphs: Awaited<ReturnType<typeof retainOdtDocxParagraphProperties>> | undefined;
    let lists: IntegerTable | undefined;
    let fixedDates: IntegerTable | undefined, fixedTimes: IntegerTable | undefined;
    let creationDates: IntegerTable | undefined, modificationDates: IntegerTable | undefined, printDates: IntegerTable | undefined;
    let customFields: Awaited<ReturnType<typeof retainOdtCustomFieldValues>> | undefined;
    let customDates: IntegerTable | undefined;
    let characterCount = 0;
    let editingDuration = 0, durationFields: IntegerTable | undefined;
    let paragraphCount = 1;
    let runs: OdtDocxRuns | undefined;
    let tables: Awaited<ReturnType<typeof retainOdtDocxTableWidths>> | undefined;
    if (options.docx) {
      if (metadata) customFields = await retainOdtCustomFieldValues(storage, metadata, context);
      const duration = metadata && await retainDocumentProperty(storage, metadata, context, "editing-duration", "urn:oasis:names:tc:opendocument:xmlns:meta:1.0");
      const value = duration && duration.size <= 64 ? new TextDecoder().decode(await storage.read(duration.position, duration.size)).trim() : "";
      const time = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(value);
      const seconds = time ? Math.floor(Number(time[1] ?? 0) * 86400 + Number(time[2] ?? 0) * 3600 + Number(time[3] ?? 0) * 60 + Number(time[4] ?? 0)) : 0;
      editingDuration = Number.isSafeInteger(seconds) ? seconds : 0;
      // Extended properties store whole editing minutes, including zero when absent.
      const minutes = time ? Math.floor(Number(time[1] ?? 0) * 1440 + Number(time[2] ?? 0) * 60 + Number(time[3] ?? 0) + Number(time[4] ?? 0) / 60) : 0;
      const statistics = metadata ? await odtDocumentStatistics(storage, metadata, context) : new Map<string, number>();
      wordCount = statistics.get("Words") ?? 0;
      characterCount = statistics.get("CharactersWithSpaces") ?? 0;
      paragraphCount = statistics.get("Paragraphs") ?? 1;
      options.docx.metadata["docProps/app.xml"] = `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><TotalTime>${Number.isSafeInteger(minutes) ? minutes : 0}</TotalTime>${[...statistics].map(([name, count]) => `<${name}>${count}</${name}>`).join("")}</Properties>`;
      options.docx.metadata["_rels/.rels"] = options.docx.metadata["_rels/.rels"]!.replace("</Relationships>", '<Relationship Id="app" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>');
      options.docx.metadata["[Content_Types].xml"] = options.docx.metadata["[Content_Types].xml"]!.replace("</Types>", '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>');
      if (metadata) {
        options.docx.documentCustom = await retainOdtCustomProperties(storage, metadata, context);
        if (options.docx.documentCustom.size) {
          options.docx.metadata["_rels/.rels"] = options.docx.metadata["_rels/.rels"]!.replace("</Relationships>", '<Relationship Id="custom" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/></Relationships>');
          options.docx.metadata["[Content_Types].xml"] = options.docx.metadata["[Content_Types].xml"]!.replace("</Types>", '<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/></Types>');
        }
        options.docx.documentPrinted = await retainDocumentProperty(storage, metadata, context, "print-date", "urn:oasis:names:tc:opendocument:xmlns:meta:1.0");
        options.docx.documentModified = await retainDocumentProperty(storage, metadata, context, "date");
        options.docx.documentCreated = await retainDocumentProperty(storage, metadata, context, "creation-date", "urn:oasis:names:tc:opendocument:xmlns:meta:1.0");
        options.docx.documentRevision = await retainDocumentProperty(storage, metadata, context, "editing-cycles", "urn:oasis:names:tc:opendocument:xmlns:meta:1.0");
        options.docx.documentLastEditor = await retainDocumentProperty(storage, metadata, context, "creator");
        options.docx.documentAuthor = await retainDocumentProperty(storage, metadata, context, "initial-creator", "urn:oasis:names:tc:opendocument:xmlns:meta:1.0");
        options.docx.documentTitle = await retainDocumentProperty(storage, metadata, context, "title");
        options.docx.documentKeywordField = await retainDocumentProperty(storage, metadata, context, "keyword", "urn:oasis:names:tc:opendocument:xmlns:meta:1.0", ", ");
        options.docx.documentSubject = await retainDocumentProperty(storage, metadata, context, "subject");
        options.docx.documentDescription = await retainDocumentProperty(storage, metadata, context, "description");
        options.docx.documentKeywords = await retainDocumentProperty(storage, metadata, context, "keyword", "urn:oasis:names:tc:opendocument:xmlns:meta:1.0", " ");
      }
      if (options.docx.documentPrinted?.size || options.docx.documentModified?.size || options.docx.documentCreated?.size || options.docx.documentRevision?.size || options.docx.documentLastEditor?.size || options.docx.documentAuthor?.size || options.docx.documentTitle?.size || options.docx.documentSubject?.size || options.docx.documentDescription?.size || options.docx.documentKeywords?.size) {
        options.docx.metadata["_rels/.rels"] = options.docx.metadata["_rels/.rels"]!.replace("</Relationships>", '<Relationship Id="core" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>');
        options.docx.metadata["[Content_Types].xml"] = options.docx.metadata["[Content_Types].xml"]!.replace("</Types>", '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>');
      }
      const styleXml = styles ? await open(styles) : undefined;
      const page: Pick<RetainedOfficeBlocks, "pageSize" | "stories" | "pageBorders" | "pageBackground"> = {pageSize: {width: 612, height: 792}};
      try {
        if (styleXml) page.pageSize.margins = await retainOdtHeader(xml, styleXml, storage, signal, page, resources, await retainOdtDocxTableWidths(styleXml, xml, storage, signal));
        if (page.pageBackground) documentPrefix = docxDocumentPrefix.replace("<w:body>", `<w:background w:color="${page.pageBackground.toUpperCase()}"/><w:body>`);
        options.docx.textFrames = await retainOdtDocxTextFrames(xml, styleXml, storage, signal, options.docx);
        options.docx.imageProperties = await retainOdtImageProperties(xml, styleXml, storage, signal);
        lists = await retainOdtDocxLists(xml, styleXml, storage, signal, options.docx);
        paragraphs = await retainOdtDocxParagraphProperties(xml, styleXml, storage, signal, tabsRelativeToIndent);
        options.docx.documentSettings = await retainOdtDocxSettings(xml, storage, context, `${page.pageBackground ? "<w:displayBackgroundShape/>" : ""}<w:defaultTabStop w:val="${Math.round(paragraphs.defaultTabDistance * 20)}"/>`, options.docx.userVariables);
        options.docx.metadata["[Content_Types].xml"] = options.docx.metadata["[Content_Types].xml"]!.replace("</Types>", '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>');
        fixedTimes = await retainOdtDateFields(xml, styleXml, storage, signal, "time", undefined);
        fixedDates = await retainOdtDateFields(xml, styleXml, storage, signal, "date", undefined);
        creationDates = await retainOdtDateFields(xml, styleXml, storage, signal, "creation-date", options.docx.documentCreated);
        modificationDates = await retainOdtDateFields(xml, styleXml, storage, signal, "modification-date", options.docx.documentModified);
        printDates = await retainOdtDateFields(xml, styleXml, storage, signal, "print-date", options.docx.documentPrinted);
        customDates = await retainOdtDateFields(xml, styleXml, storage, signal, "user-defined", customFields?.dates);
        durationFields = await retainOdtDateFields(xml, styleXml, storage, signal, "editing-duration", editingDuration);
        runs = await retainOdtDocxRuns(xml, styleXml, storage, signal);
        tables = await retainOdtDocxTableWidths(xml, styleXml, storage, signal);
        bodySections = await retainOdtDocxSections(xml, styleXml, storage, signal, page.stories?.columnCount, page.stories?.columnGap);
      } finally { await styleXml?.close(); }
      const storyLevels = new Set<number>();
      for (const kind of ["header", "footer"] as const)
        for (const part of (page.stories?.[kind] ?? []).flatMap(part => "row" in part ? part.row.flatMap(cell => cell.parts) : [part])) if ("text" in part && part.chapterLevel) storyLevels.add(part.chapterLevel);
      chapters = await retainOdtChapters(xml, storage, signal, options.docx, storyLevels);
      for (const kind of ["header", "footer"] as const) {
        const story = page.stories?.[kind];
        if (!story?.length) continue;
        const links: SofficeSnapshot[] = [];
        const render = async (parts: typeof story): Promise<string> => {
          let body = "", paragraph = "", table = false;
          let hyperlink: SofficeSnapshot | undefined;
          for (const part of parts) {
            signal.throwIfAborted();
            const href = ("text" in part && !part.paragraphEnd || "field" in part) ? part.storyHref : undefined;
            if (hyperlink !== href) {
              if (hyperlink) paragraph += "</w:hyperlink>";
              hyperlink = href;
              if (href) {
                links.push(href);
                paragraph += `<w:hyperlink xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="link${links.length}">`;
              }
            }
            if (table && (!("row" in part) || !part.continuesTable)) { body += "</w:tbl>"; table = false; }
            if ("row" in part) {
              if (!table) {
                const widths = part.row.map(cell => Math.round(cell.width * 20));
                body += `<w:tbl><w:tblPr><w:tblW w:w="${widths.reduce((sum, width) => sum + width, 0)}" w:type="dxa"/><w:jc w:val="left"/><w:tblLayout w:type="fixed"/><w:tblCellMar>${["top", "left", "bottom", "right"].map(side => `<w:${side} w:w="0" w:type="dxa"/>`).join("")}</w:tblCellMar></w:tblPr><w:tblGrid>${widths.map(width => `<w:gridCol w:w="${width}"/>`).join("")}</w:tblGrid>`;
                table = true;
              }
              body += "<w:tr>";
              for (const cell of part.row)
                body += `<w:tc><w:tcPr><w:tcW w:w="${Math.round(cell.width * 20)}" w:type="dxa"/></w:tcPr>${await render(cell.parts) || "<w:p/>"}</w:tc>`;
              body += "</w:tr>";
            } else if ("alignment" in part) {
              const firstLine = Math.round((part.firstLineIndent ?? 0) * 20);
              const line = odtExportLineSpacing(part.lineSpacing, part.paragraphFont);
              const font = part.paragraphFont;
              const family = escapeHtmlText(font?.sourceFontFamily ?? "Times New Roman");
              const mark = font ? `<w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:b w:val="${Number(!!font.bold)}"/><w:i w:val="${Number(!!font.italic)}"/><w:sz w:val="${Math.max(1, Math.round((font.size ?? 12) * 2))}"/></w:rPr>` : "";
              paragraph += `<w:pPr><w:ind w:left="${Math.round((part.leftIndent ?? 0) * 20)}" w:right="${Math.round((part.rightIndent ?? 0) * 20)}" w:${firstLine < 0 ? "hanging" : "firstLine"}="${Math.abs(firstLine)}"/><w:jc w:val="${part.alignment}"/>${part.before !== undefined || part.after !== undefined || line ? `<w:spacing${part.before === undefined ? "" : ` w:before="${Math.round(part.before * 20)}"`}${part.after === undefined ? "" : ` w:after="${Math.round(part.after * 20)}"`}${line ? ` w:line="${line.line}" w:lineRule="${line.rule}"` : ""}/>` : ""}${mark}</w:pPr>`;
            } else if ("text" in part && part.paragraphEnd) {
              body += `<w:p>${paragraph}</w:p>`; paragraph = "";
            } else if ("image" in part) {
              paragraph += await options.docx!.image(part.image, part.width, part.height, kind);
            } else if ("text" in part || "field" in part) {
              const family = part.fontFamily === "Times-Roman" ? "Times New Roman" : part.fontFamily === "Helvetica" ? "Arial" : part.fontFamily === "Courier" ? "Courier New" : part.fontFamily;
              const font = family ? `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/>` : "";
              const size = part.size === undefined ? "" : `<w:sz w:val="${Math.max(1, Math.round(part.size * 2))}"/>`;
              const bold = part.bold === undefined ? "" : `<w:b w:val="${part.bold ? 1 : 0}"/>`;
              const italic = part.italic === undefined ? "" : `<w:i w:val="${part.italic ? 1 : 0}"/>`;
              const color = part.color === undefined ? "" : `<w:color w:val="${part.color.toUpperCase()}"/>`;
              const underline = part.underline === 17 ? '<w:u w:val="wavyDouble"/>' : part.underline === 16 ? '<w:u w:val="wavyHeavy"/>' : part.underline === 4 ? '<w:u w:val="wave"/>' : part.underline === 9 || part.underline === 13 ? '<w:u w:val="dashLongHeavy"/>' : part.underline === 14 ? '<w:u w:val="dashDotDotHeavy"/>' : part.underline === 8 ? '<w:u w:val="dotDotDash"/>' : part.underline === 15 ? '<w:u w:val="dashDotHeavy"/>' : part.underline === 7 ? '<w:u w:val="dotDash"/>' : part.underline === 11 ? '<w:u w:val="dashedHeavy"/>' : part.underline === 6 ? '<w:u w:val="dash"/>' : part.underline === 10 ? '<w:u w:val="thick"/>' : part.underline === 12 ? '<w:u w:val="dottedHeavy"/>' : part.underline === 5 ? '<w:u w:val="dotted"/>' : part.underline === 2 ? '<w:u w:val="double"/>' : part.underline === true || part.underline === 1 ? '<w:u w:val="single"/>' : part.underline === false ? '<w:u w:val="none"/>' : "";
              const strike = part.strike === "double" ? '<w:dstrike/>' : part.strike === true ? '<w:strike/>' : part.strike === false ? '<w:strike w:val="0"/><w:dstrike w:val="0"/>' : "";
              const smallCaps = part.smallCaps === undefined ? "" : `<w:smallCaps w:val="${part.smallCaps ? 1 : 0}"/>`;
              const properties = font || size || bold || italic || color || underline || strike || smallCaps ? `<w:rPr>${font}${bold}${italic}${color}${size}${underline}${strike}${smallCaps}</w:rPr>` : "";
              if ("field" in part) {
                const format = part.pageFieldFormat === undefined ? "" : ["ARABIC", "roman", "ROMAN", "alphabetic", "ALPHABETIC"][docxPageNumberFormats.indexOf(part.pageFieldFormat)];
                paragraph += `<w:fldSimple w:instr=" ${part.field}${format ? ` \\* ${format}` : ""} " w:dirty="true"><w:r>${properties}<w:t></w:t></w:r></w:fldSimple>`;
                continue;
              }
              if (part.chapterLevel) {
                const cache = chapters!.headings[part.chapterLevel - 1]?.text;
                const text = cache ? new TextDecoder().decode(await storage.read(cache.position, cache.size)) : "";
                paragraph += `<w:r>${properties}<w:fldChar w:fldCharType="begin"/></w:r><w:r>${properties}<w:instrText xml:space="preserve"> STYLEREF  ${part.chapterLevel} \\* MERGEFORMAT </w:instrText></w:r><w:r>${properties}<w:fldChar w:fldCharType="separate"/></w:r><w:r>${properties}<w:t xml:space="preserve">${escapeHtmlText(text)}</w:t></w:r><w:r>${properties}<w:fldChar w:fldCharType="end"/></w:r>`;
                continue;
              }
              const lines = part.text.split("\n");
              for (const [index, text] of lines.entries()) {
                if (index) paragraph += `<w:r>${properties}<w:br/></w:r>`;
                for (const [tab, chunk] of text.split("\t").entries()) {
                  if (tab) paragraph += `<w:r>${properties}<w:tab/></w:r>`;
                  if (chunk) paragraph += `<w:r>${properties}<w:t xml:space="preserve">${escapeHtmlText(chunk)}</w:t></w:r>`;
                }
              }
            }
          }
          if (hyperlink) paragraph += "</w:hyperlink>";
          if (paragraph) body += `<w:p>${paragraph}</w:p>`;
          if (table) body += "</w:tbl>";
          return body;
        };
        const body = await render(story);
        if (links.length) options.docx.storyLinks.set(kind, links);
        const tag = kind === "header" ? "hdr" : "ftr";
        options.docx.metadata[`word/${kind}1.xml`] = `<?xml version="1.0" encoding="UTF-8"?><w:${tag} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${body}</w:${tag}>`;
        options.docx.metadata["[Content_Types].xml"] = options.docx.metadata["[Content_Types].xml"]!.replace("</Types>", `<Override PartName="/word/${kind}1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml"/></Types>`);
        sectionReferences += `<w:${kind}Reference xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" w:type="default" r:id="${kind}"/>`;
      }
      if (styles) section += `<w:pgSz w:w="${Math.round(page.pageSize.width * 20)}" w:h="${Math.round(page.pageSize.height * 20)}"${page.pageSize.orientation ? ` w:orient="${page.pageSize.orientation}"` : ""}/>`;
      if (page.pageSize.pageNumberFormat) section += `<w:pgNumType w:fmt="${page.pageSize.pageNumberFormat}"/>`;
      if (page.pageSize.margins) {
        const margins = {...page.pageSize.margins};
        for (const kind of ["header", "footer"] as const) {
          const story = page.stories?.[kind];
          if (!story?.length) continue;
          const lines = renderDocxStory(story, page.pageSize.width - margins.left - margins.right, page.pageSize.height, 1, 1, page.pageSize.pageNumberFormat, true, retainedStoryWidth, true, signal);
          // Writer reserves the laid-out frame and its gap to the body.
          // The minimum bounds that total; enabled stories default to 5 mm.
          const minimum = kind === "header" ? page.stories!.headerMinHeight : page.stories!.footerMinHeight;
          const gap = kind === "header" ? page.stories!.headerBottomSpacing : page.stories!.footerTopSpacing;
          margins[kind === "header" ? "top" : "bottom"] += Math.max(minimum ?? Math.round(5 * 72 / 25.4 * 20) / 20,
            lines.reduce((height, line) => height + line.height, 0) + (gap ?? 0));
        }
        section += `<w:pgMar ${Object.entries(margins).map(([name, points]) => `w:${name}="${Math.round(points * 20)}"`).join(" ")} w:gutter="0"/>`;
      }
      if (page.pageBorders && page.pageSize.margins) {
        const borders = page.pageBorders, margins = page.pageSize.margins;
        const edges = docxPageEdges.flatMap(edge => {
          const border = borders[edge];
          return border ? [{edge, border, textDistance: Math.round((margins[edge] - border.space - border.width) * 20) / 20}] : [];
        });
        // Writer prefers text distances below 32pt, then page distances below
        // 32pt, otherwise whichever has the smaller total. Do not clamp spaces.
        const fromPage = !edges.every(({textDistance}) => textDistance >= 0 && textDistance < 32) &&
          (edges.every(({border}) => border.space < 32) ||
            edges.reduce((sum, {textDistance}) => sum + textDistance, 0) > edges.reduce((sum, {border}) => sum + border.space, 0));
        section += `<w:pgBorders w:display="allPages" w:offsetFrom="${fromPage ? "page" : "text"}">${edges.map(({edge, border, textDistance}) =>
          `<w:${edge} w:val="single" w:sz="${Math.round(border.width * 8)}" w:color="${border.color.toUpperCase()}" w:space="${Math.round(fromPage ? border.space : textDistance)}"/>`).join("")}</w:pgBorders>`;
      }
      if (page.pageSize.lineGrid) {
        const grid = page.pageSize.lineGrid;
        let characterSpacing = "";
        if (grid.character) {
          // This writer emits no default font-size style: the output's Asian
          // default stays 12pt, independently of source run font sizes.
          const width = Math.round(grid.character.width * 20) - 240;
          // Writer uses 0xFFF for the fractional part, not 0x1000. Thus a
          // 4.5pt delta exports as 18431, including its unsigned negative form.
          const fraction = Math.trunc(((width % 20) + (width < 0 ? 20 : 0)) * 4095 / 20);
          const whole = Math.trunc(width / 20) - (width < 0 ? 1 : 0);
          characterSpacing = ` w:charSpace="${(whole * 4096 + fraction) >>> 0}"`;
        }
        sectionGrid = `<w:docGrid w:type="${grid.character ? grid.character.snap ? "snapToChars" : "linesAndChars" : "lines"}" w:linePitch="${Math.round(grid.pitch * 20)}"${characterSpacing}/>`;
      }
      if (page.stories?.columnCount) sectionColumns = `<w:cols w:num="${page.stories.columnCount}" w:space="${Math.round((page.stories.columnGap ?? 0) * 20)}" w:equalWidth="true" w:sep="false"/>`;
    }
    let fieldValues: IntegerTable | undefined;
    if (!options.docx && options.htmlTitle === undefined) {
      for await (const token of xml.tokens()) {
        if (token.kind !== "start-name" || ![15, 16].includes(token.range.length)) continue;
        let name = "";
        for await (const bytes of xml.read(token.range)) name += new TextDecoder().decode(bytes);
        if (name !== "text:page-number" && name !== "text:page-count") continue;
        const document = new RetainedOfficeBlocks(storage, signal);
        await retainOdtText(storage, source, context, {blocks: document});
        fieldValues = new IntegerTable(storage);
        await retainTextPdf(storage, document, document.snapshot(), "", context, undefined, 1, fieldValues);
        break;
      }
    }
    let prefixes: IntegerTable | undefined;
    if (options.plainText) {
      const styleXml = styles ? await open(styles) : undefined;
      try {
        const content = new OfficeXml(xml, storage, signal), definitions = styleXml ? new OfficeXml(styleXml, storage, signal) : undefined;
        await content.retain();
        if (definitions) await definitions.retain();
        const walk = await retainOdtLists(content, definitions, storage, signal);
        prefixes = new IntegerTable(storage);
        for await (const paragraph of walk(0, content.count)) {
          const list = paragraph.list;
          const bulletLevel = list?.bullet?.level ?? list?.unlabeledBulletLevel;
          if (!list || (!list.numbering && bulletLevel === undefined) || !["p", "h"].includes(await content.name(paragraph.name))) continue;
          // TXT uses four spaces per list level and one space after the label,
          // independently of the document's tab stops and layout separator.
          // ASCII export normalizes authored bullets to the default level glyph.
          const label = bulletLevel !== undefined ? (list.bullet ? ["•", "◦", "▪"][bulletLevel % 3] : " ") : list.numbering!.separator ? list.label.slice(0, -list.numbering!.separator.length) : list.label;
          const bytes = new TextEncoder().encode("    ".repeat((bulletLevel ?? list.numbering!.level) + 1) + label + " ");
          const position = await storage.append(bytes);
          await prefixes.set(BigInt(paragraph.name.start * 2), BigInt(position));
          await prefixes.set(BigInt(paragraph.name.start * 2 + 1), BigInt(bytes.length));
        }
      } finally { await styleXml?.close(); }
    }
    const names = await retainOdtNames(xml, storage, context, options.plainText ? "txt" : options.docx ? "docx" : undefined);
    const result = await extract(xml, storage, signal, paragraphCount, names, options, resources, section, sectionReferences, sectionColumns, sectionGrid, bodySections, documentPrefix, wordCount, runs, paragraphs, lists, prefixes, fieldValues, tables, creationDates, modificationDates, printDates, customFields?.values, customDates, durationFields, editingDuration, characterCount, fixedDates, fixedTimes, chapters);
    failed = false;
    return result;
  } finally { await xml.close().catch(error => { if (!failed) throw error; }); }
}

async function extract(xml: RetainedXml, storage: PagedStorage, signal: AbortSignal, paragraphCount: number, names: IntegerTable | undefined, options: OdtOutput, resources: SpanMap, section: string, sectionReferences: string, sectionColumns: string, sectionGrid: string, bodySections: Awaited<ReturnType<typeof retainOdtDocxSections>> | undefined, documentPrefix: string, wordCount: number, runs?: OdtDocxRuns, paragraphs?: Awaited<ReturnType<typeof retainOdtDocxParagraphProperties>>, lists?: IntegerTable, prefixes?: IntegerTable, fieldValues?: IntegerTable, tables?: Awaited<ReturnType<typeof retainOdtDocxTableWidths>>, creationDates?: IntegerTable, modificationDates?: IntegerTable, printDates?: IntegerTable, customFields?: SpanMap, customDates?: IntegerTable, durationFields?: IntegerTable, editingDuration = 0, characterCount = 0, fixedDates?: IntegerTable, fixedTimes?: IntegerTable, chapters?: Awaited<ReturnType<typeof retainOdtChapters>>): Promise<SofficeSnapshot> {
  const spans = new IntegerTable(storage), decoder = new TextDecoder();
  let tokens = xml.tokens();
  const html = options.htmlTitle !== undefined, docx = options.docx !== undefined, structured = html || docx, encoder = new TextEncoder();
  const cellProperties = docx ? await retainOdtDocxCellProperties(xml, storage, signal) : undefined;
  const pictureStyles = docx ? await retainOdtDocxPictureStyles(xml, storage, signal) : undefined;
  if (options.docx) options.docx.imageStyles = pictureStyles!.frames;
  const pageParagraphs = new IntegerTable(storage), pagePictures = new IntegerTable(storage);
  let page = 1n, pageStarted = false, pagePictureCount = 0;
  let count = 0, size = 0, blocks = 0, terminalTable = false, wordStart = true;
  let continuousSection = false;
  const newline = { position: await storage.append(Uint8Array.of(10)), size: 1 };
  const separatorBytes = encoder.encode(options.paragraphSeparator ?? "\n");
  const separator = { position: await storage.append(separatorBytes), size: separatorBytes.length };
  const tab = { position: await storage.append(Uint8Array.of(9)), size: 1 };
  const add = async (span: SofficeSnapshot) => {
    await spans.set(BigInt(count * 2), BigInt(span.position));
    await spans.set(BigInt(count * 2 + 1), BigInt(span.size));
    count++; size += span.size;
  };
  const collect = async (first: number, length: number, order?: IntegerTable): Promise<SofficeSnapshot> => {
    // Span metadata shares this store. Reserve the complete output before reading it.
    const position = storage.allocate(length);
    let written = 0;
    for (let index = first; index < count; index = order ? Number(await order.get(BigInt(index)) ?? BigInt(index + 1)) : index + 1) {
      const start = Number(await spans.get(BigInt(index * 2))), length = Number(await spans.get(BigInt(index * 2 + 1)));
      for (let offset = 0; offset < length; offset += 16384) {
        signal.throwIfAborted();
        const bytes = new Uint8Array(await storage.read(start + offset, Math.min(16384, length - offset)));
        await storage.write(position + written, bytes); written += bytes.length;
      }
    }
    return { position, size: length };
  };
  const markup = async (text: string) => {
    const bytes = encoder.encode(text);
    await add({ position: await storage.append(bytes), size: bytes.length });
  };
  const escaped = async (span: SofficeSnapshot, attribute = false, capitalize = false): Promise<SofficeSnapshot> => {
    const position = storage.allocate(0), decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    let size = 0;
    const emit = async (text: string) => {
      if (docx && !attribute && text) {
        if (capitalize) ({text, wordStart} = odtCapitalize(text, wordStart));
        else wordStart = text.endsWith(" ") || text.endsWith("\t");
      }
      let escaped = html || attribute ? escapeHtmlText(text) : text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
      if (attribute) escaped = escaped.replaceAll("\t", "&#9;").replaceAll("\n", "&#10;").replaceAll("\r", "&#13;");
      const bytes = encoder.encode(escaped);
      for (let offset = 0; offset < bytes.length; offset += 16384) {
        signal.throwIfAborted(); await storage.append(bytes.subarray(offset, offset + 16384));
      }
      size += bytes.length;
    };
    for (let offset = 0; offset < span.size; offset += 4096) {
      await emit(decoder.decode(await storage.read(span.position + offset, Math.min(4096, span.size - offset)), { stream: true }));
    }
    await emit(decoder.decode());
    return { position, size };
  };
  if (html) await markup(`<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>${escapeHtmlText(options.htmlTitle!)}</title></head><body>\n`);
  if (docx) await markup(documentPrefix);
  const name = async (token: XmlLexicalToken): Promise<string> => {
    const resolvedName = await names?.get(BigInt(token.range.start));
    if (resolvedName !== undefined) return odtNames[Number(resolvedName)]!;
    if (token.range.length > 38) return "";
    let result = "";
    for await (const bytes of xml.read(token.range)) result += decoder.decode(bytes);
    return result;
  };
  let outlineLevel = 0, columnSpan = 1, rowSpan = 1;
  const opening = async (heading = false, tableCell = false): Promise<boolean> => {
    outlineLevel = 0;
    columnSpan = rowSpan = 1;
    let attribute = "";
    for (;;) {
      signal.throwIfAborted();
      const next = await tokens.next();
      if (next.done) return false;
      if (next.value.kind === "start-end") return !next.value.empty;
      if ((heading || tableCell) && next.value.kind === "attribute-name") attribute = await name(next.value);
      if (tableCell && next.value.kind === "attribute-value" && ["table:number-columns-spanned", "table:number-rows-spanned"].includes(attribute)) {
        if (next.value.range.length > 32) throw new Error("Invalid ODT table span");
        let value = "";
        for await (const bytes of xml.value(next.value.range, true)) value += decoder.decode(bytes);
        const span = Number(value);
        if (!Number.isSafeInteger(span) || span < 1) throw new Error("Invalid ODT table span");
        if (attribute === "table:number-columns-spanned") columnSpan = span; else rowSpan = span;
      }
      if (heading && next.value.kind === "attribute-value" && attribute === "text:outline-level" && next.value.range.length <= 32) {
        let value = "";
        for await (const bytes of xml.value(next.value.range, true)) value += decoder.decode(bytes);
        const level = Number(value);
        if (Number.isInteger(level) && level >= 1) outlineLevel = Math.min(level, 9) - 1;
      }
    }
  };
  async function* textUntil(end?: string): AsyncGenerator<Uint8Array> {
    let ignoreLeadingSpace = true;
    for (;;) {
      signal.throwIfAborted();
      const next = await tokens.next();
      if (next.done) return;
      const token = next.value;
      if (end && token.kind === "end-name" && await name(token) === end) return;
      if (options.plainText && token.kind === "start-name" && ["text:ruby-text", "text:note-body", "office:annotation"].includes(await name(token))) {
        // Annotations and note bodies do not contribute text or whitespace to TXT.
        // Skip their nested paragraphs without ending the surrounding paragraph.
        if (await opening()) for (let depth = 1; depth;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) return;
          if (next.value.kind === "start-end" && !next.value.empty) depth++;
          if (next.value.kind === "end-name") depth--;
        }
        continue;
      }
      const field = token.kind === "start-name" && fieldValues ? await name(token) : "";
      if (fieldValues && (field === "text:page-number" || field === "text:page-count")) {
        const size = await fieldValues.get(BigInt(token.range.start * 2 + 1));
        if (size !== undefined) {
          ignoreLeadingSpace = false;
          yield new Uint8Array(await storage.read(Number(await fieldValues.get(BigInt(token.range.start * 2))), Number(size)));
          if (await opening()) for await (const ignoredBytes of textUntil(field)) { /* Omit the stale cached value. */ }
          continue;
        }
      }
      if (token.kind === "start-name" && await name(token) === "text:s") {
        let count = 1, attribute = "";
        for (;;) {
          const next = await tokens.next();
          if (next.done || next.value.kind === "start-end") break;
          if (next.value.kind === "attribute-name") attribute = await name(next.value);
          if (next.value.kind === "attribute-value" && attribute === "text:c") {
            if (next.value.range.length > 8) throw new Error("ODF space count exceeds limit");
            let value = "";
            for await (const bytes of xml.value(next.value.range, true)) value += decoder.decode(bytes);
            count = Number(value);
          }
        }
        if (!Number.isSafeInteger(count) || count < 1 || count > 16384) throw new Error("ODF space count exceeds limit");
        ignoreLeadingSpace = false;
        yield encoder.encode("&#32;".repeat(count));
      }
      if (token.kind === "start-name" && await name(token) === "text:tab") {
        ignoreLeadingSpace = false;
        yield encoder.encode("&#9;");
      }
      // Expand after trimming so explicit breaks at paragraph edges survive.
      if (options.plainText && token.kind === "start-name" && await name(token) === "text:line-break") {
        ignoreLeadingSpace = false;
        yield encoder.encode("&#10;");
      }
      if (token.kind === "text") for await (const bytes of xml.read(token.range)) {
        if (!options.plainText) { yield bytes; continue; }
        // ODF lexical whitespace shares state across spans and storage chunks.
        // Authored spacing above bypasses this collapse and resets that state.
        const normalized = new Uint8Array(bytes.length);
        let used = 0;
        for (const byte of bytes) {
          const space = byte === 32 || byte === 9 || byte === 10 || byte === 13;
          if (!space || !ignoreLeadingSpace) normalized[used++] = space ? 32 : byte;
          ignoreLeadingSpace = space;
        }
        yield normalized.subarray(0, used);
      }
    }
  }
  let ordinaryParagraph = false;
  const insertions = docx ? await retainOdtDocxInsertions(xml, storage, signal) : undefined;
  let hasRuns = runs !== undefined;
  if (docx && !hasRuns) for await (const token of xml.tokens()) {
    if (token.kind === "start-name" && ["loext:content-control", "field:fieldmark-start", "field:fieldmark", "text:bibliography-mark", "text:alphabetical-index-mark", "text:alphabetical-index-mark-start", "text:chapter", "text:change-start", "text:change", "office:annotation", "text:note", "draw:frame", "text:a", "text:bookmark", "text:bookmark-start", "text:bookmark-end", "text:conditional-text", "text:text-input", "text:drop-down", "text:placeholder", "text:variable-set", "text:variable-get", "text:word-count", "text:sequence", "text:sequence-ref", "text:bookmark-ref", "text:reference-ref", "text:reference-mark", "text:page-number", "text:page-count", "text:character-count", "text:paragraph-count", "text:title", "text:subject", "text:description", "text:keywords", "text:initial-creator", "text:creator", "text:user-defined", "text:editing-cycles", "text:editing-duration", "text:time", "text:date", "text:creation-date", "text:modification-date", "text:print-date", "text:s", "text:tab", "text:line-break"].includes(await name(token))) { hasRuns = true; break; }
  }
  const indexMarks = docx ? await retainOdtIndexMarks(xml, storage, signal) : undefined;
  const referenceMarks = docx ? await retainOdtReferenceMarks(xml, storage, signal) : undefined;
  const sequenceReferences = docx ? await retainOdtSequenceReferences(xml, storage, signal) : undefined;
  const bookmarkEnds = new SpanMap(storage, signal);
  const commentEnds = new SpanMap(storage, signal);
  const variableTypes = new SpanMap(storage, signal);
  if (docx) {
    // Record named ends before writing starts: a named point comment has no end.
    let annotationEnd = false, declaration = false, attribute = "", type = "";
    let variable: SofficeSnapshot | undefined;
    for await (const token of xml.tokens()) {
      signal.throwIfAborted();
      if (token.kind === "start-name") {
        const tag = await name(token);
        annotationEnd = tag === "office:annotation-end";
        declaration = tag === "text:variable-decl";
        variable = undefined; type = "";
      }
      if (declaration && token.kind === "attribute-value") {
        if (attribute === "text:name") variable = await retainXmlText(storage, xml.read(token.range), signal, false);
        if (attribute === "office:value-type" && token.range.length <= 32) for await (const bytes of xml.value(token.range, true)) type += decoder.decode(bytes);
      }
      if (declaration && token.kind === "start-end" && variable?.size) await variableTypes.set(variable, {position: 0, size: Number(type === "string")});
      if (token.kind === "attribute-name") attribute = await name(token);
      if (annotationEnd && token.kind === "attribute-value" && attribute === "office:name") {
        const key = await retainXmlText(storage, xml.read(token.range), signal, false);
        await commentEnds.set(key, {position: 0, size: 0});
      }
    }
  }
  const deletions = new SpanMap(storage, signal);
  let revisionCount = 0;
  let bookmarkCount = 0, inNote = false, inComment = false, inTextFrame = false;
  let inRuby = false, rubySize: number | undefined;
  const docxRuns = async (end: string, deleted = false, dropdownItems?: {count: number; spans: IntegerTable}) => {
    wordStart = true;
    let formText = false, hyperlink = false, dateField = 0, pageField = false, cachedPropertyField = false, conditionalField = false, collapseSpace = false;
    let pictureLink = "";
    let sequenceField: number | undefined, sequenceBookmark: number | undefined, inputField: number | undefined;
    let insertion: SofficeSnapshot | undefined;
    let controlDepth = 0;
    for (;;) {
      signal.throwIfAborted();
      const next = await tokens.next();
      if (next.done) return;
      const token = next.value;
      if (token.kind === "end-name" && await name(token) === end && !controlDepth) {
        if (insertion) throw new Error("Unsupported paragraph-spanning ODT insertion");
        return;
      }
      if (token.kind === "start-name" && await name(token) === "text:ruby") {
        if (inRuby) throw new Error("Unsupported nested ODT ruby");
        inRuby = true;
        const alignment = odtDocxRubyAlignments[Number(await runs?.rubies?.get(BigInt(token.range.start)) ?? 0n)]!;
        let base: SofficeSnapshot | undefined, annotation: SofficeSnapshot | undefined;
        let baseSize = 24, annotationSize = 12, baseWordStart: boolean = wordStart;
        const opened = await opening();
        while (opened) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) break;
          const part = next.value, tag = await name(part);
          if (part.kind === "end-name" && tag === "text:ruby") break;
          if (part.kind !== "start-name" || tag !== "text:ruby-base" && tag !== "text:ruby-text") continue;
          const first = count, bodySize = size;
          rubySize = undefined;
          if (await opening()) await docxRuns(tag, deleted);
          const body = await collect(first, size - bodySize);
          count = first; size = bodySize;
          if (tag === "text:ruby-base") {base = body; baseSize = rubySize ?? 24; baseWordStart = wordStart;}
          else {annotation = body; annotationSize = rubySize ?? 12;}
        }
        inRuby = false; rubySize = undefined; wordStart = baseWordStart;
        await markup(`<w:r><w:ruby><w:rubyPr><w:rubyAlign w:val="${alignment}"/><w:hps w:val="${annotationSize}"/><w:hpsRaise w:val="${baseSize}"/><w:hpsBaseText w:val="${baseSize}"/><w:lid w:val="und"/></w:rubyPr><w:rt>`);
        if (annotation) await add(annotation);
        await markup("</w:rt><w:rubyBase>");
        if (base) await add(base);
        await markup("</w:rubyBase></w:ruby></w:r>");
      } else if (token.kind === "start-name" && ["text:change-start", "text:change-end"].includes(await name(token))) {
        const closing = await name(token) === "text:change-end";
        let attribute = "", key: SofficeSnapshot | undefined;
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done || next.value.kind === "start-end") break;
          const part = next.value;
          if (part.kind === "attribute-name") attribute = await name(part);
          if (part.kind === "attribute-value" && attribute === "text:change-id") key = await retainXmlText(storage, xml.read(part.range), signal, false);
        }
        const metadata = key && await insertions?.get(key);
        if (!metadata) continue;
        if (closing) {
          if (insertion?.position === metadata.position) { await markup("</w:ins>"); insertion = undefined; }
        } else {
          if (insertion) throw new Error("Unsupported nested ODT insertion");
          await markup(`<w:ins w:id="${revisionCount++}"`);
          await add(metadata);
          await markup(">");
          insertion = metadata;
        }
      } else if (token.kind === "start-name" && await name(token) === "text:change") {
        if (deleted) throw new Error("Unsupported nested ODT deletion");
        let attribute = "", key: SofficeSnapshot | undefined;
        for (;;) {
          const next = await tokens.next();
          if (next.done || next.value.kind === "start-end") break;
          if (next.value.kind === "attribute-name") attribute = await name(next.value);
          if (next.value.kind === "attribute-value" && attribute === "text:change-id") key = await retainXmlText(storage, xml.read(next.value.range), signal, false);
        }
        const deletion = key && await deletions.get(key);
        if (deletion) {
          await markup(`<w:del w:id="${revisionCount++}"`);
          await add(deletion);
          // The deleted payload does not separate whitespace in the live ODT text.
          collapseSpace = wordStart;
        }
      } else if (token.kind === "start-name" && ["office:annotation", "office:annotation-end"].includes(await name(token))) {
        const closing = await name(token) === "office:annotation-end";
        let key: SofficeSnapshot | undefined, author: SofficeSnapshot | undefined, date: SofficeSnapshot | undefined;
        let attribute = "", empty = false;
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) return;
          const part = next.value;
          if (part.kind === "start-end") { empty = Boolean(part.empty); break; }
          if (part.kind === "attribute-name") attribute = await name(part);
          if (part.kind === "attribute-value" && attribute === "office:name") key = await retainXmlText(storage, xml.read(part.range), signal, false);
        }
        if (closing) {
          const span = key && await commentEnds.get(key);
          if (span?.size) {
            await add(span);
            await commentEnds.set(key!, {position: 0, size: 0});
          }
          continue;
        }
        if (inComment) throw new Error("Unsupported nested ODT comment");
        inComment = true;
        const first = count, bodySize = size, bodyWordStart: boolean = wordStart, bodyOrdinaryParagraph: boolean = ordinaryParagraph;
        let hasParagraph = false;
        while (!empty) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) break;
          const part = next.value, tag = await name(part);
          if (part.kind === "end-name" && tag === "office:annotation") break;
          if (part.kind !== "start-name") continue;
          if (tag === "dc:creator" || tag === "dc:date") {
            if (!await opening()) continue;
            const value = await retainXmlText(storage, textUntil(tag), signal);
            if (tag === "dc:creator") author = await escaped(value, true);
            else if (value.size && value.size <= 64) {
              const stamp = decoder.decode(await storage.read(value.position, value.size));
              const parsed = new Date(stamp.endsWith("Z") || stamp.slice(10).includes("+") || stamp.slice(10).includes("-") ? stamp : stamp + "Z");
              if (Number.isFinite(parsed.getTime())) {
                const bytes = encoder.encode(parsed.toISOString().replace(".000Z", "Z"));
                date = {position: await storage.append(bytes), size: bytes.length};
              }
            }
          } else if (tag === "text:p" || tag === "text:h") {
            const opened = await opening(tag === "text:h");
            await paragraphStart(tag, part);
            if (opened) await docxRuns(tag);
            await paragraphEnd(part); hasParagraph = true;
          }
        }
        if (!hasParagraph) await markup("<w:p/>");
        const id = await options.docx!.comment(await collect(first, size - bodySize), author, date);
        count = first; size = bodySize; wordStart = bodyWordStart; ordinaryParagraph = bodyOrdinaryParagraph; inComment = false;
        const reference = `<w:r><w:commentReference w:id="${id}"/></w:r>`;
        if (key && await commentEnds.get(key)) {
          await markup(`<w:commentRangeStart w:id="${id}"/>`);
          const bytes = encoder.encode(`<w:commentRangeEnd w:id="${id}"/>${reference}`);
          await commentEnds.set(key, {position: await storage.append(bytes), size: bytes.length});
        } else await markup(reference);
      } else if (token.kind === "start-name" && await name(token) === "text:note") {
        let attribute = "", kind = "", empty = false;
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) return;
          const part = next.value;
          if (part.kind === "start-end") { empty = Boolean(part.empty); break; }
          if (part.kind === "attribute-name") attribute = await name(part);
          if (part.kind === "attribute-value" && attribute === "text:note-class" && part.range.length <= 32) {
            let value = "";
            for await (const bytes of xml.value(part.range, true)) value += decoder.decode(bytes);
            kind = value;
          }
        }
        if (kind !== "footnote" && kind !== "endnote" || empty) continue;
        if (inNote) throw new Error("Unsupported nested ODT note");
        inNote = true;
        const first = count, bodySize = size;
        const bodyWordStart: boolean = wordStart, bodyOrdinaryParagraph: boolean = ordinaryParagraph;
        let marker = false;
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) break;
          const part = next.value, tag = await name(part);
          if (part.kind === "end-name" && tag === "text:note") break;
          if (part.kind !== "start-name" || tag !== "text:p" && tag !== "text:h") continue;
          const opened = await opening(tag === "text:h");
          await paragraphStart(tag, part);
          if (!marker) {
            await markup(`<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:${kind}Ref/></w:r>`);
            marker = true;
          }
          if (opened) await docxRuns(tag);
          await paragraphEnd(part);
        }
        if (!marker) await markup(`<w:p><w:r><w:${kind}Ref/></w:r></w:p>`);
        const id = await options.docx!.note(kind, await collect(first, size - bodySize));
        count = first; size = bodySize; wordStart = bodyWordStart; ordinaryParagraph = bodyOrdinaryParagraph; inNote = false;
        await markup(`<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:${kind}Reference w:id="${id}"/></w:r>`);
      } else if (token.kind === "start-name" && ["text:alphabetical-index-mark", "text:alphabetical-index-mark-start", "text:alphabetical-index-mark-end"].includes(await name(token))) {
        const kind = await name(token), offset = token.range.start;
        await opening();
        if (kind === "text:alphabetical-index-mark-end") {
          if (await indexMarks?.fieldEnds.get(BigInt(offset))) {
            await markup("<w:r>"); await runProperties(offset);
            await markup('<w:fldChar w:fldCharType="end"/></w:r>');
          }
          continue;
        }
        const position = await indexMarks?.fields.get(BigInt(offset * 2));
        if (position === undefined) continue;
        const length = Number(await indexMarks!.fields.get(BigInt(offset * 2 + 1)));
        await markup("<w:r>"); await runProperties(offset);
        await markup('<w:fldChar w:fldCharType="begin"/></w:r><w:r>'); await runProperties(offset);
        await markup('<w:instrText xml:space="preserve"> XE "');
        const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
        for (let at = 0; at < length; at += 2048) {
          await yieldTurn(signal);
          const text = decoder.decode(await storage.read(Number(position) + at, Math.min(2048, length - at)), {stream: true});
          await markup(escapeHtmlText(text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')));
        }
        await markup(escapeHtmlText(decoder.decode()));
        await markup('" </w:instrText></w:r><w:r>'); await runProperties(offset);
        await markup('<w:fldChar w:fldCharType="separate"/></w:r>');
        if (kind === "text:alphabetical-index-mark") {
          await markup("<w:r>"); await runProperties(offset);
          await markup('<w:fldChar w:fldCharType="end"/></w:r>');
        }
      } else if (token.kind === "start-name" && ["text:bookmark", "text:bookmark-start", "text:bookmark-end", "text:reference-mark"].includes(await name(token))) {
        const kind = await name(token);
        let attribute = "", bookmark: SofficeSnapshot | undefined;
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done || next.value.kind === "start-end") break;
          const part = next.value;
          if (part.kind === "attribute-name") attribute = await name(part);
          if (part.kind === "attribute-value" && attribute === "text:name") {
            const position = storage.allocate(0);
            let size = 0;
            for await (const bytes of xml.value(part.range, true)) {
              signal.throwIfAborted();
              await storage.append(bytes); size += bytes.length;
            }
            bookmark = {position, size};
          }
        }
        if (!bookmark?.size || kind === "text:reference-mark" && !await referenceMarks?.bookmarks.get(BigInt(token.range.start))) continue;
        if (kind === "text:bookmark-end") {
          const closing = await bookmarkEnds.get(bookmark);
          if (closing?.size) {
            await add(closing);
            await bookmarkEnds.set(bookmark, {position: closing.position, size: 0});
          }
        } else {
          const id = bookmarkCount++;
          await markup(`<w:bookmarkStart w:id="${id}" w:name="`);
          if (kind === "text:reference-mark") await markup("Ref_");
          await add(await escaped(bookmark, true));
          await markup('"/>');
          const closing = encoder.encode(`<w:bookmarkEnd w:id="${id}"/>`);
          const span = {position: await storage.append(closing), size: closing.length};
          if (kind === "text:bookmark" || kind === "text:reference-mark") await add(span);
          else await bookmarkEnds.set(bookmark, span);
        }
      } else if (token.kind === "start-name" && await name(token) === "text:user-field-get") {
        let attribute = "", empty = false, variable: SofficeSnapshot | undefined;
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) return;
          const part = next.value;
          if (part.kind === "start-end") { empty = Boolean(part.empty); break; }
          if (part.kind === "attribute-name") attribute = await name(part);
          if (part.kind === "attribute-value" && attribute === "text:name") variable = await retainXmlText(storage, xml.read(part.range), signal, false);
        }
        const value = variable && await options.docx!.userVariables.get(variable);
        if (!variable?.size || !value) continue;
        // The declaration owns the value; discard the ODT's stale display cache.
        if (!empty) for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done || next.value.kind === "end-name" && await name(next.value) === "text:user-field-get") break;
        }
        await markup("<w:r>"); await runProperties(token.range.start);
        await markup('<w:fldChar w:fldCharType="begin"/></w:r><w:r>');
        await runProperties(token.range.start);
        await markup('<w:instrText xml:space="preserve"> DOCVARIABLE ');
        await add(await escaped(variable));
        await markup(' </w:instrText></w:r><w:r>'); await runProperties(token.range.start);
        await markup('<w:fldChar w:fldCharType="separate"/></w:r><w:r>');
        await runProperties(token.range.start);
        await markup(`<w:${deleted ? "delText" : "t"} xml:space="preserve">`);
        await add(await escaped(value));
        await markup(`</w:${deleted ? "delText" : "t"}></w:r><w:r>`);
        await runProperties(token.range.start);
        await markup('<w:fldChar w:fldCharType="end"/></w:r>');
        collapseSpace = false;
      } else if (token.kind === "start-name" && await name(token) === "text:chapter") {
        const key = BigInt(token.range.start * 4), nameSize = Number(await chapters?.fields.get(key + 1n) ?? 0n);
        if (!nameSize) continue;
        if (await opening()) for await (const ignored of textUntil("text:chapter")) { /* Discard the stale cache. */ }
        const style = decoder.decode(await storage.read(Number(await chapters!.fields.get(key)), nameSize));
        await markup("<w:r>"); await runProperties(token.range.start);
        await markup('<w:fldChar w:fldCharType="begin"/></w:r><w:r>'); await runProperties(token.range.start);
        await markup(`<w:instrText xml:space="preserve"> STYLEREF &quot;${escapeHtmlText(style.replaceAll('"', '\\"'))}&quot;</w:instrText></w:r><w:r>`);
        await runProperties(token.range.start); await markup('<w:fldChar w:fldCharType="separate"/></w:r><w:r>');
        await runProperties(token.range.start); await markup('<w:t xml:space="preserve">');
        await add(await escaped({position: Number(await chapters!.fields.get(key + 2n)), size: Number(await chapters!.fields.get(key + 3n))}));
        await markup('</w:t></w:r><w:r>'); await runProperties(token.range.start);
        await markup('<w:fldChar w:fldCharType="end"/></w:r>');
      } else if (token.kind === "start-name" && ["text:variable-set", "text:variable-get"].includes(await name(token))) {
        const tag = await name(token), setter = tag === "text:variable-set";
        let attribute = "", type = "", display = "", empty = false;
        let variable: SofficeSnapshot | undefined, value: SofficeSnapshot | undefined;
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) return;
          const part = next.value;
          if (part.kind === "start-end") { empty = Boolean(part.empty); break; }
          if (part.kind === "attribute-name") attribute = await name(part);
          if (part.kind !== "attribute-value") continue;
          if (attribute === "text:name" || attribute === "office:string-value") {
            const retained = await retainXmlText(storage, xml.read(part.range), signal, false);
            if (attribute === "text:name") variable = retained;
            else value = retained;
          } else if (part.range.length <= 32) {
            if (attribute === "office:value-type") for await (const bytes of xml.value(part.range, true)) type += decoder.decode(bytes);
            if (attribute === "text:display") for await (const bytes of xml.value(part.range, true)) display += decoder.decode(bytes);
          }
        }
        if (setter && !empty && display === "none") for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done || next.value.kind === "end-name" && await name(next.value) === tag) break;
        }
        if (setter && variable?.size) await variableTypes.set(variable, {position: 0, size: Number(type === "string")});
        if (!setter && !type && variable && (await variableTypes.get(variable))?.size === 1) type = "string";
        // Numeric assignments and getters retain their literal presentation.
        if (type !== "string" || !variable?.size || setter && !value) continue;
        const first = count, bodySize = size, bodyWordStart: boolean = wordStart;
        if (!empty && (!setter || display !== "none")) await docxRuns(tag, deleted);
        const cached = await collect(first, size - bodySize);
        count = first; size = bodySize;
        if (setter && display === "none") wordStart = bodyWordStart;
        const id = setter ? bookmarkCount++ : undefined;
        // SET is an assignment, not displayed text. Writer follows visible
        // assignments with REF even though this duplicates the raw cached text.
        for (const field of !setter ? ["REF"] : display === "none" ? ["SET"] : ["SET", "REF"]) {
          await markup("<w:r>"); await runProperties(token.range.start);
          await markup('<w:fldChar w:fldCharType="begin"/></w:r><w:r>');
          await runProperties(token.range.start);
          await markup(`<w:instrText xml:space="preserve"> ${field} `);
          for (const [index, operand] of (field === "SET" ? [variable, value!] : [variable]).entries()) {
            const quoted = field === "REF" || index === 1;
            if (index) await markup(" ");
            if (quoted) await markup('&quot;');
            const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
            for (let offset = 0; offset < operand.size; offset += 2048) {
              await yieldTurn(signal);
              const text = decoder.decode(await storage.read(operand.position + offset, Math.min(2048, operand.size - offset)), {stream: true});
              await markup(escapeHtmlText(quoted ? text.replaceAll('"', '\\"') : text));
            }
            await markup(escapeHtmlText(decoder.decode()));
            if (quoted) await markup('&quot;');
          }
          await markup(' </w:instrText></w:r><w:r>'); await runProperties(token.range.start);
          await markup('<w:fldChar w:fldCharType="separate"/></w:r>');
          if (field === "SET") {
            await markup(`<w:bookmarkStart w:id="${id}" w:name="`);
            await add(await escaped(variable, true)); await markup('"/>');
          }
          await add(cached);
          if (field === "SET") await markup(`<w:bookmarkEnd w:id="${id}"/>`);
          await markup("<w:r>"); await runProperties(token.range.start);
          await markup('<w:fldChar w:fldCharType="end"/></w:r>');
        }
        collapseSpace = false;
      } else if (token.kind === "start-name" && await name(token) === "text:bibliography-mark") {
        let attribute = "", empty = false;
        let identifier: SofficeSnapshot | undefined, title: SofficeSnapshot | undefined;
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) return;
          const part = next.value;
          if (part.kind === "start-end") { empty = Boolean(part.empty); break; }
          if (part.kind === "attribute-name") attribute = await name(part);
          if (part.kind === "attribute-value" && (attribute === "text:identifier" || attribute === "text:title")) {
            const value = await retainXmlText(storage, xml.read(part.range), signal, false);
            if (attribute === "text:identifier") identifier = value;
            else title = value;
          }
        }
        // Writer exports the title, not the ODT display cache or bibliography metadata.
        if (!empty) for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done || next.value.kind === "end-name" && await name(next.value) === "text:bibliography-mark") break;
        }
        await markup("<w:r>"); await runProperties(token.range.start);
        await markup('<w:fldChar w:fldCharType="begin"/></w:r><w:r>'); await runProperties(token.range.start);
        await markup('<w:instrText xml:space="preserve"> CITATION  "');
        if (identifier) await add(await escaped(identifier, true));
        await markup('"</w:instrText></w:r><w:r>'); await runProperties(token.range.start);
        await markup('<w:fldChar w:fldCharType="separate"/></w:r><w:r>'); await runProperties(token.range.start);
        await markup('<w:t xml:space="preserve">');
        if (title) await add(await escaped(title));
        await markup('</w:t></w:r><w:r>'); await runProperties(token.range.start);
        await markup('<w:fldChar w:fldCharType="end"/></w:r>');
        collapseSpace = false;
      } else if (token.kind === "start-name" && await name(token) === "field:fieldmark") {
        let attribute = "", tag = "field:fieldmark", type = "", parameter = "", checked = false;
        const first = count, bodySize = size;
        let selectedIndex = 0;
        let value: SofficeSnapshot | undefined;
        const form: Partial<Record<"name" | "Help" | "Hint", SofficeSnapshot>> = {};
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) return;
          const part = next.value;
          if (part.kind === "end-name" && await name(part) === "field:fieldmark") break;
          if (part.kind === "start-name") { tag = await name(part); parameter = ""; value = undefined; }
          if (part.kind === "attribute-name") attribute = await name(part);
          if (part.kind === "attribute-value") {
            if (tag === "field:fieldmark" && attribute === "text:name") form.name = await retainXmlText(storage, xml.read(part.range), signal, false);
            else if (tag === "field:param" && attribute === "field:value") value = await retainXmlText(storage, xml.read(part.range), signal, false);
            else if (part.range.length <= 64 && (tag === "field:fieldmark" && attribute === "field:type" || tag === "field:param" && attribute === "field:name")) {
              let text = "";
              for await (const bytes of xml.value(part.range, true)) text += decoder.decode(bytes);
              if (tag === "field:fieldmark") type = text;
              else parameter = text;
            }
          }
          if (part.kind === "start-end") {
            if (tag === "field:fieldmark" && part.empty) break;
            if (tag === "field:param" && value) {
              if (parameter === "Help" || parameter === "Hint") form[parameter] = value;
              else if (parameter === "Checkbox_Checked") checked = value.size === 4 && decoder.decode(await storage.read(value.position, value.size)) === "true";
              else if (parameter === "Dropdown_Selected" && value.size <= 10) {
                const index = Number(decoder.decode(await storage.read(value.position, value.size)));
                if (Number.isSafeInteger(index) && index >= 0) selectedIndex = index;
              } else if (parameter === "Dropdown_ListEntry") {
                await markup('<w:listEntry w:val="'); await add(await escaped(value, true)); await markup('"/>');
              }
            }
          }
        }
        // Keep ordered choices in caller storage, including duplicate and empty labels.
        const list = await collect(first, size - bodySize);
        count = first; size = bodySize;
        const dropdown = type === "vnd.oasis.opendocument.field.FORMDROPDOWN";
        if (!dropdown && type !== "vnd.oasis.opendocument.field.FORMCHECKBOX") continue;
        await markup("<w:r>"); await runProperties(token.range.start);
        await markup('<w:fldChar w:fldCharType="begin"><w:ffData>');
        for (const key of ["name", "Help", "Hint"] as const) {
          if (dropdown && key !== "name") continue;
          const value = form[key];
          if (!value) continue;
          await markup(`<w:${key === "name" ? "name" : key === "Help" ? "helpText" : "statusText"}${key === "name" ? "" : ' w:type="text"'} w:val="`);
          await add(await escaped(value, true)); await markup('"/>');
        }
        if (dropdown) {
          await markup(`<w:enabled/><w:ddList><w:result w:val="${selectedIndex}"/>`); await add(list); await markup('</w:ddList>');
        } else await markup(`<w:checkBox><w:sizeAuto/><w:default w:val="0"/>${checked ? '<w:checked/>' : ""}</w:checkBox>`);
        await markup('</w:ffData></w:fldChar></w:r><w:r>');
        await runProperties(token.range.start);
        await markup(`<w:instrText xml:space="preserve"> ${dropdown ? "FORMDROPDOWN" : "FORMCHECKBOX"} </w:instrText></w:r><w:r>`);
        await runProperties(token.range.start); await markup('<w:fldChar w:fldCharType="separate"/></w:r><w:r>');
        await runProperties(token.range.start); await markup('<w:fldChar w:fldCharType="end"/></w:r>');
        collapseSpace = false;
      } else if (token.kind === "start-name" && await name(token) === "loext:content-control") {
        let attribute = "", empty = false, plain = false, date = false, checkbox = false, checked = false, picture = false, dropdown = false, combo = false;
        let checkedState = 0x2612, uncheckedState = 0x2610;
        const metadata: Partial<Record<"alias" | "tag" | "id" | "current-date" | "date-format" | "date-rfc-language-tag", SofficeSnapshot>> = {};
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) return;
          const part = next.value;
          if (part.kind === "start-end") { empty = Boolean(part.empty); break; }
          if (part.kind === "attribute-name") attribute = await name(part);
          if (part.kind !== "attribute-value") continue;
          if (["loext:alias", "loext:tag", "loext:id", "loext:current-date", "loext:date-format", "loext:date-rfc-language-tag"].includes(attribute)) {
            metadata[attribute.slice(6) as keyof typeof metadata] = await retainXmlText(storage, xml.read(part.range), signal, false);
          } else if (["loext:plain-text", "loext:checkbox", "loext:checked", "loext:checked-state", "loext:unchecked-state", "loext:combobox", "loext:dropdown", "loext:date", "loext:picture"].includes(attribute)) {
            let value = "";
            if (part.range.length <= 32) for await (const bytes of xml.value(part.range, true)) value += decoder.decode(bytes);
            if (attribute === "loext:plain-text") plain = value === "true" || value === "1";
            else if (attribute === "loext:date") date = value === "true" || value === "1";
            else if (attribute === "loext:picture") picture = value === "true" || value === "1";
            else if (attribute === "loext:checkbox") checkbox = value === "true" || value === "1";
            else if (attribute === "loext:checked") checked = value === "true" || value === "1";
            else if (attribute === "loext:checked-state") checkedState = value.codePointAt(0) ?? checkedState;
            else if (attribute === "loext:unchecked-state") uncheckedState = value.codePointAt(0) ?? uncheckedState;
            else if (attribute === "loext:dropdown") dropdown = value === "true" || value === "1";
            else if (attribute === "loext:combobox") combo = value === "true" || value === "1";
          }
        }
        if (dropdown || combo) {
          const first = count, bodySize = size;
          const items = {count: 0, spans: new IntegerTable(storage)};
          if (!empty) await docxRuns("loext:content-control", deleted, items);
          const content = await collect(first, size - bodySize);
          count = first; size = bodySize;
          await markup("<w:sdt><w:sdtPr>");
          for (const key of ["alias", "tag", "id"] as const) {
            const value = metadata[key];
            if (!value) continue;
            await markup(`<w:${key} w:val="`); await add(await escaped(value, true)); await markup('"/>');
          }
          // Writer sets both ODT flags for editable combos; combo semantics win.
          const kind = combo ? "comboBox" : "dropDownList";
          await markup(`<w:${kind}>`);
          // Choices and current content are independent: never synthesize a list item.
          for (let item = 0; item < items.count; item++) {
            await yieldTurn(signal);
            await markup("<w:listItem");
            for (const [index, key] of ["displayText", "value"].entries()) {
              const offset = BigInt(item * 4 + index * 2);
              await markup(` w:${key}="`);
              await add(await escaped({position: Number(await items.spans.get(offset)), size: Number(await items.spans.get(offset + 1n))}, true));
              await markup('"');
            }
            await markup("/>");
          }
          await markup(`</w:${kind}></w:sdtPr><w:sdtContent>`);
          await add(content); await markup("</w:sdtContent></w:sdt>");
          collapseSpace = false;
          continue;
        }
        await markup("<w:sdt><w:sdtPr>");
        for (const key of ["alias", "tag", "id"] as const) if (metadata[key]) {
          await markup(`<w:${key} w:val="`); await add(await escaped(metadata[key], true)); await markup('"/>');
        }
        if (checkbox) {
          await markup(`<w14:checkbox xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w14:checked w14:val="${Number(checked)}"/><w14:checkedState w14:val="${checkedState.toString(16).toUpperCase()}"/><w14:uncheckedState w14:val="${uncheckedState.toString(16).toUpperCase()}"/></w14:checkbox>`);
        } else if (date) {
          await markup("<w:date");
          if (metadata["current-date"]) { await markup(' w:fullDate="'); await add(await escaped(metadata["current-date"], true)); await markup('"'); }
          await markup(">");
          for (const [key, element] of [["date-format", "dateFormat"], ["date-rfc-language-tag", "lid"]] as const) if (metadata[key]) {
            await markup(`<w:${element} w:val="`); await add(await escaped(metadata[key], true)); await markup('"/>');
          }
          await markup("</w:date>");
        } else if (picture) await markup("<w:picture/>");
        else if (plain) await markup("<w:text/>");
        await markup("</w:sdtPr><w:sdtContent>");
        if (empty) await markup("</w:sdtContent></w:sdt>");
        else controlDepth++;
      } else if (token.kind === "end-name" && await name(token) === "loext:content-control") {
        if (controlDepth) { controlDepth--; await markup("</w:sdtContent></w:sdt>"); }
      } else if (dropdownItems && token.kind === "start-name" && await name(token) === "loext:list-item") {
        let attribute = "";
        const item: Partial<Record<"display-text" | "value", SofficeSnapshot>> = {};
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) return;
          const part = next.value;
          if (part.kind === "start-end") break;
          if (part.kind === "attribute-name") attribute = await name(part);
          for (const key of ["display-text", "value"] as const) if (part.kind === "attribute-value" && attribute === `loext:${key}`)
            item[key] = await retainXmlText(storage, xml.read(part.range), signal, false);
        }
        for (const [index, key] of (["display-text", "value"] as const).entries()) {
          const offset = BigInt(dropdownItems.count * 4 + index * 2), value = item[key];
          await dropdownItems.spans.set(offset, BigInt(value?.position ?? 0));
          await dropdownItems.spans.set(offset + 1n, BigInt(value?.size ?? 0));
        }
        dropdownItems.count++;
      } else if (token.kind === "start-name" && await name(token) === "text:placeholder") {
        let attribute = "", empty = false, alias: SofficeSnapshot | undefined;
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) return;
          const part = next.value;
          if (part.kind === "start-end") { empty = Boolean(part.empty); break; }
          if (part.kind === "attribute-name") attribute = await name(part);
          if (part.kind === "attribute-value" && attribute === "text:description") alias = await retainXmlText(storage, xml.read(part.range), signal, false);
        }
        // Writer exports every placeholder kind as a temporary plain-text control.
        // Strip each optional outer bracket after entity expansion, without buffering the name.
        let label = empty ? undefined : await retainXmlText(storage, textUntil("text:placeholder"), signal, false);
        if (label?.size && new Uint8Array(await storage.read(label.position, 1))[0] === 60) label = {position: label.position + 1, size: label.size - 1};
        if (label?.size && new Uint8Array(await storage.read(label.position + label.size - 1, 1))[0] === 62) label = {position: label.position, size: label.size - 1};
        await markup("<w:sdt><w:sdtPr>");
        if (alias?.size) { await markup('<w:alias w:val="'); await add(await escaped(alias, true)); await markup('"/>'); }
        await markup("<w:temporary/><w:showingPlcHdr/><w:text/></w:sdtPr><w:sdtContent><w:r>");
        await runProperties(token.range.start);
        await markup(`<w:${deleted ? "delText" : "t"} xml:space="preserve">`);
        if (label) await add(await escaped(label));
        await markup(`</w:${deleted ? "delText" : "t"}></w:r></w:sdtContent></w:sdt>`);
        collapseSpace = false;
      } else if (token.kind === "start-name" && await name(token) === "text:drop-down") {
        let attribute = "", empty = false, alias: SofficeSnapshot | undefined;
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) return;
          const part = next.value;
          if (part.kind === "start-end") { empty = Boolean(part.empty); break; }
          if (part.kind === "attribute-name") attribute = await name(part);
          if (part.kind === "attribute-value" && attribute === "text:name") alias = await retainXmlText(storage, xml.read(part.range), signal, false);
        }
        // Retain list markup in caller storage; only the chosen label stays live.
        const first = count, bodySize = size;
        let depth = empty ? 0 : 1, items = 0, selectedIndex = 0, selected: SofficeSnapshot | undefined;
        while (depth) {
          await yieldTurn(signal);
          const next = await tokens.next();
          if (next.done) return;
          const part = next.value;
          if (part.kind === "start-name" && depth === 1 && await name(part) === "text:label") {
            let value: SofficeSnapshot | undefined, current = false;
            for (;;) {
              signal.throwIfAborted();
              const next = await tokens.next();
              if (next.done) return;
              const part = next.value;
              if (part.kind === "start-end") { if (!part.empty) depth++; break; }
              if (part.kind === "attribute-name") attribute = await name(part);
              if (part.kind === "attribute-value" && attribute === "text:value") value = await retainXmlText(storage, xml.read(part.range), signal, false);
              if (part.kind === "attribute-value" && attribute === "text:current-selected" && part.range.length <= 8) {
                let value = "";
                for await (const bytes of xml.value(part.range, true)) value += decoder.decode(bytes);
                current = value === "true" || value === "1";
              }
            }
            if (!value) continue;
            if (!items || current) { selected = value; selectedIndex = items; }
            items++;
            const label = await escaped(value, true);
            await markup('<w:listItem w:value="'); await add(label);
            await markup('" w:displayText="'); await add(label); await markup('"/>');
          } else if (part.kind === "start-end" && !part.empty) depth++;
          else if (part.kind === "end-name") depth--;
          // Discard stale presentation text, including empty-list placeholders.
        }
        const list = await collect(first, size - bodySize);
        count = first; size = bodySize;
        await markup("<w:sdt><w:sdtPr>");
        if (alias) { await markup('<w:alias w:val="'); await add(await escaped(alias, true)); await markup('"/>'); }
        await markup(`<w:dropDownList w:lastValue="${selectedIndex}">`); await add(list);
        await markup("</w:dropDownList></w:sdtPr><w:sdtContent><w:r>");
        await runProperties(token.range.start);
        await markup(`<w:${deleted ? "delText" : "t"} xml:space="preserve">`);
        if (selected) await add(await escaped(selected));
        await markup(`</w:${deleted ? "delText" : "t"}></w:r></w:sdtContent></w:sdt>`);
        collapseSpace = false;
      } else if (token.kind === "start-name" && await name(token) === "field:fieldmark-start") {
        let attribute = "", type = "", empty = false;
        let fieldName: SofficeSnapshot | undefined, help: SofficeSnapshot | undefined, status: SofficeSnapshot | undefined, defaultValue: SofficeSnapshot | undefined;
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) return;
          const part = next.value;
          if (part.kind === "start-end") { empty = Boolean(part.empty); break; }
          if (part.kind === "attribute-name") attribute = await name(part);
          if (part.kind === "attribute-value" && attribute === "text:name") fieldName = await retainXmlText(storage, xml.read(part.range), signal, false);
          if (part.kind === "attribute-value" && attribute === "field:type" && part.range.length <= 64)
            for await (const bytes of xml.value(part.range, true)) type += decoder.decode(bytes);
        }
        // Only bounded descriptors stay live; field metadata remains in caller storage.
        let depth = empty ? 0 : 1, parameter = "", value: SofficeSnapshot | undefined;
        while (depth) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) return;
          const part = next.value;
          if (part.kind === "start-name") { parameter = ""; value = undefined; }
          if (part.kind === "attribute-name") attribute = await name(part);
          if (part.kind === "attribute-value" && attribute === "field:name" && part.range.length <= 32)
            for await (const bytes of xml.value(part.range, true)) parameter += decoder.decode(bytes);
          if (part.kind === "attribute-value" && attribute === "field:value") value = await retainXmlText(storage, xml.read(part.range), signal, false);
          if (part.kind === "start-end") {
            if (parameter === "Content") defaultValue = value;
            if (parameter === "Help") help = value;
            if (parameter === "Hint") status = value;
            if (!part.empty) depth++;
          } else if (part.kind === "end-name") depth--;
        }
        if (type !== "vnd.oasis.opendocument.field.FORMTEXT") continue;
        formText = true;
        await markup('<w:r><w:fldChar w:fldCharType="begin"><w:ffData>');
        if (fieldName) { await markup('<w:name w:val="'); await add(await escaped(fieldName, true)); await markup('"/>'); }
        await markup('<w:enabled/><w:calcOnExit w:val="0"/>');
        if (help) { await markup('<w:helpText w:type="text" w:val="'); await add(await escaped(help, true)); await markup('"/>'); }
        if (status) { await markup('<w:statusText w:type="text" w:val="'); await add(await escaped(status, true)); await markup('"/>'); }
        await markup('<w:textInput><w:type w:val="regular"/>');
        if (defaultValue) { await markup('<w:default w:val="'); await add(await escaped(defaultValue, true)); await markup('"/>'); }
        await markup('</w:textInput></w:ffData></w:fldChar></w:r><w:r><w:instrText xml:space="preserve"> FORMTEXT </w:instrText></w:r>');
      } else if (token.kind === "start-name" && await name(token) === "field:fieldmark-separator") {
        if (formText) await markup('<w:r><w:fldChar w:fldCharType="separate"/></w:r>');
        await opening();
      } else if (token.kind === "start-name" && await name(token) === "field:fieldmark-end") {
        if (formText) await markup('<w:r><w:fldChar w:fldCharType="end"/></w:r>');
        formText = false;
        await opening();
      } else if (token.kind === "start-name" && await name(token) === "text:text-input") {
        let attribute = "", empty = false, prompt: SofficeSnapshot | undefined;
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) return;
          const part = next.value;
          if (part.kind === "start-end") { empty = Boolean(part.empty); break; }
          if (part.kind === "attribute-name") attribute = await name(part);
          if (part.kind === "attribute-value" && attribute === "text:description") prompt = await retainXmlText(storage, xml.read(part.range), signal, false);
        }
        inputField = token.range.start;
        await markup("<w:r>"); await runProperties(inputField);
        await markup('<w:fldChar w:fldCharType="begin"/></w:r><w:r>');
        await runProperties(inputField);
        await markup('<w:instrText xml:space="preserve"> FILLIN "');
        const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
        for (let offset = 0; prompt && offset < prompt.size; offset += 2048) {
          await yieldTurn(signal);
          const text = decoder.decode(await storage.read(prompt.position + offset, Math.min(2048, prompt.size - offset)), {stream: true});
          await markup(escapeHtmlText(text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')));
        }
        await markup(escapeHtmlText(decoder.decode()));
        await markup('" </w:instrText></w:r><w:r>'); await runProperties(inputField);
        await markup('<w:fldChar w:fldCharType="separate"/></w:r>');
        if (empty) {
          await markup("<w:r>"); await runProperties(inputField);
          await markup('<w:fldChar w:fldCharType="end"/></w:r>'); inputField = undefined;
        }
        collapseSpace = false;
      } else if (token.kind === "end-name" && await name(token) === "text:text-input") {
        if (inputField !== undefined) {
          await markup("<w:r>"); await runProperties(inputField);
          await markup('<w:fldChar w:fldCharType="end"/></w:r>'); inputField = undefined;
        }
      } else if (token.kind === "start-name" && await name(token) === "text:conditional-text") {
        const values: (SofficeSnapshot | undefined)[] = [];
        let attribute = "", empty = false;
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) return;
          const part = next.value;
          if (part.kind === "start-end") { empty = Boolean(part.empty); break; }
          if (part.kind === "attribute-name") attribute = await name(part);
          const index = ["text:condition", "text:string-value-if-true", "text:string-value-if-false"].indexOf(attribute);
          if (part.kind !== "attribute-value" || index < 0) continue;
          const position = storage.allocate(0);
          let size = 0;
          for await (const bytes of xml.value(part.range, true)) {
            signal.throwIfAborted();
            await storage.append(bytes); size += bytes.length;
          }
          values[index] = {position, size};
        }
        const condition = values[0];
        conditionalField = !!condition && !!values[1] && !!values[2] && condition.size > 5 && decoder.decode(await storage.read(condition.position, 5)) === "ooow:";
        if (conditionalField) {
          // Preserve Writer's expression and both operands; the application owns
          // recalculation. The cached presentation continues through normal runs.
          await markup('<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> IF ');
          for (let index = 0; index < 3; index++) {
            if (index) await markup(' "');
            const value = values[index], decoder = new TextDecoder("utf-8", {ignoreBOM: true});
            for (let offset = index ? 0 : 5; value && offset < value.size; offset += 2048) {
              await yieldTurn(signal);
              const text = decoder.decode(await storage.read(value.position + offset, Math.min(2048, value.size - offset)), {stream: true});
              await markup(escapeHtmlText(index ? text.replaceAll('"', '\\"') : text));
            }
            await markup(escapeHtmlText(decoder.decode()));
            if (index) await markup('"');
          }
          await markup('</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>');
          if (empty) { await markup('<w:r><w:fldChar w:fldCharType="end"/></w:r>'); conditionalField = false; }
        }
      } else if (token.kind === "end-name" && await name(token) === "text:conditional-text") {
        if (conditionalField) await markup('<w:r><w:fldChar w:fldCharType="end"/></w:r>');
        conditionalField = false;
      } else if (token.kind === "start-name" && await name(token) === "text:paragraph-count") {
        if (await opening()) for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done || next.value.kind === "end-name" && await name(next.value) === "text:paragraph-count") break;
        }
        await markup("<w:r>");
        await runProperties(token.range.start);
        await markup(`<w:${deleted ? "delText" : "t"} xml:space="preserve">${paragraphCount}</w:${deleted ? "delText" : "t"}></w:r>`);
        wordStart = false;
        collapseSpace = false;
      } else if (token.kind === "start-name" && await name(token) === "text:character-count") {
        if (await opening()) for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done || next.value.kind === "end-name" && await name(next.value) === "text:character-count") break;
        }
        // Keep formatting on the markers as well as the result so field refresh
        // retains the authored appearance. The ODT cached text may be stale.
        for (const content of ['<w:fldChar w:fldCharType="begin"/>', '<w:instrText xml:space="preserve"> NUMCHARS </w:instrText>', '<w:fldChar w:fldCharType="separate"/>', `<w:${deleted ? "delText" : "t"}>${characterCount}</w:${deleted ? "delText" : "t"}>`, '<w:fldChar w:fldCharType="end"/>']) {
          await markup("<w:r>");
          await runProperties(token.range.start);
          await markup(content + "</w:r>");
        }
        collapseSpace = false; wordStart = false;
      } else if (token.kind === "start-name" && ["text:time", "text:date", "text:creation-date", "text:modification-date", "text:print-date"].includes(await name(token))) {
        const tag = await name(token), timed = tag === "text:time", dated = timed || tag === "text:date", modified = tag === "text:modification-date", printed = tag === "text:print-date";
        const dates = timed ? fixedTimes : dated ? fixedDates : printed ? printDates : modified ? modificationDates : creationDates;
        let attribute = "", fixed = false, empty = false;
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) return;
          const part = next.value;
          if (part.kind === "start-end") { empty = Boolean(part.empty); break; }
          if (part.kind === "attribute-name") attribute = await name(part);
          if (part.kind === "attribute-value" && attribute === "text:fixed" && part.range.length <= 32) {
            let value = "";
            for await (const bytes of xml.value(part.range, true)) value += decoder.decode(bytes);
            fixed = value === "true" || value === "1";
          }
        }
        // Writer flattens fixed modification and print dates, preserving their cached runs.
        if (dated ? !fixed : (modified || printed) && fixed) continue;
        await markup("<w:r>");
        if (dated) await runProperties(token.range.start);
        await markup(`<w:fldChar w:fldCharType="begin"${dated ? ' w:fldLock="true"' : ""}/></w:r><w:r>`);
        if (dated) await runProperties(token.range.start);
        await markup(`<w:instrText xml:space="preserve"> ${timed ? "TIME" : dated ? "DATE" : printed ? "PRINTDATE" : modified ? "SAVEDATE" : "CREATEDATE"}`);
        const offset = BigInt(token.range.start * 4);
        const formatSize = Number(await dates?.get(offset + 1n) ?? 0n);
        if (formatSize) {
          await markup(' \\@"');
          await add(await escaped({position: Number(await dates!.get(offset)), size: formatSize}));
          await markup('"');
        }
        await markup(' </w:instrText></w:r><w:r>');
        if (dated) await runProperties(token.range.start);
        await markup('<w:fldChar w:fldCharType="separate"/></w:r>');
        const valueSize = Number(await dates?.get(offset + 3n) ?? 0n);
        collapseSpace = false;
        // Even fixed creation dates remain editable fields in Writer's export.
        if ((fixed && !dated || !valueSize) && !empty) { dateField = token.range.start; continue; }
        if (!empty) for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done || next.value.kind === "end-name" && await name(next.value) === tag) break;
        }
        await markup("<w:r>");
        await runProperties(token.range.start);
        await markup(`<w:${deleted ? "delText" : "t"} xml:space="preserve">`);
        if ((!fixed || dated) && valueSize) await add(await escaped({position: Number(await dates!.get(offset + 2n)), size: valueSize}));
        await markup(`</w:${deleted ? "delText" : "t"}></w:r><w:r>`);
        if (dated) await runProperties(token.range.start);
        await markup('<w:fldChar w:fldCharType="end"/></w:r>');
      } else if (token.kind === "end-name" && ["text:time", "text:date", "text:creation-date", "text:modification-date", "text:print-date"].includes(await name(token)) && dateField) {
        await markup("<w:r>");
        if (["text:date", "text:time"].includes(await name(token))) await runProperties(dateField);
        await markup('<w:fldChar w:fldCharType="end"/></w:r>');
        dateField = 0;
      } else if (token.kind === "start-name" && ["text:title", "text:subject", "text:description", "text:keywords", "text:initial-creator", "text:creator", "text:user-defined", "text:editing-cycles", "text:editing-duration"].includes(await name(token))) {
        const tag = await name(token);
        let customName: SofficeSnapshot | undefined;
        let attribute = "", fixed = false, empty = false;
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) return;
          const part = next.value;
          if (part.kind === "start-end") { empty = Boolean(part.empty); break; }
          if (part.kind === "attribute-name") attribute = await name(part);
          if (part.kind === "attribute-value" && attribute === "text:name") customName = await retainXmlText(storage, xml.read(part.range), signal, false);
          if (part.kind === "attribute-value" && attribute === "text:fixed" && part.range.length <= 32) {
            let value = "";
            for await (const bytes of xml.value(part.range, true)) value += decoder.decode(bytes);
            fixed = value === "true" || value === "1";
          }
        }
        // Fixed AUTHOR, LASTSAVEDBY and DOCPROPERTY fields retain editable caches. Other
        // fixed document-info fields retain their literal text.
        if (fixed && tag !== "text:initial-creator" && tag !== "text:creator" && tag !== "text:user-defined") continue;
        if (!fixed && !empty) for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done || next.value.kind === "end-name" && await name(next.value) === tag) break;
        }
        if (tag === "text:editing-duration") {
          for (const part of ['<w:fldChar w:fldCharType="begin"/>', '<w:instrText xml:space="preserve"> EDITTIME </w:instrText>', '<w:fldChar w:fldCharType="separate"/>']) {
            await markup("<w:r>");
            await runProperties(token.range.start);
            await markup(part + "</w:r>");
          }
        } else if (tag === "text:user-defined") {
          await markup('<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> DOCPROPERTY "');
          if (customName) await add(await escaped(customName));
          await markup('" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>');
        } else await markup(`<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${tag === "text:editing-cycles" ? "REVNUM" : tag === "text:title" ? "TITLE" : tag === "text:subject" ? "SUBJECT" : tag === "text:keywords" ? "KEYWORDS" : tag === "text:initial-creator" ? "AUTHOR" : tag === "text:creator" ? "LASTSAVEDBY" : "COMMENTS"} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>`);
        if (fixed && !empty) { cachedPropertyField = true; continue; }
        await markup("<w:r>");
        await runProperties(token.range.start);
        await markup(`<w:${deleted ? "delText" : "t"} xml:space="preserve">`);
        let value = fixed || tag === "text:editing-duration" ? undefined : tag === "text:editing-cycles" ? options.docx!.documentRevision : tag === "text:creator" ? options.docx!.documentLastEditor : tag === "text:initial-creator" ? options.docx!.documentAuthor : tag === "text:title" ? options.docx!.documentTitle : tag === "text:subject" ? options.docx!.documentSubject : tag === "text:keywords" ? options.docx!.documentKeywordField : options.docx!.documentDescription;
        if (!fixed && tag === "text:user-defined") {
          value = customName && await customFields?.get(customName);
          const offset = BigInt(token.range.start * 4), size = Number(await customDates?.get(offset + 3n) ?? 0n);
          if (size) value = {position: Number(await customDates!.get(offset + 2n)), size};
        }
        if (tag === "text:editing-duration") {
          const offset = BigInt(token.range.start * 4), size = Number(await durationFields?.get(offset + 3n) ?? 0n);
          if (size) value = {position: Number(await durationFields!.get(offset + 2n)), size};
          else await markup([Math.floor(editingDuration / 3600), Math.floor(editingDuration / 60) % 60, editingDuration % 60].map(part => String(part).padStart(2, "0")).join(":"));
        }
        if (value) await add(await escaped(value, false, ((await runs?.fonts.get(BigInt(token.range.start)) ?? 0n) & 49152n) === 49152n));
        else if (tag === "text:editing-cycles") await markup("0");
        await markup(`</w:${deleted ? "delText" : "t"}></w:r><w:r>`);
        if (tag === "text:editing-duration") await runProperties(token.range.start);
        await markup('<w:fldChar w:fldCharType="end"/></w:r>');
        collapseSpace = false;
      } else if (token.kind === "end-name" && ["text:initial-creator", "text:creator", "text:user-defined"].includes(await name(token)) && cachedPropertyField) {
        await markup('<w:r><w:fldChar w:fldCharType="end"/></w:r>');
        cachedPropertyField = false;
      } else if (token.kind === "start-name" && await name(token) === "text:word-count") {
        // Ignore the stale presentation. Keep NUMWORDS live so the reader can
        // recalculate after layout, while matching Writer's pre-layout cache.
        let empty = false;
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) return;
          if (next.value.kind === "start-end") { empty = Boolean(next.value.empty); break; }
        }
        if (!empty) for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done || next.value.kind === "end-name" && await name(next.value) === "text:word-count") break;
        }
        for (const part of ['<w:fldChar w:fldCharType="begin"/>', '<w:instrText xml:space="preserve"> NUMWORDS </w:instrText>', '<w:fldChar w:fldCharType="separate"/>', `<w:${deleted ? "delText" : "t"}>${wordCount}</w:${deleted ? "delText" : "t"}>`, '<w:fldChar w:fldCharType="end"/>']) {
          await markup("<w:r>");
          await runProperties(token.range.start);
          await markup(part + "</w:r>");
        }
        collapseSpace = false;
      } else if (token.kind === "start-name" && ["text:sequence-ref", "text:bookmark-ref", "text:reference-ref"].includes(await name(token))) {
        const tag = await name(token);
        let attribute = "", format = "", empty = false;
        let reference: SofficeSnapshot | undefined;
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) return;
          const part = next.value;
          if (part.kind === "start-end") { empty = Boolean(part.empty); break; }
          if (part.kind === "attribute-name") attribute = await name(part);
          if (part.kind !== "attribute-value") continue;
          if (attribute === "text:ref-name") reference = await retainXmlText(storage, xml.read(part.range), signal, false);
          if (attribute === "text:reference-format" && part.range.length <= 32) for await (const bytes of xml.value(part.range, true)) format += decoder.decode(bytes);
        }
        const target = tag === "text:bookmark-ref"
          ? (format === "text" || format === "page") && reference
          : tag === "text:reference-ref"
            ? (format === "text" || format === "page") && reference && await referenceMarks?.targets.get(reference)
            : format === "value" && reference && await sequenceReferences?.targets.get(reference);
        if (!target || !target.size) continue;
        await markup("<w:r>"); await runProperties(token.range.start);
        await markup('<w:fldChar w:fldCharType="begin"/></w:r><w:r>');
        await runProperties(token.range.start);
        await markup(`<w:instrText xml:space="preserve"> ${format === "page" ? "PAGEREF" : "REF"} `);
        if (tag === "text:reference-ref") await markup("Ref_");
        await add(await escaped(target, true));
        await markup(' \\h </w:instrText></w:r><w:r>');
        await runProperties(token.range.start);
        await markup('<w:fldChar w:fldCharType="separate"/></w:r>');
        if (!empty) await docxRuns(tag, deleted);
        await markup("<w:r>"); await runProperties(token.range.start);
        await markup('<w:fldChar w:fldCharType="end"/></w:r>');
        collapseSpace = false;
      } else if ((token.kind === "start-name" || token.kind === "end-name") && await name(token) === "text:sequence") {
        if (token.kind === "start-name") {
          let attribute = "", format = "1", empty = false;
          let sequence: SofficeSnapshot | undefined;
          for (;;) {
            signal.throwIfAborted();
            const next = await tokens.next();
            if (next.done) return;
            const part = next.value;
            if (part.kind === "start-end") { empty = Boolean(part.empty); break; }
            if (part.kind === "attribute-name") attribute = await name(part);
            if (part.kind !== "attribute-value") continue;
            if (attribute === "text:name") sequence = await retainXmlText(storage, xml.read(part.range), signal, false);
            if (attribute === "style:num-format" && part.range.length <= 32) {
              format = "";
              for await (const bytes of xml.value(part.range, true)) format += decoder.decode(bytes);
            }
          }
          sequenceField = sequence?.size ? token.range.start : undefined;
          if (sequenceField !== undefined) {
            const bookmarkSize = Number(await sequenceReferences?.bookmarks.get(BigInt(sequenceField * 2 + 1)) ?? 0n);
            if (bookmarkSize) {
              sequenceBookmark = bookmarkCount++;
              await markup(`<w:bookmarkStart w:id="${sequenceBookmark}" w:name="`);
              await add(await escaped({position: Number(await sequenceReferences!.bookmarks.get(BigInt(sequenceField * 2))), size: bookmarkSize}, true));
              await markup('"/>');
            }
            const numbering = format === "i" ? "roman" : format === "I" ? "ROMAN" : format === "a" ? "alphabetic" : format === "A" ? "ALPHABETIC" : "ARABIC";
            await markup("<w:r>"); await runProperties(sequenceField);
            await markup('<w:fldChar w:fldCharType="begin"/></w:r><w:r>');
            await runProperties(sequenceField);
            await markup('<w:instrText xml:space="preserve"> SEQ ');
            await add(await escaped(sequence!, true));
            // Writer's saved DOCX normalizes ODT resets to successive counters.
            await markup(` \\* ${numbering} </w:instrText></w:r><w:r>`);
            await runProperties(sequenceField);
            await markup('<w:fldChar w:fldCharType="separate"/></w:r>');
          }
          if (!empty) continue;
        }
        if (sequenceField !== undefined) {
          await markup("<w:r>"); await runProperties(sequenceField);
          await markup('<w:fldChar w:fldCharType="end"/></w:r>');
        }
        if (sequenceBookmark !== undefined) await markup(`<w:bookmarkEnd w:id="${sequenceBookmark}"/>`);
        sequenceField = undefined; sequenceBookmark = undefined;
      } else if (token.kind === "start-name" && ["text:page-number", "text:page-count"].includes(await name(token))) {
        const total = await name(token) === "text:page-count";
        let attribute = "", selection = "current", adjustment = "0", format: string | undefined, empty = false;
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) return;
          const part = next.value;
          if (part.kind === "start-end") { empty = Boolean(part.empty); break; }
          if (part.kind === "attribute-name") attribute = await name(part);
          if (part.kind === "attribute-value" && ["text:select-page", "text:page-adjust", "style:num-format"].includes(attribute)) {
            let value = "";
            // These enumerated values never require retaining an unbounded attribute.
            if (part.range.length <= 32) for await (const bytes of xml.value(part.range, true)) value += decoder.decode(bytes);
            if (attribute === "text:select-page") selection = value;
            if (attribute === "text:page-adjust") adjustment = value;
            if (attribute === "style:num-format") format = value;
          }
        }
        pageField = total || selection === "current" && Number(adjustment) === 0;
        if (pageField) {
          const numbering = format === "i" ? "roman" : format === "I" ? "ROMAN" : format === "a" ? "alphabetic" : format === "A" ? "ALPHABETIC" : !total && format !== undefined ? "ARABIC" : "";
          await markup(`<w:fldSimple w:instr=" ${total ? "NUMPAGES" : "PAGE"}${numbering ? ` \\* ${numbering}` : ""} " w:dirty="true">`);
          if (empty) { await markup("<w:r><w:t></w:t></w:r></w:fldSimple>"); pageField = false; }
        }
      } else if (token.kind === "end-name" && ["text:page-number", "text:page-count"].includes(await name(token))) {
        if (pageField) await markup("</w:fldSimple>");
        pageField = false;
      } else if (token.kind === "start-name" && await name(token) === "text:a") {
        hyperlink = false;
        for await (const span of options.docx!.hyperlink(xml, tokens)) {
          await add(span);
          hyperlink = true;
        }
      } else if (token.kind === "end-name" && await name(token) === "text:a") {
        if (hyperlink) await markup("</w:hyperlink>");
        hyperlink = false;
      } else if (token.kind === "start-name" && await name(token) === "draw:a") {
        pictureLink = "";
        for await (const span of options.docx!.hyperlink(xml, tokens, true)) {
          // Only the fixed-size click markup is read; destinations stay in storage.
          pictureLink += decoder.decode(await storage.read(span.position, span.size));
        }
      } else if (token.kind === "end-name" && await name(token) === "draw:a") {
        pictureLink = "";
      } else if (token.kind === "start-name" && await name(token) === "draw:frame") {
        const target = await pictureStyles?.pages.get(BigInt(token.range.start));
        if (target !== undefined && !inNote && !inComment && !deleted && !inTextFrame) {
          await pagePictures.set(BigInt(pagePictureCount * 2), target);
          await pagePictures.set(BigInt(pagePictureCount * 2 + 1), BigInt(count));
          pagePictureCount++;
        }
        const offset = BigInt(token.range.start * 4), wrappers = options.docx!.textFrames;
        const length = Number(await wrappers?.get(offset + 1n) ?? 0n);
        if (!length) {await markup(await options.docx!.frame(xml, tokens, resources, token.range.start, pictureLink)); continue;}
        const first = count, bodySize = size, outerWordStart: boolean = wordStart, outerFrame: boolean = inTextFrame, outerOrdinary: boolean = ordinaryParagraph;
        inTextFrame = true;
        await add({position: Number(await wrappers!.get(offset)), size: length});
        let paragraphs = 0;
        await opening();
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) break;
          const part = next.value, tag = await name(part);
          if (part.kind === "end-name" && tag === "draw:frame") break;
          if (part.kind !== "start-name" || tag !== "text:p" && tag !== "text:h") continue;
          const content = await opening(tag === "text:h");
          await paragraphStart(tag, part);
          if (content) await docxRuns(tag);
          await paragraphEnd(part); paragraphs++;
        }
        if (!paragraphs) await markup("<w:p/>");
        await add({position: Number(await wrappers!.get(offset + 2n)), size: Number(await wrappers!.get(offset + 3n))});
        // Page-anchored drawings relocate as one retained span, including their text.
        const frame = await collect(first, size - bodySize);
        count = first; size = bodySize;
        await add(frame);
        wordStart = outerWordStart; inTextFrame = outerFrame; ordinaryParagraph = outerOrdinary;
      } else if (token.kind === "start-name" && await name(token) === "text:tab") {
        await markup("<w:r>");
        await runProperties(token.range.start);
        await markup("<w:tab/></w:r>");
        collapseSpace = false; wordStart = true;
      } else if (token.kind === "start-name" && await name(token) === "text:line-break") {
        const numeric = await runs?.positions.get(BigInt(token.range.start)) ?? 0n;
        const size = Number((await runs?.fonts.get(BigInt(token.range.start)) ?? 0n) >> 23n) || (numeric || ordinaryParagraph ? 24 : 0);
        const halfPoints = numeric ? Math.max(1, Math.round(size * Number(numeric >> 8n) / 100)) : size;
        await markup("<w:r>");
        // A break's family affects blank-line height independently of its size.
        const familySize = Number(await runs?.families.get(BigInt(token.range.start * 2 + 1)) ?? 0n);
        if (familySize || halfPoints) await markup("<w:rPr>");
        if (familySize) {
          const family = await escaped({position: Number(await runs!.families.get(BigInt(token.range.start * 2))), size: familySize}, true);
          await markup('<w:rFonts w:ascii="'); await add(family);
          await markup('" w:hAnsi="'); await add(family); await markup('"/>');
        }
        // Keep the break's size separate from paragraph-mark defaults.
        if (halfPoints) await markup(`<w:sz w:val="${halfPoints}"/>`);
        if (familySize || halfPoints) await markup("</w:rPr>");
        await markup("<w:br/></w:r>");
        collapseSpace = false; wordStart = true;
      } else if (token.kind === "text" || token.kind === "start-name" && await name(token) === "text:s") {
        let span: SofficeSnapshot;
        if (token.kind === "text") {
          let start = token.range.start, length = token.range.length;
          if (collapseSpace) for await (const bytes of xml.read(token.range)) {
            let skip = 0;
            while (skip < bytes.length && [9, 10, 13, 32].includes(bytes[skip]!)) skip++;
            start += skip; length -= skip;
            if (skip < bytes.length) break;
          }
          if (!length) continue;
          span = await retainXmlText(storage, xml.read({start, length}), signal, false);
        }
        else {
          let count = 1, attribute = "";
          for (;;) {
            signal.throwIfAborted();
            const next = await tokens.next();
            if (next.done || next.value.kind === "start-end") break;
            const part = next.value;
            if (part.kind === "attribute-name") attribute = await name(part);
            if (part.kind === "attribute-value" && attribute === "text:c") {
              let value = "";
              for await (const bytes of xml.value(part.range, true)) {
                value += decoder.decode(bytes);
                if (value.length > 32) throw new Error("Invalid ODT space count");
              }
              count = Number(value);
              if (!Number.isSafeInteger(count) || count < 1) throw new Error("Invalid ODT space count");
            }
          }
          const position = storage.allocate(count);
          const buffer = new Uint8Array(Math.min(count, 16384)).fill(32);
          for (let offset = 0; offset < count; offset += buffer.length) {
            await yieldTurn(signal);
            await storage.write(position + offset, buffer.subarray(0, Math.min(buffer.length, count - offset)));
          }
          span = {position, size: count};
        }
        collapseSpace = false;
        const format = await runs?.fonts.get(BigInt(token.range.start)) ?? 0n;
        const asianFormat = await runs?.asianFonts.get(BigInt(token.range.start)) ?? 0n;
        const asianSize = Number(asianFormat >> 4n) || 24, asianBold = Boolean(asianFormat & 1n), asianItalic = Boolean(asianFormat & 4n);
        const parts = asianSize === (Number(format >> 23n) || 24) && asianBold === Boolean(format & 1n) && asianItalic === Boolean(format & 2n) ? [{...span, asian: false}] : odtScriptSpans(storage, span, signal);
        for await (const part of parts) {
          await markup("<w:r>");
          await runProperties(token.range.start, part.asian ? asianSize : undefined, part.asian ? asianBold : undefined, part.asian ? asianItalic : undefined);
          await markup(`<w:${deleted ? "delText" : "t"} xml:space="preserve">`);
          await add(await escaped(part, false, (format & 49152n) === 49152n));
          await markup(`</w:${deleted ? "delText" : "t"}></w:r>`);
        }
      }
    }
  };
  const runProperties = async (offset: number, asianSize?: number, asianBold?: boolean, asianItalic?: boolean) => {
    const format = await runs?.fonts.get(BigInt(offset)) ?? 0n;
    const color = await runs?.colors.get(BigInt(offset));
    const background = await runs?.backgrounds.get(BigInt(offset));
    const underlineColor = await runs?.underlineColors.get(BigInt(offset));
    const underlinePaint = underlineColor ? ` w:color="${(underlineColor - 1n).toString(16).padStart(6, "0").toUpperCase()}"` : "";
    const underline = Number((format >> 5n) & 31n) - 1;
    const numeric = await runs?.positions.get(BigInt(offset)) ?? 0n;
    const scale = await runs?.scales.get(BigInt(offset));
    const spacing = await runs?.spacing.get(BigInt(offset));
    const displacement = Number(numeric & 255n) - 101;
    // Writer defaults ordinary Western text to 12pt, independently of family.
    const size = asianSize ?? (Number(format >> 23n) || (numeric || ordinaryParagraph ? 24 : 0));
    const complexFormat = await runs?.complexFonts.get(BigInt(offset)) ?? 0n;
    const complexSize = complexFormat >> 4n;
    const halfPoints = numeric ? Math.max(1, Math.round(size * Number(numeric >> 8n) / 100)) : size;
    if (inRuby) rubySize ??= halfPoints || 24;
    const italic = asianItalic ?? (format & 2n ? true : format & 4n ? false : undefined);
    let languages = "";
    for (const [slot, attribute] of [[0, "val"], [4, "eastAsia"], [8, "bidi"]] as const) {
      const languageSize = Number(await runs?.locales.get(BigInt(offset * 12 + slot + 1)) ?? 0n);
      const countrySize = Number(await runs?.locales.get(BigInt(offset * 12 + slot + 3)) ?? 0n);
      const language = languageSize ? decoder.decode(await storage.read(Number(await runs!.locales.get(BigInt(offset * 12 + slot))), languageSize)) : "";
      const country = countrySize ? decoder.decode(await storage.read(Number(await runs!.locales.get(BigInt(offset * 12 + slot + 2))), countrySize)) : "";
      if (language && language !== "none") languages += ` w:${attribute}="${escapeHtmlText(language + (country && country !== "none" ? `-${country}` : ""))}"`;
    }
    const properties = (complexFormat & 1n ? "<w:bCs/>" : complexFormat & 2n ? '<w:bCs w:val="0"/>' : "") +
      (complexFormat & 4n ? "<w:iCs/>" : complexFormat & 8n ? '<w:iCs w:val="0"/>' : "") +
      (asianBold === false ? '<w:b w:val="0"/>' : (asianBold ?? Boolean(format & 1n)) ? "<w:b/>" : "") + (italic === undefined ? "" : italic ? "<w:i/>" : '<w:i w:val="0"/>') +
      ((format & 49152n) === 16384n ? "<w:caps/>" : format & 32768n ? '<w:caps w:val="0"/>' : "") +
      (format & 4096n ? "<w:smallCaps/>" : format & 8192n ? '<w:smallCaps w:val="0"/>' : "") +
      (format & 131072n ? "<w:outline/>" : format & 262144n ? '<w:outline w:val="0"/>' : "") +
      (format & 524288n ? "<w:shadow/>" : format & 1048576n ? '<w:shadow w:val="0"/>' : "") +
      ((format & 6291456n) === 2097152n ? "<w:emboss/>" : format & 4194304n ? '<w:emboss w:val="0"/>' : "") +
      ((format & 6291456n) === 6291456n ? "<w:imprint/>" : format & 6291456n ? '<w:imprint w:val="0"/>' : "") +
      (spacing ? `<w:spacing w:val="${spacing - 2147483649n}"/>` : "") +
      `<w:kern w:val="${format & 65536n ? 2 : 0}"/>` +
      (scale ? `<w:w w:val="${scale}"/>` : "") +
      (background ? `<w:shd w:val="clear" w:fill="${background === 0x1000001n ? "auto" : (background - 1n).toString(16).padStart(6, "0").toUpperCase()}"/>` : "") +
      (halfPoints ? `<w:sz w:val="${halfPoints}"/>` : "") +
      (complexSize ? `<w:szCs w:val="${complexSize}"/>` : "") +
      (numeric ? `<w:position w:val="${Math.sign(displacement) * Math.round(size * Math.abs(displacement) / 100)}"/>` : "") +
      ((format & 3072n) === 3072n ? '<w:dstrike/>' : format & 1024n ? '<w:strike/>' : format & 2048n ? '<w:strike w:val="0"/><w:dstrike w:val="0"/>' : "") +
      (underline === 17 ? `<w:u w:val="wavyDouble"${underlinePaint}/>` : underline === 16 ? `<w:u w:val="wavyHeavy"${underlinePaint}/>` : underline === 4 ? `<w:u w:val="wave"${underlinePaint}/>` : underline === 9 || underline === 13 ? `<w:u w:val="dashLongHeavy"${underlinePaint}/>` : underline === 14 ? `<w:u w:val="dashDotDotHeavy"${underlinePaint}/>` : underline === 8 ? `<w:u w:val="dotDotDash"${underlinePaint}/>` : underline === 15 ? `<w:u w:val="dashDotHeavy"${underlinePaint}/>` : underline === 7 ? `<w:u w:val="dotDash"${underlinePaint}/>` : underline === 11 ? `<w:u w:val="dashedHeavy"${underlinePaint}/>` : underline === 6 ? `<w:u w:val="dash"${underlinePaint}/>` : underline === 10 ? `<w:u w:val="thick"${underlinePaint}/>` : underline === 12 ? `<w:u w:val="dottedHeavy"${underlinePaint}/>` : underline === 5 ? `<w:u w:val="dotted"${underlinePaint}/>` : underline === 2 ? `<w:u w:val="double"${underlinePaint}/>` : underline === 1 ? `<w:u w:val="single"${underlinePaint}/>` : underline === 0 ? '<w:u w:val="none"/>' : "") +
      ((format & 24n) === 24n ? '<w:vertAlign w:val="subscript"/>' : format & 8n ? '<w:vertAlign w:val="superscript"/>' : format & 16n ? '<w:vertAlign w:val="baseline"/>' : "") + (color ? `<w:color w:val="${(color - 1n).toString(16).padStart(6, "0").toUpperCase()}"/>` : "");
    const familySize = Number(await runs?.families.get(BigInt(offset * 2 + 1)) ?? 0n);
    const asianFamilySize = Number(await runs?.asianFamilies.get(BigInt(offset * 2 + 1)) ?? 0n);
    const complexFamilySize = Number(await runs?.complexFamilies.get(BigInt(offset * 2 + 1)) ?? 0n);
    if (languages || properties || familySize || asianFamilySize || complexFamilySize) {
      await markup("<w:rPr>");
      if (familySize || ordinaryParagraph || asianFamilySize || complexFamilySize) await markup("<w:rFonts");
      if (familySize) {
        const family = await escaped({position: Number(await runs!.families.get(BigInt(offset * 2))), size: familySize}, true);
        await markup(' w:ascii="'); await add(family);
        await markup('" w:hAnsi="'); await add(family); await markup('"');
      } else if (ordinaryParagraph) {
        // Writer's ordinary Western default is independent of the authored size.
        await markup(' w:ascii="Liberation Serif" w:hAnsi="Liberation Serif"');
      }
      if (asianFamilySize) {
        const family = await escaped({position: Number(await runs!.asianFamilies.get(BigInt(offset * 2))), size: asianFamilySize}, true);
        await markup(' w:eastAsia="'); await add(family); await markup('"');
      }
      if (complexFamilySize) {
        const family = await escaped({position: Number(await runs!.complexFamilies.get(BigInt(offset * 2))), size: complexFamilySize}, true);
        await markup(' w:cs="'); await add(family); await markup('"');
      }
      if (familySize || ordinaryParagraph || asianFamilySize || complexFamilySize) await markup("/>");
      await markup(properties);
      if (languages) await markup(`<w:lang${languages}/>`);
      await markup("</w:rPr>");
    }
  };
  const paragraphStart = async (tag: string, token: XmlLexicalToken) => {
    ordinaryParagraph = Boolean(await paragraphs?.ordinary.get(BigInt(token.range.start)));
    const value = await paragraphs?.alignment.get(BigInt(token.range.start));
    const textAlignment = await paragraphs?.textAlignment.get(BigInt(token.range.start));
    const hyphenate = await paragraphs?.hyphenation.get(BigInt(token.range.start));
    const snapToGrid = await paragraphs?.snapToGrid.get(BigInt(token.range.start));
    const keepNext = await paragraphs?.keepNext.get(BigInt(token.range.start));
    const keepLines = await paragraphs?.keepLines.get(BigInt(token.range.start));
    const widowControl = await paragraphs?.widowControl.get(BigInt(token.range.start));
    const background = await paragraphs?.backgrounds.get(BigInt(token.range.start));
    const breakBefore = await paragraphs?.breaks.get(BigInt(token.range.start));
    if (!inTextFrame) {
      if (breakBefore && breakBefore & 1n && pageStarted) page++;
      pageStarted = true;
    }
    const list = await lists?.get(BigInt(token.range.start));
    const encodedLeft = await paragraphs?.left.get(BigInt(token.range.start));
    const left = encodedLeft === undefined ? undefined : encodedLeft % 2n ? -(encodedLeft + 1n) / 2n : encodedLeft / 2n;
    const encodedRight = await paragraphs?.right.get(BigInt(token.range.start));
    const right = encodedRight === undefined ? undefined : encodedRight % 2n ? -(encodedRight + 1n) / 2n : encodedRight / 2n;
    const encodedFirst = await paragraphs?.firstLine.get(BigInt(token.range.start)) ?? 0n;
    const firstLine = encodedFirst % 2n ? -(encodedFirst + 1n) / 2n : encodedFirst / 2n;
    const before = await paragraphs?.before.get(BigInt(token.range.start));
    const after = await paragraphs?.after.get(BigInt(token.range.start));
    const line = await paragraphs?.line.get(BigInt(token.range.start));
    const tabSize = Number(await paragraphs?.tabSizes.get(BigInt(token.range.start)) ?? 0n);
    const borderSize = Number(await paragraphs?.borderSizes.get(BigInt(token.range.start)) ?? 0n);
    const borders = borderSize ? decoder.decode(await storage.read(Number(await paragraphs!.borderPositions.get(BigInt(token.range.start))), borderSize)) : "";
    const tabs = tabSize ? decoder.decode(await storage.read(Number(await paragraphs!.tabPositions.get(BigInt(token.range.start))), tabSize)) : "";
    const chapterStyle = await chapters?.paragraphs.get(BigInt(token.range.start));
    await markup(`<w:p><w:pPr>${chapterStyle ? `<w:pStyle w:val="ChapterHeading${chapterStyle}"/>` : ""}${keepNext === undefined ? "" : keepNext ? "<w:keepNext/>" : '<w:keepNext w:val="false"/>'}${keepLines === undefined ? "" : keepLines ? "<w:keepLines/>" : '<w:keepLines w:val="false"/>'}${breakBefore && breakBefore & 1n ? "<w:pageBreakBefore/>" : ""}${widowControl === undefined ? "" : widowControl ? "<w:widowControl/>" : '<w:widowControl w:val="false"/>'}${list ? `<w:numPr><w:ilvl w:val="${list % 9n}"/><w:numId w:val="${list / 9n}"/></w:numPr>` : ""}${borders}${background ? `<w:shd w:val="clear" w:fill="${(background - 1n).toString(16).padStart(6, "0").toUpperCase()}"/>` : ""}${tabs}${hyphenate === undefined ? "" : `<w:suppressAutoHyphens w:val="${hyphenate ? 0 : 1}"/>`}${snapToGrid === undefined ? "" : snapToGrid ? "<w:snapToGrid/>" : '<w:snapToGrid w:val="false"/>'}${before !== undefined || after !== undefined || line !== undefined ? `<w:spacing${before !== undefined ? ` w:before="${before}"` : ""}${after !== undefined ? ` w:after="${after}"` : ""}${line !== undefined ? ` w:line="${line / 4n}" w:lineRule="${line % 4n === 2n ? "atLeast" : line % 4n === 1n ? "exact" : "auto"}"` : ""}/>` : ""}${!list && left !== undefined ? `<w:ind w:left="${left}" w:right="${right ?? 0n}" w:${firstLine < 0n ? "hanging" : "firstLine"}="${firstLine < 0n ? -firstLine : firstLine}"/>` : ""}<w:jc w:val="${value === 1n ? "center" : value === 2n ? "right" : value === 3n ? "both" : value === 4n ? "distribute" : "left"}"/>${textAlignment === undefined ? "" : `<w:textAlignment w:val="${docxTextAlignments[Number(textAlignment)]}"/>`}${tag === "text:h" ? `<w:outlineLvl w:val="${outlineLevel}"/>` : ""}`);
    if (list) await runProperties(token.range.start);
    else if (tag === "text:p") {
      // DOCX marks use resolved paragraph fonts, including automatic overrides.
      const size = (await runs?.fonts.get(BigInt(token.range.start)) ?? 0n) >> 23n || (ordinaryParagraph ? 24n : 0n);
      const familySize = Number(await runs?.families.get(BigInt(token.range.start * 2 + 1)) ?? 0n);
      if (size || familySize) {
        await markup("<w:rPr>");
        if (familySize) {
          const family = await escaped({position: Number(await runs!.families.get(BigInt(token.range.start * 2))), size: familySize}, true);
          await markup('<w:rFonts w:ascii="'); await add(family);
          await markup('" w:hAnsi="'); await add(family); await markup('"/>');
        } else if (ordinaryParagraph) {
          await markup('<w:rFonts w:ascii="Liberation Serif" w:hAnsi="Liberation Serif"/>');
        }
        if (size) await markup(`<w:sz w:val="${size}"/>`);
        await markup("</w:rPr>");
      }
    }
    await markup("</w:pPr>");
    if (!inTextFrame && await pageParagraphs.get(page) === undefined) await pageParagraphs.set(page, BigInt(count - 1));
  };
  const paragraphEnd = async (token: XmlLexicalToken) => {
    if ((await paragraphs?.breaks.get(BigInt(token.range.start)) ?? 0n) & 2n) {
      await markup('<w:r><w:br w:type="page"/></w:r>');
      if (!inTextFrame) {page++; pageStarted = false;}
    }
    await markup("</w:p>");
  };
  const generatedIndex = async (kind: string) => {
    const alphabetical = kind === "text:alphabetical-index";
    const contents = kind === "text:table-of-content";
    const caption = kind === "text:illustration-index" || kind === "text:table-index";
    let category: SofficeSnapshot | undefined, useCaption = true, pageNumbers = true;
    let level = 9, outline = true, marks = true, links = false;
    let separators = false, runIn = false, entrySeparator = "\t";
    let body = false, title = false, started = false, lastParagraph = -1;
    const fieldStart = async () => {
      const instruction = kind === "text:bibliography" ? "BIBLIOGRAPHY" : alphabetical
        ? `INDEX${runIn ? " \\r" : ""}${separators ? ' \\h "A"' : ""}${runIn ? "" : ` \\e "${entrySeparator.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`}`
        : `TOC${marks ? " \\f" : ""}${outline ? ` \\o "1-${level}"` : ""}${links ? " \\h" : ""}`;
      await markup('<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ');
      if (caption) {
        await markup('TOC \\c "');
        const decoder = new TextDecoder();
        for (let offset = 0; offset < category!.size; offset += 2048) {
          signal.throwIfAborted();
          const value = decoder.decode(await storage.read(category!.position + offset, Math.min(2048, category!.size - offset)), {stream: true});
          await markup(escapeHtmlText(value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')));
        }
        await markup(escapeHtmlText(decoder.decode()) + '"');
        const separator = entrySeparator.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
        await markup(escapeHtmlText(!pageNumbers ? " \\n" : entrySeparator === "\t" ? "" : ` \\p "${separator}"`));
        if (links) await markup(" \\h");
      } else await markup(escapeHtmlText(instruction));
      await markup(' </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>');
    };
    if (contents) await markup('<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique w:val="true"/></w:docPartObj></w:sdtPr><w:sdtContent>');
    for (;;) {
      signal.throwIfAborted();
      const next = await tokens.next();
      if (next.done) break;
      const token = next.value, tag = token.kind === "start-name" || token.kind === "end-name" ? await name(token) : "";
      if (token.kind === "end-name" && tag === kind) break;
      if (tag === "text:index-body") {body = token.kind === "start-name" && await opening(); continue;}
      if (tag === "text:index-title") {title = token.kind === "start-name" && await opening(); continue;}
      if (token.kind !== "start-name") continue;
      if (tag === `${kind}-source`) {
        let attribute = "", attributes = true;
        for (;;) {
          signal.throwIfAborted();
          const next = await tokens.next();
          if (next.done) break;
          const part = next.value;
          if (part.kind === "end-name" && await name(part) === tag) break;
          if (attributes && part.kind === "start-end") {attributes = false; if (part.empty) break;}
          if (attributes && part.kind === "attribute-name") attribute = await name(part);
          if (caption && attributes && part.kind === "attribute-value" && attribute === "text:caption-sequence-name")
            category = await retainXmlText(storage, xml.value(part.range, true), signal, false);
          if (attributes && part.kind === "attribute-value" && part.range.length <= 32) {
            let value = "";
            for await (const bytes of xml.value(part.range, true)) value += decoder.decode(bytes);
            if (attribute === "text:outline-level") {
              if (value === "none") outline = false;
              else if (Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 10) level = Math.min(Number(value), 9);
            }
            if (attribute === "text:use-outline-level" && ["true", "false", "1", "0"].includes(value)) outline = value === "true" || value === "1";
            if (attribute === "text:use-index-marks" && ["true", "false", "1", "0"].includes(value)) marks = value === "true" || value === "1";
            if (attribute === "text:alphabetical-separators") separators = value === "true" || value === "1";
            if (attribute === "text:comma-separated") runIn = value === "true" || value === "1";
            if (attribute === "text:use-caption") useCaption = value !== "false" && value !== "0";
          }
          if (part.kind === "start-name" && await name(part) === "text:index-entry-link-start") links = true;
          if ((alphabetical || caption) && part.kind === "start-name" && await name(part) === `${kind}-entry-template`) {
            let selected = caption, opened = false;
            for (;;) {
              const next = await tokens.next();
              if (next.done) break;
              if (next.value.kind === "start-end") {opened = !next.value.empty; break;}
              if (next.value.kind === "attribute-name") attribute = await name(next.value);
              if (next.value.kind === "attribute-value" && attribute === "text:outline-level" && next.value.range.length === 1) {
                for await (const bytes of xml.value(next.value.range, true)) selected = decoder.decode(bytes) === "3";
              }
            }
            // INDEX uses its third-level template; caption lists have one template.
            let separator = caption ? "" : "\t", pageNumber = false;
            if (opened) for (;;) {
              signal.throwIfAborted();
              const next = await tokens.next();
              if (next.done) break;
              const part = next.value, tag = await name(part);
              if (part.kind === "end-name" && tag === `${kind}-entry-template`) break;
              if (part.kind === "start-name" && tag === "text:index-entry-link-start") links = true;
              if (part.kind !== "start-name" || !selected || pageNumber) continue;
              if (tag === "text:index-entry-page-number") pageNumber = true;
              else if (tag === "text:index-entry-span") {
                const text = await opening() ? await retainXmlText(storage, textUntil(tag), signal, false) : undefined;
                // Writer exports at most five UTF-16 code units from a literal separator.
                separator = text ? decoder.decode(await storage.read(text.position, Math.min(text.size, 20))).slice(0, 5) : "";
              } else if (tag !== "text:index-entry-link-start" && tag !== "text:index-entry-link-end") separator = !caption || tag === "text:index-entry-tab-stop" ? "\t" : "";
            }
            if (selected) {entrySeparator = pageNumber ? separator : ""; pageNumbers = pageNumber;}
          }
        }
        continue;
      }
      if (!body || tag !== "text:p" && tag !== "text:h") continue;
      const opened = await opening(tag === "text:h");
      await paragraphStart(tag, token);
      if (!title && !started && (!caption || useCaption && category !== undefined)) {await fieldStart(); started = true;}
      if (opened) {
        if (hasRuns) await docxRuns(tag);
        else {
          const text = await retainXmlText(storage, textUntil(tag), signal);
          await markup("<w:r>");
          if (ordinaryParagraph) await runProperties(token.range.start);
          await markup("<w:t>"); await add(await escaped(text)); await markup("</w:t></w:r>");
        }
      }
      await paragraphEnd(token);
      if (!title && started) lastParagraph = count - 1;
      blocks++;
    }
    const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
    if (lastParagraph >= 0) {
      // Replace only the last paragraph's closing span. Cached content stays in
      // paged storage; neither the index nor its paragraph list is buffered.
      const bytes = encoder.encode(end + "</w:p>");
      size += bytes.length - Number(await spans.get(BigInt(lastParagraph * 2 + 1)));
      await spans.set(BigInt(lastParagraph * 2), BigInt(await storage.append(bytes)));
      await spans.set(BigInt(lastParagraph * 2 + 1), BigInt(bytes.length));
    } else if (contents) {await markup("<w:p>"); await fieldStart(); await markup(`${end}</w:p>`); blocks++;}
    if (contents) await markup("</w:sdtContent></w:sdt>");
    terminalTable = false;
  };
  const table = async (offset: number): Promise<void> => {
    ordinaryParagraph = false;
    let rows = 0, header = false, rowNumber = 0;
    const mergeEnds = options.plainText ? new IntegerTable(storage) : undefined;
    const mergeSpans = options.plainText ? new IntegerTable(storage) : undefined;
    for (;;) {
      const next = await tokens.next();
      if (next.done) break;
      const token = next.value, tag = token.kind === "start-name" || token.kind === "end-name" ? await name(token) : "";
      if (token.kind === "end-name" && tag === "table:table") break;
      if (tag === "table:table-header-rows") {
        header = token.kind === "start-name" && await opening();
        continue;
      }
      if (token.kind !== "start-name" || tag !== "table:table-row" || !await opening()) continue;
      const height = await tables?.rows.get(BigInt(token.range.start));
      const minimumHeight = await tables?.minimumRows.get(BigInt(token.range.start));
      const keepTogether = await tables?.keptRows.get(BigInt(token.range.start));
      rowNumber++;
      let cells = 0, column = 0, covered = 0;
      for (;;) {
        const next = await tokens.next();
        if (next.done) break;
        const token = next.value, tag = token.kind === "start-name" || token.kind === "end-name" ? await name(token) : "";
        if (token.kind === "end-name" && tag === "table:table-row") break;
        if (token.kind !== "start-name" || tag !== "table:table-cell" && !((docx || options.plainText) && tag === "table:covered-table-cell")) continue;
        const merge = await tables?.merges.get(BigInt(token.range.start));
        const coveredCell = tag === "table:covered-table-cell";
        const opened = await opening(false, options.plainText && !coveredCell);
        if (coveredCell) {
          if (opened) for await (const ignoredBytes of textUntil(tag)) { /* Covered slots have no editable content. */ }
          if (options.plainText) {
            // Horizontal slots belong to the preceding physical box. A vertical
            // continuation contributes one empty box, even when it spans columns.
            if (covered) { covered--; continue; }
            const end = await mergeEnds!.get(BigInt(column));
            if (end === undefined || end < BigInt(rowNumber)) { column++; continue; }
            const span = Number(await mergeSpans!.get(BigInt(column)));
            covered = span - 1;
            column += span;
          } else if (merge !== 2n) continue;
        } else if (options.plainText) {
          if (!Number.isSafeInteger(column + columnSpan) || !Number.isSafeInteger(rowNumber + rowSpan - 1)) throw new Error("Invalid ODT table span");
          if (rowSpan > 1) {
            await mergeEnds!.set(BigInt(column), BigInt(rowNumber + rowSpan - 1));
            await mergeSpans!.set(BigInt(column), BigInt(columnSpan));
          }
          covered = columnSpan - 1;
          column += columnSpan;
        }
        if (!opened && !docx && !options.plainText) continue;
        const repeat = Number(await tables?.repeats.get(BigInt(token.range.start)) ?? 1n);
        if (docx && cells + repeat > 63) throw new Error("Unsupported ODT table grid: expected at most 63 columns");
        const cell = docx || hasRuns || options.plainText && names || !opened || coveredCell || merge === 2n ? undefined : await retainXmlText(storage, textUntil(tag), signal);
        if (!cells) {
          if (!rows) {
            if (structured) await markup(html ? "<table>\n" : "<w:tbl>"); else if (blocks) await add(separator);
            const geometrySize = Number(await tables?.sizes.get(BigInt(offset)) ?? 0n);
            if (geometrySize) await add({position: Number(await tables!.positions.get(BigInt(offset))), size: geometrySize});
            blocks++;
            terminalTable = true;
          } else if (!structured) await add(newline);
          if (structured) await markup(html ? "  <tr>" : "<w:tr>");
          if (docx && (header || height !== undefined || minimumHeight !== undefined || keepTogether)) {
            const rowHeight = height !== undefined || minimumHeight !== undefined ? `<w:trHeight w:val="${height ?? minimumHeight}" w:hRule="${height !== undefined ? "exact" : "atLeast"}"/>` : "";
            await markup(`<w:trPr>${keepTogether ? '<w:cantSplit w:val="true"/>' : ""}${rowHeight}${header ? "<w:tblHeader/>" : ""}</w:trPr>`);
          }
          rows++;
        } else if (!structured) await add(tab);
        const fill = await paragraphs?.cellFills.get(BigInt(token.range.start));
        const shading = fill ? `<w:shd w:val="clear" w:fill="${(fill - 1n).toString(16).padStart(6, "0").toUpperCase()}"/>` : "";
        if (options.plainText && names) {
          let paragraphs = 0;
          if (opened && !coveredCell) for (;;) {
            signal.throwIfAborted();
            const next = await tokens.next();
            if (next.done) break;
            const token = next.value, paragraphTag = await name(token);
            if (token.kind === "end-name" && paragraphTag === tag) break;
            if (token.kind !== "start-name" || paragraphTag !== "text:p" && paragraphTag !== "text:h") continue;
            // Separate authored paragraphs, including empty ones, without a
            // trailing line ending before the next cell's tab.
            if (paragraphs++) await add(newline);
            if (await opening()) await add(await retainXmlText(storage, textUntil(paragraphTag), signal, "odf"));
          }
        } else if (docx) {
          let bodyStart = 0, bodyEnd = 0;
          for (let occurrence = 0; occurrence < repeat; occurrence++) {
            signal.throwIfAborted();
            const width = await tables?.cells.get(BigInt(token.range.start * 64 + occurrence));
            await markup(`<w:tc><w:tcPr>${width === undefined ? "" : `<w:tcW w:w="${width}" w:type="dxa"/>`}`);
            const span = await tables?.spans.get(BigInt(token.range.start));
            if (span !== undefined) await markup(`<w:gridSpan w:val="${span}"/>`);
            if (merge !== undefined) await markup(`<w:vMerge w:val="${merge === 1n ? "restart" : "continue"}"/>`);
            const borderSize = Number(await cellProperties?.borderSizes.get(BigInt(token.range.start)) ?? 0n);
            if (borderSize) await add({position: Number(await cellProperties!.borderPositions.get(BigInt(token.range.start))), size: borderSize});
            await markup(shading);
            const propertySize = Number(await cellProperties?.sizes.get(BigInt(token.range.start)) ?? 0n);
            if (propertySize) await add({position: Number(await cellProperties!.positions.get(BigInt(token.range.start))), size: propertySize});
            else {
              await markup("<w:tcMar>");
              for (const side of ["top", "left", "bottom", "right"]) await markup(`<w:${side} w:w="0" w:type="dxa"/>`);
              await markup("</w:tcMar>");
            }
            await markup("</w:tcPr>");
            if (!occurrence) {
              bodyStart = count;
              let endsWithTable = false;
              if (opened && merge !== 2n) for (;;) {
                signal.throwIfAborted();
                const next = await tokens.next();
                if (next.done) break;
                const paragraph = next.value;
                const paragraphTag = paragraph.kind === "start-name" || paragraph.kind === "end-name" ? await name(paragraph) : "";
                if (paragraph.kind === "end-name" && paragraphTag === tag) break;
                if (paragraph.kind !== "start-name") continue;
                if (paragraphTag === "table:table") {
                  const start = count;
                  if (await opening()) await table(paragraph.range.start);
                  if (count > start) endsWithTable = true;
                  continue;
                }
                if (paragraphTag !== "text:p" && paragraphTag !== "text:h") continue;
                endsWithTable = false;
                const opened = await opening(paragraphTag === "text:h");
                await paragraphStart(paragraphTag, paragraph);
                if (opened) {
                  if (hasRuns) await docxRuns(paragraphTag);
                  else {
                    const text = await retainXmlText(storage, textUntil(paragraphTag), signal);
                    await markup("<w:r><w:t>"); await add(await escaped(text)); await markup("</w:t></w:r>");
                  }
                }
                await paragraphEnd(paragraph);
              }
              // Word cells must end in a paragraph, including cells ending in a table.
              if (count === bodyStart || endsWithTable) await markup("<w:p/>");
              bodyEnd = count;
            } else for (let index = bodyStart; index < bodyEnd; index++) {
              signal.throwIfAborted();
              await add({position: Number(await spans.get(BigInt(index * 2))), size: Number(await spans.get(BigInt(index * 2 + 1)))});
            }
            await markup("</w:tc>");
          }
        }
        else if (html) { await markup("<td>"); await add(await escaped(cell!)); await markup("</td>"); }
        else if (cell) await add(cell);
        cells += repeat;
      }
      if (structured && cells) await markup(html ? "</tr>\n" : "</w:tr>");
    }
    if (structured && rows) await markup(html ? "</table>\n" : "</w:tbl>");
  };
  try {
    if (docx) {
      // Compile definitions once into bounded storage, then replay only at anchors.
      let tracked = false, key: SofficeSnapshot | undefined, attribute = "";
      for (;;) {
        const next = await tokens.next();
        if (next.done) break;
        const token = next.value, tag = await name(token);
        if (tag === "text:tracked-changes") tracked = token.kind === "start-name";
        if (!tracked) continue;
        if (token.kind === "start-name" && tag === "text:changed-region") key = undefined;
        if (token.kind === "attribute-name") attribute = tag;
        if (token.kind === "attribute-value" && attribute === "text:id") key = await retainXmlText(storage, xml.read(token.range), signal, false);
        if (token.kind !== "start-name" || tag !== "text:deletion" || !key) continue;
        if (!await opening()) continue;
        const first = count, bodySize = size;
        let body = false;
        for (;;) {
          const next = await tokens.next();
          if (next.done) break;
          const part = next.value, tag = await name(part);
          if (part.kind === "end-name" && tag === "text:deletion") break;
          if (part.kind !== "start-name") continue;
          if (tag === "dc:creator" || tag === "dc:date") {
            if (!await opening()) continue;
            const value = await retainXmlText(storage, textUntil(tag), signal);
            if (tag === "dc:creator") {
              await markup(' w:author="'); await add(await escaped(value, true)); await markup('"');
            } else if (value.size && value.size <= 64) {
              const stamp = decoder.decode(await storage.read(value.position, value.size));
              const date = new Date(stamp.endsWith("Z") || stamp.slice(10).includes("+") || stamp.slice(10).includes("-") ? stamp : stamp + "Z");
              if (Number.isFinite(date.getTime())) await markup(` w:date="${date.toISOString().replace(".000Z", "Z")}"`);
            }
          } else if (tag === "text:p" || tag === "text:h") {
            if (body) throw new Error("Unsupported paragraph-spanning ODT deletion");
            body = true;
            await markup(">");
            if (await opening()) await docxRuns(tag, true);
          }
        }
        if (!body) await markup(">");
        await markup("</w:del>");
        await deletions.set(key, await collect(first, size - bodySize));
        count = first; size = bodySize;
      }
      tokens = xml.tokens();
    }
    for (;;) {
      signal.throwIfAborted();
      const next = await tokens.next();
      if (next.done) break;
      const columns = await bodySections?.counts.get(BigInt(next.value.range.start));
      if (columns !== undefined) {
        // sectPr describes the preceding text; the next section starts continuously.
        await markup(`<w:p><w:pPr><w:sectPr>${sectionReferences}${continuousSection ? '<w:type w:val="continuous"/>' : ""}${section}${sectionColumns}${sectionGrid}</w:sectPr></w:pPr></w:p>`);
        const gap = await bodySections!.gaps.get(BigInt(next.value.range.start));
        const separator = await bodySections!.separators.get(BigInt(next.value.range.start)) === 1n;
        sectionColumns = columns > 1n ? `<w:cols w:num="${columns}" w:space="${gap}" w:equalWidth="true" w:sep="${separator}"/>` : "";
        continuousSection = true;
        terminalTable = false;
      }
      if (next.value.kind !== "start-name") continue;
      const tag = await name(next.value);

      if (docx && tag === "text:tracked-changes") {
        if (await opening()) for await (const ignoredBytes of textUntil(tag)) { /* Revision definitions are not body paragraphs. */ }
        continue;
      }
      if (docx && (tag === "text:table-of-content" || tag === "text:alphabetical-index" || tag === "text:bibliography" || tag === "text:illustration-index" || tag === "text:table-index")) {
        if (await opening()) await generatedIndex(tag);
        continue;
      }
      if (!["text:h", "text:p", "table:table"].includes(tag)) continue;
      if (tag !== "table:table") terminalTable = false;
      const prefixSize = Number(await prefixes?.get(BigInt(next.value.range.start * 2 + 1)) ?? 0n);
      if (!await opening(docx && tag === "text:h")) {
        if (docx && (tag === "text:p" || await paragraphs?.borderSizes.get(BigInt(next.value.range.start)) || await paragraphs?.backgrounds.get(BigInt(next.value.range.start)) || await lists?.get(BigInt(next.value.range.start)) || (await paragraphs?.breaks.get(BigInt(next.value.range.start)) ?? 0n) & 2n)) { await paragraphStart(tag, next.value); await paragraphEnd(next.value); blocks++; }
        if (prefixSize || options.plainText && tag !== "table:table") {
          if (blocks) await add(separator);
          if (prefixSize) await add({position: Number(await prefixes!.get(BigInt(next.value.range.start * 2))), size: prefixSize});
          blocks++;
        }
        continue;
      }
      if (tag === "table:table") { await table(next.value.range.start); continue; }
      if (hasRuns) {
        await paragraphStart(tag, next.value);
        await docxRuns(tag); await paragraphEnd(next.value); blocks++; continue;
      }
      const block = await retainXmlText(storage, textUntil(tag), signal, options.plainText ? "odf" : true);
      if (block.size || prefixSize || options.plainText || docx && tag === "text:p") {
        if (html) {
          const element = tag === "text:h" ? "h1" : "p";
          await markup(`<${element}>`); await add(await escaped(block)); await markup(`</${element}>\n`);
        } else if (docx) {
          await paragraphStart(tag, next.value); await markup("<w:r>");
          if (ordinaryParagraph) await runProperties(next.value.range.start);
          await markup("<w:t>");
          await add(await escaped(block)); await markup("</w:t></w:r>"); await paragraphEnd(next.value);
        } else {
          if (blocks) await add(separator);
          if (prefixSize) await add({position: Number(await prefixes!.get(BigInt(next.value.range.start * 2))), size: prefixSize});
          await add(block);
        }
        blocks++;
      }
    }
  } finally { await tokens.return(undefined); }
  // Writer retains a final empty paragraph after a document-ending table.
  if (options.plainText && terminalTable) await add(newline);
  if (!blocks) {
    const fallback = await retainXmlText(storage, (async function* () {
      for await (const token of xml.tokens()) if (token.kind === "text") yield* xml.read(token.range);
    })(), signal);
    if (!structured) return fallback;
    await markup(html ? "<p>" : "<w:p><w:r><w:t>"); await add(await escaped(fallback)); await markup(html ? "</p>\n" : "</w:t></w:r></w:p>");
  }
  if (html) await markup("</body></html>\n");
  if (docx) await markup((section || sectionReferences || sectionColumns || sectionGrid || continuousSection ? `<w:sectPr>${sectionReferences}${continuousSection ? '<w:type w:val="continuous"/>' : ""}${section}${sectionColumns}${sectionGrid}</w:sectPr>` : "") + docxDocumentSuffix);
  if (!pagePictureCount) return collect(0, size);
  // DOCX anchors belong to a paragraph on the assigned page. Relink the retained
  // drawing spans after all pages are known, including targets before the frame.
  // Sparse links leave text/media untouched and avoid an in-memory document list.
  const next = new IntegerTable(storage), previous = new IntegerTable(storage);
  for (let index = 0; index < pagePictureCount; index++) {
    signal.throwIfAborted();
    const target = (await pagePictures.get(BigInt(index * 2)))!;
    const source = (await pagePictures.get(BigInt(index * 2 + 1)))!;
    const destination = await pageParagraphs.get(target);
    if (destination === undefined) continue;
    const before = await previous.get(source) ?? source - 1n;
    if (before !== destination) {
      const after = await next.get(source) ?? source + 1n;
      await next.set(before, after); await previous.set(after, before);
      const following = await next.get(destination) ?? destination + 1n;
      await next.set(destination, source); await previous.set(source, destination);
      await next.set(source, following); await previous.set(following, source);
    }
    await pageParagraphs.set(target, source);
  }
  return collect(0, size, next);
}
