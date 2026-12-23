import {IntegerTable, type PagedStorage} from "@poe-code/safe-fs/storage";
import {yieldTurn} from "safe-bash-contracts/yield";
import {DocxStoryContent, type DocxStories, type DocxStoryPart} from "./docx-stories.js";
import type {SofficeSnapshot} from "./retained-input.js";
import type {RetainedTextSnapshot} from "./retained-blocks.js";
import type {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import {SpanMap} from "./retained-office-xml.js";

/** Named paragraph references use physical placement, independently of outline
 * levels and page-number restarts. All document-sized indexes stay in storage. */
export class RetainedStoryStyleReferences {
  private readonly first: SpanMap;
  private readonly previous: SpanMap;
  private current: SpanMap;
  private readonly pages: SpanMap;
  private readonly names: IntegerTable;
  private lastBlock = -1;
  constructor(private readonly storage: PagedStorage, private readonly document: RetainedOfficeBlocks,
    private readonly snapshot: RetainedTextSnapshot, private readonly signal: AbortSignal) {
    this.first = new SpanMap(storage, signal); this.previous = new SpanMap(storage, signal);
    this.current = new SpanMap(storage, signal); this.pages = new SpanMap(storage, signal);
    this.names = new IntegerTable(storage);
  }
  private async literal(value: string): Promise<SofficeSnapshot> {
    const bytes = new TextEncoder().encode(value);
    return {position: await this.storage.append(bytes), size: bytes.length};
  }
  private async name(block: number): Promise<SofficeSnapshot | undefined> {
    const position = await this.names.get(BigInt(block));
    if (position === undefined) return;
    const bytes = await this.storage.read(Number(position), 16), view = new DataView(bytes.buffer, bytes.byteOffset, 16);
    return {position: view.getFloat64(0), size: view.getFloat64(8)};
  }
  async initialize(): Promise<void> {
    for (let block = 0; block < this.snapshot.count; block++) {
      await yieldTurn(this.signal);
      if (await this.document.textFrame(this.snapshot, block)) continue;
      const identity = (await this.document.paragraphSpacing(this.snapshot, block)).context?.style;
      const position = identity === undefined ? undefined : await this.document.paragraphStyleDefinitions?.get(identity);
      if (position === undefined) continue;
      await this.names.set(BigInt(block), position);
      const name = (await this.name(block))!;
      if (!await this.first.get(name)) await this.first.set(name, {position: block, size: 0});
    }
  }
  async place(block: number): Promise<void> {
    if (block === this.lastBlock) return;
    this.lastBlock = block;
    const name = await this.name(block);
    if (!name) return;
    const value = {position: block, size: 0};
    if (!await this.current.get(name)) await this.current.set(name, value);
    await this.previous.set(name, value);
  }
  async finishPage(stories: DocxStories<SofficeSnapshot> | undefined, page: number, sectionPage: number): Promise<void> {
    const selected = stories && (sectionPage === 1 && stories.titlePage !== false && stories.first ? stories.first : page % 2 === 0 && stories.even ? stories.even : stories);
    const collect = async (parts: DocxStoryPart<SofficeSnapshot>[]): Promise<void> => {
      for (const part of parts) {
        this.signal.throwIfAborted();
        if ("row" in part) for (const cell of part.row) await collect(cell.parts);
        else if ("text" in part && part.styleReference) {
          const name = await this.literal(part.styleReference);
          const value = await this.current.get(name) ?? await this.previous.get(name) ?? await this.first.get(name);
          if (value) await this.pages.set(await this.literal(`${page}:${part.styleReference}`), value);
        }
      }
    };
    if (selected) {await collect(selected.header); await collect(selected.footer);}
    this.current = new SpanMap(this.storage, this.signal); this.lastBlock = -1;
  }
  async display(stories: DocxStories<SofficeSnapshot> | undefined, page: number, sectionPage: number, width: number, height: number): Promise<typeof stories> {
    if (!stories) return;
    const variant = sectionPage === 1 && stories.titlePage !== false && stories.first ? "first" : page % 2 === 0 && stories.even ? "even" : undefined;
    const selected = variant ? stories[variant]! : stories;
    const resolve = async (parts: DocxStoryPart<SofficeSnapshot>[]): Promise<DocxStoryPart<SofficeSnapshot>[]> => {
      const result: DocxStoryPart<SofficeSnapshot>[] = [];
      for (const part of parts) {
        this.signal.throwIfAborted();
        if ("row" in part) {
          const row = [];
          for (const cell of part.row) row.push({...cell, parts: await resolve(cell.parts)});
          result.push({...part, row});
        } else if ("text" in part && part.styleReference) {
          const value = await this.pages.get(await this.literal(`${page}:${part.styleReference}`)) ?? await this.first.get(await this.literal(part.styleReference));
          let text = "Error: Reference source not found";
          if (value) {
            text = "";
            const bounds = new DocxStoryContent(width, height), decoder = new TextDecoder("utf-8", {ignoreBOM: true});
            let skip = (await this.document.docxList(this.snapshot, value.position))?.prefixBytes ?? 0;
            for await (const bytes of this.document.streamBlock(this.snapshot, value.position)) {
              await yieldTurn(this.signal);
              const start = Math.min(skip, bytes.length); skip -= start;
              const chunk = decoder.decode(bytes.subarray(start), {stream: true});
              bounds.add(chunk, part); text += chunk;
            }
            const tail = decoder.decode(); bounds.add(tail, part); text += tail;
          }
          result.push({...part, text});
        } else result.push(part);
      }
      return result;
    };
    const display = {...selected, header: await resolve(selected.header), footer: await resolve(selected.footer)};
    return variant ? {...stories, [variant]: display} : {...stories, ...display};
  }
}
