import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import { RetainedSpans } from "./retained-spans.js";
import type { SofficeSnapshot } from "./retained-input.js";

export interface RetainedComment {
  offset: number;
  contents: SofficeSnapshot;
  paragraphs?: SofficeSnapshot;
  author: SofficeSnapshot;
  date: SofficeSnapshot;
}

export interface RetainedCommentMark extends RetainedComment {
  id: number;
  kind: "start" | "end" | "point";
  initials: SofficeSnapshot;
  paragraphs: SofficeSnapshot;
}

/** Comment payloads and endpoint lists remain in the caller's paged storage. */
export class RetainedDocxComments {
  private readonly definitions: SpanMap;
  private readonly rangeEnds: SpanMap;
  private readonly blocks: IntegerTable;
  constructor(private readonly storage: PagedStorage, private readonly signal: AbortSignal) {
    this.definitions = new SpanMap(storage, signal);
    this.rangeEnds = new SpanMap(storage, signal);
    this.blocks = new IntegerTable(storage);
  }
  private async retain(source: AsyncIterable<Uint8Array>): Promise<SofficeSnapshot> {
    const position = this.storage.allocate(0); let size = 0;
    for await (const bytes of source) { this.signal.throwIfAborted(); await this.storage.append(bytes); size += bytes.length; }
    return {position, size};
  }
  private async attribute(xml: OfficeXml, element: OfficeElement, name: string) {
    const value = await xml.attribute(element, name);
    return value ? this.retain(xml.xml.value(value, true)) : {position: 0, size: 0};
  }
  async import(xml: OfficeXml, document: OfficeXml): Promise<void> {
    for await (const end of document.elements(0, document.count, ["commentRangeEnd"], true))
      await this.rangeEnds.set(await this.attribute(document, end, "id"), {position: 0, size: 1});
    let id = 0;
    for await (const comment of xml.elements(0, xml.count, ["comment"])) {
      const parts = new RetainedSpans(this.storage, this.signal), paragraphs = new RetainedSpans(this.storage, this.signal);
      let first = true;
      for await (const paragraph of xml.elements(comment.open + 1, comment.end, ["p"], true)) {
        if (!first) await parts.add(await this.retain((async function* () { yield Uint8Array.of(10); })()));
        first = false;
        const start = parts.count;
        for await (const item of xml.elements(paragraph.open + 1, paragraph.end, ["t", "tab", "br", "cr"], true)) {
          const name = await xml.name(item.name);
          if (name === "t") await parts.add(await this.retain(xml.xml.value(item.body)));
          else await parts.add(await this.retain((async function* () { yield Uint8Array.of(name === "tab" ? 9 : 10); })()));
        }
        const span = await parts.finish(start), record = new Uint8Array(16), view = new DataView(record.buffer);
        view.setFloat64(0, span.position); view.setFloat64(8, span.size);
        await paragraphs.add({position: await this.storage.append(record), size: 16});
      }
      const contents = await parts.finish(), author = await this.attribute(xml, comment, "author");
      let date = await this.attribute(xml, comment, "date");
      if (date.size && date.size <= 64) {
        const value = new Date(new TextDecoder().decode(await this.storage.read(date.position, date.size)));
        if (Number.isFinite(value.getTime())) {
          const iso = value.toISOString();
          const formatted = new TextEncoder().encode(`D:${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`);
          date = {position: this.storage.allocate(formatted.length), size: formatted.length};
          await this.storage.write(date.position, formatted);
        }
      }
      const initials = await this.attribute(xml, comment, "initials"), paragraphSpans = await paragraphs.finish();
      const bytes = new Uint8Array(88), view = new DataView(bytes.buffer);
      [contents.position, contents.size, author.position, author.size, date.position, date.size,
        initials.position, initials.size, paragraphSpans.position, paragraphSpans.size, id++].forEach((value, i) => view.setFloat64(i * 8, value));
      const position = await this.storage.append(bytes);
      await this.definitions.set(await this.attribute(xml, comment, "id"), {position, size: 88});
    }
  }
  async endpoint(xml: OfficeXml, element: OfficeElement, offset: number, target: RetainedSpans): Promise<void> {
    const id = await this.attribute(xml, element, "id");
    const name = await xml.name(element.name);
    if (name === "commentReference" && await this.rangeEnds.get(id)) return;
    const definition = await this.definitions.get(id);
    if (!definition) return;
    const bytes = new Uint8Array(104), view = new DataView(bytes.buffer);
    view.setFloat64(0, offset);
    bytes.set(await this.storage.read(definition.position, 88), 8);
    view.setFloat64(96, name === "commentRangeStart" ? 1 : name === "commentRangeEnd" ? 2 : 0);
    const position = await this.storage.append(bytes);
    await target.add({position, size: 104});
  }
  async attach(block: number, points: SofficeSnapshot, shift: number, length: number): Promise<void> {
    for (const [i, value] of [points.position, points.size, shift * 2 >= 0 ? shift * 2 : -shift * 2 - 1, length].entries())
      await this.blocks.set(BigInt(block * 4 + i), BigInt(value));
  }
  async *read(block: number): AsyncGenerator<RetainedComment> {
    for await (const mark of this.marks(block)) if (mark.kind !== "start") yield mark;
  }
  async *marks(block: number): AsyncGenerator<RetainedCommentMark> {
    const position = Number(await this.blocks.get(BigInt(block * 4))), size = Number(await this.blocks.get(BigInt(block * 4 + 1)));
    const encodedShift = Number(await this.blocks.get(BigInt(block * 4 + 2))), shift = encodedShift % 2 ? -(encodedShift + 1) / 2 : encodedShift / 2, length = Number(await this.blocks.get(BigInt(block * 4 + 3)));
    for (let offset = 0; offset < size; offset += 104) {
      this.signal.throwIfAborted();
      const bytes = await this.storage.read(position + offset, 104), view = new DataView(bytes.buffer, bytes.byteOffset, 104);
      yield {id: view.getFloat64(88), kind: view.getFloat64(96) === 1 ? "start" : view.getFloat64(96) === 2 ? "end" : "point",
        initials: {position: view.getFloat64(56), size: view.getFloat64(64)}, paragraphs: {position: view.getFloat64(72), size: view.getFloat64(80)}, offset: Math.max(0, Math.min(length, view.getFloat64(0) + shift)), contents: {position: view.getFloat64(8), size: view.getFloat64(16)}, author: {position: view.getFloat64(24), size: view.getFloat64(32)}, date: {position: view.getFloat64(40), size: view.getFloat64(48)}};
    }
  }
}

export async function* readDocxCommentPoints(storage: PagedStorage, signal: AbortSignal, points: SofficeSnapshot, shift: number, length: number): AsyncGenerator<RetainedComment> {
  for (let offset = 0; offset < points.size; offset += 104) {
    signal.throwIfAborted();
    const bytes = await storage.read(points.position + offset, 104), view = new DataView(bytes.buffer, bytes.byteOffset, 104);
    if (view.getFloat64(96) === 1) continue;
    yield {offset: Math.max(0, Math.min(length, view.getFloat64(0) + shift)), contents: {position: view.getFloat64(8), size: view.getFloat64(16)}, author: {position: view.getFloat64(24), size: view.getFloat64(32)}, date: {position: view.getFloat64(40), size: view.getFloat64(48)}};
  }
}
