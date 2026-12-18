import type { ByteSource } from "../contracts.js";

/** CPython TextIO's decode window, independent of transport fragmentation.
 * Copy each borrowed fragment before advancing its producer. Storage is bounded
 * by one admitted decode window. Yielded bytes are borrowed until the next pull;
 * codecs must consume them before advancing this iterator.
 */
export async function* decodeFrames(source: ByteSource, signal: AbortSignal, retain?: (bytes: number) => void): AsyncGenerator<Uint8Array> {
  signal.throwIfAborted();
  retain?.(8192);
  const frame = new Uint8Array(8192);
  let used = 0;
  try { for await (const chunk of source) {
    signal.throwIfAborted();
    let offset = 0;
    while (offset < chunk.length) {
      const count = Math.min(frame.length - used, chunk.length - offset);
      frame.set(chunk.subarray(offset, offset + count), used);
      used += count;
      offset += count;
      if (used === frame.length) {
        used = 0;
        yield frame;
        signal.throwIfAborted();
      }
    }
  } } catch (failure) {
    signal.throwIfAborted();
    if (used) yield frame.subarray(0, used);
    throw failure;
  }
  signal.throwIfAborted();
  if (used) yield frame.subarray(0, used);
}
