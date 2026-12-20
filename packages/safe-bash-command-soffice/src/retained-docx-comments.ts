import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import { RetainedSpans } from "./retained-spans.js";
import type { SofficeSnapshot } from "./retained-input.js";

export interface RetainedComment {
  offset: number;
  contents: SofficeSnapshot;
  author: SofficeSnapshot;
  date: SofficeSnapshot;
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
    for await (const comment of xml.elements(0, xml.count, ["comment"])) {
      const parts = new RetainedSpans(this.storage, this.signal);
      let first = true;
      for await (const paragraph of xml.elements(comment.open + 1, comment.end, ["p"])) {
        if (!first) await parts.add(await this.retain((async function* () { yield Uint8Array.of(10); })()));
        first = false;
        for await (const item of xml.elements(paragraph.open + 1, paragraph.end, ["t", "tab", "br", "cr"], true)) {
          const name = await xml.name(item.name);
          if (name === "t") await parts.add(await this.retain(xml.xml.value(item.body)));
          else await parts.add(await this.retain((async function* () { yield Uint8Array.of(name === "tab" ? 9 : 10); })()));
        }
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
      const bytes = new Uint8Array(48), view = new DataView(bytes.buffer);
      [contents.position, contents.size, author.position, author.size, date.position, date.size].forEach((value, i) => view.setFloat64(i * 8, value));
      const position = this.storage.allocate(48); await this.storage.write(position, bytes);
      await this.definitions.set(await this.attribute(xml, comment, "id"), {position, size: 48});
    }
  }
  async endpoint(xml: OfficeXml, element: OfficeElement, offset: number, target: RetainedSpans): Promise<void> {
    const id = await this.attribute(xml, element, "id");
    if (await xml.name(element.name) === "commentReference" && await this.rangeEnds.get(id)) return;
    const definition = await this.definitions.get(id);
    if (!definition) return;
    const bytes = new Uint8Array(56);
    new DataView(bytes.buffer).setFloat64(0, offset);
    bytes.set(await this.storage.read(definition.position, 48), 8);
    const position = this.storage.allocate(56); await this.storage.write(position, bytes);
    await target.add({position, size: 56});
  }
  async attach(block: number, points: SofficeSnapshot, shift: number, length: number): Promise<void> {
    for (const [i, value] of [points.position, points.size, shift * 2 >= 0 ? shift * 2 : -shift * 2 - 1, length].entries())
      await this.blocks.set(BigInt(block * 4 + i), BigInt(value));
  }
  async *read(block: number): AsyncGenerator<RetainedComment> {
    const position = Number(await this.blocks.get(BigInt(block * 4))), size = Number(await this.blocks.get(BigInt(block * 4 + 1)));
    const encodedShift = Number(await this.blocks.get(BigInt(block * 4 + 2))), shift = encodedShift % 2 ? -(encodedShift + 1) / 2 : encodedShift / 2, length = Number(await this.blocks.get(BigInt(block * 4 + 3)));
    yield* readDocxCommentPoints(this.storage, this.signal, {position, size}, shift, length);
  }
}

export async function* readDocxCommentPoints(storage: PagedStorage, signal: AbortSignal, points: SofficeSnapshot, shift: number, length: number): AsyncGenerator<RetainedComment> {
  for (let offset = 0; offset < points.size; offset += 56) {
    signal.throwIfAborted();
    const bytes = await storage.read(points.position + offset, 56), view = new DataView(bytes.buffer, bytes.byteOffset, 56);
    yield {offset: Math.max(0, Math.min(length, view.getFloat64(0) + shift)), contents: {position: view.getFloat64(8), size: view.getFloat64(16)}, author: {position: view.getFloat64(24), size: view.getFloat64(32)}, date: {position: view.getFloat64(40), size: view.getFloat64(48)}};
  }
}
