import {rtfDocxStyleMetadata} from "./rtf-styles.js";
import {docxRunBorderXml} from "./docx-run-border.js";
import {rtfParagraphBordersXml} from "./rtf-paragraph-borders.js";
import {SpanMap} from "./retained-office-xml.js";
import {rtfListDefinition, rtfListMetadata} from "./rtf-lists.js";
import {docxCommentMark} from "./rtf-docx-comments.js";
import {retainDocxCommentPart} from "./retained-docx-comment-part.js";
import type {DocxRuby} from "./docx-ruby.js";
import {docxRubyMarkup} from "./rtf-ruby.js";
import type { DocxDocumentField } from "./docx-body-fields.js";
import { createZipCodec, type ZipSealedArchive } from "@poe-code/office-package";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedTextSnapshot, RetainedTextBlocks } from "./retained-blocks.js";
import { docxHeadingStyles, docxMetadata, docxTabMetadata, docxRecordChanges, docxDocumentPrefix, docxDocumentSuffix, docxParagraphMark, docxInlinePicture } from "./docx-parts.js";
import { docxNoteHighlightColors } from "./docx-highlight.js";
import {rtfDocxSection} from "./rtf-docx-section.js";
import { rtfDocxStories } from "./rtf-docx-stories.js";
import {docxNotesMetadata} from "./rtf-docx-notes.js";

