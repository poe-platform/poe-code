import { asPermissionError } from "./io-errors.js";
import { CancellationError, type ArchiveContext, type DocumentArchive } from "./archive.js";
import { withSerializedArchive } from "./archive-serialization.js";

export interface ArchiveWriteOptions {
  readonly order: "name" | "input";
  readonly compression: "store" | "deflate";
}

export interface ArchiveSink {
  write(bytes: Uint8Array, signal: AbortSignal): Promise<void>;
}

export class SinkError extends Error {
  readonly code = "sink-failure";
}

export function writeArchive(
  archive: DocumentArchive,
  sink: ArchiveSink,
  options: ArchiveWriteOptions,
  context: ArchiveContext
): Promise<void> {
  return withSerializedArchive(archive, sink, options, context, async (bytes, write, signal, chunkSize) => {
    try {
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        signal.throwIfAborted();
        await write(new Uint8Array(bytes.subarray(offset, offset + chunkSize)), signal);
      }
      signal.throwIfAborted();
    } catch (error) {
      if (signal.aborted) throw new CancellationError("Archive writing cancelled.");
      throw asPermissionError(error) ?? new SinkError("Archive output failed.");
    }
  });
}
