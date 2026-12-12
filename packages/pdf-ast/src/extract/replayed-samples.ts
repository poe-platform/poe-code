import { PdfError } from "../errors.js";

/** Replay validated decoded bytes with one retained chunk, never a sample plane.
 * The initial length pass preserves whole-image truncation and filter recovery. */
export class ReplayedSamples {
  private iterator: AsyncGenerator<Uint8Array> | undefined;
  private bytes: Uint8Array = new Uint8Array();
  private start = 0;
  constructor(readonly size: number, readonly chunkBytes: number,
    private readonly input: () => AsyncGenerator<Uint8Array>) {}

  async read(position: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
    signal?.throwIfAborted();
    if (position < this.start) await this.close();
    this.iterator ??= this.input();
    const output = new Uint8Array(Math.max(0, Math.min(length, this.size - position)));
    let written = 0;
    while (written < output.length) {
      signal?.throwIfAborted();
      if (position >= this.start + this.bytes.length) {
        this.start += this.bytes.length;
        const next = await this.iterator.next();
        if (next.done) throw new PdfError("E_PARSE", "Incomplete replayed image samples");
        this.bytes = next.value;
        continue;
      }
      const offset = position - this.start, count = Math.min(output.length - written, this.bytes.length - offset);
      output.set(this.bytes.subarray(offset, offset + count), written);
      written += count; position += count;
    }
    return output;
  }
  async close(): Promise<void> {
    try { await this.iterator?.return(undefined); }
    finally { this.iterator = undefined; this.bytes = new Uint8Array(); this.start = 0; }
  }
}
