import { PdfError } from "../errors.js";
import { readJpegHeader } from "./jpeg-header.js";

/** Drive the same header validation over a forward stream. Only the current
 * small read survives chunk boundaries; APP/table payloads are never retained.
 * Always consume the tail for staging admission, late I/O and cancellation. */
export async function readStreamedJpegHeader(input: AsyncIterable<Uint8Array>, maxBytes: number,
  maxOutputBytes: number, signal?: AbortSignal) {
  const parser = readJpegHeader(Number.MAX_SAFE_INTEGER, maxOutputBytes);
  let step = parser.next(), size = 0, start = 0, length = 0, requests = 0;
  const buffer = new Uint8Array(8);
  let failure: unknown;
  for await (const bytes of input) {
    signal?.throwIfAborted();
    if (bytes.length > maxBytes - size) throw new PdfError("E_LIMIT", "PDF image staging byte limit exceeded");
    const end = size + bytes.length;
    try {
      while (!step.done && !failure) {
        const request = step.value;
        // Reads move forward, with a one-byte overlap while seeking SOI/fill.
        const retained = Math.max(0, start + length - request.offset);
        buffer.copyWithin(0, request.offset - start, length);
        start = request.offset; length = retained;
        const position = start + length;
        if (position >= end) break;
        const count = Math.min(request.length - length, end - position);
        buffer.set(bytes.subarray(position - size, position - size + count), length);
        length += count;
        if (length < request.length) break;
        if (++requests % 4096 === 0) {
          await new Promise<void>(resolve => setTimeout(resolve, 0));
          signal?.throwIfAborted();
        }
        step = parser.next(buffer.subarray(0, length));
      }
    } catch (error) { failure = error; }
    size = end;
  }
  signal?.throwIfAborted();
  if (failure) throw failure;
  // An unfinished read is a truncated header, retaining the decoder fallback.
  return { size, header: step.done ? step.value : undefined };
}
