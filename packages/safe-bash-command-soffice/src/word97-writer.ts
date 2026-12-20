import { writeCfb } from "@poe-code/spreadsheet-format-xls/biff-write-binary";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import type { DocBlock } from "./html.js";
import type { Word97Story } from "./docx-word97-story.js";
import {word97Hyperlink} from "./word97-hyperlink.js";
import {word97Picture} from "./word97-picture.js";

/** MS-DOC Word97: Unicode body, one CLX piece, simple tables and scoped paragraph and character formatting. */
export function writeWord97(blocks: readonly DocBlock[], signal: AbortSignal, height = 792, pageWidthTwips = 12240, header?: Word97Story, footer?: Word97Story): Uint8Array {
  signal.throwIfAborted();
  if (!Number.isInteger(pageWidthTwips) || pageWidthTwips <= 0 || pageWidthTwips > 65535)
    throw new Error("Invalid Word97 page width");
  const lists = new Map<string, number>();
  const paragraphs: {block: DocBlock; ending: string; properties: number[]; footnote?: boolean; endnote?: boolean; annotation?: boolean}[] = [];
  let pageBreakBefore = false;
  for (const block of blocks) {
    signal.throwIfAborted();
    if (block.kind === "pageBreakBefore") {
      pageBreakBefore = true;
      continue;
    }
    if (block.kind === "paragraph" || block.kind === "heading") {
      const alignment = block.alignment === "center" ? 1 : block.alignment === "right" ? 2 : block.alignment === "both" ? 3 : 0;
      // sprmPJc80 applies to this paragraph, including its terminating mark.
      const properties = alignment ? [0x03, 0x24, alignment] : [];
      if (pageBreakBefore) properties.push(0x07, 0x24, 1); // sprmPFPageBreakBefore.
      pageBreakBefore = false;
      const before = Math.round((block.spaceBefore ?? 0) * 20);
      if (!Number.isSafeInteger(before) || before < 0 || before > 0xffff)
        throw new Error("DOC paragraph before-spacing exceeds the Word97 unsigned 16-bit twip range");
      if (before) properties.push(0x13, 0xa4, before & 255, before >>> 8); // sprmPDyaBefore.
    const after = Math.round((block.spaceAfter ?? 0) * 20);
    if (!Number.isSafeInteger(after) || after < 0 || after > 0xffff)
      throw new Error("DOC paragraph after-spacing exceeds the Word97 unsigned 16-bit twip range");
    if (after) properties.push(0x14, 0xa4, after & 255, after >>> 8); // sprmPDyaAfter.
      if (block.lineSpacing?.rule === "auto") {
        const {line} = block.lineSpacing;
        if (!Number.isInteger(line) || line <= 0 || line > 32767)
          throw new Error("DOC proportional line spacing exceeds the Word97 positive signed 16-bit range");
        // sprmPDyaLine: dyaLine in 240ths of natural height, fMultLines = 1.
        properties.push(0x12, 0x64, line & 255, line >>> 8, 1, 0);
      }
      const stops = block.tabStops?.filter(stop => stop.alignment === "left" && !stop.leader) ?? [];
      if (stops.length > 64) throw new Error("Unsupported DOC tab stops: more than 64 stops");
      if (stops.length) {
        // sprmPChgTabsPapx: no deletions, then positions and left/no-leader descriptors.
        // Each PAPX starts from Normal, so these stops never leak to its neighbors.
        properties.push(0x0d, 0xc6, 2 + stops.length * 3, 0, stops.length);
        for (const stop of stops) {
          const twips = Math.round(stop.position * 20);
          if (!Number.isSafeInteger(twips) || twips < -32768 || twips > 32767)
            throw new Error("DOC tab stop exceeds the Word97 signed 16-bit twip range");
          properties.push(twips & 255, twips >>> 8 & 255);
        }
        properties.push(...stops.map(() => 0));
      }
      if (block.decimalListId !== undefined) {
        const list = lists.get(block.decimalListId) ?? lists.size + 1;
        if (list > 0x7ffe) throw new Error("DOC list count exceeds the Word97 list index range");
        lists.set(block.decimalListId, list);
        // sprmPIlvl = 0, sprmPIlfo = one-based PlfLfo index.
        properties.push(0x0a, 0x26, 0, 0x0b, 0x46, list & 255, list >>> 8);
      }
      paragraphs.push({block, ending: "\r", properties});
      continue;
    }
    if (pageBreakBefore) throw new Error("DOC page-break-before requires a body paragraph");
    if (block.kind !== "table") throw new Error("DOC export: embedded objects and non-paragraph blocks are unsupported");
    const widths = block.columnWidths, rows = block.rows;
    if (!widths?.length || !rows?.length || rows.some(row => row.length !== widths.length))
      throw new Error("DOC export supports rectangular tables with explicit column widths");
    // TDefTable: cb includes its extra length byte, then itcMac, rgdxaCenter
    // and one unmerged, borderless 20-byte TC80 per cell.
    const definitionSize = 5 + (widths.length + 1) * 2 + widths.length * 20;
    if (definitionSize + 14 > 488) throw new Error("DOC table row properties exceed a Word97 formatting page");
    const definition = new Uint8Array(definitionSize);
    const view = new DataView(definition.buffer);
    view.setUint16(0, 0xd608, true);
    view.setUint16(2, definition.length - 3, true);
    definition[4] = widths.length;
    let edge = 0;
    for (const [index, width] of widths.entries()) {
      const twips = Math.round(width * 20);
      edge += twips;
      if (!Number.isSafeInteger(twips) || twips <= 0 || edge > 32767)
        throw new Error("DOC table width exceeds the Word97 signed 16-bit twip range");
      view.setInt16(7 + index * 2, edge, true);
    }
    const cell = [0x16, 0x24, 1, 0x49, 0x66, 1, 0, 0, 0]; // PFInTable, PItap.
    const row = [...cell, 0x17, 0x24, 1, ...definition, 0x02, 0x96, 108, 0]; // PFTtp, TDefTable, TDxaGapHalf.
    for (const cells of rows) {
      signal.throwIfAborted();
      for (const text of cells) {
        if (text.includes("\x07") || text.includes("\r") || text.includes("\n"))
          throw new Error("DOC table export supports one plain paragraph per cell");
        paragraphs.push({block: {kind: "paragraph", text}, ending: "\x07", properties: cell});
      }
      paragraphs.push({block: {kind: "paragraph", text: ""}, ending: "\x07", properties: row});
    }
  }
  if (pageBreakBefore) throw new Error("DOC page-break-before requires a body paragraph");
  // Word's main story must finish with a paragraph outside the final table.
  if (!paragraphs.length || paragraphs.at(-1)!.ending === "\x07")
    paragraphs.push({block: {kind: "paragraph", text: ""}, ending: "\r", properties: []});
  const bodyParagraphCount = paragraphs.length;
  const comments = blocks.flatMap(block => block.word97Comment ? [block.word97Comment] : []);
  if (comments.length > 1) throw new Error("DOC export supports one ranged comment");
  const comment = comments[0];
  const footnotes = paragraphs.flatMap(({block}) => block.word97Footnotes ?? []);
  if (footnotes.length > 0x7fff) throw new Error("DOC footnote count exceeds the Word97 automatic numbering range");
  for (const {note} of footnotes) {
    signal.throwIfAborted();
    paragraphs.push({block: note, ending: "\r", properties: [], footnote: true});
  }
  if (footnotes.length)
    paragraphs.push({block: {kind: "paragraph", text: ""}, ending: "\r", properties: []});
  const headerStart = paragraphs.length;
  const endnotes = blocks.flatMap(block => block.word97Endnotes ?? []);
  if (endnotes.length > 1) throw new Error("DOC export supports one automatic endnote");
  const storyParagraphEnds: number[] = [];
  for (const story of [header, footer]) {
    const first = paragraphs.length;
    if (story) {
      for (const block of story.blocks) {
        signal.throwIfAborted();
        paragraphs.push({block, ending: "\r", properties: []});
      }
      if (paragraphs.length === first)
        paragraphs.push({block: {kind: "paragraph", text: ""}, ending: "\r", properties: []});
      // Each present header/footer ends with an additional paragraph mark.
      paragraphs.push({block: {kind: "paragraph", text: ""}, ending: "\r", properties: []});
    }
    storyParagraphEnds.push(paragraphs.length);
  }
  // Terminate the header/footer subdocument, then the whole document. The
  // latter mark is outside ccpHdd; absent stories occupy empty Plcfhdd slots.
  if (header || footer) for (let index = 0; index < 2; index++)
    paragraphs.push({block: {kind: "paragraph", text: ""}, ending: "\r", properties: []});
  if (footnotes.length && !header && !footer)
    paragraphs.push({block: {kind: "paragraph", text: ""}, ending: "\r", properties: []});
  const annotationParagraphStart = paragraphs.length - (header || footer || footnotes.length ? 1 : 0);
  if (comment) {
    if (header || footer || footnotes.length) paragraphs.pop();
    for (const [index, text] of comment.text.split("\r").entries()) {
      signal.throwIfAborted();
      paragraphs.push({block: {kind: "paragraph", text: (index ? "" : "\x05") + text}, ending: "\r", properties: [], annotation: index === 0});
    }
    for (let index = 0; index < 2; index++)
      paragraphs.push({block: {kind: "paragraph", text: ""}, ending: "\r", properties: []});
  }
  const endnoteParagraphStart = paragraphs.length - (header || footer || footnotes.length || comment ? 1 : 0);

  if (endnotes.length) {
    if (header || footer || footnotes.length || comment) paragraphs.pop(); // Move the document terminator after the endnotes.
    for (const block of endnotes[0]!.blocks) {
      signal.throwIfAborted();
      paragraphs.push({block, ending: "\r", properties: [], endnote: true});
    }
    // One CR terminates the note subdocument, one terminates the whole document.
    for (let index = 0; index < 2; index++)
      paragraphs.push({block: {kind: "paragraph", text: ""}, ending: "\r", properties: []});
  }
  const leftMargin = blocks[0]?.pageSize?.margins?.left;
  const leftTwips = leftMargin === undefined ? undefined : Math.round(leftMargin * 20);
  if (leftTwips !== undefined && (!Number.isSafeInteger(leftTwips) || leftTwips < 0 || leftTwips > 0xffff))
    throw new Error("DOC left page margin exceeds the Word97 unsigned 16-bit twip range");
  const rightMargin = blocks[0]?.pageSize?.margins?.right;
  const rightTwips = rightMargin === undefined ? undefined : Math.round(rightMargin * 20);
  if (rightTwips !== undefined && (!Number.isSafeInteger(rightTwips) || rightTwips < 0 || rightTwips > 0xffff))
    throw new Error("DOC right page margin exceeds the Word97 unsigned 16-bit twip range");
  const topMargin = blocks[0]?.pageSize?.margins?.top;
  const topTwips = topMargin === undefined ? undefined : Math.round(topMargin * 20);
  if (topTwips !== undefined && (!Number.isSafeInteger(topTwips) || topTwips < 0 || topTwips > 0x7fff))
    throw new Error("DOC top page margin exceeds the Word97 signed 16-bit twip range");
  const bottomMargin = blocks[0]?.pageSize?.margins?.bottom;
  const bottomTwips = bottomMargin === undefined ? undefined : Math.round(bottomMargin * 20);
  if (bottomTwips !== undefined && (!Number.isSafeInteger(bottomTwips) || bottomTwips < 0 || bottomTwips > 0x7fff))
    throw new Error("DOC bottom page margin exceeds the Word97 signed 16-bit twip range");
  let text = "", pictureSize = 0;
  const pictures: Uint8Array[] = [];
  const endnoteReferences: number[] = [];
  let commentStart = -1, commentEnd = -1, commentReference = -1;
  const footnoteReferences: number[] = [];
  const bookmarks: {name: string; start: number; end: number}[] = [];
  const fieldRecords: {cp: number; marker: number; flags: number}[] = [];
  const paragraphEnds: number[] = [];
  const start = 2048;
  const runs: {insertion?: NonNullable<DocBlock["styles"]>[number]["word97Insertion"]; end: number; bold: boolean; italic: boolean; underline: boolean; strike: boolean; color: string | undefined; size: number; font: number; picture: number | undefined; fieldData: boolean; special: boolean; deletion?: NonNullable<DocBlock["word97Deletions"]>[number] | undefined}[] = [];
  const fonts = new Map([["Times New Roman", 0]]);
  const revisionAuthors = new Map<string, number>();
  let authorBytes = 0;
  let position = start;
  for (const {block, ending, footnote, endnote, annotation} of paragraphs) {
    signal.throwIfAborted();
    const source = block.text ?? "", styles = block.styles ?? [];
    const deletions = block.word97Deletions ?? [];
    let deletionIndex = 0, deletionEnd = 0;
    for (const deletion of deletions) {
      if (!Number.isInteger(deletion.start) || !Number.isInteger(deletion.end) || deletion.start < deletionEnd || deletion.end <= deletion.start || deletion.end > source.length)
        throw new Error("Invalid Word97 deletion range");
      if (deletion.author.length > 0xffff || !Number.isInteger(deletion.date) || deletion.date < 0 || deletion.date > 0xffffffff)
        throw new Error("Invalid Word97 deletion metadata");
      deletionEnd = deletion.end;
    }
    const annotationRange = block.word97Comment;
    if (annotationRange && (!Number.isInteger(annotationRange.start) || !Number.isInteger(annotationRange.end)
      || annotationRange.start < 0 || annotationRange.end < annotationRange.start || annotationRange.end !== annotationRange.reference
      || source[annotationRange.reference] !== "\x05")) throw new Error("Invalid Word97 comment range");
    const fields = (block.word97Fields ?? []).filter(field => !field.uri || field.start !== field.end);
    const ranges = block.word97Bookmarks ?? [];
    if (bookmarks.length + ranges.length > 0x7fff) throw new Error("DOC bookmark count exceeds the Word97 index range");
    const boundaries = ranges.flatMap(range => {
      if (!range.name.length || range.name.length > 40 || !Number.isInteger(range.start) || !Number.isInteger(range.end) || range.start < 0 || range.end <= range.start || range.end > source.length)
        throw new Error("Invalid Word97 bookmark name or range");
      const bookmark = {name: range.name, start: 0, end: 0};
      bookmarks.push(bookmark);
      return [{offset: range.start, bookmark, edge: "start" as const}, {offset: range.end, bookmark, edge: "end" as const}];
    }).sort((a, b) => a.offset - b.offset);
    let boundaryIndex = 0;
    let previousEnd = 0;
    for (const field of fields) {
      if (!Number.isInteger(field.start) || !Number.isInteger(field.end) || field.start < previousEnd || field.end < field.start || field.end > source.length)
        throw new Error("Invalid Word97 field range");
      if (field.instruction.length > 16384) throw new Error("DOC field instruction exceeds supported size");
      previousEnd = field.end;
    }
    const notes = block.word97Footnotes ?? [];
    let previousNote = -1;
    for (const note of notes) {
      if (!Number.isInteger(note.start) || note.start <= previousNote || source[note.start] !== "\x02")
        throw new Error("Invalid Word97 footnote anchor");
      previousNote = note.start;
    }
    let styleIndex = 0, fieldIndex = 0, noteIndex = 0;
    let openField: typeof fields[number] | undefined;
    for (let i = 0; i <= source.length; i++) {
      if (i % 4096 === 0) signal.throwIfAborted();
      // Resolve source offsets at the output cursor, including earlier field codes.
      while (boundaries[boundaryIndex]?.offset === i) {
        const boundary = boundaries[boundaryIndex++]!;
        boundary.bookmark[boundary.edge] = text.length + (openField?.end === i ? 1 : 0);
      }
      // CRLF becomes one line break; offsets in styles refer to the source UTF-16.
      if (source[i] === "\r" && source[i + 1] === "\n") continue;
      while (styles[styleIndex] && styles[styleIndex]!.end <= i) styleIndex++;
      const style = styles[styleIndex];
      while (deletions[deletionIndex] && deletions[deletionIndex]!.end <= i) deletionIndex++;
      const deleted = deletions[deletionIndex];
      const insertion = i < source.length && style && style.start <= i ? style.word97Insertion : undefined;
      for (const revision of [insertion, deleted]) if (revision && !revisionAuthors.has(revision.author)) {
        authorBytes += 2 + revision.author.length * 2;
        if (revision.author.length > 0xfffe || revisionAuthors.size >= 0x7fff || authorBytes > defaultSsconvertLimits.outputBytes - 6)
          throw new Error("DOC revision authors exceed Word97 limits");
        revisionAuthors.set(revision.author, revisionAuthors.size);
      }
      let picture: number | undefined;
      if (i < source.length && style?.start === i && style.image) {
        if (style.end !== i + 1 || source[i] !== "\ufffc") throw new Error("Invalid Word97 inline picture run");
        const bytes = word97Picture(style.image, pictures.length + 1, defaultSsconvertLimits.outputBytes - pictureSize, signal);
        picture = pictureSize; pictureSize += bytes.length; pictures.push(bytes);
      }
      let inserted = "", hyperlinkPosition = -1, hyperlinkData: number | undefined;
      if (openField?.end === i) {
        fieldRecords.push({cp: text.length, marker: 0x15, flags: 0x80});
        inserted += "\x15";
        openField = undefined;
      }
      while (fields[fieldIndex]?.start === i) {
        const field = fields[fieldIndex++]!;
        const cp = text.length + inserted.length;
        fieldRecords.push({cp, marker: 0x13, flags: field.uri ? 88 : 33});
        inserted += "\x13" + field.instruction;
        if (field.uri) {
          const data = word97Hyperlink(field.uri);
          if (data.length > defaultSsconvertLimits.outputBytes - pictureSize) throw new Error("DOC hyperlink data exceeds output limit");
          hyperlinkPosition = inserted.length;
          hyperlinkData = pictureSize; pictureSize += data.length; pictures.push(data);
          inserted += "\x01";
        }
        fieldRecords.push({cp: text.length + inserted.length, marker: 0x14, flags: 0xff});
        inserted += "\x14";
        if (field.end === i) {
          fieldRecords.push({cp: text.length + inserted.length, marker: 0x15, flags: 0x80});
          inserted += "\x15";
        } else openField = field;
      }
      const endnoteReference = block.word97Endnotes?.some(note => note.offset === i) === true;
      if (endnoteReference) endnoteReferences.push(text.length + inserted.length);
      if (annotationRange?.start === i) commentStart = text.length + inserted.length;
      if (annotationRange?.end === i) commentEnd = text.length + inserted.length;
      const annotationReference = annotationRange?.reference === i;
      if (annotationReference) commentReference = text.length + inserted.length;
      const noteReference = notes[noteIndex]?.start === i;
      if (noteReference) {footnoteReferences.push(text.length + inserted.length); noteIndex++;}
      const characters = inserted + (i === source.length ? ending : picture !== undefined ? "\x01" : source[i] === "\n" ? "\v" : source[i]);
      const bold = i < source.length && style !== undefined && style.start <= i && style.bold;
      const italic = i < source.length && style !== undefined && style.start <= i && style.italic;
      const underline = i < source.length && style !== undefined && style.start <= i && style.underline === 1;
      const strike = i < source.length && style !== undefined && style.start <= i && style.strike === true;
      const color = i < source.length && style !== undefined && style.start <= i ? style.color : undefined;
      const size = i < source.length && style !== undefined && style.start <= i ? style.size ?? 12 : 12;
      const family = i < source.length && style !== undefined && style.start <= i ? style.fontFamily : undefined;
      const name = family === "Courier" ? "Courier New" : family === "Times-Roman" ? "Times New Roman" : family ?? "Times New Roman";
      const font = fonts.get(name) ?? fonts.size;
      fonts.set(name, font);
      for (let index = 0; index < characters.length; index++) {
        if (index && index % 4096 === 0) signal.throwIfAborted();
        const deletion = index >= inserted.length && deleted && deleted.start <= i && i < deleted.end ? deleted : undefined;
        const fieldData = index === hyperlinkPosition;
        const data = fieldData ? hyperlinkData : index < inserted.length ? undefined : picture;
        const special = fieldData || (index < inserted.length ? "\x13\x14\x15".includes(characters[index]!) : annotationReference || annotation === true && i === 0 || noteReference || footnote === true && i === 0 || endnoteReference || endnote === true && i === 0 && source[i] === "\x02");
        text += characters[index];
        position += 2;
        if (position > defaultSsconvertLimits.outputBytes) throw new Error("DOC field text exceeds output limit");
        const revision = index < inserted.length ? undefined : insertion;
        const previous = runs.at(-1);
        if (previous?.special === special && previous.deletion === deletion && previous.insertion === revision && previous.bold === bold && previous.italic === italic && previous.underline === underline && previous.strike === strike && previous.color === color && previous.size === size && previous.font === font && previous.picture === data && previous.fieldData === fieldData) previous.end = position;
        else runs.push({insertion: revision, end: position, bold, italic, underline, strike, color, size, font, picture: data, fieldData, special, deletion});
      }
    }
    paragraphEnds.push(position);
  }
  if (!text) text = "\r";
  const bodyLength = (paragraphEnds[bodyParagraphCount - 1]! - start) / 2;
  const endnoteStart = (paragraphEnds[endnoteParagraphStart - 1]! - start) / 2;
  const footnoteLength = (paragraphEnds[headerStart - 1]! - start) / 2 - bodyLength;
  const annotationStart = (paragraphEnds[annotationParagraphStart - 1]! - start) / 2;
  const annotationLength = comment ? endnoteStart - annotationStart : 0;
  const headerLength = header || footer ? (comment ? annotationStart : endnotes.length ? endnoteStart : text.length - 1) - bodyLength - footnoteLength : 0;
  const endnoteLength = endnotes.length ? text.length - endnoteStart - 1 : 0;
  const storyEnds = storyParagraphEnds.map(count => (paragraphEnds[count - 1]! - start) / 2 - bodyLength - footnoteLength);
  const end = start + text.length * 2;
  if (!runs.length) runs.push({end, bold: false, italic: false, underline: false, strike: false, color: undefined, size: 12, font: 0, picture: undefined, fieldData: false, special: false});
  // CHPX payloads grow backward in each 512-byte FKP; FC/offset entries grow
  // forward. Share only properties used on that page, including arbitrary RGB.
  const pages: {bytes: Uint8Array; end: number}[] = [];
  for (let first = 0; first < runs.length;) {
    signal.throwIfAborted();
    const bytes = new Uint8Array(512), view = new DataView(bytes.buffer);
    const properties = new Map<string, number>(), offsets: number[] = [];
    let propertyStart = 510;
    view.setUint32(0, first ? runs[first - 1]!.end : start, true);
    while (first + offsets.length < runs.length) {
      const run = runs[first + offsets.length]!, property = [0];
      if (run.insertion) {
        const author = revisionAuthors.get(run.insertion.author)!, date = run.insertion.date;
        // CFRMarkIns, CIbstRMark, CDttmRMark: editable insertion, author and UTC DTTM.
        property.push(0x01, 0x08, 1, 0x04, 0x48, author & 255, author >>> 8,
          0x05, 0x68, date & 255, date >>> 8 & 255, date >>> 16 & 255, date >>> 24);
      }
      if (run.deletion) {
        const author = revisionAuthors.get(run.deletion.author)!, date = run.deletion.date;
        // CFRMarkDel, CIbstRMarkDel and CDttmRMarkDel retain editable review data.
        property.push(0x00, 0x08, 1, 0x63, 0x48, author & 255, author >>> 8,
          0x64, 0x68, date & 255, date >>> 8 & 255, date >>> 16 & 255, date >>> 24);
      }
      if (run.bold) property.push(0x35, 0x08, 1); // sprmCFBold.
      if (run.italic) property.push(0x36, 0x08, 1); // sprmCFItalic.
      if (run.underline) property.push(0x3e, 0x2a, 1); // sprmCKul.
      if (run.strike) property.push(0x37, 0x08, 1); // sprmCFStrike.
      if (run.color !== undefined) {
        const rgb = [0, 2, 4].map(at => Number.parseInt(run.color!.slice(at, at + 2), 16));
        // CIco supplies the nearest legacy palette color; CCv keeps exact RGB.
        const palette = [0x000000, 0x0000ff, 0x00ffff, 0x00ff00, 0xff00ff, 0xff0000, 0xffff00, 0xffffff, 0x000080, 0x008080, 0x008000, 0x800080, 0x800000, 0x808000, 0x808080, 0xc0c0c0];
        let nearest = 0, distance = Infinity;
        for (const [index, color] of palette.entries()) {
          const difference = rgb.reduce((sum, channel, at) => sum + (channel - (color >>> (16 - at * 8) & 255)) ** 2, 0);
          if (difference < distance) {nearest = index; distance = difference;}
        }
        property.push(0x42, 0x2a, nearest + 1, 0x70, 0x68, ...rgb, 0);
      }
      if (run.size !== 12) {
        const halfPoints = Math.round(run.size * 2);
        property.push(0x43, 0x4a, halfPoints & 255, halfPoints >>> 8); // sprmCHps.
      }
      if (run.font) {
        // sprmCRgFtc0 / sprmCRgFtc2 select ASCII and high ANSI SttbfFfn entries.
        property.push(0x4f, 0x4a, run.font & 255, run.font >>> 8, 0x51, 0x4a, run.font & 255, run.font >>> 8);
      }
      if (run.special || run.picture !== undefined) property.push(0x55, 0x08, 1); // sprmCFSpec.
      if (run.fieldData) property.push(0x06, 0x08, 1, 0x02, 0x08, 1); // sprmCFData, sprmCFFieldVanish.
      if (run.picture !== undefined) {
        property.push(0x03, 0x6a, run.picture & 255, run.picture >>> 8 & 255, run.picture >>> 16 & 255, run.picture >>> 24); // sprmCPicLocation, Data offset.
      }
      property[0] = property.length - 1;
      const key = property.join(","), existing = property.length === 1 ? 0 : properties.get(key);
      const pointer = existing ?? propertyStart - Math.ceil(property.length / 2) * 2;
      const count = offsets.length + 1;
      if ((count + 1) * 4 + count > (existing === undefined ? pointer : propertyStart)) break;
      if (existing === undefined) {
        propertyStart = pointer;
        properties.set(key, pointer);
        bytes.set(property, pointer);
      }
      view.setUint32(count * 4, run.end, true);
      offsets.push(pointer / 2);
    }
    first += offsets.length;
    bytes.set(offsets, (offsets.length + 1) * 4);
    bytes[511] = offsets.length;
    pages.push({bytes, end: runs[first - 1]!.end});
  }
  const paragraphRuns: {end: number; properties: number[]}[] = [];
  position = start;
  for (const [index, {block, properties}] of paragraphs.entries()) {
    signal.throwIfAborted();
    position = paragraphEnds[index]!;
    const right = Math.round((block.indent?.right ?? 0) * 20);
    if (!Number.isSafeInteger(right) || right < -32768 || right > 32767)
      throw new Error("DOC paragraph right indent exceeds the Word97 signed 16-bit twip range");
    if (right) properties.push(0x5d, 0x84, right & 255, (right >> 8) & 255); // sprmPDxaRight.
    if (block.indent && block.indent.left !== 0) {
      const twips = Math.round(block.indent.left * 20);
      if (!Number.isSafeInteger(twips) || twips < -32768 || twips > 32767)
        throw new Error("DOC paragraph left indent exceeds the Word97 signed 16-bit twip range");
      properties.push(0x5e, 0x84, twips & 255, twips >>> 8 & 255); // sprmPDxaLeft.
    }
    const firstLine = Math.round((block.indent?.firstLine ?? 0) * 20);
    if (!Number.isSafeInteger(firstLine) || firstLine < -32768 || firstLine > 32767)
      throw new Error("DOC paragraph first-line indent exceeds the Word97 signed 16-bit twip range");
    if (firstLine) properties.push(0x60, 0x84, firstLine & 255, (firstLine >> 8) & 255); // sprmPDxaLeft1.
    const previous = paragraphRuns.at(-1);
    if (!properties.length && previous?.properties.length === 0) previous.end = position;
    else paragraphRuns.push({end: position, properties});
  }
  const paragraphPages: {bytes: Uint8Array; end: number}[] = [];
  for (let first = 0; first < paragraphRuns.length;) {
    signal.throwIfAborted();
    const bytes = new Uint8Array(512), view = new DataView(bytes.buffer);
    const properties = new Map<string, number>(), offsets: number[] = [];
    let propertyStart = 504; // Keep the original default PAPX at byte 500.
    view.setUint32(0, first ? paragraphRuns[first - 1]!.end : start, true);
    while (first + offsets.length < paragraphRuns.length) {
      const run = paragraphRuns[first + offsets.length]!;
      // PAPX stores Normal istd and grpprl. A leading zero selects the
      // even-byte length form; the one-byte form counts its own size byte.
      const property = [0, 0, ...run.properties];
      if (paragraphRuns.length === 1 && !run.properties.length) property.unshift(1); // Keep existing plain DOC bytes.
      else if (property.length % 2) property.unshift((property.length + 1) / 2);
      else property.unshift(0, property.length / 2);
      const key = property.join(","), existing = properties.get(key);
      const pointer = existing ?? propertyStart - Math.ceil(property.length / 2) * 2;
      const count = offsets.length + 1;
      // BX.Pap is 13 bytes (one word offset and twelve reserved bytes).
      if ((count + 1) * 4 + count * 13 > (existing === undefined ? pointer : propertyStart)) break;
      if (existing === undefined) {
        propertyStart = pointer;
        properties.set(key, pointer);
        bytes.set(property, pointer);
      }
      view.setUint32(count * 4, run.end, true);
      offsets.push(pointer / 2);
    }
    if (!offsets.length) throw new Error("DOC paragraph properties exceed a Word97 formatting page");
    for (const [index, pointer] of offsets.entries()) bytes[(offsets.length + 1) * 4 + index * 13] = pointer;
    bytes[511] = offsets.length;
    first += offsets.length;
    paragraphPages.push({bytes, end: paragraphRuns[first - 1]!.end});
  }
  const characterPages = pages.length;
  const chp = Math.ceil(end / 512), pap = chp + characterPages;
  const section = (pap + paragraphPages.length) * 512, hasHeight = height !== 792;
  const twips = Math.round(height * 20);
  if (!Number.isSafeInteger(twips) || twips <= 0 || twips > 65535) throw new Error("Invalid Word97 page height");
  const sectionProperties: number[] = [];
  if (pageWidthTwips !== 12240) sectionProperties.push(0x1f, 0xb0, pageWidthTwips & 255, pageWidthTwips >>> 8); // sprmSXaPage.
  if (hasHeight) sectionProperties.push(0x20, 0xb0, twips & 255, twips >>> 8); // sprmSYaPage.
  if (leftTwips !== undefined) sectionProperties.push(0x21, 0xb0, leftTwips & 255, leftTwips >>> 8); // sprmSDxaLeft.
  if (rightTwips !== undefined) sectionProperties.push(0x22, 0xb0, rightTwips & 255, rightTwips >>> 8); // sprmSDxaRight.
  if (topTwips !== undefined) sectionProperties.push(0x23, 0x90, topTwips & 255, topTwips >>> 8); // sprmSDyaTop.
  if (bottomTwips !== undefined) sectionProperties.push(0x24, 0x90, bottomTwips & 255, bottomTwips >>> 8); // sprmSDyaBottom.
  for (const [index, story] of [header, footer].entries()) {
    if (!story) continue;
    const margin = Math.round(story.margin * 20);
    if (!Number.isSafeInteger(margin) || margin < 0 || margin > 0xffff)
      throw new Error("DOC header/footer margin exceeds the Word97 unsigned 16-bit twip range");
    sectionProperties.push(0x17 + index, 0xb0, margin & 255, margin >>> 8); // sprmSDyaHdrTop / sprmSDyaHdrBottom.
  }
  const word = new Uint8Array(section + (sectionProperties.length ? 2 + sectionProperties.length : 0)), fib = new DataView(word.buffer);
  fib.setUint16(0, 0xa5ec, true); fib.setUint16(2, comment ? 0x101 : 0xc1, true); fib.setUint16(6, 0x409, true);
  fib.setUint16(10, 0x1204, true); fib.setUint16(12, 0xbf, true);
  fib.setUint32(24, start, true); fib.setUint32(28, end, true);
  fib.setUint16(32, 14, true); fib.setUint16(62, 22, true);
  fib.setUint32(64, word.length, true); fib.setUint32(76, bodyLength, true); fib.setUint32(80, footnoteLength, true); fib.setUint32(84, headerLength, true); fib.setUint32(92, annotationLength, true); fib.setUint32(96, endnoteLength, true); fib.setUint16(152, comment ? 136 : 93, true);
  for (let i = 0; i < text.length; i++) { if (i % 4096 === 0) signal.throwIfAborted(); fib.setUint16(start + i * 2, text.charCodeAt(i), true); }
  for (const [index, page] of pages.entries()) {
    signal.throwIfAborted();
    word.set(page.bytes, (chp + index) * 512);
  }
  for (const [index, page] of paragraphPages.entries()) {
    signal.throwIfAborted();
    word.set(page.bytes, (pap + index) * 512);
  }
  // SttbfFfn: count/cbExtra followed by FFN records with null-terminated UTF-16 names.
  // Omit it for the original all-default output. Font zero remains Times New Roman.
  const names = fonts.size > 1 ? [...fonts.keys()] : [];
  const fontTable = new Uint8Array(names.length ? 4 + names.reduce((size, name) => size + 42 + name.length * 2, 0) : 0);
  if (names.length) {
    const view = new DataView(fontTable.buffer);
    view.setUint16(0, names.length, true);
    let at = 4;
    for (const name of names) {
      signal.throwIfAborted();
      const size = 42 + name.length * 2;
      fontTable[at] = size - 1;
      fontTable[at + 1] = 0x06; // TrueType, variable pitch, unspecified family.
      view.setUint16(at + 2, 400, true);
      fontTable[at + 4] = 1; // DEFAULT_CHARSET.
      for (let i = 0; i < name.length; i++) view.setUint16(at + 40 + i * 2, name.charCodeAt(i), true);
      at += size;
    }
  }
  const bookmarkNameBytes = bookmarks.length ? 6 + bookmarks.reduce((size, bookmark) => size + 2 + bookmark.name.length * 2, 0) : 0;
  const bookmarkBytes = bookmarkNameBytes + (bookmarks.length ? bookmarks.length * 12 + 8 : 0);
  const table = new Uint8Array(256 + (revisionAuthors.size ? 6 + authorBytes : 0) + (comment ? 108 + comment.author.length * 2 : 0) + bookmarkBytes + (footnotes.length ? footnotes.length * 10 + 12 : 0) + (endnoteLength ? 22 : 0) + (headerLength ? 56 : 0) + (characterPages - 1 + paragraphPages.length - 1) * 8 + fontTable.length + (fieldRecords.length ? fieldRecords.length * 6 + 4 : 0) + (lists.size ? 6 + lists.size * 82 : 0));
  let offset = 0;
  const pair = (index: number, bytes: Uint8Array) => { fib.setUint32(154 + index * 8, offset, true); fib.setUint32(158 + index * 8, bytes.length, true); table.set(bytes, offset); offset += bytes.length; };
  // Empty style sheet, with the required STSHI header and standard built-in fonts.
  const styles = new Uint8Array(20), style = new DataView(styles.buffer);
  style.setUint16(0, 18, true); style.setUint16(4, 10, true); style.setUint16(8, 15, true);
  pair(1, styles);
  if (sectionProperties.length) {
    // Plcfsed covers the body CPs; Sed.fcSepx points into WordDocument.
    const sections = new Uint8Array(20), sed = new DataView(sections.buffer);
    sed.setUint32(4, text.length, true);
    sed.setUint32(10, section, true);
    sed.setUint32(16, 0xffffffff, true);
    pair(6, sections);
    fib.setUint16(section, sectionProperties.length, true); // SEPX byte count.
    word.set(sectionProperties, section + 2);
  }
  if (comment) {
    if (commentStart < 0 || commentEnd < commentStart || commentReference !== commentEnd)
      throw new Error("Invalid Word97 comment anchor");
    // PlcfandRef: body reference CP, main-story sentinel and one 30-byte ATRD.
    const references = new Uint8Array(38), ref = new DataView(references.buffer);
    ref.setUint32(0, commentReference, true); ref.setUint32(4, bodyLength + 1, true);
    ref.setUint16(8, comment.initials.length, true);
    for (let i = 0; i < comment.initials.length; i++) ref.setUint16(10 + i * 2, comment.initials.charCodeAt(i), true);
    pair(4, references);
    const positions = new Uint8Array(12), txt = new DataView(positions.buffer);
    txt.setUint32(4, annotationLength - 1, true); txt.setUint32(8, annotationLength, true);
    pair(5, positions);
    // GrpXstAtnOwners: ATRD.ibst=0 selects this Unicode owner.
    const owner = new Uint8Array(2 + comment.author.length * 2), name = new DataView(owner.buffer);
    name.setUint16(0, comment.author.length, true);
    for (let i = 0; i < comment.author.length; i++) name.setUint16(2 + i * 2, comment.author.charCodeAt(i), true);
    pair(36, owner);
    // SttbfAtnBkmk: one empty bookmark name, ten-byte ATNBE with tag zero.
    const bookmark = new Uint8Array(18), bkmk = new DataView(bookmark.buffer);
    bkmk.setUint16(0, 0xffff, true); bkmk.setUint16(2, 1, true); bkmk.setUint16(4, 10, true);
    bkmk.setUint16(8, 0x0100, true); bkmk.setUint32(14, 0xffffffff, true);
    pair(37, bookmark);
    // PlcfAtnBkf/Bkl: start/end CPs and an FBKF linking to end index zero.
    const starts = new Uint8Array(12), ends = new Uint8Array(8);
    const first = new DataView(starts.buffer), last = new DataView(ends.buffer);
    first.setUint32(0, commentStart, true); first.setUint32(4, bodyLength + 1, true);
    last.setUint32(0, commentEnd, true); last.setUint32(4, bodyLength + 1, true);
    pair(42, starts); pair(43, ends);
    // AtrdExtra carries the minute-resolution UTC DTTM for the annotation.
    const extra = new Uint8Array(18);
    new DataView(extra.buffer).setUint32(0, comment.date, true);
    pair(112, extra);
  }
  if (footnotes.length) {
    // PlcffndRef: main-story anchor CPs, a document-end sentinel, then FRDs.
    // Positive FRD.nAuto selects automatic numbering; zero means a custom mark.
    const references = new Uint8Array(footnotes.length * 6 + 4), refs = new DataView(references.buffer);
    // PlcffndTxt: note-relative starts, the final paragraph end and ccpFtn.
    const positions = new Uint8Array((footnotes.length + 2) * 4), notes = new DataView(positions.buffer);
    for (let index = 0; index < footnotes.length; index++) {
      signal.throwIfAborted();
      refs.setUint32(index * 4, footnoteReferences[index]!, true);
      refs.setUint16((footnotes.length + 1) * 4 + index * 2, index + 1, true);
      notes.setUint32((index + 1) * 4, (paragraphEnds[bodyParagraphCount + index]! - start) / 2 - bodyLength, true);
    }
    refs.setUint32(footnotes.length * 4, text.length, true);
    notes.setUint32((footnotes.length + 1) * 4, footnoteLength, true);
    pair(2, references);
    pair(3, positions);
  }
  if (headerLength) {
    // Plcfhdd starts with six note-separator slots, then six slots per section:
    // even header, odd/default header, even/odd footer, first header/footer.
    const positions = new Uint8Array(56), view = new DataView(positions.buffer);
    for (let index = 8; index <= 12; index++) view.setUint32(index * 4, storyEnds[index < 10 ? 0 : 1]!, true);
    view.setUint32(52, headerLength + 1, true);
    pair(11, positions);
  }
  for (const [index, page] of [[12, chp], [13, pap]]) {
    const formatting = index === 12 ? pages : paragraphPages, count = formatting.length;
    const bte = new Uint8Array(count * 8 + 4), value = new DataView(bte.buffer);
    value.setUint32(0, start, true);
    for (let i = 0; i < count; i++) {
      value.setUint32((i + 1) * 4, formatting[i]!.end, true);
      value.setUint32((count + 1) * 4 + i * 4, page! + i, true);
    }
    pair(index!, bte);
  }
  const clx = new Uint8Array(21), piece = new DataView(clx.buffer);
  clx[0] = 2; piece.setUint32(1, 16, true); piece.setUint32(9, text.length, true); piece.setUint32(15, start, true);
  pair(33, clx);
  if (fontTable.length) pair(15, fontTable);
  if (revisionAuthors.size) {
    // SttbfRMark: Unicode author strings shared by insertion and deletion records.
    const authors = new Uint8Array(6 + authorBytes), view = new DataView(authors.buffer);
    view.setUint16(0, 0xffff, true); view.setUint16(2, revisionAuthors.size, true);
    let at = 6;
    for (const author of revisionAuthors.keys()) {
      signal.throwIfAborted();
      view.setUint16(at, author.length, true); at += 2;
      for (let i = 0; i < author.length; i++, at += 2) view.setUint16(at, author.charCodeAt(i), true);
    }
    pair(51, authors);
  }
  if (bookmarks.length) {
    bookmarks.sort((a, b) => a.start - b.start);
    const ends = [...bookmarks].sort((a, b) => a.end - b.end);
    const endIndices = new Map(ends.map((bookmark, index) => [bookmark, index]));
    const names = new Uint8Array(bookmarkNameBytes), namesView = new DataView(names.buffer);
    const starts = new Uint8Array(bookmarks.length * 8 + 4), startsView = new DataView(starts.buffer);
    const positions = new Uint8Array(bookmarks.length * 4 + 4), endsView = new DataView(positions.buffer);
    // SttbfBkmk uses UTF-16 names, no extra data; BKF.ibkl pairs each start
    // with its sorted PlcfBkl end. Zero BKC flags describe an ordinary range.
    namesView.setUint16(0, 0xffff, true); namesView.setUint16(2, bookmarks.length, true);
    let at = 6;
    for (const [index, bookmark] of bookmarks.entries()) {
      signal.throwIfAborted();
      namesView.setUint16(at, bookmark.name.length, true); at += 2;
      for (let i = 0; i < bookmark.name.length; i++, at += 2) namesView.setUint16(at, bookmark.name.charCodeAt(i), true);
      startsView.setUint32(index * 4, bookmark.start, true);
      startsView.setUint16((bookmarks.length + 1) * 4 + index * 4, endIndices.get(bookmark)!, true);
      endsView.setUint32(index * 4, ends[index]!.end, true);
    }
    startsView.setUint32(bookmarks.length * 4, bodyLength, true);
    endsView.setUint32(bookmarks.length * 4, bodyLength, true);
    pair(21, names); pair(22, starts); pair(23, positions);
  }
  if (fieldRecords.length) {
    // PlcffldMom: body CPs followed by FLD marker/type records, ending at ccpText.
    const fields = new Uint8Array(fieldRecords.length * 6 + 4), view = new DataView(fields.buffer);
    for (const [index, field] of fieldRecords.entries()) {
      signal.throwIfAborted();
      view.setUint32(index * 4, field.cp, true);
      fields[(fieldRecords.length + 1) * 4 + index * 2] = field.marker;
      fields[(fieldRecords.length + 1) * 4 + index * 2 + 1] = field.flags;
    }
    view.setUint32(fieldRecords.length * 4, bodyLength, true);
    pair(16, fields);
  }
  if (lists.size) {
    // PlfLst contains LSTF headers, followed by one LVL for each simple list.
    // The FIB length excludes the variable LVLs (MS-DOC 2.9.157).
    const definitions = new Uint8Array(2 + lists.size * 62), list = new DataView(definitions.buffer);
    list.setUint16(0, lists.size, true);
    const overrides = new Uint8Array(4 + lists.size * 20), lfo = new DataView(overrides.buffer);
    lfo.setUint32(0, lists.size, true);
    for (let index = 0; index < lists.size; index++) {
      signal.throwIfAborted();
      const header = 2 + index * 28, level = 2 + lists.size * 28 + index * 34;
      list.setUint32(header, index + 1, true); // lsid.
      list.setUint32(header + 4, index + 1, true); // tplc.
      for (let style = 0; style < 9; style++) list.setUint16(header + 8 + style * 2, 0x0fff, true);
      definitions[header + 26] = 1; // fSimpleList: exactly one LVL.
      list.setUint32(level, 1, true); // iStartAt; nfc = decimal, jc = left.
      definitions[level + 6] = 1; // rgbxchNums[0]: first character is the counter.
      // ixchFollow = tab; no character or paragraph overrides.
      list.setUint16(level + 28, 2, true); // Xst length.
      list.setUint16(level + 32, 0x2e, true); // Level-zero placeholder followed by '.'.
      lfo.setUint32(4 + index * 16, index + 1, true); // LFO.lsid, no overrides.
      lfo.setInt32(4 + lists.size * 16 + index * 4, -1, true); // LFOData.cp.
    }
    pair(73, definitions);
    fib.setUint32(158 + 73 * 8, 2 + lists.size * 28, true);
    pair(74, overrides);
  }
  if (endnoteLength) {
    if (endnoteReferences.length !== 1) throw new Error("Invalid Word97 endnote anchor");
    // PlcfendRef: body CPs and automatic FRD. The terminal CP spans all stories.
    const references = new Uint8Array(10), ref = new DataView(references.buffer);
    ref.setUint32(0, endnoteReferences[0]!, true);
    ref.setUint32(4, text.length, true);
    ref.setUint16(8, 1, true);
    pair(46, references);
    // PlcfendTxt uses endnote-relative CPs, including the terminating paragraph.
    const positions = new Uint8Array(12), txt = new DataView(positions.buffer);
    txt.setUint32(4, endnoteLength - 1, true);
    txt.setUint32(8, endnoteLength, true);
    pair(47, positions);
  }
  // DOPBASE with ordinary facing-independent page settings.
  const dop = new Uint8Array(84);
  if (footnotes.length) {
    dop[0] = 0x20; // fpc = 1: footnotes at the bottom of the page.
    dop[2] = 4; // rncFtn = 0 (continuous), nFtn = 1; nfcFtnRef = 0 (decimal).
  }

  if (endnoteLength) {
    const properties = new DataView(dop.buffer);
    properties.setUint16(52, 1 << 2, true); // Continuous numbering, starting at one.
    properties.setUint16(54, 3 | 2 << 6, true); // Document end, lower Roman.
  }
  pair(31, dop);
  const streams = new Map([["WordDocument", word], ["1Table", table.subarray(0, offset)]]);
  if (pictureSize) {
    const data = new Uint8Array(pictureSize);
    let at = 0;
    for (const picture of pictures) {signal.throwIfAborted(); data.set(picture, at); at += picture.length;}
    streams.set("Data", data);
  }
  return writeCfb(streams, {
    signal, limits: defaultSsconvertLimits, environment: { env: {}, locale: "C", timezone: "UTC" }, own() {}
  });
}
