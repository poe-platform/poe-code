import type { PagedStorage } from '@poe-code/safe-fs/storage';
import { ZipDirectoryIndex } from '@poe-code/office-package/zip';

export interface RetainedInputRecord {
  readonly start: number;
  readonly size: number;
}
/** Stores snapshot offsets in caller-owned pages; native authority stays retained
 * by the input session and is never serialized. */
export class RetainedInputCatalog {
  private readonly names: ZipDirectoryIndex;
  private first = 0;
  private last = 0;
  constructor(private readonly pages: PagedStorage, private readonly signal: AbortSignal) { this.names = new ZipDirectoryIndex(pages, { signal, maximumKeyLength: Infinity }); }
  private async row(position: number): Promise<{ next: number; path: string; record: RetainedInputRecord }> {
    this.signal.throwIfAborted(); const header = await this.pages.read(position, 16), view = new DataView(header.buffer, header.byteOffset, header.byteLength);
    const next = view.getFloat64(0, true), length = view.getFloat64(8, true), decoder = new TextDecoder(); let json = '';
    for (let offset = 0; offset < length; offset += 16384) { this.signal.throwIfAborted(); json += decoder.decode(await this.pages.read(position + 16 + offset, Math.min(16384, length - offset)), { stream: true }); }
    const value = JSON.parse(json + decoder.decode()) as { path: string; start: number; size: number };
    return { next, path: value.path, record: { start: value.start, size: value.size } };
  }
  async put(path: string, record: RetainedInputRecord): Promise<void> {
    this.signal.throwIfAborted();
    if (await this.names.get(path) !== undefined) throw new Error('Input record already exists');
    const position = this.pages.allocate(16), json = JSON.stringify({ path, start: record.start, size: record.size });
    const encoder = new TextEncoder(); let text = '', length = 0;
    for (const character of json) { text += character; if (text.length >= 4096) { const bytes = encoder.encode(text); await this.pages.append(bytes); length += bytes.length; text = ''; } }
    if (text) { const bytes = encoder.encode(text); await this.pages.append(bytes); length += bytes.length; }
    const header = new Uint8Array(16); new DataView(header.buffer).setFloat64(8, length, true); await this.pages.write(position, header);
    if (this.last) { const link = new Uint8Array(8); new DataView(link.buffer).setFloat64(0, position, true); await this.pages.write(this.last, link); } else this.first = position;
    this.last = position; await this.names.set(path, position); this.signal.throwIfAborted();
  }
  async get(path: string): Promise<RetainedInputRecord | undefined> { const position = await this.names.get(path); return position === undefined ? undefined : (await this.row(position)).record; }
  async *entries(): AsyncGenerator<readonly [string, RetainedInputRecord]> { for (let position = this.first; position;) { const row = await this.row(position); yield [row.path, row.record]; position = row.next; } this.signal.throwIfAborted(); }
}
