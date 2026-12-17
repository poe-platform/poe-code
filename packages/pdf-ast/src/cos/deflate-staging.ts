import { createByteCodec } from "@poe-code/compression";
import { PdfFileSource } from "../source.js";
import type { PdfIndexStorage } from "./object-index.js";

/** Encode with the ordinary writer's codec; keep one bounded window and spill to caller storage. */
export async function stageDeflatedPdf(input: AsyncIterable<Uint8Array>, storage: PdfIndexStorage, signal: AbortSignal, maxBytes = Infinity, compressionLevel?: number): Promise<PdfFileSource> {
  async function* compressed() {
    const codec = createByteCodec({ direction: "encode", format: "zlib", chunkSize: 16384, ...(compressionLevel === undefined ? {} : { level: compressionLevel }) });
    let work = 0;
    try {
      for await (const bytes of input) for (let at = 0; at < bytes.length; at += 16384) {
        signal.throwIfAborted();
        yield* codec.push(bytes.subarray(at, at + 16384));
        if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
      signal.throwIfAborted(); yield* codec.push(new Uint8Array(), true);
    } finally { codec.close(); }
  }
  return PdfFileSource.fromDecodedStream(storage.fs, storage.directory, compressed(), { ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), signal, maxInputBytes: maxBytes });
}
