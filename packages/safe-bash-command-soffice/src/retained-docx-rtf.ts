import {writeRtfComment} from "./retained-rtf-comments.js";
import { rtfNoteParagraphs } from "./retained-rtf-notes.js";
import {rtfLanguageId} from "./rtf-languages.js";
import type {RetainedCommentMark} from "./retained-docx-comments.js";
import type {RetainedBookmark} from "./retained-docx-bookmarks.js";
import { decodeJpegToStorage } from "@poe-code/image-ast";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { DocxRuby } from "./docx-ruby.js";
import type { FootnoteLine } from "./docx-footnotes.js";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import { docxCustomProperties } from "./retained-docx-custom-properties.js";
import { retainDocxText } from "./retained-docx-text.js";
import { RetainedSpans } from "./retained-spans.js";
import { SpanMap } from "./retained-office-xml.js";
import { retainLower } from "./retained-lower.js";
import type { RetainedTextBlocks } from "./retained-blocks.js";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";

// Writer keeps name/format/cache in RTF but drops restart/repeat formulas.
function sequenceInstruction(name: string, numberFormat: string | undefined): string {
  const formats: Record<string, string> = {I: "ROMAN", i: "roman", A: "ALPHABETIC", a: "alphabetic"};
  return `SEQ ${name} \\* ${formats[numberFormat ?? "1"] ?? "ARABIC"}`;
}

