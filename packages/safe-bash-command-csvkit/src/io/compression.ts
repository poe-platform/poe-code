import type { ByteSource, CompressionProvider, CsvkitLimits } from "../contracts.js";
import { CsvkitBlocked } from "../errors.js";
import { gzipMembers, truncatedCompression } from "./gzip.js";
import { boundedCodec } from "safe-bash-compression-engine/bounded-codec";
import { CompressedDataError } from "safe-bash-compression-engine/errors";
import { PythonException } from "../diagnostics/index.js";
import { defaultLimits } from "../engine.js";

/** Structural host binding compatible with office-package's compression codec.
 * The codec must bound output chunks and cooperate with signal cancellation.
 */
export interface GzipCodec {
  readonly memberAdmission: true;
  readonly CodecReader: new (source: ByteSource, signal: AbortSignal) => {
    chunk(): Promise<Uint8Array | undefined>;
    restore(bytes: Uint8Array): void;
    close(): Promise<void>;
  };
  codec(input: { chunk(): Promise<Uint8Array | undefined>; restore(bytes: Uint8Array): void },
    options: { readonly mode: "gunzip" | "inflate-raw"; readonly padding?: "members"; readonly chunkSize: number; readonly onMember?: () => void }, signal: AbortSignal): ByteSource;
}

/** Explicit office codec injection; no ambient files, processes or codec discovery.
 * Runtime bounds compressed/inflated bytes around this provider.
 */
export function createGzipCompressionProvider(codec: GzipCodec): CompressionProvider {
  if (codec.memberAdmission !== true) throw new TypeError("gzip codec requires member admission");
  return Object.freeze({ extensions: Object.freeze([".gz"]),
    async *decode(source: ByteSource, signal: AbortSignal, limits: Pick<CsvkitLimits, "maxArchiveMembers"> = defaultLimits): ByteSource {
      signal.throwIfAborted();
      if ((limits.maxArchiveMembers !== Infinity && !Number.isSafeInteger(limits.maxArchiveMembers)) || limits.maxArchiveMembers < 0)
        throw new RangeError("invalid gzip member limit");
      let members = 0;
      let sourceFailed = false, sourceFailure: unknown;
      const observed = (async function* () {
        try { yield* source; }
        catch (failure) { sourceFailed = true; sourceFailure = failure; throw failure; }
      })();
      const reader = new codec.CodecReader(observed, signal);
      let failed = false;
      try {
        yield* gzipMembers(codec, reader, signal, () => {
          signal.throwIfAborted();
          if (++members > limits.maxArchiveMembers) throw new CsvkitBlocked("gzip member budget exceeded");
        });
      } catch (failure) {
        failed = true;
        signal.throwIfAborted();
        if (sourceFailed) throw sourceFailure;
        throw failure;
      } finally {
        if (failed || signal.aborted) await reader.close().catch(() => {});
        else await reader.close();
      }
    }
  });
}

/** Bounded, portable codecs; each concatenated stream gets its own admission. */
export function createStreamCompressionProvider(codec: GzipCodec, format: "bzip2" | "xz"): CompressionProvider {
  return Object.freeze({ extensions: Object.freeze([format === "bzip2" ? ".bz2" : ".xz"]),
    async *decode(source: ByteSource, signal: AbortSignal, limits: Pick<CsvkitLimits, "maxArchiveMembers"> = defaultLimits): ByteSource {
      signal.throwIfAborted();
      if ((limits.maxArchiveMembers !== Infinity && !Number.isSafeInteger(limits.maxArchiveMembers)) || limits.maxArchiveMembers < 0)
        throw new RangeError("invalid compression member limit");
      let sourceFailed = false, sourceFailure: unknown;
      const observed = (async function* () {
        try { yield* source; }
        catch (failure) { sourceFailed = true; sourceFailure = failure; throw failure; }
      })();
      const reader = new codec.CodecReader(observed, signal);
      let failed = false, members = 0;
      try {
        for (;;) {
          const first = await reader.chunk();
          if (!first) {
            if (!members) throw truncatedCompression();
            return;
          }
          reader.restore(first);
          if (++members > limits.maxArchiveMembers) throw new CsvkitBlocked(`${format} member budget exceeded`);
          try {
            yield* boundedCodec(reader, { format, decompress: true, level: 6, singleMember: true }, signal);
          } catch (failure) {
            signal.throwIfAborted();
            if (sourceFailed) throw sourceFailure;
            if (!(failure instanceof CompressedDataError)) throw failure;
            if (failure.message === "unexpected end of file") throw truncatedCompression();
            // Python's decompression reader ignores non-stream trailing data.
            if (members > 1) return;
            throw new PythonException(format === "bzip2" ? "OSError" : "LZMAError",
              format === "bzip2" ? "Invalid data stream" : failure.message);
          }
        }
      } catch (failure) {
        failed = true;
        signal.throwIfAborted();
        if (sourceFailed) throw sourceFailure;
        throw failure;
      } finally {
        if (failed || signal.aborted) await reader.close().catch(() => {});
        else await reader.close();
      }
    }
  });
}
