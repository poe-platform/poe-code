import { archiveSettings, CancellationError, ResourceLimitError, type ArchiveContext, type DocumentArchive } from "./archive.js";
import type { ArchiveSink, ArchiveWriteOptions } from "./archive-write.js";
import { withSerializedArchive } from "./archive-serialization.js";
import { SemanticValidationError, validateDocumentArchive } from "./validation.js";

export function validateDocumentWrite(archive: DocumentArchive, context: ArchiveContext): ArchiveContext {
  const { limits, signal, budget } = archiveSettings(context);
  if (signal.aborted) throw new CancellationError("Document publication cancelled.");
  // Validation completes synchronously; the archive writer owns bytes before suspending.
  const total = archive?.members?.reduce((sum, member) => sum + (member.bytes?.length ?? 0), 0) ?? 0;
  if (total * 32 + 65536 > limits.maxRetainedBytes)
    throw new ResourceLimitError("Document validation retained byte limit exceeded.");
  const report = validateDocumentArchive(archive, { maxBytes: limits.maxTotalBytes, maxParts: limits.maxMembers, maxNodes: budget.limits.xmlNodes }, budget);
  if (!report.valid) throw new SemanticValidationError(report.diagnostics);
  return { ...context, budget };
}

export async function stageDocumentArchive(
  archive: DocumentArchive,
  sink: ArchiveSink,
  options: ArchiveWriteOptions,
  context: ArchiveContext
): Promise<Uint8Array<ArrayBuffer>> {
  return await withSerializedArchive(archive, sink, options, validateDocumentWrite(archive, context), async (bytes, write, signal, chunkSize) => {
    try {
      // The private collector only reserves bytes. Retain each awaited chunk and
      // cancellation boundary without allocating public stream copies.
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        signal.throwIfAborted();
        await write(bytes.subarray(offset, offset + chunkSize), signal);
      }
      signal.throwIfAborted();
      return bytes;
    } catch (error) {
      if (signal.aborted) throw new CancellationError("Archive writing cancelled.");
      throw error;
    }
  });
}
