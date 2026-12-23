import type {PagedStorage} from "@poe-code/safe-fs/storage";
import type {DocxNoteTable} from "./retained-docx-note-tables.js";
import {docxFontHeight, docxParagraphAscent} from "./docx-font-height.js";
import {docxFontFamilies} from "./docx-run-font.js";
import type {SofficeSnapshot} from "./retained-input.js";
import type {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import {RetainedSpans} from "./retained-spans.js";

/** Feed the existing table renderer, retaining text, paragraph metrics and styles. */
export class RetainedEndnoteTable {
  private row = 0;
  private paragraphs: RetainedSpans;
  private layout: RetainedSpans;
  private text: RetainedSpans;
  constructor(private readonly table: DocxNoteTable, private readonly storage: PagedStorage, private readonly signal: AbortSignal, private readonly blocks: RetainedOfficeBlocks) {
    this.paragraphs = new RetainedSpans(storage, signal);
    this.layout = new RetainedSpans(storage, signal);
    this.text = new RetainedSpans(storage, signal);
    blocks.beginTable();
  }
  async paragraph(span: SofficeSnapshot, styles: SofficeSnapshot | undefined, trim: number, properties: Uint8Array): Promise<void> {
    this.signal.throwIfAborted();
    const note = new DataView(properties.buffer, properties.byteOffset, properties.byteLength);
    const font = note.getBigUint64(72), size = Number((font >> 5n) & 2047n) / 2 || 11;
    const family = docxFontFamilies[properties[80]! - 1], bold = Boolean(font & 2n), italic = Boolean(font & 4n);
    const record = new Uint8Array(232), view = new DataView(record.buffer);
    [span.position, span.size, styles?.position ?? 0, styles?.size ?? 0, note.getFloat64(32), note.getFloat64(16), note.getFloat64(24), note.getFloat64(0), note.getFloat64(8), size, note.getFloat64(88), note.getFloat64(96),
      docxFontHeight(size, bold, italic, family), properties[81]!, docxParagraphAscent(size, bold, italic, family), docxFontHeight(size, bold, italic, family), note.getFloat64(64)].forEach((value, index) => view.setFloat64(index * 8, value));
    await this.paragraphs.add({position: await this.storage.append(record), size: record.length});
    const layout = new Uint8Array(96), geometry = new DataView(layout.buffer);
    [0, 0, span.position, span.size, styles?.position ?? 0, styles?.size ?? 0, trim, 1, note.getFloat64(32), 5.4 + note.getFloat64(40), 5.4 + note.getFloat64(56), note.getFloat64(48)].forEach((value, index) => geometry.setFloat64(index * 8, value));
    await this.layout.add({position: await this.storage.append(layout), size: layout.length});
    await this.text.add(span);
  }
  async endCell(): Promise<void> {
    const top = this.table.borders[this.row ? "insideH" : "top"]?.width ?? 0;
    await this.blocks.setCellParagraphs(await this.paragraphs.finish());
    await this.blocks.cell(await this.text.finish(), false, true, undefined, undefined, await this.layout.finish(), {left: 5.4, right: 5.4, top, bottom: 0, paddingTop: 0});
    this.paragraphs = new RetainedSpans(this.storage, this.signal);
    this.layout = new RetainedSpans(this.storage, this.signal);
    this.text = new RetainedSpans(this.storage, this.signal);
  }
  async endRow(): Promise<void> {
    await this.blocks.endRow(undefined, false, undefined, undefined, this.table.borders[this.row ? "insideH" : "top"]?.width ?? 0, 0);
    this.row++;
  }
  async finish(): Promise<void> {
    const block = this.blocks.snapshot().count;
    await this.blocks.endTable(false, undefined, this.table.widths, this.table.borders);
    await this.blocks.setEndnoteSeparator(block, 0);
  }
}
