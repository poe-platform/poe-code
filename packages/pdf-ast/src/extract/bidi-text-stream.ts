import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { bidiTextOrder, hasRightToLeft } from "./bidi-text.js";
import { PdfFileSource } from "../source.js";
import { PdfError } from "../errors.js";
import type { PdfIndexStorage } from "../cos/object-index.js";

/** Reorder output fragments using caller storage, never a whole line in memory.
 * Raw mode retains content word order; other modes reorder each physical line.
 * Layout supplies explicit tokens so padding stays outside each segment embedding.
 * Inputs are either UTF-8 chunks or pre-tokenized text throughout. */
export async function* streamBidiText(input: AsyncIterable<Uint8Array> | AsyncIterable<{ readonly text: string; readonly separator: boolean }>, storage: PdfIndexStorage,
  primaryLR: boolean, raw: boolean, options: { readonly chunkBytes?: number; readonly maxWorkingBytes?: number; readonly signal?: AbortSignal } = {}
): AsyncGenerator<Uint8Array, void, void> {
  const chunkBytes = options.chunkBytes ?? 4096, encoder = new TextEncoder();
  const signal = options.signal;
  async function* tokens() {
    const decoder = new TextDecoder(); let margin = !raw;
    for await (const bytes of input) {
      if (!(bytes instanceof Uint8Array)) { yield bytes; continue; }
      const text = decoder.decode(bytes, { stream: true });
      let start = 0, previous: boolean | undefined;
      for (let i = 0; i < text.length; i++) {
        const separator = text[i] === "\n" || (text[i] === " " && (raw || margin));
        if (previous !== undefined && separator !== previous) {
          yield { text: text.slice(start, i), separator: previous }; start = i;
        }
        previous = separator;
        if (text[i] === "\n") margin = !raw;
        else if (!separator) margin = false;
      }
      if (start < text.length) yield { text: text.slice(start), separator: previous! };
    }
    const tail = decoder.decode(); if (tail) yield { text: tail, separator: false };
  }
  const iterator = tokens(); let failed = false;
  try {
    let token = await iterator.next();
    while (!token.done) {
      signal?.throwIfAborted();
      if (token.value.separator) { yield encoder.encode(token.value.text); token = await iterator.next(); continue; }
      async function* fragment() {
        while (!token.done && !token.value.separator) { yield token.value.text; token = await iterator.next(); }
      }
      // LTR fragments need no backing or retained previous chunks.
      const parts = fragment(); let part = await parts.next();
      try {
        while (!part.done && primaryLR) {
          if (hasRightToLeft(part.value)) break;
          yield encoder.encode(part.value); part = await parts.next();
        }
        if (part.done) continue;
        const scratch = defaultStorageCacheBytes + 12288 + chunkBytes * 4;
        if (scratch > (options.maxWorkingBytes ?? Infinity)) throw new PdfError("E_LIMIT", "PDF bidi text working byte limit exceeded");
        async function* codepoints() {
          const bytes = new Uint8Array(4096), view = new DataView(bytes.buffer); let used = 0;
          while (!part.done) {
            signal?.throwIfAborted();
            for (const character of part.value) {
              view.setUint32(used, character.codePointAt(0)!); used += 4;
              if (used === bytes.length) { yield bytes; used = 0; }
            }
            part = await parts.next();
          }
          if (used) yield bytes.subarray(0, used);
        }
        const source = await PdfFileSource.fromStream(storage.fs, storage.directory, codepoints(), { ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), chunkBytes: 4096, ...(signal ? { signal } : {}) });
        let sourceFailed = false;
        try {
          const order = bidiTextOrder(source.size / 4, primaryLR); let reply = "", work = 0;
          for (let next = order.next(); !next.done; next = order.next(reply)) {
            signal?.throwIfAborted();
            if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
            const request = next.value;
            if (typeof request === "number") {
              const bytes = await source.read(request * 4, 4, signal);
              reply = String.fromCodePoint(new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0));
            } else if (typeof request === "string") yield encoder.encode(request);
            else {
              for (let remaining = request.end - request.start; remaining > 0;) {
                const count = Math.min(remaining, Math.floor(Math.min(4096, chunkBytes) / 4));
                const start = request.reverse ? request.start + remaining - count : request.end - remaining;
                const bytes = await source.read(start * 4, count * 4, signal), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
                let text = "";
                for (let i = 0; i < count; i++) text += String.fromCodePoint(view.getUint32((request.reverse ? count - i - 1 : i) * 4));
                yield encoder.encode(text); remaining -= count;
              }
            }
          }
        } catch (error) { sourceFailed = true; throw error; }
        finally { await source.close().catch(error => { if (!sourceFailed) throw error; }); }
      } finally { await parts.return(); }
    }
  } catch (error) { failed = true; throw error; }
  finally { await iterator.return().catch(error => { if (!failed) throw error; }); }
}