/** XML and ZIP records remain in the same caller-owned backing as their text. */
export async function retainTextDocx(storage: PagedStorage, text: RetainedTextBlocks, snapshot: RetainedTextSnapshot, signal: AbortSignal): Promise<ZipSealedArchive> {
  const encoder = new TextEncoder();
  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  let hasTabs = false;
  if (text.defaultTabStop === 36) for (let block = 0; block < snapshot.count && !hasTabs; block++) {
    signal.throwIfAborted();
    if (await text.table?.(snapshot, block)) continue;
    for await (const bytes of text.streamBlock(snapshot, block)) if (bytes.includes(9)) { hasTabs = true; break; }
  }
  const metadata: Record<string, string> = {...hasTabs ? docxTabMetadata : docxMetadata};
  if (snapshot.namedStyles) rtfDocxStyleMetadata(metadata);
  else for (let block = 0; block < snapshot.count; block++) {
    signal.throwIfAborted();
    if (!await text.isHeading(snapshot, block)) continue;
    rtfDocxStyleMetadata(metadata);
    metadata["word/styles.xml"] = docxHeadingStyles;
    break;
  }
  if (snapshot.trackRevisions) docxRecordChanges(metadata);
  const stories = await text.sectionStories?.(snapshot.firstBlock) ?? text.stories;
  const storyReferences = rtfDocxStories(stories, metadata);
  const notes = {footnote: await text.notePart?.(snapshot, "footnote"), endnote: await text.notePart?.(snapshot, "endnote")};
  for (const kind of ["footnote", "endnote"] as const) if (notes[kind]) docxNotesMetadata(metadata, kind);
  const comments = await retainDocxCommentPart(storage, text, snapshot, signal);
  if (comments) {
    metadata["[Content_Types].xml"] = metadata["[Content_Types].xml"]!.replace("</Types>", '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/></Types>');
    metadata["word/_rels/document.xml.rels"] = (metadata["word/_rels/document.xml.rels"] ?? '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>')
      .replace("</Relationships>", '<Relationship Id="comments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>');
  }
  const bookmarkIds = new SpanMap(storage, signal);
  let bookmarkCount = 0;
  const lists = new IntegerTable(storage);
  let hasLists = false;
  if (text.list) for (let block = 0; block < snapshot.count && !hasLists; block++) {
    signal.throwIfAborted(); hasLists = !!(await text.list(snapshot, block));
  }
  if (hasLists) rtfListMetadata(metadata);
  const relationships = metadata["word/_rels/document.xml.rels"];
  delete metadata["word/_rels/document.xml.rels"];
  let linkCount = 0, imageCount = 0;
  const images = new IntegerTable(storage);
  return retainOfficeXml(storage, (async function* () {
    yield encoder.encode(docxDocumentPrefix);
    let hasSections = false;
    for (let block = 0; block < snapshot.count; block++) {
      signal.throwIfAborted();
      const pageBreak = await text.pageBreak?.(snapshot, block);
      if (pageBreak === "before") {hasSections = true; continue;}
      if (pageBreak === "always" || pageBreak === "column") {
        yield encoder.encode(`<w:p><w:r><w:br w:type="${pageBreak === "column" ? "column" : "page"}"/></w:r></w:p>`);
        continue;
      }
      const heading = await text.isHeading(snapshot, block), table = await text.table?.(snapshot, block);
      if (table) {
        yield encoder.encode("<w:tbl>");
        if (table.columnWidths) {
          yield encoder.encode(`<w:tblPr><w:tblW w:w="${Math.round(table.columnWidths.reduce((sum, width) => sum + width, 0) * 20)}" w:type="dxa"/><w:jc w:val="left"/><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>`);
          for (const width of table.columnWidths) {
            signal.throwIfAborted();
            yield encoder.encode(`<w:gridCol w:w="${Math.round(width * 20)}"/>`);
          }
          yield encoder.encode("</w:tblGrid>");
        }
        for (let row = 0; row < table.rows; row++) {
          yield encoder.encode("<w:tr>");
          const cells = await table.cells(row);
          for (let cell = 0; cell < cells; cell++) {
            signal.throwIfAborted();
            const width = table.columnWidths?.[cell];
            yield encoder.encode(`<w:tc>${width === undefined ? "" : `<w:tcPr><w:tcW w:w="${Math.round(width * 20)}" w:type="dxa"/></w:tcPr>`}<w:p><w:r><w:t xml:space="preserve">`);
            const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
            const styles = table.styles?.(row, cell)[Symbol.asyncIterator]();
            let run = await styles?.next(), offset = 0;
            for await (const bytes of table.streamCell(row, cell)) {
              signal.throwIfAborted();
              let start = 0;
              // Consume text and image spans together, including placeholders that
              // cross a storage-page boundary. No cell text or media is buffered.
              while (run && !run.done) {
                const {image, noteId, noteKind, start: from, length} = run.value;
                if (!image && !noteId) {run = await styles!.next(); continue;}
                if (from >= offset + bytes.length) break;
                const before = Math.max(start, from - offset);
                yield encoder.encode(escape(decoder.decode(bytes.subarray(start, before), {stream: true})).replaceAll("\n", '</w:t><w:br/><w:t xml:space="preserve">').replaceAll("\t", '</w:t><w:tab/><w:t xml:space="preserve">'));
                if (from >= offset && noteId) {
                  yield encoder.encode(escape(decoder.decode()) + `</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:${noteKind}Reference w:id="${noteId}"/></w:r><w:r><w:t xml:space="preserve">`);
                } else if (from >= offset && image) {
                  const id = ++imageCount;
                  await images.set(BigInt(id * 2), BigInt(image.position));
                  await images.set(BigInt(id * 2 + 1), BigInt(image.size));
                  yield encoder.encode(escape(decoder.decode()) + "</w:t>" + docxInlinePicture(id, image.width, image.height) + '<w:t xml:space="preserve">');
                }
                start = Math.min(bytes.length, from + length - offset);
                if (from + length > offset + bytes.length) break;
                run = await styles!.next();
              }
              yield encoder.encode(escape(decoder.decode(bytes.subarray(start), {stream: true})).replaceAll("\n", '</w:t><w:br/><w:t xml:space="preserve">').replaceAll("\t", '</w:t><w:tab/><w:t xml:space="preserve">'));
              offset += bytes.length;
            }
            yield encoder.encode(escape(decoder.decode()) + "</w:t></w:r></w:p></w:tc>");
          }
          yield encoder.encode("</w:tr>");
        }
        yield encoder.encode("</w:tbl>");
        continue;
      }
      const list = await text.list?.(snapshot, block);
      const textAlignment = await text.textAlignment?.(snapshot, block);
      const widowControl = await text.widowControl?.(snapshot, block);
      const borders = rtfParagraphBordersXml(await text.paragraphBox?.(snapshot, block));
      const fill = await text.paragraphFill?.(snapshot, block);
      const pageBreakBefore = await text.pageBreakBefore?.(snapshot, block);
      const keepNext = await text.keepNext?.(snapshot, block);
      const keepLines = await text.keepLines?.(snapshot, block);
      // RTF alignment is physical; Word serializes left/right relative to bidi.
      const rtl = await text.direction?.(snapshot, block) === "rtl";
      const physicalAlignment = await text.alignment?.(snapshot, block);
      const alignment = rtl && physicalAlignment === "left" ? "right" : rtl && physicalAlignment === "right" ? "left" : physicalAlignment;
      const indent = await text.indent?.(snapshot, block);
      const leftIndent = indent?.left, firstLineIndent = indent?.firstLine, rightIndent = indent?.right;
      const spacing = await text.paragraphSpacing?.(snapshot, block);
      const contextualSpacing = spacing?.context?.enabled;
      const beforeAuto = spacing?.beforeAuto, afterAuto = spacing?.afterAuto;
      const before = beforeAuto ? undefined : spacing?.before, after = afterAuto ? undefined : spacing?.after;
      const line = await text.lineSpacing?.(snapshot, block);
      const pageSize = await text.pageSizeAt?.(snapshot, block);
      const section = block + 1 < snapshot.count && await text.pageBreak?.(snapshot, block + 1) === "before" ? rtfDocxSection(pageSize, stories, storyReferences, true) : "";
      const width = (pageSize?.width ?? 612) - (pageSize?.margins?.left ?? 72) - (pageSize?.margins?.right ?? 72);
      const tabs = (text.defaultTabStop === 36 ? await text.tabStops?.(snapshot, block, width) ?? [] : []).map(stop => `<w:tab w:val="${stop.alignment}" w:pos="${Math.round(stop.position * 20)}"${stop.leader ? ` w:leader="${stop.leader}"` : ""}/>`).join("");

      let textTag = "t", revisionTag = "ins";
      const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
      const marks = text.commentMarks?.(snapshot, block)[Symbol.asyncIterator]();
      const bookmarks = text.bookmarkRanges?.(snapshot, block)[Symbol.asyncIterator]();
      let bookmark = await bookmarks?.next();
      let comment = await marks?.next(), textOffset = 0, runOpening = `<w:r><w:${textTag} xml:space="preserve">`;
      const encodedText = (value: string) => encoder.encode(escape(value).replaceAll("\n", `</w:${textTag}><w:br/><w:${textTag} xml:space="preserve">`).replaceAll("\t", text.defaultTabStop === 36 ? `</w:${textTag}><w:tab/><w:${textTag} xml:space="preserve">` : "\t"));
      async function* markedText(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
        let start = 0;
        while (true) {
          const commentOffset = comment && !comment.done ? comment.value.offset : Infinity;
          const bookmarkOffset = bookmark && !bookmark.done ? bookmark.value.offset : Infinity;
          const offset = Math.min(commentOffset, bookmarkOffset);
          if (offset > textOffset + bytes.length) break;
          const end = Math.max(start, offset - textOffset);
          yield encodedText(decoder.decode(bytes.subarray(start, end), {stream: true}) + decoder.decode());
          yield encoder.encode(`</w:${textTag}></w:r>`);
          if (commentOffset <= bookmarkOffset) {
            yield encoder.encode(docxCommentMark(comment!.value!)); comment = await marks!.next();
          } else {
            const mark = bookmark!.value!;
            let id = (await bookmarkIds.get(mark.name))?.position;
            if (mark.kind !== "bookmark-end") {
              id = bookmarkCount++;
              await bookmarkIds.set(mark.name, {position: id, size: 0});
              yield encoder.encode(`<w:bookmarkStart w:id="${id}" w:name="`);
              const name = new TextDecoder("utf-8", {ignoreBOM: true});
              const escaped = (value: string) => escape(value).replaceAll('"', "&quot;").replaceAll("\n", "&#10;").replaceAll("\r", "&#13;").replaceAll("\t", "&#9;");
              for (let at = 0; at < mark.name.size; at += 4096) {
                signal.throwIfAborted();
                yield encoder.encode(escaped(name.decode(await storage.read(mark.name.position + at, Math.min(4096, mark.name.size - at)), {stream: true})));
              }
              yield encoder.encode(escaped(name.decode()) + '"/>');
            }
            if (mark.kind !== "bookmark-start" && id !== undefined) yield encoder.encode(`<w:bookmarkEnd w:id="${id}"/>`);
            bookmark = await bookmarks!.next();
          }
          yield encoder.encode(runOpening); start = end;
        }
        yield encodedText(decoder.decode(bytes.subarray(start), {stream: true}));
        textOffset += bytes.length;
      }
      const paragraphStyle = await text.paragraphStyle?.(snapshot, block);
      const paragraphOutline = await text.outline?.(snapshot, block);
      const paragraphMarkHidden = await text.paragraphMarkHidden?.(snapshot, block);
      let characterStyle: number | undefined, characterBoldReset: boolean | undefined;
        let boldReset: boolean | undefined;
      let borderXml = "";
      let hasStyle = !!(paragraphStyle?.bold || paragraphStyle?.italic), mark = paragraphMarkHidden ? "<w:rPr><w:vanish/></w:rPr>" : "";
      if (text.styles) for await (const run of text.styles(snapshot, block)) {
        if (run.length === 0 && !run.documentField && !run.pageField) mark = docxParagraphMark({...run, hidden: paragraphMarkHidden});
        if (run.sizeCs !== undefined || run.fontFamilyCs || run.horizontalScale !== undefined || run.characterSpacing !== undefined || run.imprint !== undefined || run.shadow !== undefined || run.border || run.borderNone || run.trackedChange || run.languageAsian || run.languageCs || run.language || run.position || run.hidden !== undefined || run.outline !== undefined || run.noteId || run.ruby || run.dropdown || run.image || run.uri || run.pageField || run.shading !== undefined || run.highlight || (run.documentField?.name === "bookmark-page" || run.documentField?.name === "bookmark-ref" || run.documentField?.name === "sequence" || run.documentField?.name === "bibliography-mark" || run.documentField?.name === "form-text" || run.documentField?.name === "form-checkbox") || run.bold || run.italic || run.sourceFontFamily && run.sourceFontFamily !== "Calibri" || run.size !== undefined && run.size !== 11 || run.color || run.smallCaps !== undefined || run.caps !== undefined || run.autoKerning === false || run.underline === 1 || run.underline === 2 || run.underline === 3 || run.underline === 4 || run.strike === true || run.strike === "double" || run.verticalAlign) { hasStyle = true; break; }
      }
      yield encoder.encode(`<w:p>${textAlignment || contextualSpacing || section || paragraphStyle || borders || fill || rtl || tabs || list || mark || heading || paragraphOutline || widowControl || pageBreakBefore || keepNext || keepLines || alignment || leftIndent || firstLineIndent || rightIndent || beforeAuto !== undefined || afterAuto !== undefined || before || after || line ? `<w:pPr>${textAlignment ? `<w:textAlignment w:val="${textAlignment}"/>` : ""}${paragraphStyle ? `<w:pStyle w:val="RtfStyle${paragraphStyle.index}"/>` : ""}${borders}${fill ? `<w:shd w:val="clear" w:fill="${fill}"/>` : ""}${rtl ? '<w:bidi w:val="1"/>' : ""}${list ? `<w:numPr><w:ilvl w:val="${list.level}"/><w:numId w:val="${list.id}"/></w:numPr>` : ""}${heading ? '<w:pStyle w:val="Heading1"/>' : ""}${pageBreakBefore ? "<w:pageBreakBefore/>" : ""}${keepNext ? "<w:keepNext/>" : ""}${keepLines ? '<w:keepLines w:val="1"/>' : ""}${widowControl ? '<w:widowControl w:val="1"/>' : ""}${beforeAuto !== undefined || afterAuto !== undefined || before || after || line ? `<w:spacing${beforeAuto === undefined ? "" : ` w:beforeAutospacing="${beforeAuto ? 1 : 0}"`}${afterAuto === undefined ? "" : ` w:afterAutospacing="${afterAuto ? 1 : 0}"`}${before ? ` w:before="${Math.round(before * 20)}"` : ""}${after ? ` w:after="${Math.round(after * 20)}"` : ""}${line ? ` w:line="${line.line}" w:lineRule="${line.rule}"` : ""}/>` : ""}${contextualSpacing ? "<w:contextualSpacing/>" : ""}${alignment || paragraphStyle ? `<w:jc w:val="${alignment ?? "left"}"/>` : ""}${list || leftIndent || firstLineIndent || rightIndent ? `<w:ind${list || leftIndent ? ` w:left="${Math.round((leftIndent ?? 0) * 20)}"` : ""}${list || firstLineIndent ? ` w:${(firstLineIndent ?? 0) < 0 ? "hanging" : "firstLine"}="${Math.round(Math.abs(firstLineIndent ?? 0) * 20)}"` : ""}${rightIndent ? ` w:right="${Math.round(rightIndent * 20)}"` : ""}/>` : ""}${tabs ? `<w:tabs>${tabs}</w:tabs>` : ""}${paragraphOutline ? `<w:outlineLvl w:val="${paragraphOutline.level - 1}"/>` : ""}${mark}${section}</w:pPr>` : ""}`);
      let languageAsian: string | undefined, language: string | undefined, languageCs: string | undefined;
      let pageField: "PAGE" | "NUMPAGES" | false | undefined;
      let uri: {position: number; size: number} | undefined;
      let documentField: DocxDocumentField | undefined;
      let highlight: string | undefined;
      let shading: string | false | undefined;
      let ruby: DocxRuby | undefined;
      let shadow: boolean | undefined, imprint: boolean | undefined;
      let characterSpacing: number | undefined;
      let horizontalScale: number | undefined;
      let familyCs: string | undefined;
      let sizeCs: number | undefined;
      let revisionId: number | undefined;
      let hidden: boolean | undefined, position: number | undefined, outline: boolean | undefined, verticalAlign: "superscript" | "subscript" | undefined, strike: boolean | "double" | undefined, underline: number | undefined, autoKerning: boolean | undefined, caps: boolean | undefined, smallCaps: boolean | undefined, bold: boolean | undefined, boldCs: boolean | undefined, italic: boolean | undefined, italicCs: boolean | undefined, family: string | undefined, size: number | undefined, color: string | undefined;
      if (hasStyle) for await (const run of text.styles!(snapshot, block)) {
        signal.throwIfAborted();
        if (revisionId !== run.trackedChange?.id) {
          yield encoder.encode((bold !== undefined ? escape(decoder.decode()) + `</w:${textTag}></w:r>` : "") + docxRubyMarkup(ruby, undefined)
            + (pageField ? "</w:fldSimple>" : "") + (uri ? "</w:hyperlink>" : "")
            + (documentField ? '<w:r><w:fldChar w:fldCharType="end"/></w:r>' : "") + (revisionId === undefined ? "" : `</w:${revisionTag}>`));
          bold = undefined; ruby = undefined; pageField = undefined; uri = undefined; documentField = undefined;
          revisionId = run.trackedChange?.id;
          revisionTag = run.trackedChange?.kind === "deletion" ? "del" : "ins";
          textTag = run.trackedChange?.kind === "deletion" ? "delText" : "t";
          if (run.trackedChange) {
            const {author, date} = run.trackedChange;
            yield encoder.encode(`<w:${revisionTag} w:id="${revisionId}" w:author="`);
            for (let offset = 0; offset < author.size; offset += 1024) {
              signal.throwIfAborted();
              yield encoder.encode(escape(decoder.decode(await storage.read(author.position + offset, Math.min(1024, author.size - offset)), {stream: true})).replaceAll('"', "&quot;").replaceAll("\n", "&#10;").replaceAll("\r", "&#13;").replaceAll("\t", "&#9;"));
            }
            yield encoder.encode(escape(decoder.decode()) + `"${date ? ` w:date="${date}"` : ""}>`);
          }
        }
        if (run.dropdown || run.noteId) {
          if (ruby) {yield encoder.encode(escape(decoder.decode()) + `</w:${textTag}></w:r>` + docxRubyMarkup(ruby, undefined)); ruby = undefined; bold = undefined;}
          if (bold !== undefined) yield encoder.encode(escape(decoder.decode()) + `</w:${textTag}></w:r>`);
          if (documentField !== undefined) yield encoder.encode('<w:r><w:fldChar w:fldCharType="end"/></w:r>');
          bold = undefined; documentField = undefined;
          if (pageField) yield encoder.encode("</w:fldSimple>");
          if (uri) yield encoder.encode("</w:hyperlink>");
          pageField = undefined; uri = undefined;
          if (run.noteId) {
            yield encoder.encode(`<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:${run.noteKind}Reference w:id="${run.noteId}"/></w:r>`);
            continue;
          }
          yield encoder.encode(`<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:ddList><w:result w:val="${run.dropdown!.selection}"/>`);
          const choices = run.dropdown!.choices;
          for (let offset = 0; offset < choices.size; offset += 1024) {
            signal.throwIfAborted(); yield await storage.read(choices.position + offset, Math.min(1024, choices.size - offset));
          }
          yield encoder.encode(`</w:ddList></w:ffData></w:fldChar></w:r><w:r><w:instrText xml:space="preserve"> FORMDROPDOWN </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:${textTag} xml:space="preserve">`);
          const value = run.dropdown!.value;
          for (let offset = 0; offset < value.size; offset += 1024) {
            signal.throwIfAborted(); yield encoder.encode(escape(decoder.decode(await storage.read(value.position + offset, Math.min(1024, value.size - offset)), {stream: true})));
          }
          yield encoder.encode(escape(decoder.decode()) + `</w:${textTag}></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`);
          continue;
        }
        const field = (run.documentField?.name === "bookmark-page" || run.documentField?.name === "bookmark-ref" || run.documentField?.name === "sequence" || run.documentField?.name === "bibliography-mark" || run.documentField?.name === "form-text" || run.documentField?.name === "form-checkbox") ? run.documentField : undefined;
        const font = !paragraphStyle && !run.rtfCharacterStyle && run.sourceFontFamily === "Calibri" ? undefined : run.sourceFontFamily;
          const fontCs = run.fontFamilyCs;
        const fontSize = !paragraphStyle && !run.rtfCharacterStyle && !run.position && !run.ruby && run.size === 11 ? undefined : run.size;
        const textColor = run.color ?? (paragraphStyle || run.rtfCharacterStyle ? "auto" : undefined);
        const runUnderline = run.underline === 1 || run.underline === 2 || run.underline === 3 || run.underline === 4 ? run.underline : 0;
        const background = Object.entries(docxNoteHighlightColors).find(([, color]) => color === run.highlight)?.[0];
        if (characterStyle !== run.rtfCharacterStyle?.index || characterBoldReset !== run.characterBoldReset || boldReset !== run.boldReset || shading !== run.shading || sizeCs !== run.sizeCs || familyCs !== fontCs || horizontalScale !== run.horizontalScale || characterSpacing !== run.characterSpacing || imprint !== run.imprint || shadow !== run.shadow || languageCs !== run.languageCs || borderXml !== docxRunBorderXml(run.border, run.borderNone) || languageAsian !== run.languageAsian || language !== run.language || position !== run.position || hidden !== run.hidden || outline !== run.outline || ruby?.id !== run.ruby?.id || ruby?.annotation !== run.ruby?.annotation || uri?.position !== run.uri?.position || uri?.size !== run.uri?.size || run.pageField || pageField || verticalAlign !== run.verticalAlign || highlight !== background || documentField?.id !== field?.id || documentField?.name !== field?.name || strike !== (run.strike === "double" ? "double" : run.strike === true) || underline !== runUnderline || autoKerning !== run.autoKerning || caps !== run.caps || smallCaps !== run.smallCaps || boldCs !== run.boldCs || bold !== run.bold || italic !== run.italic || italicCs !== run.italicCs || family !== font || size !== fontSize || color !== textColor) {
          if (bold !== undefined) yield encoder.encode(escape(decoder.decode()) + `</w:${textTag}></w:r>`);
          if (pageField) yield encoder.encode("</w:fldSimple>");
          yield encoder.encode(docxRubyMarkup(ruby, ruby?.id === run.ruby?.id ? run.ruby : undefined));
          if (documentField?.id !== field?.id || documentField?.name !== field?.name) {
            if (documentField !== undefined) yield encoder.encode('<w:r><w:fldChar w:fldCharType="end"/></w:r>');
            if (field) yield encoder.encode(`<w:r><w:fldChar w:fldCharType="begin">${field.name === "form-text" ? `<w:ffData><w:enabled/><w:textInput/></w:ffData>` : field.name === "form-checkbox" ? `<w:ffData><w:enabled/><w:checkBox><w:sizeAuto/>${field.checked ? "<w:checked/>" : ""}</w:checkBox></w:ffData>` : ""}</w:fldChar></w:r><w:r><w:instrText xml:space="preserve">${field.name === "form-text" ? "FORMTEXT" : field.name === "form-checkbox" ? "FORMCHECKBOX" : field.name === "bookmark-ref" ? escape(` REF ${field.target.includes(" ") ? '"' + field.target + '"' : field.target} \\h `) : field.name === "bookmark-page" ? escape(` PAGEREF ${field.target.includes(" ") ? `"${field.target}"` : field.target} \\h `) : field.name === "sequence" ? escape(` SEQ ${field.sequence} \\* ${field.numberFormat === "I" ? "ROMAN" : field.numberFormat === "i" ? "roman" : field.numberFormat === "A" ? "ALPHABETIC" : field.numberFormat === "a" ? "alphabetic" : "ARABIC"} `) : escape(field.identifier)}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>`);
            documentField = field;
          }
          if (uri?.position !== run.uri?.position || uri?.size !== run.uri?.size) {
            if (uri) yield encoder.encode("</w:hyperlink>");
            uri = run.uri;
            if (uri) {
              if ((await storage.read(uri.position, 1))[0] === 35) {
                yield encoder.encode('<w:hyperlink w:anchor="');
                const target = new TextDecoder("utf-8", {ignoreBOM: true});
                for (let offset = 1; offset < uri.size; offset += 2048) {
                  signal.throwIfAborted();
                  yield encoder.encode(escape(target.decode(await storage.read(uri.position + offset, Math.min(2048, uri.size - offset)), {stream: true})).replaceAll('"', "&quot;"));
                }
                yield encoder.encode(escape(target.decode()).replaceAll('"', "&quot;") + '">');
              } else yield encoder.encode(`<w:hyperlink xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="link${++linkCount}">`);
            }
          }
          pageField = run.pageField;
          if (pageField) yield encoder.encode(`<w:fldSimple w:instr="${pageField}" w:dirty="true">`);
          if (ruby?.id !== run.ruby?.id) yield encoder.encode(docxRubyMarkup(undefined, run.ruby));
          ruby = run.ruby;
          const fonts = font || fontCs ? `<w:rFonts${font ? ` w:ascii="${escape(font).replaceAll('"', "&quot;")}" w:hAnsi="${escape(font).replaceAll('"', "&quot;")}"` : ""}${fontCs ? ` w:cs="${escape(fontCs).replaceAll('"', "&quot;")}"` : ""}/>` : "";
          borderXml = docxRunBorderXml(run.border, run.borderNone);
          runOpening = `<w:r>${run.rtfCharacterStyle || paragraphStyle && !run.rtfCharacterStyle && run.boldReset || paragraphStyle?.bold || paragraphStyle?.italic || borderXml || run.languageAsian || run.languageCs || run.language || run.sizeCs !== undefined || run.fontFamilyCs || run.horizontalScale !== undefined || run.characterSpacing !== undefined || run.imprint !== undefined || run.shadow !== undefined || run.position || run.hidden !== undefined || run.outline !== undefined || run.shading !== undefined || background || run.bold || run.italic || fonts || fontSize !== undefined || textColor || run.smallCaps !== undefined || run.caps !== undefined || run.autoKerning === false || run.underline === 1 || run.underline === 2 || run.underline === 3 || run.underline === 4 || run.strike === true || run.strike === "double" || run.verticalAlign ? `<w:rPr>${run.rtfCharacterStyle ? `<w:rStyle w:val="RtfChar${run.rtfCharacterStyle.index}"/>` : ""}${borderXml}${run.languageAsian || run.languageAsian || run.language || run.languageCs ? `<w:lang${run.language ? ` w:val="${escape(run.language).replaceAll('"', "&quot;")}"` : ""}${run.languageAsian ? ` w:eastAsia="${escape(run.languageAsian).replaceAll('"', "&quot;")}"` : ""}${run.languageCs ? ` w:bidi="${escape(run.languageCs).replaceAll('"', "&quot;")}"` : ""}/>` : ""}${run.horizontalScale === undefined ? "" : `<w:w w:val="${run.horizontalScale}"/>`}${run.characterSpacing === undefined ? "" : `<w:spacing w:val="${run.characterSpacing}"/>`}${run.imprint === undefined ? "" : run.imprint ? "<w:imprint/>" : '<w:emboss w:val="0"/><w:imprint w:val="0"/>'}${run.shadow === undefined ? "" : run.shadow ? "<w:shadow/>" : '<w:shadow w:val="0"/>'}${run.hidden === undefined ? "" : `<w:vanish w:val="${run.hidden}"/>`}${run.outline === undefined ? "" : `<w:outline w:val="${run.outline}"/>`}${run.position ? `<w:position w:val="${run.position}"/>` : ""}${fonts}${run.caps === undefined ? "" : `<w:caps w:val="${run.caps}"/>`}${run.boldCs ? "<w:bCs/>" : ""}${run.bold ? "<w:b/>" : (run.rtfCharacterStyle?.bold !== undefined || run.rtfCharacterStyle && run.characterBoldReset || paragraphStyle?.bold || paragraphStyle && !run.rtfCharacterStyle && run.boldReset) ? '<w:b w:val="0"/>' : ""}${run.italic ? "<w:i/>" : run.rtfCharacterStyle?.italic !== undefined || paragraphStyle?.italic ? '<w:i w:val="0"/>' : ""}${run.italicCs ? "<w:iCs/>" : ""}${textColor ? `<w:color w:val="${textColor}"/>` : ""}${fontSize !== undefined ? `<w:sz w:val="${fontSize * 2}"/>` : ""}${run.sizeCs === undefined ? "" : `<w:szCs w:val="${run.sizeCs * 2}"/>`}${run.smallCaps === undefined ? "" : `<w:smallCaps w:val="${run.smallCaps ? 1 : 0}"/>`}${run.autoKerning === false ? '<w:kern w:val="0"/>' : paragraphStyle || run.rtfCharacterStyle ? '<w:kern w:val="2"/>' : ""}${run.shading === undefined ? "" : `<w:shd w:val="clear" w:fill="${run.shading || "auto"}"/>`}${background ? `<w:highlight w:val="${background}"/>` : ""}${runUnderline ? `<w:u w:val="${runUnderline === 4 ? "wave" : runUnderline === 3 ? "words" : runUnderline === 2 ? "double" : "single"}"/>` : ""}${run.strike === "double" ? "<w:dstrike/>" : run.strike === true ? "<w:strike/>" : ""}${run.verticalAlign ? `<w:vertAlign w:val="${run.verticalAlign}"/>` : ""}</w:rPr>` : ""}<w:${textTag} xml:space="preserve">`;
          yield encoder.encode(runOpening);
          hidden = run.hidden; outline = run.outline;
          position = run.position; verticalAlign = run.verticalAlign;
          strike = run.strike === "double" ? "double" : run.strike === true;
          underline = runUnderline;
          horizontalScale = run.horizontalScale; characterSpacing = run.characterSpacing; languageAsian = run.languageAsian; language = run.language; languageCs = run.languageCs; autoKerning = run.autoKerning; caps = run.caps; shadow = run.shadow; imprint = run.imprint; smallCaps = run.smallCaps;
          characterStyle = run.rtfCharacterStyle?.index; characterBoldReset = run.characterBoldReset; boldReset = run.boldReset; boldCs = run.boldCs; bold = run.bold;
          italic = run.italic; italicCs = run.italicCs;
          sizeCs = run.sizeCs; familyCs = fontCs; family = font;
          size = fontSize;
          color = textColor;
          highlight = background; shading = run.shading;
        }
        if (run.image) {
          const id = ++imageCount;
          await images.set(BigInt(id * 2), BigInt(run.image.position));
          await images.set(BigInt(id * 2 + 1), BigInt(run.image.size));
          yield encoder.encode(escape(decoder.decode()) + `</w:${textTag}>` + docxInlinePicture(id, run.image.width, run.image.height) + `<w:${textTag} xml:space="preserve">`);
          continue;
        }
        textOffset = run.start;
        for await (const bytes of text.streamBlock(snapshot, block, run)) yield* markedText(bytes);
        yield* markedText(new Uint8Array());
      }
      if (!hasStyle) {
        yield encoder.encode(bookmark && !bookmark.done ? `<w:r><w:${textTag} xml:space="preserve">` : `<w:r><w:${textTag}>`);
        for await (const bytes of text.streamBlock(snapshot, block)) yield* markedText(bytes);
        yield* markedText(new Uint8Array());
      }
      yield encoder.encode((bold !== undefined || !hasStyle ? escape(decoder.decode()) + `</w:${textTag}></w:r>` : "") + docxRubyMarkup(ruby, undefined) + (pageField ? "</w:fldSimple>" : "") + (uri ? "</w:hyperlink>" : "") + (documentField !== undefined ? '<w:r><w:fldChar w:fldCharType="end"/></w:r>' : ""));
      if (revisionId !== undefined) yield encoder.encode(`</w:${revisionTag}>`);
      // A break ends the preceding paragraph; consecutive markers own blank frames.
      const nextBreak = block + 1 < snapshot.count ? await text.pageBreak?.(snapshot, block + 1) : undefined;
      if (nextBreak === "always" || nextBreak === "column") {
        yield encoder.encode(`<w:r><w:br w:type="${nextBreak === "column" ? "column" : "page"}"/></w:r>`);
        block++;
      }
      yield encoder.encode("</w:p>");
    }
    yield encoder.encode(rtfDocxSection(await text.pageSizeAt?.(snapshot, snapshot.count - 1), stories, storyReferences, hasSections));
    yield encoder.encode(docxDocumentSuffix);
  })(), signal, {metadata, documentPath: "word/document.xml", resources: (async function* () {
    if (hasLists) yield {name: "word/numbering.xml", source: (async function* () {
      yield encoder.encode('<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">');
      for (let block = 0; block < snapshot.count; block++) {
        signal.throwIfAborted();
        const list = await text.list!(snapshot, block);
        if (!list || await lists.get(BigInt(list.id))) continue;
        await lists.set(BigInt(list.id), 1n);
        yield encoder.encode(rtfListDefinition(list));
      }
      for (let block = 0; block < snapshot.count; block++) {
        signal.throwIfAborted();
        const list = await text.list!(snapshot, block);
        if (!list || await lists.get(BigInt(list.id)) !== 1n) continue;
        await lists.set(BigInt(list.id), 2n);
        yield encoder.encode(`<w:num w:numId="${list.id}"><w:abstractNumId w:val="${list.id}"/></w:num>`);
      }
      yield encoder.encode('</w:numbering>');
    })()};
    for (const [name, part] of [["footnotes", notes.footnote], ["endnotes", notes.endnote], ["comments", comments], ["styles", snapshot.namedStyles]] as const) {
      if (part) yield {name: `word/${name}.xml`, source: (async function* () {
        for (let offset = 0; offset < part.size; offset += 16384) {
          signal.throwIfAborted();
          yield await storage.read(part.position + offset, Math.min(16384, part.size - offset));
        }
      })()};
    }
    if (!relationships && !linkCount && !imageCount) return;
    yield {name: "word/_rels/document.xml.rels", source: (async function* () {
      yield encoder.encode((relationships ?? '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>').replace("</Relationships>", ""));
      let id = 0;
      for (let block = 0; block < snapshot.count; block++) {
        signal.throwIfAborted();
        if (await text.table?.(snapshot, block) || await text.pageBreak?.(snapshot, block) === "always" || !text.styles) continue;
        let uri: {position: number; size: number} | undefined;
        for await (const run of text.styles(snapshot, block)) {
          if (uri?.position === run.uri?.position && uri?.size === run.uri?.size) continue;
          uri = run.uri;
          if (!uri || (await storage.read(uri.position, 1))[0] === 35) continue;
          yield encoder.encode(`<Relationship Id="link${++id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="`);
          const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
          for (let offset = 0; offset < uri.size; offset += 2048) {
            signal.throwIfAborted();
            yield encoder.encode(escape(decoder.decode(await storage.read(uri.position + offset, Math.min(2048, uri.size - offset)), {stream: true})).replaceAll('"', "&quot;"));
          }
          yield encoder.encode(escape(decoder.decode()).replaceAll('"', "&quot;") + '"/>');
        }
      }
      for (let id = 1; id <= imageCount; id++) {
        signal.throwIfAborted();
        yield encoder.encode(`<Relationship Id="image${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${id}.png"/>`);
      }
      yield encoder.encode("</Relationships>");
    })()};
    for (let id = 1; id <= imageCount; id++) {
      signal.throwIfAborted();
      const position = Number(await images.get(BigInt(id * 2))), size = Number(await images.get(BigInt(id * 2 + 1)));
      yield {name: `word/media/image${id}.png`, source: (async function* () {
        for (let offset = 0; offset < size; offset += 16384) {
          signal.throwIfAborted();
          yield await storage.read(position + offset, Math.min(16384, size - offset));
        }
      })()};
    }
  })()});
}

/** Package a bounded document XML stream with the format-owned metadata. */
export async function retainOfficeXml(storage: PagedStorage, source: AsyncIterable<Uint8Array>, signal: AbortSignal, parts: { readonly metadata: Readonly<Record<string, string>>; readonly documentPath: string; readonly resources?: AsyncIterable<{ name: string; source: AsyncIterable<Uint8Array> }> } = { metadata: docxMetadata, documentPath: "word/document.xml" }): Promise<ZipSealedArchive> {
  const writer = createZipCodec(undefined, { utcDates: true }).createStagedWriter(storage, {
    maxArchiveBytes: Infinity, maxEntryBytes: Infinity, maxTotalBytes: Infinity, maxMembers: Infinity,
    maxPathBytes: Infinity, maxDepth: Infinity, maxPaxBytes: Infinity, maxTextBytes: Infinity, chunkSize: 16384
  }, signal);
  const attributes = { modified: new Date("1980-01-01T00:00:00Z"), mode: 0o100644, directory: false, symlink: false, compression: "store" as const };
  const encoder = new TextEncoder();
  for (const [name, content] of Object.entries(parts.metadata))
    await writer.addSource(name, (async function* () { yield encoder.encode(content); })(), attributes);
  await writer.addSource(parts.documentPath, source, attributes);
  if (parts.resources) for await (const part of parts.resources) await writer.addSource(part.name, part.source, attributes);
  return writer.seal();
}
