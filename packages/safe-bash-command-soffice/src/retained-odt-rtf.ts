import {rtfLanguageId} from "./rtf-languages.js";
import { writeRtfComment } from "./retained-rtf-comments.js";
import {docxPageNumberFormats} from "./docx-page-size.js";
import type { FootnoteLine } from "./docx-footnotes.js";
import { rtfNoteParagraphs } from "./retained-rtf-notes.js";
import { odtExportLineSpacing } from "./retained-odt-spacing.js";
import { decodeJpegToStorage } from "@poe-code/image-ast";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { RetainedTextBlocks, RetainedImage, RetainedTable } from "./retained-blocks.js";
import type { DocxFontFamily } from "./docx-run-font.js";
import { odtFontFamily } from "./retained-odt-families.js";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import { retainOdtText } from "./retained-odt.js";
import { RetainedSpans } from "./retained-spans.js";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";

const bodyFonts: readonly {family: DocxFontFamily; name: string}[] = [
  {family: "Helvetica", name: "Arial"},
  {family: "Times-Roman", name: "Times New Roman"},
  {family: "Courier", name: "Courier New"},
  {family: "Caladea", name: "Cambria"},
  {family: "Carlito", name: "Calibri"}
];

/** Stream Writer paragraphs and run properties from the existing bounded ODT reader. */
export async function retainOdtRtf(storage: PagedStorage, source: SofficeSnapshot, context: RetainedSofficeContext): Promise<SofficeSnapshot> {
  const { signal } = context, document = new RetainedOfficeBlocks(storage, signal);
  document.authoredOdtTabStops = true;
  await retainOdtText(storage, source, context, {blocks: document, bodyFontSize: 12});
  const output = new RetainedSpans(storage, signal), encoder = new TextEncoder(), snapshot = document.snapshot();
  const append = async (value: string, target = output) => {
    const bytes = encoder.encode(value);
    for (let offset = 0; offset < bytes.length; offset += 16384) {
      signal.throwIfAborted();
      const part = bytes.subarray(offset, offset + 16384);
      await target.add({position: await storage.append(part), size: part.length});
    }
  };
  const escaped = async (value: string, instruction = false, target = output) => {
    let text = "";
    for (let at = 0; at < value.length; at++) {
      const code = value.charCodeAt(at), char = value[at]!;
      // A literal quote must not terminate the field operand; preserve it as a URI escape.
      text += instruction && char === '"' ? "%22" : "\\{}".includes(char) ? "\\" + char : char === "\n" ? "\\line " : char === "\t" ? "\\tab " : code >= 32 && code < 127 ? char : `\\u${code > 32767 ? code - 65536 : code}?`;
    }
    await append(text, target);
  };
  const picture = async (image: Pick<RetainedImage, "position" | "size" | "width" | "height" | "pagePosition">) => {
    if (image.pagePosition) throw new Error("Unsupported ODT-to-RTF positioned image");
    const header = await storage.read(image.position, Math.min(24, image.size));
    let width: number, height: number, format: string;
    if (header[0] === 255 && header[1] === 216) {
      const end = await storage.read(image.position + image.size - 2, 2);
      if (end[0] !== 255 || end[1] !== 217) throw new Error("Truncated ODT-to-RTF JPEG");
      const decoded = await decodeJpegToStorage({size: image.size, read: (offset, length) => storage.read(image.position + offset, length)}, storage, signal);
      width = decoded.width; height = decoded.height; format = "jpegblip";
    } else {
      if (header.length !== 24 || ![137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82].every((byte, at) => header[at] === byte))
        throw new Error("Unsupported ODT-to-RTF image format: expected PNG or JPEG");
      const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
      width = view.getUint32(16); height = view.getUint32(20); format = "pngblip";
      if (!width || !height) throw new Error("Invalid ODT-to-RTF PNG dimensions");
    }
    await append(`{\\pict\\${format}\\picw${width}\\pich${height}\\picwgoal${Math.round(image.width * 20)}\\pichgoal${Math.round(image.height * 20)} `);
    for (let offset = 0; offset < image.size; offset += 4096) {
      signal.throwIfAborted();
      const bytes = await storage.read(image.position + offset, Math.min(4096, image.size - offset));
      let hex = "";
      for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
      await append(hex);
      await yieldTurn(signal);
    }
    await append("}");
  };
  const styledText = async (bytes: AsyncIterable<Uint8Array>, styles: ReturnType<NonNullable<RetainedTextBlocks["styles"]>>, skip = 0, images?: ReturnType<NonNullable<RetainedTable["images"]>>, notes: FootnoteLine<unknown>[] = [], comments?: ReturnType<NonNullable<RetainedTextBlocks["comments"]>>) => {
    const bodies = notes.flatMap(note => typeof note === "string" || !note.content ? [] : [note.content]);
    let noteIndex = 0;
    const annotations = comments?.[Symbol.asyncIterator]();
    let nextComment = await annotations?.next();
    const pictures = images?.[Symbol.asyncIterator]();
    let nextPicture = await pictures?.next();
    const chunks = bytes[Symbol.asyncIterator](), decoder = new TextDecoder("utf-8", {ignoreBOM: true});
    let chunk: Uint8Array = new Uint8Array(0), offset = 0, position = 0;
    const text = async (end: number, target = output) => {
      while (position < end) {
        while (nextComment && !nextComment.done && nextComment.value.offset <= position) {
          await escaped(decoder.decode());
          await writeRtfComment(storage, signal, nextComment.value, append);
          nextComment = await annotations!.next();
        }
        while (nextPicture && !nextPicture.done && nextPicture.value.textOffset <= position) {
          await escaped(decoder.decode());
          await picture(nextPicture.value);
          nextPicture = await pictures!.next();
        }
        if (offset === chunk.length) {
          const next = await chunks.next();
          if (next.done) break;
          chunk = next.value; offset = 0;
          await yieldTurn(signal);
        }
        const count = Math.min(chunk.length - offset, end - position, nextComment && !nextComment.done ? nextComment.value.offset - position : Infinity, nextPicture && !nextPicture.done ? nextPicture.value.textOffset - position : Infinity);
        const omitted = Math.min(count, Math.max(0, skip - position));
        await escaped(decoder.decode(chunk.subarray(offset + omitted, offset + count), {stream: true}), false, target);
        offset += count; position += count;
      }
      await escaped(decoder.decode(), false, target);
    };
    type Run = typeof styles extends AsyncIterable<infer Run> ? Run : never;
    let ruby: {id: number; annotation: RetainedSpans; style: Run; base: boolean} | undefined;
    const properties = async (run: Run) => {
      await append(`{\\b${Number(run.bold)}\\i${Number(run.italic)}\\fs${Math.round((run.size ?? 12) * 2)}\\f${Math.max(0, bodyFonts.findIndex(font => font.family === (run.fontFamily ?? "Times-Roman")))} `);
      if (run.color) await append(`\\cf${await colors.get(BigInt(parseInt(run.color, 16)))} `);
      if (run.autoKerning !== undefined) await append(`\\kerning${Number(run.autoKerning)} `);
      const language = run.language && rtfLanguageId(run.language);
      if (language) await append(`\\lang${language} `);
      const languageAsian = run.languageAsian && rtfLanguageId(run.languageAsian);
      if (languageAsian) await append(`\\langfe${languageAsian} `);
      const languageComplex = run.languageComplex && rtfLanguageId(run.languageComplex);
      if (languageComplex) await append(`\\rtlch\\alang${languageComplex}\\ltrch\\loch `);
    };
    const finishRuby = async () => {
      if (!ruby) return;
      if (!ruby.base) throw new Error("Invalid ODT ruby: missing base text");
      await append(")}}{\\fldrslt {}}}}");
      ruby = undefined;
    };
    let uri: SofficeSnapshot | undefined;
    let formText = false;
    for await (const run of styles) {
      const start = Math.max(position, run.start), end = run.start + run.length;
      if (ruby && (ruby.id !== run.ruby?.id || start > position)) await finishRuby();
      if (run.formTextBoundary) {
        await text(start);
        if (uri) { await append("}}"); uri = undefined; }
        if (formText) { await append("}}"); formText = false; }
        if (run.formTextBoundary === "start") {
          await append("{\\field{\\*\\fldinst FORMTEXT}{\\fldrslt ");
          formText = true;
        }
        continue;
      }
      const dropdown = run.documentField?.name === "form-dropdown" ? run.documentField : undefined;
      if (end <= start && !dropdown) continue;
      if (uri && (start > position || uri.position !== run.uri?.position || uri.size !== run.uri.size)) {
        await append("}}"); uri = undefined;
      }
      await text(start);
      if (run.footnoteReference || run.endnote) {
        const note = run.endnote ?? bodies[noteIndex++];
        if (!note) throw new Error("Missing retained ODT note body");
        await append(`{\\super\\chftn{\\*\\footnote${run.endnote ? "\\ftnalt" : ""}\\chftn `);
        for await (const paragraph of rtfNoteParagraphs(storage, signal, note)) {
          await append(`{\\pard\\plain\\f${Math.max(0, bodyFonts.findIndex(font => font.family === odtFontFamily(paragraph.sourceFontFamily ?? "Times New Roman")))}\\fs${(paragraph.size || 12) * 2}\\${paragraph.alignment === 1 ? "qc" : paragraph.alignment === 2 ? "qr" : paragraph.alignment === 3 ? "qj" : "ql"}\\sb${paragraph.before ? paragraph.before - 1 : 0}\\sa${paragraph.after ? paragraph.after - 1 : 0}\\li${Math.round(paragraph.left * 20)}\\ri${Math.round(paragraph.right * 20)}\\fi${Math.round(paragraph.firstLine * 20)}`);
          if (paragraph.line) await append(`\\sl${paragraph.rule === 1 ? -paragraph.line : paragraph.line}\\slmult${paragraph.rule === 0 ? 1 : 0}`);
          await append(" ");
          await styledText(paragraph.text, paragraph.styles);
          await append("\\par}");
        }
        await append("}}");
        const previousSkip = skip;
        skip = end; await text(end); skip = previousSkip;
        continue;
      }
      if (run.ruby?.annotation) {
        ruby ??= {id: run.ruby.id, annotation: new RetainedSpans(storage, signal), style: run, base: false};
        // ODT import yields annotation first. Retain it in paged storage until
        // the base run supplies the field's insertion font and vertical offset.
        await text(end, ruby.annotation);
        continue;
      }
      if (run.ruby) {
        if (!ruby) throw new Error("Invalid ODT ruby: missing annotation text");
        if (!ruby.base) {
          ruby.base = true;
          await properties(run);
          await append("{\\field{\\*\\fldinst { ");
          const align = run.ruby.alignment;
          const jc = align === "center" ? 0 : align === "distributeLetter" ? 1 : align === "distributeSpace" ? 2 : align === "left" ? 3 : 4;
          const directive = align === "center" ? "" : align === "left" ? "\\al" : align === "right" ? "\\ar" : "\\ad";
          const font = ruby.style.sourceFontFamily ?? bodyFonts.find(font => font.family === ruby!.style.fontFamily)?.name ?? "Times New Roman";
          await escaped(`EQ \\* jc${jc} \\* "Font:${font}" \\* hps${Math.round((ruby.style.size ?? 6) * 2)} \\o${directive}(\\s\\up ${Math.round(run.size ?? 12) - 1}(`);
          await output.add(await ruby.annotation.finish());
          await append("),");
        }
        await text(end);
        continue;
      }
      if (dropdown) {
        await append("{\\field{\\*\\fldinst { FORMDROPDOWN {\\*\\formfield{\\fftype2\\ffhaslistbox1");
        if (dropdown.selected < dropdown.entries.size / 16) await append(`\\ffres${dropdown.selected}`);
        for (let offset = 0; offset < dropdown.entries.size; offset += 16) {
          await yieldTurn(signal);
          const bytes = await storage.read(dropdown.entries.position + offset, 16), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          const position = view.getFloat64(0), size = view.getFloat64(8), decoder = new TextDecoder("utf-8", {ignoreBOM: true});
          await append("{\\*\\ffl ");
          for (let at = 0; at < size; at += 16384) {
            await yieldTurn(signal);
            await escaped(decoder.decode(await storage.read(position + at, Math.min(16384, size - at)), {stream: true}));
          }
          await escaped(decoder.decode());
          await append("}");
        }
        await append("}}}}{\\fldrslt {}}}");
        continue;
      }
      if (run.image) {
        await picture(run.image);
        const previousSkip = skip;
        skip = end; await text(end); skip = previousSkip;
        continue;
      }
      if (run.uri && !uri) {
        uri = run.uri;
        await append('{\\field{\\*\\fldinst HYPERLINK "');
        const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
        for (let offset = 0; offset < uri.size; offset += 16384) {
          await yieldTurn(signal);
          await escaped(decoder.decode(await storage.read(uri.position + offset, Math.min(16384, uri.size - offset)), {stream: true}), true);
        }
        await escaped(decoder.decode(), true);
        await append('"}{\\fldrslt ');
      }

      if (run.pageField === "NUMPAGES") await append("{\\field{\\*\\fldinst NUMPAGES}{\\fldrslt ");
      await properties(run);
      if (run.pageField === "PAGE") {
        const format = run.pageFieldFormat === undefined ? "" : ["ARABIC", "roman", "ROMAN", "alphabetic", "ALPHABETIC"][docxPageNumberFormats.indexOf(run.pageFieldFormat)];
        await append(`{\\field{\\*\\fldinst PAGE${format ? ` \\\\* ${format}` : ""}}{\\fldrslt `);
      }
      if (run.bibliographyIdentifier) {
        await append('{\\field{\\*\\fldinst CITATION "');
        const identifier = run.bibliographyIdentifier, decoder = new TextDecoder("utf-8", {ignoreBOM: true});
        for (let offset = 0; offset < identifier.size; offset += 16384) {
          await yieldTurn(signal);
          await escaped(decoder.decode(await storage.read(identifier.position + offset, Math.min(16384, identifier.size - offset)), {stream: true}));
        }
        await escaped(decoder.decode());
        await append('"}{\\fldrslt ');
      }
      if (run.checkbox !== undefined) {
        await append("{\\field{\\*\\fldinst FORMCHECKBOX}{\\fldrslt }}");
        // The retained object occupies bytes in the text stream, not RTF text.
        const previousSkip = skip;
        skip = end; await text(end); skip = previousSkip;
      } else await text(end);
      if (run.bibliographyIdentifier) await append("}}");
      if (run.pageField === "PAGE") await append("}}");
      await append("}");
      if (run.pageField === "NUMPAGES") await append("}}");
    }
    await finishRuby();
    if (uri) await append("}}");
    if (formText) await append("}}");
    await text(Infinity);
    // Trailing ODT whitespace may be trimmed after its point was retained.
    while (nextComment && !nextComment.done) {
      await writeRtfComment(storage, signal, nextComment.value, append);
      nextComment = await annotations!.next();
    }
  };
  if (document.hasUnsupportedOdtTable) throw new Error("Unsupported ODT-to-RTF table structure");
  await append("{\\rtf1\\ansi\\ansicpg1252\\uc1\\deff1");
  // Writer exports authored intervals with deftab; an omitted ODT interval
  // keeps RTF's 36pt default instead of importing ODT's 2cm layout fallback.
  if (document.odtDefaultTabDistance !== undefined) {
    const twips = Math.round(document.odtDefaultTabDistance * 20);
    if (twips > 2147483647) throw new Error("ODT tab distance exceeds RTF range");
    await append(`\\deftab${twips}`);
  }
  await append("{\\fonttbl");
  for (const [id, font] of bodyFonts.entries()) await append(`{\\f${id} ${font.name};}`);
  // Each source style/level has one editable RTF list. Definitions and lookups
  // remain in caller storage, independent of the document's number of items.
  const lists = new IntegerTable(storage), listBlocks = new IntegerTable(storage);
  let listCount = 0;
  for (let block = 0; block < snapshot.count; block++) {
    await yieldTurn(signal);
    const list = await document.odtList(snapshot, block);
    if (!list?.bullet && !list?.numbering) continue;
    const key = list.bullet ? BigInt(list.bullet.style * 65 + list.bullet.level) * 2n : BigInt(list.numbering!.id) * 2n + 1n;
    if (await lists.get(key) !== undefined) continue;
    await lists.set(key, BigInt(++listCount));
    await listBlocks.set(BigInt(listCount), BigInt(block));
  }
  if (listCount) {
    for (let id = 1; id <= listCount; id++) {
      const list = (await document.odtList(snapshot, Number(await listBlocks.get(BigInt(id)))))!;
      if (!list.bullet && list.numbering?.font === undefined) continue;
      await append(`{\\f${id + bodyFonts.length - 1} `);
      await escaped(list.bullet?.font ?? list.numbering?.font ?? "Arial");
      await append(";}");
    }
    await append("}\n{\\*\\listtable");
    for (let id = 1; id <= listCount; id++) {
      await yieldTurn(signal);
      const list = (await document.odtList(snapshot, Number(await listBlocks.get(BigInt(id)))))!;
      if (list.numbering) {
        const number = list.numbering;
        if (number.level >= 9) throw new Error("Unsupported RTF list nesting: more than 9 levels");
        if (number.start > 2147483647) throw new Error("ODT list start exceeds RTF numbering range");
        const length = number.prefix.length + 1 + number.suffix.length;
        if (length > 255) throw new Error("ODT list label exceeds RTF numbering range");
        const hex = (value: number) => `\\'${value.toString(16).padStart(2, "0")}`;
        await append(`{\\list\\listtemplateid${id}`);
        for (let level = 0; level <= number.level; level++) {
          await append(`{\\listlevel\\levelnfc${number.format === "upperRoman" ? 1 : number.format === "lowerLetter" ? 4 : 0}\\leveljc0\\levelstartat${number.start}\\levelfollow${number.separator === "\t" ? 0 : number.separator === " " ? 1 : 2}{\\leveltext ${hex(length)}`);
          await escaped(number.prefix);
          await append(hex(level));
          await escaped(number.suffix);
          await append(`;}{\\levelnumbers${hex(number.prefix.length + 1)};}\\li${Math.round(list.indent.left * 20)}\\fi${Math.round(list.indent.firstLine * 20)}`);
          for (const stop of list.tabStops) await append(`\\tx${Math.round(stop.position * 20)}`);
          if (number.font !== undefined) await append(`\\f${id + bodyFonts.length - 1}`);
          if (number.size !== undefined) await append(`\\fs${Math.round(number.size * 2)}`);
          await append("}");
        }
        await append(`\\listid${id}}`);
        continue;
      }
      const bullet = list.bullet!, separator = list.label.slice(bullet.character.length);
      await append(`{\\list\\listtemplateid${id}\\listsimple1{\\listlevel\\levelnfc23\\levelnfcn23\\leveljc0\\leveljcn0\\levelfollow${separator === "\t" ? 0 : separator === " " ? 1 : 2}\\levelstartat1{\\leveltext\\'${bullet.character.length.toString(16).padStart(2, "0")}`);
      await escaped(bullet.character);
      await append(`;}{\\levelnumbers;}\\f${id + bodyFonts.length - 1}\\fi${Math.round(list.indent.firstLine * 20)}\\li${Math.round(list.indent.left * 20)}`);
      for (const stop of list.tabStops) await append(`\\tx${Math.round(stop.position * 20)}`);
      await append(`}\\listid${id}}`);
    }
    await append("}{\\*\\listoverridetable");
    for (let id = 1; id <= listCount; id++) {
      await yieldTurn(signal);
      await append(`{\\listoverride\\listid${id}\\listoverridecount0\\ls${id}}`);
    }
    await append("}\n");
  }
  if (!listCount) await append("}\n");
  // Color indices stay in paged storage, so the palette does not grow the JS heap.
  const colors = new IntegerTable(storage), header = document.stories?.header, footer = document.stories?.footer;
  let colorCount = 0, hasEndnotes = false;
  await append("{\\colortbl;");
  const palette = async (styles: AsyncIterable<{color?: string | undefined; endnote?: NonNullable<Exclude<FootnoteLine, string>["content"]> | undefined}> | Iterable<{color?: string | undefined}>) => {
    for await (const run of styles) {
      await yieldTurn(signal);
      if ("endnote" in run && run.endnote) {
        hasEndnotes = true;
        for await (const paragraph of rtfNoteParagraphs(storage, signal, run.endnote)) await palette(paragraph.styles);
      }
      if (!run.color) continue;
      const rgb = parseInt(run.color, 16);
      if (await colors.get(BigInt(rgb)) !== undefined) continue;
      await colors.set(BigInt(rgb), BigInt(++colorCount));
      await append(`\\red${rgb >> 16}\\green${rgb >> 8 & 255}\\blue${rgb & 255};`);
    }
  };
  for (let block = 0; block < snapshot.count; block++) {
    await yieldTurn(signal);
    for (const note of await document.footnotes(snapshot, block)) if (typeof note !== "string" && note.content)
      for await (const paragraph of rtfNoteParagraphs(storage, signal, note.content)) await palette(paragraph.styles);
    const table = await document.table(snapshot, block);
    if (table) {
      for (let row = 0; row < table.rows; row++) {
        const cells = await table.cells(row);
        for (let column = 0; column < cells; column++) await palette(table.styles!(row, column));
      }
    } else if (!await document.image(snapshot, block) && !await document.pageBreak(snapshot, block)) {
      await palette(document.styles(snapshot, block));
      await palette([await document.paragraphFont(snapshot, block)]);
    }
  }
  for (const story of [header, footer]) if (story) await palette(story.filter(part => "text" in part || "field" in part));
  await append("}\n");
  if (hasEndnotes) await append("\\fet2\\aftnrstcont\\aftnstart1\\aftnnrlc\n");
  // Writer inserts bibliography fields using their paragraph style, discarding
  // direct result formatting. Retain that inheritance context for citation paragraphs.
  const citationParagraphs = new IntegerTable(storage);
  let hasCitationStyles = false;
  for (let block = 0; block < snapshot.count; block++) {
    if (await document.table(snapshot, block) || await document.image(snapshot, block) || await document.pageBreak(snapshot, block)) continue;
    for await (const run of document.styles(snapshot, block)) {
      if (!run.bibliographyIdentifier) continue;
      const font = await document.paragraphFont(snapshot, block);
      if (!hasCitationStyles) { await append("{\\stylesheet"); hasCitationStyles = true; }
      await append(`{\\s${block + 1}\\f${Math.max(0, bodyFonts.findIndex(entry => entry.family === odtFontFamily(font.sourceFontFamily ?? "Times New Roman")))}\\fs${Math.round((font.size ?? 12) * 2)}\\b${Number(font.bold)}\\i${Number(font.italic)}\\cf${font.color ? await colors.get(BigInt(parseInt(font.color, 16))) ?? 0 : 0} CitationParagraph${block + 1};}`);
      await citationParagraphs.set(BigInt(block), BigInt(block + 1));
      break;
    }
  }
  if (hasCitationStyles) await append("}\n");
  const page = document.pageSize;
  await append(`\\sectd\\pgwsxn${Math.round(page.width * 20)}\\pghsxn${Math.round(page.height * 20)}${page.orientation === "landscape" ? "\\lndscpsxn" : ""}`);
  if (page.pageNumberFormat) await append(`\\${["pgndec", "pgnlcrm", "pgnucrm", "pgnlcltr", "pgnucltr"][docxPageNumberFormats.indexOf(page.pageNumberFormat)]}`);
  const headerMinHeight = header?.length ? document.stories?.headerMinHeight : undefined;
  const footerMinHeight = footer?.length ? document.stories?.footerMinHeight : undefined;
  const margins = page.margins;
  if (margins) for (const [side, control] of [["left", "l"], ["top", "t"], ["right", "r"], ["bottom", "b"]] as const) {
    await append(`\\marg${control}sxn${Math.round((margins[side] + (side === "top" ? headerMinHeight ?? 0 : side === "bottom" ? footerMinHeight ?? 0 : 0)) * 20)}`);
    // RTF measures the body and header from the page edge independently.
    // The importer can still grow the header beyond this minimum for tall text.
    if (side === "top" && headerMinHeight !== undefined) await append(`\\headery${Math.round(margins.top * 20)}`);
    // ODT's footer ends at the print-area bottom; RTF measures it from the page edge.
    if (side === "bottom" && footer?.length) await append(`\\footery${Math.round(margins.bottom * 20)}`);
  }
  await append("\n");
  for (const kind of ["header", "footer"] as const) {
    const story = document.stories?.[kind];
    if (!story?.length) continue;
    await append(`{\\${kind}\\pard\\plain\\f0\\fs22 `);
    let paragraphFont = "", currentFont = "";
    for (const part of story) {
      await yieldTurn(signal);
      if ("image" in part) {
        await picture({...part.image, width: part.width, height: part.height});
        continue;
      }
      if ("field" in part) {
        const format = part.pageFieldFormat === undefined ? "" : ["ARABIC", "roman", "ROMAN", "alphabetic", "ALPHABETIC"][docxPageNumberFormats.indexOf(part.pageFieldFormat)];
        await append(`{\\field\\f${Math.max(0, bodyFonts.findIndex(font => font.family === part.fontFamily))}\\b${Number(!!part.bold)}\\fs${Math.round((part.size ?? 11) * 2)}{\\*\\fldinst ${part.field}${format ? ` \\\\* ${format}` : ""}}{\\fldrslt\\i${Number(!!part.italic)}\\strike${Number(!!part.strike)}\\ul${Number(Boolean(part.underline))}\\cf${part.color ? await colors.get(BigInt(parseInt(part.color, 16))) : 0} 1}}`);
      }
      if ("alignment" in part) {
        const font = part.paragraphFont;
        paragraphFont = font ? `\\f${Math.max(0, bodyFonts.findIndex(entry => entry.family === odtFontFamily(font.sourceFontFamily ?? "Times New Roman")))} \\i${Number(!!font.italic)} \\b${Number(!!font.bold)} \\fs${Math.round((font.size ?? 12) * 2)} ` : "";
        await append("\\pard");
        if (part.before !== undefined) await append(`\\sb${Math.round(part.before * 20)}`);
        if (part.after !== undefined) await append(`\\sa${Math.round(part.after * 20)}`);
        const spacing = odtExportLineSpacing(part.lineSpacing, part.paragraphFont);
        if (spacing && spacing.rule !== "auto") await append(`\\sl${spacing.rule === "exact" ? -spacing.line : spacing.line}\\slmult0`);
        if (spacing?.rule === "auto") await append(`\\sl${spacing.line}\\slmult1`);
        await append(`\\li${Math.round((part.leftIndent ?? 0) * 20)}\\ri${Math.round((part.rightIndent ?? 0) * 20)}\\fi${Math.round((part.firstLineIndent ?? 0) * 20)}`);
        await append(`\\${part.alignment === "center" ? "qc" : part.alignment === "right" ? "qr" : "ql"} `);
        continue;
      }
      if (!("text" in part)) continue;
      if (part.paragraphEnd) {
        await append(`${currentFont === paragraphFont ? "" : paragraphFont}\\par`);
        currentFont = paragraphFont;
        continue;
      }
      await append(`\\strike${Number(!!part.strike)} `);
      currentFont = `\\f${Math.max(0, bodyFonts.findIndex(font => font.family === part.fontFamily))} \\i${Number(!!part.italic)} \\b${Number(!!part.bold)} \\fs${Math.round((part.size ?? 11) * 2)} `;
      await append(currentFont);
      await append(`\\cf${part.color ? await colors.get(BigInt(parseInt(part.color, 16))) : 0} `);
      await append(`\\ul${Number(Boolean(part.underline))} `);
      await escaped(part.text);
    }
    await append("}\n");
  }
  for (let block = 0; block < snapshot.count; block++) {
    signal.throwIfAborted();
    const table = await document.table(snapshot, block);
    if (table) {
      for (let row = 0; row < table.rows; row++) {
        const cells = await table.cells(row);
        await append("\\trowd\\trgaph0\\trleft0");
        let columns = 0, edge = 0, width = 0;
        for (let column = 0; column < cells; column++) columns += await table.colSpan!(row, column);
        // RTF represents a horizontal span as one cell ending at the last covered column.
        for (let column = 0; column < cells; column++) {
          const end = edge + await table.colSpan!(row, column);
          for (; edge < end; edge++) width += table.columnWidths?.[edge] ?? 468 / columns;
          const padding = await table.vertical!(row, column);
          // Writer's RTF importer uses the legacy swapped top/left cell controls.
          for (const [side, control] of [["left", "t"], ["top", "l"], ["right", "r"], ["bottom", "b"]] as const)
            await append(`\\clpadf${control}3\\clpad${control}${Math.round((padding?.[side] ?? 0) * 20)}`);
          await append(`\\cellx${Math.round(width * 20)}`);
        }
        await append("\n");
        for (let column = 0; column < cells; column++) {
          await append("{\\pard\\plain\\intbl\\f1\\fs24 ");
          await styledText(table.streamCell(row, column), table.styles!(row, column), 0, table.images!(row, column), [], table.comments?.(row, column));
          await append("\\cell}\n");
        }
        await append("\\row\n");
      }
      continue;
    }
    const image = await document.image(snapshot, block);
    if (image) {
      await append("{\\pard");
      await picture(image);
      await append("\\par}\n");
      continue;
    }
    const pageBreak = await document.pageBreak(snapshot, block);
    if (pageBreak) { await append("\\page\n"); continue; }
    const alignment = await document.alignment(snapshot, block);
    const list = await document.odtList(snapshot, block);
    const font = list?.bullet || list?.numbering ? undefined : await document.paragraphFont(snapshot, block);
    await append(`{\\pard\\plain\\f${Math.max(0, bodyFonts.findIndex(entry => entry.family === odtFontFamily(font?.sourceFontFamily ?? "Times New Roman")))}\\fs${Math.round((font?.size ?? 12) * 2)}\\${alignment === "center" ? "qc" : alignment === "right" ? "qr" : alignment === "both" ? "qj" : alignment === "distribute" ? "qd" : "ql"} `);
    const textAlignment = await document.textAlignment(snapshot, block);
    if (textAlignment) await append(`\\${{auto: "faauto", top: "fahang", center: "facenter", baseline: "faroman", bottom: "favar"}[textAlignment]} `);
    const citationStyle = await citationParagraphs.get(BigInt(block));
    if (citationStyle !== undefined) await append(`\\s${citationStyle} `);
    if (font?.rtfBold) await append("\\b1 ");
    if (font?.rtfItalic) await append("\\i1 ");
    const line = await document.lineSpacing(snapshot, block);
    const spacing = odtExportLineSpacing(line, line?.rule === "leading" ? await document.paragraphFont(snapshot, block) : undefined);
    if (spacing && spacing.rule !== "auto") await append(`\\sl${spacing.rule === "exact" ? -spacing.line : spacing.line}\\slmult0 `);
    if (spacing?.rule === "auto") await append(`\\sl${spacing.line}\\slmult1 `);
    if (list?.bullet || list?.numbering) {
      const key = list.bullet ? BigInt(list.bullet.style * 65 + list.bullet.level) * 2n : BigInt(list.numbering!.id) * 2n + 1n;
      const id = await lists.get(key);
      await append(`\\ls${id}\\ilvl${list.numbering?.level ?? 0}\\li${Math.round(list.indent.left * 20)}\\fi${Math.round(list.indent.firstLine * 20)}`);
      for (const stop of list.tabStops) await append(`\\tx${Math.round(stop.position * 20)}`);
      await append(" ");
      if (list.numbering) {
        await append("{\\listtext");
        if (list.numbering.font !== undefined) await append(`\\f${Number(id) + bodyFonts.length - 1}`);
        if (list.numbering.size !== undefined) await append(`\\fs${Math.round(list.numbering.size * 2)}`);
        await append(" ");
        await escaped(list.label);
        await append("}");
      }
    }
    if (!list?.bullet && !list?.numbering) {
      const {before, after} = await document.paragraphSpacing(snapshot, block);
      if (before !== undefined) await append(`\\sb${Math.round(before * 20)} `);
      if (after !== undefined) await append(`\\sa${Math.round(after * 20)} `);
      for (const stop of await document.tabStops(snapshot, block)) {
        if (stop.alignment === "left" || stop.alignment === "right" || stop.alignment === "center" || stop.alignment === "decimal")
          await append(`${stop.alignment === "center" ? "\\tqc" : stop.alignment === "right" ? "\\tqr" : stop.alignment === "decimal" ? "\\tqdec" : ""}${stop.leader === "dot" ? "\\tldot" : stop.leader === "hyphen" ? "\\tlth" : stop.leader === "underscore" ? "\\tlul" : ""}\\tx${Math.round(stop.position * 20)} `);
      }
      const indent = await document.indent(snapshot, block);
      if (indent) await append(`\\li${Math.round(indent.left * 20)}\\ri${Math.round((indent.right ?? 0) * 20)}\\fi${Math.round(indent.firstLine * 20)} `);
    }
    await styledText(document.streamBlock(snapshot, block), document.styles(snapshot, block), list?.bullet || list?.numbering ? encoder.encode(list.label).length : 0, undefined, await document.footnotes(snapshot, block), document.comments?.(snapshot, block));
    await append("\\par}\n");
  }
  await append("}\n");
  return output.finish();
}
