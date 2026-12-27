import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { RetainedTextSnapshot } from "./retained-blocks.js";
import type { DocxTabStop } from "./docx-tab-stops.js";
import type { DocxStories } from "./docx-stories.js";

/** Writer standard page margins are 2cm, rounded to integer twips. */
export const plainTextStories: DocxStories<never> = {
  header: [], footer: [],
  margins: {left: 1134 / 20, right: 1134 / 20, top: 1134 / 20, bottom: 1134 / 20, header: 0, footer: 0}
};

/** Writer detects Unicode byte order from the text file's signature. */
export function plainTextDecoder(bytes: Uint8Array): TextDecoder {
  return new TextDecoder(bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
    : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8");
}

/** Decoded text and line spans use caller backing; no line length affects memory. */
export class RetainedPlainText {
  private readonly pages: IntegerTable;
  private readonly blocks: IntegerTable;
  private page = 0;
  private count = 0;
  constructor(private readonly storage: PagedStorage, private readonly signal: AbortSignal, readonly stories?: DocxStories<never>) {
    this.pages = new IntegerTable(storage); this.blocks = new IntegerTable(storage);
  }
  async retain(position: number, size: number, plainText: boolean, markdown: boolean): Promise<RetainedTextSnapshot> {
    const { storage, signal, pages, blocks } = this, firstPage = this.page, firstBlock = this.count;
    const encoder = new TextEncoder(), buffer = new Uint8Array(4096);
    let decoder: TextDecoder | undefined;
    let used = 0, length = 0, start = 0, prefix = "", visible = false, hasTab = false, trimStart = -1, trimEnd = 0, pendingCr = false;
    const flush = async () => {
      if (!used) return;
      const at = storage.allocate(used); await storage.write(at, buffer.subarray(0, used));
      await pages.set(BigInt(this.page++), BigInt(at)); used = 0;
    };
    const character = async (value: string) => {
      const before = length, bytes = encoder.encode(value);
      if (prefix.length < 2) prefix += value;
      hasTab ||= value === "\t";
      for (const byte of bytes) { buffer[used++] = byte; length++; if (used === buffer.length) await flush(); }
      if (value.trim().length) {
        visible = true;
        if (before >= start + 2) { if (trimStart < 0) trimStart = before; trimEnd = length; }
      }
    };
    const line = async () => {
      if (visible || plainText) {
        const heading = markdown && prefix === "# ";
        await blocks.set(BigInt(this.count * 3), BigInt(heading ? trimStart < 0 ? length : trimStart : start));
        await blocks.set(BigInt(this.count * 3 + 1), BigInt(heading ? trimStart < 0 ? length : trimEnd : length));
        await blocks.set(BigInt(this.count * 3 + 2), (plainText ? 2n : heading ? 1n : 0n) | (hasTab ? 4n : 0n)); this.count++;
      }
      start = length; prefix = ""; visible = false; hasTab = false; trimStart = -1; trimEnd = length;
    };
    const consume = async (text: string) => {
      for (const value of text) {
        signal.throwIfAborted();
        if (value === "\n") { pendingCr = false; await line(); }
        else {
          if (pendingCr) await character("\r");
          pendingCr = value === "\r";
          if (!pendingCr) await character(value);
        }
      }
    };
    for (let offset = 0; offset < size; offset += 4096) {
      signal.throwIfAborted();
      const bytes = await storage.read(position + offset, Math.min(4096, size - offset));
      decoder ??= plainTextDecoder(bytes);
      await consume(decoder.decode(bytes, { stream: true }));
      await yieldTurn(signal);
    }
    await consume(decoder?.decode() ?? ""); if (pendingCr) await character("\r");
    if (length > start) await line();
    await flush();
    return { firstPage, firstBlock, count: this.count - firstBlock };
  }
  async isHeading(snapshot: RetainedTextSnapshot, index: number): Promise<boolean> {
    return ((await this.blocks.get(BigInt((snapshot.firstBlock + index) * 3 + 2)) ?? 0n) & 1n) !== 0n;
  }
  async paragraphSpacing(snapshot: RetainedTextSnapshot, index: number) {
    const plainText = ((await this.blocks.get(BigInt((snapshot.firstBlock + index) * 3 + 2)) ?? 0n) & 2n) !== 0n;
    return { before: plainText ? 0 : undefined, after: plainText ? 0 : undefined };
  }
  async tabStops(snapshot: RetainedTextSnapshot, index: number, width: number): Promise<DocxTabStop[]> {
    if (!((await this.blocks.get(BigInt((snapshot.firstBlock + index) * 3 + 2)) ?? 0n) & 4n)) return [];
    return plainTextTabStops(width);
  }
  async *stream(snapshot: RetainedTextSnapshot, separator = "\n"): AsyncGenerator<Uint8Array> {
    for (let index = 0; index < snapshot.count; index++) {
      if (index) yield new TextEncoder().encode(separator);
      yield* this.streamBlock(snapshot, index);
    }
  }
  async *styles(snapshot: RetainedTextSnapshot, index: number) {
    const block = BigInt((snapshot.firstBlock + index) * 3);
    if (!((await this.blocks.get(block + 2n) ?? 0n) & 2n)) return;
    const length = Number(await this.blocks.get(block + 1n)) - Number(await this.blocks.get(block));
    yield { start: 0, length, bold: false, italic: false, fontFamily: "Courier" as const, size: 10 };
  }
  async *streamBlock(snapshot: RetainedTextSnapshot, index: number, range?: { readonly start: number; readonly length: number }): AsyncGenerator<Uint8Array> {
    const { storage, signal, pages, blocks } = this, block = snapshot.firstBlock + index;
    const first = Number(await blocks.get(BigInt(block * 3))) + (range?.start ?? 0);
    const end = Math.min(Number(await blocks.get(BigInt(block * 3 + 1))), first + (range?.length ?? Infinity));
    for (let offset = first; offset < end;) {
      signal.throwIfAborted();
      const at = Number(await pages.get(BigInt(snapshot.firstPage + Math.floor(offset / 4096))));
      const size = Math.min(4096 - offset % 4096, end - offset);
      yield new Uint8Array(await storage.read(at + offset % 4096, size)); offset += size;
    }
  }
}

/** Writer's TXT import uses 709-twip (1.25 cm) default stops. */
export function plainTextTabStops(width: number): DocxTabStop[] {
  const distance = 709 / 20;
  return Array.from({length: Math.ceil(width / distance)}, (_, index) => ({
    position: Math.min((index + 1) * distance, width), alignment: "left"
  }));
}