/** Write source font names and scoped run selections using caller-owned storage. */
export async function retainDocxRtf(storage: PagedStorage, source: SofficeSnapshot, context: RetainedSofficeContext, maxOutputBytes: number): Promise<SofficeSnapshot> {
  const { signal } = context, document = new RetainedOfficeBlocks(storage, signal);
  await retainDocxText(storage, source, context, "\n", undefined, document);
  const snapshot = document.snapshot(), encoder = new TextEncoder();
  let output = new RetainedSpans(storage, signal);
  const variables = document.docxVariables ?? {values: new IntegerTable(storage), count: 0};
  const variableValues = new SpanMap(storage, signal), variableNames = new SpanMap(storage, signal);
  async function* read(span: SofficeSnapshot) {
    for (let offset = 0; offset < span.size; offset += 16384) {
      await yieldTurn(signal);
      yield new Uint8Array(await storage.read(span.position + offset, Math.min(16384, span.size - offset)));
    }
  }
  for (let index = 0; index < variables.count; index++) {
    const name = {position: Number(await variables.values.get(BigInt(index * 4))), size: Number(await variables.values.get(BigInt(index * 4 + 1)))};
    const value = {position: Number(await variables.values.get(BigInt(index * 4 + 2))), size: Number(await variables.values.get(BigInt(index * 4 + 3)))};
    await variableValues.set(await retainLower(storage, read(name), signal), value);
  }
  // DOCX defaults to 11pt (10pt with an empty rPrDefault); RTF plain resets to 12pt.
  const defaultSize = document.defaultFont?.size ?? 11;
  const fonts = new SpanMap(storage, signal), names = new IntegerTable(storage);
  const referencedStyles = new SpanMap(storage, signal), namedStyles = new IntegerTable(storage), paragraphStyles = new IntegerTable(storage);
  let fontCount = 0, outputBytes = 0;
  const append = async (value: string, target = output) => {
    const bytes = encoder.encode(value);
    outputBytes += bytes.length;
    if (outputBytes > maxOutputBytes) throw new Error("outputBytes limit exceeded");
    for (let offset = 0; offset < bytes.length; offset += 16384) {
      signal.throwIfAborted();
      const part = bytes.subarray(offset, offset + 16384);
      await target.add({position: await storage.append(part), size: part.length});
    }
  };
  const fontId = async (name: string) => {
    const bytes = encoder.encode(name), key = {position: await storage.append(bytes), size: bytes.length};
    const previous = await fonts.get(key);
    if (previous) return previous.position;
    const id = ++fontCount;
    await fonts.set(key, {position: id, size: 0});
    await names.set(BigInt(id * 2), BigInt(key.position));
    await names.set(BigInt(id * 2 + 1), BigInt(key.size));
    return id;
  };
  for (let block = 0; block < snapshot.count; block++) {
    await yieldTurn(signal);
    for (const note of await document.footnotes(snapshot, block)) if (typeof note !== "string" && note.content) {
      for await (const paragraph of rtfNoteParagraphs(storage, signal, note.content)) {
        if (paragraph.sourceFontFamily) await fontId(paragraph.sourceFontFamily);
        for await (const run of paragraph.styles) if (run.sourceFontFamily) await fontId(run.sourceFontFamily);
      }
    }
    const table = await document.table(snapshot, block);
    if (table) {
      for (let row = 0; row < table.rows; row++) {
        const cells = await table.cells(row);
        for (let column = 0; column < cells; column++) {
          for await (const paragraph of table.sourceParagraphs!(row, column)) {
            if (paragraph.sourceFontFamily) await fontId(paragraph.sourceFontFamily);
            for await (const run of paragraph.styles) {
              await yieldTurn(signal);
              if (run.sourceFontFamily) await fontId(run.sourceFontFamily);
            }
          }
        }
      }
    } else if (!await document.pageBreak(snapshot, block)) {
      const font = await document.paragraphFont(snapshot, block);
      if (font.sourceFontFamily) await fontId(font.sourceFontFamily);
      for await (const run of document.styles(snapshot, block)) {
        if (run.sourceFontFamily) await fontId(run.sourceFontFamily);
        if (run.endnote) for await (const paragraph of rtfNoteParagraphs(storage, signal, run.endnote)) {
          if (paragraph.sourceFontFamily) await fontId(paragraph.sourceFontFamily);
          for await (const style of paragraph.styles) if (style.sourceFontFamily) await fontId(style.sourceFontFamily);
        }
      }
    }
  }
  const stories = await document.sectionStories(0);
  for (const kind of ["header", "footer"] as const) for (const part of stories?.[kind] ?? []) {
    const font = "alignment" in part ? part.paragraphFont : "text" in part || "field" in part ? part : undefined;
    if (font?.sourceFontFamily) await fontId(font.sourceFontFamily);
    if ("text" in part && part.styleReference) {
      const bytes = encoder.encode(part.styleReference);
      await referencedStyles.set({position: await storage.append(bytes), size: bytes.length}, {position: 0, size: 0});
    }
  }
  const escape = (value: string, instruction = false) => {
    let text = "";
    for (let at = 0; at < value.length; at++) {
      const code = value.charCodeAt(at), char = value[at]!;
      // Keep literal URI quotes from terminating the field operand.
      text += instruction && char === '"' ? "%22" : "\\{}".includes(char) ? "\\" + char : char === "\n" ? "\\line " : char === "\t" ? "\\tab " : code >= 32 && code < 127 ? char : `\\u${code > 32767 ? code - 65536 : code}?`;
    }
    return text;
  };
  await append("{\\rtf1\\ansi\\ansicpg1252\\uc1{\\fonttbl{\\f0\\fnil ;}");
  for (let id = 1; id <= fontCount; id++) {
    const name = new TextDecoder().decode(await storage.read(Number(await names.get(BigInt(id * 2))), Number(await names.get(BigInt(id * 2 + 1)))));
    await append(`{\\f${id}\\fnil ${escape(name)};}`);
  }
  await append("}\n");
  if (document.docxCustomProperties) {
    const text = async (source: AsyncIterable<Uint8Array>) => {
      const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
      for await (const bytes of source) await append(escape(decoder.decode(bytes, {stream: true})));
      await append(escape(decoder.decode()));
    };
    let started = false;
    for await (const property of docxCustomProperties(storage, document.docxCustomProperties, context)) {
      if (!started) {await append("{\\*\\userprops"); started = true;}
      await append("{\\propname ");
      await text(property.name);
      const type = property.type === "string" ? 30 : property.type === "integer" ? 3 : property.type === "float" ? 5 : property.type === "boolean" ? 11 : 64;
      await append(`}\\proptype${type}{\\staticval `);
      if (typeof property.value !== "string") await text(property.value);
      else {
        // The recorded Writer RTF format keeps only the calendar day for dates.
        const value = property.type === "date" ? property.value.slice(0, 10).split("-").join(". ") + "."
          : property.type === "boolean" ? property.value === "true" ? "1" : "0" : property.value;
        await append(escape(value));
      }
      await append("}");
    }
    if (started) await append("}");
  }
  const header = await output.finish();
  output = new RetainedSpans(storage, signal);
  const declarations = async () => {
    const {values, count} = variables;
    for (let index = 0; index < count; index++) {
      await yieldTurn(signal);
      await append("{\\*\\docvar ");
      for (const field of [0, 2]) {
        let span = {position: Number(await values.get(BigInt(index * 4 + field))), size: Number(await values.get(BigInt(index * 4 + field + 1)))};
        if (field === 0) span = await variableNames.get(await retainLower(storage, read(span), signal)) ?? span;
        const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
        await append("{");
        for await (const bytes of read(span)) await append(escape(decoder.decode(bytes, {stream: true})));
        await append(escape(decoder.decode()) + "}");
      }
      await append("}");
    }
  };
  // RGB keys and palette indices live in paged storage, including explicit black.
  const colors = new IntegerTable(storage);
  let colorCount = 0;
  const addColor = async (color: string) => {
    const rgb = parseInt(color, 16);
    if (await colors.get(BigInt(rgb)) !== undefined) return;
    await colors.set(BigInt(rgb), BigInt(++colorCount));
    await append(`\\red${rgb >> 16}\\green${rgb >> 8 & 255}\\blue${rgb & 255};`);
  };
  const palette = async (styles: ReturnType<NonNullable<RetainedTextBlocks["styles"]>>) => {
    for await (const run of styles) {
      await yieldTurn(signal);
      if (run.documentField?.name === "style-ref") {
        const bytes = encoder.encode(run.documentField.style);
        await referencedStyles.set({position: await storage.append(bytes), size: bytes.length}, {position: 1, size: 0});
      }
      for (const color of [run.color, run.underlineColor, run.highlight ? "FFFF00" : undefined]) {
        if (color) await addColor(color);
      }
    }
  };
  await append("{\\colortbl;");
  for (let block = 0; block < snapshot.count; block++) {
    await yieldTurn(signal);
    for (const note of await document.footnotes(snapshot, block)) if (typeof note !== "string" && note.content)
      for await (const paragraph of rtfNoteParagraphs(storage, signal, note.content)) await palette(paragraph.styles);
    const table = await document.table(snapshot, block);
    if (table) {
      for (let row = 0; row < table.rows; row++) {
        const cells = await table.cells(row);
        for (let column = 0; column < cells; column++) for await (const paragraph of table.sourceParagraphs!(row, column)) await palette(paragraph.styles);
      }
    } else {
      const font = await document.paragraphFont(snapshot, block);
      if (font.color) await addColor(font.color);
      await palette(document.styles(snapshot, block));
    }
  }
  for (const kind of ["header", "footer"] as const) for (const part of stories?.[kind] ?? []) {
    await yieldTurn(signal);
    if (!("text" in part || "field" in part)) continue;
    if (part.color) await addColor(part.color);
    if ((part.ruby || "text" in part && part.userVariable) && part.underlineColor) await addColor(part.underlineColor);
    if (part.highlight) await addColor("FFFF00");
  }
  await append("}\n");
  // Writer derives paragraph-end and picture-line metrics from the paragraph
  // style, even when the visible text has its own character formatting.
  // Citation import also uses its color; the palette must precede these styles.
  await append("{\\stylesheet");
  let paragraphStyle = 0;
  const style = async (font: {size?: number | undefined; sourceFontFamily?: string | undefined; bold?: boolean; italic?: boolean; color?: string | undefined}, identity?: bigint) => {
    paragraphStyle++;
    let name = `Paragraph${paragraphStyle}`;
    const definition = identity === undefined ? undefined : await document.paragraphStyleDefinitions?.get(identity);
    if (definition !== undefined) {
      const bytes = await storage.read(Number(definition), 16), view = new DataView(bytes.buffer, bytes.byteOffset, 16);
      const key = {position: view.getFloat64(0), size: view.getFloat64(8)};
      if (await referencedStyles.get(key)) {
        const previous = await namedStyles.get(identity!);
        if (previous !== undefined) await paragraphStyles.set(BigInt(paragraphStyle), previous);
        else {
          await namedStyles.set(identity!, BigInt(paragraphStyle));
          name = new TextDecoder().decode(await storage.read(key.position, key.size));
        }
      }
    }
    await append(`{\\s${paragraphStyle}${font.color ? `\\cf${await colors.get(BigInt(parseInt(font.color, 16)))}` : ""}${font.sourceFontFamily ? `\\f${await fontId(font.sourceFontFamily)}` : ""}\\fs${(font.size ?? defaultSize) * 2}${font.bold ? "\\b" : ""}${font.italic ? "\\i" : ""} ${escape(name).replaceAll(";", "\\u59?")};}`);
  };
  for (let block = 0; block < snapshot.count; block++) {
    await yieldTurn(signal);
    if (await document.endnoteSeparator(snapshot, block) !== undefined) continue;
    if (await document.pageBreak(snapshot, block)) continue;
    const table = await document.table(snapshot, block);
    if (table) {
      for (let row = 0; row < table.rows; row++) {
        const cells = await table.cells(row);
        for (let column = 0; column < cells; column++)
          for await (const paragraph of table.sourceParagraphs!(row, column)) await style(paragraph);
      }
    } else {
      const font = await document.paragraphFont(snapshot, block);
      const image = await document.image(snapshot, block);
      await style(image ? font : {size: font.size, sourceFontFamily: font.sourceFontFamily, color: font.color}, (await document.paragraphSpacing(snapshot, block)).context?.style);
    }
  }
  let storyStyle = paragraphStyle;
  for (const kind of ["header", "footer"] as const) for (const part of stories?.[kind] ?? [])
    if ("alignment" in part && part.paragraphFont) await style(part.paragraphFont);
  await append("}\n");
  paragraphStyle = 0;
  const nextParagraphStyle = async () => {
    const index = ++paragraphStyle;
    return await paragraphStyles.get(BigInt(index)) ?? index;
  };
  let bodyBlock = 0;
  let styleReferences: {first: SpanMap; previous: SpanMap; through: number} | undefined;
  const styleReferenceText = async (name: string) => {
    // Keep forward and preceding matches in paged storage, advancing once in
    // body order. A non-outline custom style must never select a heading.
    const initial = !styleReferences;
    styleReferences ??= {first: new SpanMap(storage, signal), previous: new SpanMap(storage, signal), through: 0};
    for (let index = styleReferences.through; index < (initial ? snapshot.count : bodyBlock + 1); index++) {
      await yieldTurn(signal);
      const identity = (await document.paragraphSpacing(snapshot, index)).context?.style;
      const definition = identity === undefined ? undefined : await document.paragraphStyleDefinitions?.get(identity);
      if (definition === undefined) continue;
      const bytes = await storage.read(Number(definition), 16), view = new DataView(bytes.buffer, bytes.byteOffset, 16);
      const key = {position: view.getFloat64(0), size: view.getFloat64(8)};
      if (!await referencedStyles.get(key)) continue;
      const first = initial && !await styleReferences.first.get(key);
      if (!first && index > bodyBlock) continue;
      // Store index + 1 as a scalar handle, including the first block.
      const value = {position: index + 1, size: 0};
      if (first) await styleReferences.first.set(key, value);
      if (index <= bodyBlock) await styleReferences.previous.set(key, value);
    }
    styleReferences.through = bodyBlock + 1;
    const bytes = encoder.encode(name), key = {position: await storage.append(bytes), size: bytes.length};
    const reference = await styleReferences.previous.get(key) ?? await styleReferences.first.get(key);
    if (!reference) {await append("Error: Reference source not found"); return;}
    const block = reference.position - 1, list = await document.docxList(snapshot, block), decoder = new TextDecoder();
    let skip = list?.prefixBytes ?? 0;
    for await (const bytes of document.streamBlock(snapshot, block)) {
      const start = Math.min(skip, bytes.length); skip -= start;
      await append(escape(decoder.decode(bytes.subarray(start), {stream: true})));
      await yieldTurn(signal);
    }
    await append(escape(decoder.decode()));
  };
  const content = async (bytes: AsyncIterable<Uint8Array>, styles: ReturnType<NonNullable<RetainedTextBlocks["styles"]>>, notes: FootnoteLine<unknown>[] = [], marks?: AsyncIterable<RetainedCommentMark>, bookmarks?: AsyncIterable<RetainedBookmark>) => {
    await append(`{\\plain\\kerning0\\fs${defaultSize * 2} `);
    const iterator = styles[Symbol.asyncIterator]();
    let next = await iterator.next(), position = 0, closing = "";
    const bodies = notes.flatMap(note => typeof note === "string" || !note.content ? [] : [note.content]);
    let noteIndex = 0, noteReference = false, customNoteLabel: string | undefined;
    let endnote: typeof bodies[number] | undefined;
    const finishNote = async () => {
      if (!noteReference) return;
      const note = endnote ?? bodies[noteIndex++];
      if (!note) throw new Error("Missing retained DOCX footnote body");
      await append(`{\\*\\footnote${endnote ? "\\ftnalt" : ""} ${customNoteLabel === undefined ? "\\chftn" : escape(customNoteLabel)}`);
      for await (const paragraph of rtfNoteParagraphs(storage, signal, note)) {
        await append(`\\pard\\plain\\kerning0\\${paragraph.alignment === 1 ? "qc" : paragraph.alignment === 2 ? "qr" : paragraph.alignment === 3 ? "qj" : "ql"}\\sb${paragraph.before ? paragraph.before - 1 : 0}\\sa${paragraph.after ? paragraph.after - 1 : 0}\\li${Math.round(paragraph.left * 20)}\\fi${Math.round(paragraph.firstLine * 20)}\\ri${Math.round(paragraph.right * 20)}`);
        if (paragraph.line) await append(`\\sl${paragraph.rule === 1 ? -paragraph.line : paragraph.line}\\slmult${paragraph.rule === 1 || paragraph.rule === 2 ? 0 : 1}`);
        if (paragraph.sourceFontFamily) await append(`\\f${await fontId(paragraph.sourceFontFamily)}`);
        if (paragraph.size) await append(`\\fs${paragraph.size * 2}`);
        await append(" ");
        await content(paragraph.text, paragraph.styles);
        await append("\\par\n");
      }
      await append("}");
      noteReference = false;
    };
    const markIterator = marks?.[Symbol.asyncIterator]();
    let mark = await markIterator?.next();
    const bookmarkIterator = bookmarks?.[Symbol.asyncIterator]();
    let bookmark = await bookmarkIterator?.next();
    let uri: SofficeSnapshot | undefined;
    let field: number | undefined;
    let userField: {key: SofficeSnapshot; name: SofficeSnapshot; cache?: RetainedSpans} | undefined;
    const variableField = async (id: number, variable: string, properties: string) => {
      field = id;
      const bytes = encoder.encode(variable), name = {position: await storage.append(bytes), size: bytes.length};
      const key = await retainLower(storage, read(name), signal), original = await variableNames.get(key) ?? name;
      await variableNames.set(key, original);
      const value = await variableValues.get(key);
      userField = {key, name: original, ...(!value ? {cache: new RetainedSpans(storage, signal)} : {})};
      const target = new TextDecoder("utf-8", {ignoreBOM: true}).decode(await storage.read(original.position, original.size));
      await append(`{\\field\\fldlock{\\*\\fldinst ${escape(`DOCVARIABLE "${target.replaceAll('"', '\\"')}"`)}}{\\fldrslt `);
      if (value) {
        await append(`{${properties} `);
        const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
        for await (const bytes of read(value)) await append(escape(decoder.decode(bytes, {stream: true})));
        await append(escape(decoder.decode()) + "}");
      }
    };
    let formResult: RetainedSpans | undefined;
    let ruby: {id: number; alignment: DocxRuby["alignment"]; annotation: RetainedSpans; font: string; size: number; started: boolean} | undefined;
    const finishRuby = async () => {
      if (!ruby) return;
      if (ruby.started) await append(")}{\\fldrslt }}}");
      ruby = undefined;
    };
    const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
    const inputField = async (description: string) => {
      // DoFormText maps Input hints to names, and the current answer to both
      // ffdeftext and fldrslt. Keep the styled result in paged storage until
      // the default destination closes; neither answer needs a whole string.
      await append("{\\field{\\*\\fldinst{ FORMTEXT }{\\*\\formfield {\\fftype0\\fftypetxt0");
      if (description) await append(`{\\*\\ffname ${escape(description)}}`);
      await append("{\\*\\ffdeftext ");
      formResult = new RetainedSpans(storage, signal);
    };
    const text = async (value: string) => {
      if (userField) {
        if (!userField.cache) return;
        const bytes = encoder.encode(value);
        for (let offset = 0; offset < bytes.length; offset += 16384) {
          signal.throwIfAborted();
          const part = bytes.subarray(offset, offset + 16384);
          await userField.cache.add({position: await storage.append(part), size: part.length});
        }
      }
      const escaped = escape(value);
      if (ruby && !ruby.started) {await append(escaped, ruby.annotation); return;}
      if (formResult) await append(escaped);
      await append(escaped, formResult);
    };
    const closeField = async () => {
      if (userField?.cache) {
        const value = await userField.cache.finish();
        await variableValues.set(userField.key, value);
        for (const [offset, span] of [[0, userField.name], [2, value]] as const) {
          await variables.values.set(BigInt(variables.count * 4 + offset), BigInt(span.position));
          await variables.values.set(BigInt(variables.count * 4 + offset + 1), BigInt(span.size));
        }
        variables.count++;
      }
      userField = undefined;
      if (formResult) {
        await append("}}}}{\\fldrslt ");
        // Result bytes were charged when buffered, so attach them only once.
        await output.add(await formResult.finish());
        formResult = undefined;
      }
      await append("}}"); field = undefined;
    };
    const advanceComments = async () => {
      while (mark && !mark.done && position >= mark.value.offset) {
        await text(decoder.decode());
        await writeRtfComment(storage, signal, mark.value, append);
        mark = await markIterator!.next();
      }
    };
    const advanceBookmarks = async () => {
      while (bookmark && !bookmark.done && position >= bookmark.value.offset) {
        await text(decoder.decode());
        const {kind, name} = bookmark.value;
        // Collapsed bookmarks need both RTF destinations at the same position.
        for (const control of kind === "bookmark" ? ["bkmkstart", "bkmkend"] : [kind === "bookmark-start" ? "bkmkstart" : "bkmkend"]) {
          await append(`{\\*\\${control} `);
          const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
          for (let offset = 0; offset < name.size; offset += 16384) {
            await yieldTurn(signal);
            await append(escape(decoder.decode(await storage.read(name.position + offset, Math.min(16384, name.size - offset)), {stream: true})));
          }
          await append(escape(decoder.decode()) + "}");
        }
        bookmark = await bookmarkIterator!.next();
      }
    };
    const runProperties = async (run: ReturnType<NonNullable<RetainedTextBlocks["styles"]>> extends AsyncIterable<infer Run> ? Run : never) => {
    let properties = `\\cf${run.color ? await colors.get(BigInt(parseInt(run.color, 16))) : 0}`;
    if (run.underline && run.underlineColor) properties += `\\ulc${await colors.get(BigInt(parseInt(run.underlineColor, 16)))}`;
    if (run.highlight) properties += `\\highlight${await colors.get(0xffff00n)}`;
    if (run.characterSpacing !== undefined) properties += `\\expndtw${run.characterSpacing}`;
    if (run.horizontalScale !== undefined) properties += `\\charscalex${run.horizontalScale}`;
    const languageComplex = run.languageComplex && rtfLanguageId(run.languageComplex);
    if (languageComplex) properties += `\\rtlch\\alang${languageComplex}\\ltrch\\loch`;
    const language = run.language && rtfLanguageId(run.language);
    if (language) properties += `\\loch\\lang${language}`;
    const languageAsian = run.languageAsian && rtfLanguageId(run.languageAsian);
    if (languageAsian) properties += `\\langfe${languageAsian}`;
    properties += `\\kerning${run.autoKerning ? 1 : 0}${run.bold ? "\\b" : ""}${run.italic ? "\\i" : ""}${run.underline === 2 ? "\\uldb" : run.underline ? "\\ul" : ""}${run.strike ? "\\strike" : ""}${run.caps ? "\\caps" : ""}${run.smallCaps ? "\\scaps" : ""}${run.shadow ? "\\shad" : ""}${run.imprint ? "\\impr" : ""}${run.emboss ? "\\embo" : ""}${run.outline ? "\\outl" : ""}${run.verticalAlign === "superscript" ? "\\super" : run.verticalAlign === "subscript" ? "\\sub" : ""}${run.sourceFontFamily ? `\\f${await fontId(run.sourceFontFamily)}` : ""}\\fs${(run.size ?? defaultSize) * 2}`;
    // Fixed offsets use signed half points without automatic script scaling.
    if (run.position) properties += `{\\*\\updnprop10000}\\${run.position > 0 ? "up" : "dn"}${Math.abs(run.position)}`;
      return properties;
    };
    const advanceStyles = async () => {
      while (!next.done && position >= next.value.start + next.value.length) {
        if (ruby && !ruby.started) await text(decoder.decode());
        if (closing) { await text(decoder.decode()); await finishNote(); await append(closing, formResult); closing = ""; }
        if (next.value.start === position && next.value.documentField?.name === "form-dropdown") {
          const dropdown = next.value.documentField;
          // Writer keeps the list and selection in formfield, with an empty
          // result. Stream each retained label through the usual RTF escaping.
          await append("{\\field{\\*\\fldinst { FORMDROPDOWN {\\*\\formfield{\\fftype2\\ffhaslistbox1");
          if (dropdown.selected < dropdown.entries.size / 16) await append(`\\ffres${dropdown.selected}`);
          for (let offset = 0; offset < dropdown.entries.size; offset += 16) {
            await yieldTurn(signal);
            const bytes = await storage.read(dropdown.entries.position + offset, 16), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            const start = view.getFloat64(0), size = view.getFloat64(8), label = new TextDecoder("utf-8", {ignoreBOM: true});
            await append("{\\*\\ffl ");
            for (let at = 0; at < size; at += 16384) {
              await yieldTurn(signal);
              await append(escape(label.decode(await storage.read(start + at, Math.min(16384, size - at)), {stream: true})));
            }
            await append(escape(label.decode()) + "}");
          }
          await append("}}}}{\\fldrslt {}}}");
        }
        if (next.value.start === position && next.value.length === 0 && next.value.documentField?.name === "form-checkbox")
          await append("{\\field{\\*\\fldinst FORMCHECKBOX}{\\fldrslt }}");
        if (next.value.start === position && next.value.length === 0 && (next.value.documentField?.name === "bookmark-ref" || next.value.documentField?.name === "bookmark-page") && field === undefined) {
          field = next.value.documentField.id;
          await append(`{\\field{\\*\\fldinst ${escape(`${next.value.documentField.name === "bookmark-page" ? "PAGEREF" : "REF"} ${next.value.documentField.target} \\h`)}}{\\fldrslt `);
        }
        // Empty results retain a field boundary without placeholder text.
        if (next.value.start === position && next.value.length === 0 && next.value.documentField?.name === "user-field-get" && field === undefined)
          await variableField(next.value.documentField.id, next.value.documentField.variable, await runProperties(next.value));
        if (next.value.start === position && next.value.length === 0 && (next.value.documentField?.name === "noteref" || next.value.documentField?.name === "section" || next.value.documentField?.name === "section-pages" || next.value.documentField?.name === "form-text" || next.value.documentField?.name === "text-input") && field === undefined) {
          field = next.value.documentField.id;
          if (next.value.documentField.name === "text-input") await inputField(next.value.documentField.description);
          else await append(`{\\field{\\*\\fldinst ${next.value.documentField.name === "noteref" || next.value.documentField.name === "section" || next.value.documentField.name === "section-pages" ? escape(next.value.documentField.instruction) : "FORMTEXT"}}{\\fldrslt `);
        }
        if (next.value.start === position && next.value.length === 0 && next.value.documentField?.name === "style-ref" && field === undefined) {
          field = next.value.documentField.id;
          await append(`{\\field${await runProperties(next.value)}{\\*\\fldinst ${escape(`STYLEREF "${next.value.documentField.style.replaceAll('"', '\\"')}"`)}}{\\fldrslt `);
          await styleReferenceText(next.value.documentField.style);
        }
        await yieldTurn(signal);
        next = await iterator.next();
        if (ruby && (next.done || next.value.ruby?.id !== ruby.id)) await finishRuby();
        const fieldEnd = field !== undefined && (next.done || next.value.start !== position || next.value.documentField?.id !== field);
        if (uri && (fieldEnd || next.done || next.value.start !== position || next.value.uri?.position !== uri.position || next.value.uri.size !== uri.size)) {
          await append("}}", formResult); uri = undefined;
        }
        if (fieldEnd) await closeField();
      }
    };
    for await (const chunk of bytes) {
      await yieldTurn(signal);
      let offset = 0;
      while (offset < chunk.length) {
        await advanceStyles();
        await advanceComments();
        await advanceBookmarks();
        const boundary = Math.min(mark && !mark.done ? offset + mark.value.offset - position : chunk.length,
          bookmark && !bookmark.done ? offset + bookmark.value.offset - position : chunk.length);
        const run = next.done ? undefined : next.value;
        if (run?.ruby?.annotation && position >= run.start) {
          ruby ??= {id: run.ruby.id, alignment: run.ruby.alignment, annotation: new RetainedSpans(storage, signal), font: run.sourceFontFamily ?? "Arial", size: run.size ?? 6, started: false};
          const end = Math.min(chunk.length, boundary, offset + run.start + run.length - position);
          await text(decoder.decode(chunk.subarray(offset, end), {stream: true}));
          position += end - offset; offset = end;
          continue;
        }
        if (run && position >= run.start && !closing) {
          await text(decoder.decode());
          const properties = await runProperties(run);
          if (run.documentField?.name === "user-field-get" && field === undefined)
            await variableField(run.documentField.id, run.documentField.variable, properties);
          if (ruby && !ruby.started) {
            // Writer puts the base style on the field, with annotation text in
            // the EQ instruction. Keep the two ranges separate in paged storage.
            const jc = {center: 0, distributeLetter: 1, distributeSpace: 2, left: 3, right: 4}[ruby.alignment];
            const directive = jc === 3 ? "\\al" : jc === 4 ? "\\ar" : jc ? "\\ad" : "";
            await append(`{${properties}{\\field{\\*\\fldinst ${escape(`EQ \\* jc${jc} \\* "Font:${ruby.font}" \\* hps${Math.round(ruby.size * 2)} \\o${directive}(\\s\\up ${Math.round(run.size ?? 12) - 1}(`)}`);
            // Annotation bytes were charged when buffered.
            await output.add(await ruby.annotation.finish());
            await append("),");
            ruby.started = true;
          }
          if ((run.documentField?.name === "bookmark-page" || run.documentField?.name === "bookmark-ref" || run.documentField?.name === "style-ref" || run.documentField?.name === "character-count" || run.documentField?.name === "word-count" || run.documentField?.name === "noteref" || run.documentField?.name === "section" || run.documentField?.name === "section-pages" || run.documentField?.name === "form-text" || run.documentField?.name === "text-input" || run.documentField?.name === "conditional-text" || run.documentField?.name === "database-display" || run.documentField?.name === "user-defined" || run.documentField?.name === "sequence" || run.documentField?.name === "table-formula" || run.documentField?.name === "bibliography-mark") && field === undefined) {
            field = run.documentField.id;
            // Quote field operands before escaping RTF syntax.
            let instruction = "NUMWORDS";
            if (run.documentField.name === "form-text" || run.documentField.name === "text-input") instruction = "FORMTEXT";
            else if (run.documentField.name === "bookmark-ref" || run.documentField.name === "bookmark-page") instruction = `${run.documentField.name === "bookmark-page" ? "PAGEREF" : "REF"} ${run.documentField.target} \\h`;
            else if (run.documentField.name === "style-ref") instruction = `STYLEREF "${run.documentField.style.replaceAll('"', '\\"')}"`;
            else if (run.documentField.name === "noteref" || run.documentField.name === "section" || run.documentField.name === "section-pages") instruction = run.documentField.instruction;
            else if (run.documentField.name === "character-count") instruction = "NUMCHARS";
            else if (run.documentField.name === "bibliography-mark") instruction = run.documentField.identifier;
            else if (run.documentField.name === "database-display") instruction = `MERGEFIELD "${run.documentField.column.replaceAll('"', '\\"')}"`;
            else if (run.documentField.name === "user-defined") instruction = `DOCPROPERTY "${run.documentField.property.replaceAll('"', '\\"')}"`;
            else if (run.documentField.name === "table-formula") instruction = `=${run.documentField.formula.trim()}`;
            else if (run.documentField.name === "sequence") {
              instruction = run.documentField.formulaFromCache && run.documentField.numberFormat === undefined
                ? `SEQ ${run.documentField.sequence}` : sequenceInstruction(run.documentField.sequence, run.documentField.numberFormat);
            }
            else if (run.documentField.name === "conditional-text") {
              const {condition, whenTrue, whenFalse} = run.documentField.conditional;
              instruction = `IF ${condition} "${whenTrue.replaceAll('"', '\\"')}" "${whenFalse.replaceAll('"', '\\"')}"`;
            }
            // Writer locks custom-property and character-count caches in RTF.
            // The NUMCHARS instruction still recalculates when Writer reopens it.
            // Citations and empty AutoNr results capture character properties on import.
            // Keep the resolved run properties on the field itself, scoped away
            // from adjacent text, before the importer reaches its separator.
            if (run.documentField.name === "text-input") await inputField(run.documentField.description);
            else await append(`{\\field${run.documentField.name === "user-defined" || run.documentField.name === "character-count" ? "\\fldlock" : ""}${(run.documentField.name === "style-ref" || run.documentField.name === "word-count" || run.documentField.name === "bibliography-mark" || run.documentField.name === "sequence" && run.documentField.formulaFromCache) ? properties : ""}{\\*\\fldinst ${escape(instruction)}}{\\fldrslt `);
            if (run.documentField.name === "style-ref") await styleReferenceText(run.documentField.style);
          }
          if (run.uri && !uri) {
            uri = run.uri;
            await append('{\\field{\\*\\fldinst HYPERLINK "', formResult);
            const target = new TextDecoder("utf-8", {ignoreBOM: true});
            for (let offset = 0; offset < uri.size; offset += 16384) {
              await yieldTurn(signal);
              await append(escape(target.decode(await storage.read(uri.position + offset, Math.min(16384, uri.size - offset)), {stream: true}), true), formResult);
            }
            await append(escape(target.decode(), true) + '"}{\\fldrslt ', formResult);
          }
          await append(`{${(ruby?.started || run.documentField?.name === "bibliography-mark") ? "\\plain" : ""}${properties} `, formResult);
          if (run.footnoteReference || run.endnote) {
            noteReference = true; customNoteLabel = run.customNoteLabel; endnote = run.endnote;
            if (customNoteLabel === undefined) await append("\\chftn ");
          }
          if (run.pageField === "NUMPAGES") {
            const formats: Record<string, string> = {lowerRoman: "roman", upperRoman: "ROMAN", lowerLetter: "alphabetic", upperLetter: "ALPHABETIC", decimal: "ARABIC"};
            const format = run.pageFieldFormat && formats[run.pageFieldFormat];
            await append(`{\\field{\\*\\fldinst NUMPAGES${format ? ` \\\\* ${format}` : ""}}{\\fldrslt }}`, formResult);
          }
          if (run.pageField === "PAGE") await append("{\\field{\\*\\fldinst PAGE}{\\fldrslt ", formResult);
          closing = run.pageField === "PAGE" ? "}}}" : "}";
        }
        const end = Math.min(chunk.length, boundary, offset + (run ? (closing ? run.start + run.length : run.start) - position : chunk.length));
        // Writer exports AutoNr with an empty result; its cache is an ODT-only formula.
        if (run?.documentField?.name !== "style-ref" && !run?.noteLabel && (!noteReference || customNoteLabel !== undefined) && (!closing || run?.pageField !== "NUMPAGES" && !(run?.documentField?.name === "sequence" && run.documentField.formulaFromCache)))
          await text(decoder.decode(chunk.subarray(offset, end), {stream: true}));
        position += end - offset; offset = end;
      }
    }
    await advanceStyles();
    await advanceComments();
    await advanceBookmarks();
    await text(decoder.decode());
    await finishNote();
    await append(closing + (uri ? "}}" : ""), formResult);
    await finishRuby();
    if (field !== undefined) await closeField();
    await append("}");
  };
  let sectionIndex: number | undefined;
  const section = async (block: number) => {
    const page = snapshot.count ? await document.pageSizeAt(snapshot, block) : document.pageSize;
    if (sectionIndex === page.sectionIndex) return false;
    if (sectionIndex !== undefined) await append("\\sect\n");
    sectionIndex = page.sectionIndex;
    await append(`\\sectd\\pgwsxn${Math.round(page.width * 20)}\\pghsxn${Math.round(page.height * 20)}${page.orientation === "landscape" ? "\\lndscpsxn" : ""}`);
    if (page.margins) for (const [side, control] of [["left", "l"], ["right", "r"], ["top", "t"], ["bottom", "b"]] as const)
      await append(`\\marg${control}sxn${Math.round(page.margins[side] * 20)}`);
    const numberStart = await document.pageNumberStartAt(snapshot, block);
    if (numberStart !== undefined) await append(`\\pgnrestart\\pgnstarts${numberStart}`);
    await append("\n");
    return true;
  };
  await section(0);
  for (const kind of ["header", "footer"] as const) if (stories?.[`${kind}Present`]) {
    await append(`\\${kind === "header" ? "headery" : "footery"}${Math.round(stories.margins[kind] * 20)}{\\${kind} \\pard\\plain `);
    const parts = stories[kind];
    // Keep one field across style changes, ending it before adjacent plain text.
    let storyHref: SofficeSnapshot | undefined;
    for (let index = 0; index < parts.length; index++) {
      const part = parts[index]!;
      await yieldTurn(signal);
      const href = "text" in part || "field" in part ? part.storyHref : undefined;
      if (href?.position !== storyHref?.position || href?.size !== storyHref?.size) {
        if (storyHref) await append("}}");
        storyHref = href;
        if (storyHref) {
          await append('{\\field{\\*\\fldinst HYPERLINK "');
          const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
          for (let offset = 0; offset < storyHref.size; offset += 16384) {
            await yieldTurn(signal);
            await append(escape(decoder.decode(await storage.read(storyHref.position + offset, Math.min(16384, storyHref.size - offset)), {stream: true}), true));
          }
          await append(escape(decoder.decode(), true) + '"}{\\fldrslt ');
        }
      }
      if ("text" in part && (part.noteref || part.section || part.sectionPages)) {
        const field = (part.noteref ?? part.section ?? part.sectionPages)!;
        await append(field.end ? "}}" : `{\\field{\\*\\fldinst ${escape(field.instruction)}}{\\fldrslt `);
        continue;
      }
      if ("text" in part && (part.ruby || part.fillin !== undefined || part.userVariable)) {
        const start = index;
        while (part.ruby && index + 1 < parts.length) {
          const next = parts[index + 1]!;
          if (!("text" in next) || next.ruby?.id !== part.ruby.id) break;
          index++;
        }
        const end = index;
        // Reuse the body/table field encoder inside the current story. Each
        // FILLIN or DOCVARIABLE part owns its identity and cached result.
        async function* bytes() {
          for (let at = start; at <= end; at++) {
            const run = parts[at]!;
            if ("text" in run) yield encoder.encode(run.text);
          }
        }
        async function* styles(): ReturnType<NonNullable<RetainedTextBlocks["styles"]>> {
          let position = 0;
          for (let at = start; at <= end; at++) {
            const run = parts[at]!;
            if (!("text" in run)) continue;
            const length = encoder.encode(run.text).length;
            yield {...run, start: position, length, bold: !!run.bold, italic: !!run.italic, underline: Number(run.underline ?? 0),
              ...(run.userVariable ? {documentField: run.userVariable} : {}),
              ...(run.fillin === undefined ? {} : {documentField: {name: "text-input", id: at, fixed: false, description: run.fillin}})};
            position += length;
          }
        }
        await content(bytes(), styles());
      }
      else if ("alignment" in part) {
        await append(`\\pard\\plain${part.paragraphFont ? `\\s${++storyStyle}` : ""}\\${part.alignment === "center" ? "qc" : part.alignment === "right" ? "qr" : part.alignment === "both" ? "qj" : part.alignment === "distribute" ? "qd" : "ql"}${part.before === undefined ? "" : `\\sb${Math.round(part.before * 20)}`}${part.after === undefined ? "" : `\\sa${Math.round(part.after * 20)}`}`);
        if (part.lineSpacing) await append(`\\sl${part.lineSpacing.rule === "exact" ? -part.lineSpacing.line : part.lineSpacing.line}\\slmult${part.lineSpacing.rule === "auto" ? 1 : 0}`);
        for (const stop of part.tabStops ?? []) await append(`${stop.leader === "dot" ? "\\tldot" : stop.leader === "underscore" ? "\\tlul" : ""}${stop.alignment === "decimal" ? "\\tqdec" : stop.alignment === "right" ? "\\tqr" : stop.alignment === "center" ? "\\tqc" : ""}\\tx${Math.round(stop.position * 20)}`);
        await append(" ");
      }
      else if ("text" in part || "field" in part) {
        // RTF applies automatic script scaling to the original font size.
        // Story display sizes are already reduced and can be fractional.
        let properties = `\\plain\\kerning${part.autoKerning ? 1 : 0}\\cf${part.color ? await colors.get(BigInt(parseInt(part.color, 16))) : 0}${part.highlight ? `\\highlight${await colors.get(0xffff00n)}` : ""}${part.bold ? "\\b" : ""}${part.italic ? "\\i" : ""}${part.underline ? "\\ul" : ""}${part.strike ? "\\strike" : ""}${part.caps ? "\\caps" : ""}${part.smallCaps ? "\\scaps" : ""}${part.shadow ? "\\shad" : ""}${part.imprint ? "\\impr" : ""}${part.emboss ? "\\embo" : ""}${part.outline ? "\\outl" : ""}${part.sourceFontFamily ? `\\f${await fontId(part.sourceFontFamily)}` : ""}\\fs${(part.escapementSize ?? part.size ?? defaultSize) * 2}${part.escapementSize ? (part.baselineRise ?? 0) > 0 ? "\\super" : "\\sub" : ""}${part.characterSpacing === undefined ? "" : `\\expndtw${part.characterSpacing}`}${part.horizontalScale === undefined ? "" : `\\charscalex${part.horizontalScale}`}`;
        if (part.position) properties += `{\\*\\updnprop10000}\\${part.position > 0 ? "up" : "dn"}${Math.abs(part.position)}`;
        if ("text" in part && (part.pageReference || part.bookmarkReference || part.styleReference || part.conditional || part.mergefield || part.custom || part.sequence || part.formula !== undefined)) {
          let instruction = part.mergefield ? `MERGEFIELD "${part.mergefield.replaceAll('"', '\\"')}"` : "";
          if (part.bookmarkReference) instruction = `REF ${part.bookmarkReference} \\h`;
          if (part.pageReference) instruction = `PAGEREF ${part.pageReference} \\h`;
          if (part.styleReference) instruction = `STYLEREF "${part.styleReference.replaceAll('"', '\\"')}"`;
          if (part.sequence) instruction = part.formulaFromCache && part.numberFormat === undefined
            ? `SEQ ${part.sequence}` : sequenceInstruction(part.sequence, part.numberFormat);
          else if (part.formula !== undefined) instruction = `=${part.formula.trim()}`;
          if (part.custom) instruction = `DOCPROPERTY "${part.custom.property.replaceAll('"', '\\"')}"`;
          if (part.conditional) {
            const {condition, whenTrue, whenFalse} = part.conditional;
            instruction = `IF ${condition} "${whenTrue.replaceAll('"', '\\"')}" "${whenFalse.replaceAll('"', '\\"')}"`;
          }
          // Custom-property RTF caches stay locked even when their ODT fields are live.
          // Empty AutoNr results need their resolved style on the outer field.
          await append(`{\\field${part.custom ? "\\fldlock" : ""}${part.formulaFromCache ? properties : ""}{\\*\\fldinst ${escape(instruction)}}{\\fldrslt `);
        }
        await append(`{${properties} `);
        await append("field" in part ? `{\\field{\\*\\fldinst ${part.field}${part.pageFieldFormat === "decimal" ? " \\\\* ARABIC" : part.numberFormat ? ` \\\\* ${part.numberFormat}` : ""}}{\\fldrslt ${part.numberFormat === "ROMAN" ? "I" : part.numberFormat === "roman" ? "i" : part.numberFormat === "alphabetic" ? "a" : part.numberFormat === "ALPHABETIC" ? "A" : "1"}}}` : part.formulaFromCache ? "" : part.text.split("\n").map(text => escape(text)).join("\\par\n"));
        await append("text" in part && (part.pageReference || part.bookmarkReference || part.styleReference || part.conditional || part.mergefield || part.custom || part.sequence || part.formula !== undefined) ? "}}}" : "}");
      }
    }
    if (storyHref) await append("}}");
    await append("}\n");
  }
  if (!snapshot.count) await append("\\pard\\plain\\par\n");
  for (let block = 0; block < snapshot.count; block++) {
    signal.throwIfAborted();
    if (await document.endnoteSeparator(snapshot, block) !== undefined) continue;
    bodyBlock = block;
    const startsSection = await section(block);
    const image = await document.image(snapshot, block);
    if (image) {
      if (image.pagePosition || image.rotation || image.flipVertical)
        throw new Error("Unsupported DOCX-to-RTF positioned or transformed image");
      const header = await storage.read(image.position, Math.min(24, image.size));
      let width: number, height: number, format: string;
      if (header[0] === 255 && header[1] === 216) {
        const end = await storage.read(image.position + image.size - 2, 2);
        if (end[0] !== 255 || end[1] !== 217) throw new Error("Truncated DOCX-to-RTF JPEG");
        const decoded = await decodeJpegToStorage({size: image.size, read: (offset, length) => storage.read(image.position + offset, length)}, storage, signal);
        width = decoded.width; height = decoded.height; format = "jpegblip";
      } else {
        if (header.length !== 24 || ![137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82].every((byte, at) => header[at] === byte))
          throw new Error("Unsupported DOCX-to-RTF image format: expected PNG or JPEG");
        const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
        width = view.getUint32(16); height = view.getUint32(20); format = "pngblip";
        if (!width || !height) throw new Error("Invalid DOCX-to-RTF PNG dimensions");
      }
      const alignment = await document.alignment(snapshot, block);
      const spacing = await document.paragraphSpacing(snapshot, block);
      await append(`{\\pard\\plain\\s${await nextParagraphStyle()}\\${alignment === "center" ? "qc" : alignment === "right" ? "qr" : alignment === "both" ? "qj" : "ql"}${spacing.before === undefined ? "" : `\\sb${Math.round(spacing.before * 20)}`}${spacing.after === undefined ? "" : `\\sa${Math.round(spacing.after * 20)}`}`);
      const lineSpacing = await document.lineSpacing(snapshot, block);
      if (lineSpacing) await append(`\\sl${lineSpacing.rule === "exact" ? -lineSpacing.line : lineSpacing.line}\\slmult${lineSpacing.rule === "auto" ? 1 : 0}`);
      let goalWidth = Math.round(image.width * 20), goalHeight = Math.round(image.height * 20), crop = "";
      if (image.crop?.some(edge => edge !== 0)) {
        // RTF crops the unscaled image in twips, then scales the visible region.
        // Use the 96-dpi bitmap size, matching Writer's picture export.
        goalWidth = width * 15; goalHeight = height * 15;
        const [left, top, right, bottom] = image.crop;
        crop = `\\piccropl${Math.round(goalWidth * left / 100000)}\\piccropr${Math.round(goalWidth * right / 100000)}\\piccropt${Math.round(goalHeight * top / 100000)}\\piccropb${Math.round(goalHeight * bottom / 100000)}`;
        crop += `\\picscalex${Math.trunc(image.width * 20 * 100 / (goalWidth * (1 - (left + right) / 100000)))}\\picscaley${Math.trunc(image.height * 20 * 100 / (goalHeight * (1 - (top + bottom) / 100000)))}`;
      }
      await append(` {\\pict\\${format}\\picw${width}\\pich${height}\\picwgoal${goalWidth}\\pichgoal${goalHeight}${crop} `);
      if (image.flipHorizontal) await append("{\\*\\picprop{\\sp{\\sn fFlipH}{\\sv 1}}}");
      for (let offset = 0; offset < image.size; offset += 4096) {
        signal.throwIfAborted();
        const bytes = await storage.read(image.position + offset, Math.min(4096, image.size - offset));
        let hex = "";
        for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
        await append(hex);
        await yieldTurn(signal);
      }
      await append("}\\par}\n");
      continue;
    }
    const pageBreak = await document.pageBreak(snapshot, block);
    if (pageBreak) {
      // The section control already advances to the incoming section's first page.
      if (!startsSection || pageBreak !== "before") await append("\\page\n");
      continue;
    }
    const table = await document.table(snapshot, block);
    if (table) {
      for (let row = 0; row < table.rows; row++) {
        const left = table.indent ?? 0;
        await append(`{\\trowd\\trleft${Math.round(left * 20)}`);
        const cells = await table.cells(row);
        let edge = 0, width = left;
        for (let column = 0; column < cells; column++) {
          const end = edge + await table.colSpan!(row, column);
          for (; edge < end; edge++) width += table.columnWidths?.[edge] ?? 108;
          const padding = await table.vertical!(row, column);
          // Writer reopens clpadt as left; retain its compatibility mapping.
          await append(`\\clpadft3\\clpadt${Math.round((padding?.left ?? 5.4) * 20)}\\clpadfr3\\clpadr${Math.round((padding?.right ?? 5.4) * 20)}\\cellx${Math.round(width * 20)}`);
        }
        for (let column = 0; column < cells; column++) {
          await append("{");
          let first = true;
          for await (const paragraph of table.sourceParagraphs!(row, column)) {
            if (!first) await append("\\par\n");
            first = false;
            await append(`\\pard\\plain\\kerning0\\s${await nextParagraphStyle()}\\intbl\\${paragraph.alignment === "center" ? "qc" : paragraph.alignment === "right" ? "qr" : paragraph.alignment === "both" ? "qj" : "ql"}${paragraph.before === undefined ? "" : `\\sb${Math.round(paragraph.before * 20)}`}${paragraph.after === undefined ? "" : `\\sa${Math.round(paragraph.after * 20)}`}`);
            const {lineSpacing} = paragraph;
            if (lineSpacing) await append(`\\sl${lineSpacing.rule === "exact" ? -lineSpacing.line : lineSpacing.line}\\slmult${lineSpacing.rule === "auto" ? 1 : 0}`);
            if (paragraph.sourceFontFamily) await append(`\\f${await fontId(paragraph.sourceFontFamily)}`);
            await append(`\\fs${(paragraph.size ?? defaultSize) * 2}`);
            await append(" ");
            await content(paragraph.text, paragraph.styles);
          }
          if (first) await append("\\pard\\plain\\intbl ");
          await append("\\cell}");
        }
        await append("\\row}\n");
      }
    } else {
      const alignment = await document.alignment(snapshot, block);
      const spacing = await document.paragraphSpacing(snapshot, block);
      await append(`{\\pard\\plain\\kerning0\\s${await nextParagraphStyle()}\\${alignment === "center" ? "qc" : alignment === "right" ? "qr" : alignment === "both" ? "qj" : alignment === "distribute" ? "qd" : "ql"}${spacing.before === undefined ? "" : `\\sb${Math.round(spacing.before * 20)}`}${spacing.after === undefined ? "" : `\\sa${Math.round(spacing.after * 20)}`}`);
      const lineSpacing = await document.lineSpacing(snapshot, block);
      if (lineSpacing) await append(`\\sl${lineSpacing.rule === "exact" ? -lineSpacing.line : lineSpacing.line}\\slmult${lineSpacing.rule === "auto" ? 1 : 0}`);
      const textAlignment = await document.textAlignment(snapshot, block);
      if (textAlignment) await append(`\\${{auto: "faauto", top: "fahang", center: "facenter", baseline: "faroman", bottom: "favar"}[textAlignment]}`);
      const font = await document.paragraphFont(snapshot, block);
      if (font.sourceFontFamily) await append(`\\f${await fontId(font.sourceFontFamily)}`);
      await append(`\\fs${(font.size ?? defaultSize) * 2}`);
      const indent = await document.indent(snapshot, block);
      if (indent && (indent.left || indent.right || indent.firstLine))
        await append(`\\li${Math.round(indent.left * 20)}\\ri${Math.round((indent.right ?? 0) * 20)}\\fi${Math.round(indent.firstLine * 20)}`);
      for (const stop of await document.tabStops(snapshot, block))
        if (stop.alignment === "left") await append(`\\tx${Math.round(stop.position * 20)}`);
      await append(" ");
      await content(document.streamBlock(snapshot, block), document.styles(snapshot, block), await document.footnotes(snapshot, block), document.docxComments?.marks(snapshot.firstBlock + block), document.bookmarkRanges?.(snapshot, block));
      await append("\\par}\n");
    }
  }
  await append("}\n");
  const body = await output.finish();
  output = new RetainedSpans(storage, signal);
  await output.add(header);
  // Field caches can synthesize missing declarations; emit the complete table
  // in the header after streaming the body, without retaining it in memory.
  await declarations();
  await output.add(body);
  return output.finish();
}
