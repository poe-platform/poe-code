import { readBytes,type ByteSource } from "safe-bash-contracts";
import { withSignal } from "./shared.js";
import { CurlError } from "./types.js";

async function decodeDeflate(source: ReadableStream<Uint8Array<ArrayBuffer>>, signal: AbortSignal) {
  const reader = source.getReader();
  const prefix = new Uint8Array(2);
  let used = 0;
  let remainder = new Uint8Array(0);
  try {
    while (used < prefix.length) {
      const next = await withSignal(() => reader.read(), signal);
      if (next.done) break;
      const count = Math.min(prefix.length - used, next.value.length);
      prefix.set(next.value.subarray(0, count), used);
      used += count;
      remainder = next.value.subarray(count);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
    throw error;
  }
  // RFC 1950: DEFLATE method, supported window, and the header check bits.
  // Choose before emitting output; never retry a corrupt wrapped stream as raw.
  const wrapped = used === 2 && (prefix[0]! & 15) === 8 && (prefix[0]! >> 4) <= 7
    && ((prefix[0]! << 8) | prefix[1]!) % 31 === 0;
  const replay = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      if (used) controller.enqueue(prefix.subarray(0, used));
      if (remainder.length) controller.enqueue(remainder);
    },
    async pull(controller) {
      try {
        const next = await reader.read();
        if (next.done) { controller.close(); reader.releaseLock(); }
        else controller.enqueue(next.value);
      } catch (error) { controller.error(error); reader.releaseLock(); }
    },
    async cancel(reason) {
      try { await reader.cancel(reason); }
      finally { reader.releaseLock(); }
    },
  }, { highWaterMark: 0 });
  return replay.pipeThrough(new DecompressionStream(wrapped ? "deflate" : "deflate-raw"));
}

export async function* decodeContent(source: ByteSource, encoding: string, signal: AbortSignal, maxBytes: number, maxEncodingLayers = Infinity): ByteSource {
  // Admit the whole chain before creating native decoders, including identity tokens.
  let layers = 1;
  for (const character of encoding) {
    if (character === "," && ++layers > maxEncodingLayers) throw new CurlError(61, "Too many content encoding layers");
  }
  const formats = encoding.split(",").map(value => value.trim().toLowerCase()).filter(value => value !== "identity");
  if (formats.some(value => value !== "gzip" && value !== "deflate")) throw new CurlError(61, "Unsupported content encoding");
  if (!formats.length) { yield* source; return; }
  const iterator = readBytes(source, signal)[Symbol.asyncIterator]();
  let inputError: unknown;
  let inputFailed = false;
  let stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      try {
        const next = await iterator.next();
        if (next.done) controller.close();
        else controller.enqueue(new Uint8Array(next.value));
      } catch (error) { inputFailed = true; inputError = error; controller.error(error); }
    },
    async cancel() { await iterator.return?.(undefined); },
  }, { highWaterMark: 0 });
  let budgetError: CurlError | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> | undefined;
  try {
    for (const format of formats.reverse()) {
      let decodedBytes = 0;
      stream = format === "deflate" ? await decodeDeflate(stream, signal)
        : stream.pipeThrough(new DecompressionStream("gzip"));
      stream = stream.pipeThrough(new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
        transform(chunk, controller) {
          signal.throwIfAborted();
          decodedBytes += chunk.byteLength;
          if (decodedBytes > maxBytes) {
            budgetError = new CurlError(63, "Decoded response exceeds download byte limit");
            throw budgetError;
          }
          controller.enqueue(chunk);
        },
      }));
    }
    reader = stream.getReader();
    while (true) {
      const next = await withSignal(() => reader!.read(), signal);
      if (next.done) return;
      yield next.value;
    }
  } catch {
    signal.throwIfAborted();
    if (inputFailed) throw inputError;
    if (budgetError) throw budgetError;
    throw new CurlError(61, "Invalid compressed response body");
  } finally {
    await reader?.cancel().catch(() => undefined);
    // An errored downstream stream can acknowledge cancellation before its
    // pipe chain finishes closing the encoded producer.
    await iterator.return(undefined).catch(() => undefined);
    reader?.releaseLock();
  }
}
