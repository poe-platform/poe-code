import { PdfFileSource, encryptRetainedPdfChunks, type EncryptPdfOptions } from "@poe-code/pdf-ast";

/** Own the plaintext stage for the entire encryption traversal. Only this
 * private source serves parser hits from an owned, one-chunk snapshot; each
 * acquisition still goes through the source's checked read. */
export async function* encryptedOutput(chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, storage: Parameters<typeof encryptRetainedPdfChunks>[1],
  options: EncryptPdfOptions & { signal: AbortSignal; maxOutputBytes: number }): AsyncGenerator<Uint8Array> {
  const source = await PdfFileSource.fromStream(storage.fs, storage.directory, chunks,
    { ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), signal: options.signal, maxInputBytes: options.maxOutputBytes });
  const read = source.read;
  let window: { start: number; bytes: Uint8Array; release: (() => void) | undefined } | undefined;
  let failed = false;
  source.read = async (position, length, signal) => {
    options.signal.throwIfAborted(); signal?.throwIfAborted();
    // Preserve source range validation, including requests at or past EOF.
    if (!Number.isSafeInteger(position) || position < 0 || !Number.isSafeInteger(length) || length < 0 || length > source.chunkBytes || position >= source.size)
      return read.call(source, position, length, signal);
    length = Math.min(length, source.size - position);
    if (!window || position < window.start || position + length > window.start + window.bytes.length) {
      window?.release?.(); window = undefined;
      const count = Math.min(source.chunkBytes, source.size - position), release = source.memoryBudget?.reserve(count);
      try {
        const bytes = await read.call(source, position, count, signal);
        options.signal.throwIfAborted(); signal?.throwIfAborted();
        window = { start: position, bytes, release };
      } catch (error) { release?.(); throw error; }
    }
    const release = source.memoryBudget?.reserve(length);
    try { return window.bytes.slice(position - window.start, position - window.start + length); }
    finally { release?.(); }
  };
  try { yield* encryptRetainedPdfChunks(source, storage, options); }
  catch (error) { failed = true; throw error; }
  finally {
    source.read = read; window?.release?.(); window = undefined;
    await source.close().catch(error => { if (!failed) throw error; });
  }
}
