/** Random reads from one stable caller-owned object. A retained safe-fs handle
 * can implement read directly. The caller keeps it open until all entries have
 * been consumed and closes it on every outcome. No ambient file access occurs.
 */
export interface ZipSource {
  readonly size: number;
  read(position: number, maxBytes: number, options: {readonly signal: AbortSignal}): Promise<Uint8Array>;
}

/** Four owned metadata pages (at most 64 KiB); payload reads bypass the cache. */
export class ZipWindow {
  private pending: Promise<void> = Promise.resolve();
  private readonly pages = new Map<number, Uint8Array>();
  private start = 0;
  private bytes: Uint8Array = new Uint8Array();
  private view = new DataView(this.bytes.buffer);
  constructor(
    private readonly source: ZipSource,
    private readonly chunkSize: number,
    private readonly signal: AbortSignal,
    private readonly yieldTurn: (signal: AbortSignal) => Promise<void>,
    private readonly fail: (message: string) => never
  ) {}

  async read(start: number, length: number, signal = this.signal): Promise<Uint8Array> {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 || length < 0 || start + length > this.source.size)
      this.fail("ZIP truncated archive range");
    signal.throwIfAborted();
    const bytes = new Uint8Array(length);
    let offset = 0;
    while (offset < length) {
      const maximum = Math.min(this.chunkSize, length - offset);
      // Multiple member iterators may share a reader. Own each response before
      // another read can reuse its backing buffer, including after a rejection.
      const request = this.pending.then(async () => {
        signal.throwIfAborted();
        const chunk = await this.source.read(start + offset, maximum, {signal});
        signal.throwIfAborted();
        if (!(chunk instanceof Uint8Array) || !chunk.length || chunk.length > maximum)
          this.fail("ZIP truncated or invalid archive range");
        bytes.set(chunk, offset);
        return chunk.length;
      });
      this.pending = request.then(() => {}, () => {});
      offset += await request;
      await this.yieldTurn(signal);
      signal.throwIfAborted();
    }
    return bytes;
  }

  async load(start: number, end: number): Promise<void> {
    this.signal.throwIfAborted();
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > this.source.size)
      this.fail("ZIP truncated archive range");
    // Own just the requested record so escaped entry metadata cannot pin pages.
    const bytes = new Uint8Array(end - start);
    const pageSize = Math.min(this.chunkSize, 16384);
    for (let offset = start; offset < end;) {
      const position = Math.floor(offset / pageSize) * pageSize;
      let page = this.pages.get(position);
      if (page) this.pages.delete(position);
      else {
        if (this.pages.size === 4) this.pages.delete(this.pages.keys().next().value!);
        page = await this.read(position, Math.min(pageSize, this.source.size - position));
      }
      this.pages.set(position, page);
      const count = Math.min(end - offset, position + page.length - offset);
      bytes.set(page.subarray(offset - position, offset - position + count), offset - start);
      offset += count;
    }
    this.bytes = bytes;
    this.start = start;
    this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
  }

  clear(): void {
    this.pages.clear();
    this.bytes = new Uint8Array();
    this.start = 0;
    this.view = new DataView(this.bytes.buffer);
  }

  subarray(start: number, end: number): Uint8Array {
    if (start < this.start || end < start || end > this.byteLength) this.fail("ZIP truncated metadata");
    return this.bytes.subarray(start - this.start, end - this.start);
  }
  get byteLength(): number { return this.start + this.bytes.length; }
  getUint16(offset: number, littleEndian: boolean): number { return this.view.getUint16(offset - this.start, littleEndian); }
  getUint32(offset: number, littleEndian: boolean): number { return this.view.getUint32(offset - this.start, littleEndian); }
  getBigUint64(offset: number, littleEndian: boolean): bigint { return this.view.getBigUint64(offset - this.start, littleEndian); }
}
