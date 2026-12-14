import {IntegerTable, type PagedStorage} from "@poe-code/safe-fs/storage";
import {yieldTurn} from "safe-bash-contracts/yield";
import {OfficeXml, SpanMap, type OfficeElement} from "./retained-office-xml.js";
import type {RetainedSpans} from "./retained-spans.js";
import type {SofficeSnapshot} from "./retained-input.js";

export interface RetainedBookmark {
  offset: number;
  name: SofficeSnapshot;
  kind: "bookmark" | "bookmark-start" | "bookmark-end";
}

export async function* readBookmarkRanges(storage: PagedStorage, signal: AbortSignal, span: SofficeSnapshot, shift = 0): AsyncGenerator<RetainedBookmark> {
  for (let offset = 0; offset < span.size; offset += 32) {
    signal.throwIfAborted();
    if (offset % (256 * 32) === 0) await yieldTurn(signal);
    const bytes = await storage.read(span.position + offset, 32), view = new DataView(bytes.buffer, bytes.byteOffset, 32);
    yield {offset: view.getFloat64(0) + shift, name: {position: view.getFloat64(8), size: view.getFloat64(16)},
      kind: view.getFloat64(24) === 1 ? "bookmark-start" : view.getFloat64(24) === 2 ? "bookmark-end" : "bookmark"};
  }
}

/** Names, range endpoints and block indexes stay in the caller's paged storage. */
export class RetainedDocxBookmarks {
  private readonly names: SpanMap;
  private readonly blocks: IntegerTable;
  constructor(private readonly storage: PagedStorage, private readonly signal: AbortSignal) {
    this.names = new SpanMap(storage, signal);
    this.blocks = new IntegerTable(storage);
  }
  async endpoint(xml: OfficeXml, element: OfficeElement, offset: number, points: RetainedSpans, starts: SpanMap): Promise<void> {
    const attribute = async (name: string) => {
      const range = await xml.attribute(element, name);
      const position = this.storage.allocate(0); let size = 0;
      if (range) for await (const bytes of xml.xml.value(range, true)) {
        this.signal.throwIfAborted(); await this.storage.append(bytes); size += bytes.length;
      }
      return {position, size};
    };
    const id = await attribute("id");
    if (!id.size) return;
    const start = await xml.name(element.name) === "bookmarkStart";
    const name = start ? await attribute("name") : await this.names.get(id);
    if (!name?.size) return;
    if (start) await this.names.set(id, name);
    else {
      const opening = await starts.get(id);
      if (opening?.size === offset) {
        // Same paragraph and text position: a collapsed bookmark has one marker.
        await this.storage.write(opening.position + 24, new Uint8Array(8));
        return;
      }
    }
    const bytes = new Uint8Array(32), view = new DataView(bytes.buffer);
    [offset, name.position, name.size, start ? 1 : 2].forEach((value, index) => view.setFloat64(index * 8, value));
    const position = await this.storage.append(bytes);
    await points.add({position, size: 32});
    if (start) await starts.set(id, {position, size: offset});
  }
  async attach(block: number, points: SofficeSnapshot, shift: number): Promise<void> {
    for (const [index, value] of [points.position, points.size, shift].entries())
      await this.blocks.set(BigInt(block * 3 + index), BigInt(value));
  }
  async *read(block: number): AsyncGenerator<RetainedBookmark> {
    const position = Number(await this.blocks.get(BigInt(block * 3))), size = Number(await this.blocks.get(BigInt(block * 3 + 1)));
    const shift = Number(await this.blocks.get(BigInt(block * 3 + 2)));
    yield* readBookmarkRanges(this.storage, this.signal, {position, size}, shift);
  }
}
