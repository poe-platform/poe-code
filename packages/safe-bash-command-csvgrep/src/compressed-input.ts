import type { ByteSource } from "safe-bash-contracts/io";
import { CsvBudget, CsvError } from "safe-bash-csv-engine";

/** csvkit opens CSV operands by suffix; stdin and match lists stay raw. */
export async function* openCsvInput(source: ByteSource, path: string, budget: CsvBudget, signal: AbortSignal): ByteSource {
  const format = path.endsWith(".gz") ? "gzip" : path.endsWith(".bz2") ? "bzip2"
    : path.endsWith(".xz") ? "xz" : path.endsWith(".zst") ? "zstd" : undefined;
  if (!format) { yield* source; return; }
  const { codec, CodecReader } = await import("safe-bash-compression-engine/codec");
  const available = budget.remaining("inputBytes");
  let received = 0, sourceFailed = false;
  const reader = new CodecReader((async function* () {
    try {
      for await (const bytes of source) {
        received += bytes.byteLength;
        if (received > available) throw new CsvError("LIMIT", "inputBytes limit exceeded");
        budget.charge("work", bytes.byteLength);
        budget.charge("retainedBytes", bytes.byteLength);
        await budget.checkpoint();
        yield bytes;
      }
    } catch (error) { sourceFailed = true; throw error; }
  })(), signal);
  let failed = false;
  try {
    // Python's gzip opener accepts an empty file.
    const first = await reader.chunk();
    if (first === undefined && format === "gzip") return;
    if (first) reader.restore(first);
    if (format === "gzip") {
      yield* codec(reader, { mode: "gunzip", padding: "members" }, signal);
    } else {
      const { boundedCodec } = await import("safe-bash-compression-engine/bounded-codec");
      yield* boundedCodec(reader, { format, decompress: true, level: 6 }, signal);
    }
  } catch (error) {
    failed = true;
    signal.throwIfAborted();
    if (sourceFailed) throw error;
    throw new CsvError("INPUT", "Invalid compressed CSV input");
  } finally {
    if (failed || signal.aborted) await reader.close().catch(() => {});
    else await reader.close();
  }
}
