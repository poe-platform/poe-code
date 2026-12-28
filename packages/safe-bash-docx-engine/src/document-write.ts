import { type ArchiveContext, type DocumentArchive } from "./archive.js";
import { writeArchive, type ArchiveSink, type ArchiveWriteOptions } from "./archive-write.js";
import { validateDocumentWrite } from "./document-serialization.js";

export async function writeDocumentArchive(
  archive: DocumentArchive,
  sink: ArchiveSink,
  options: ArchiveWriteOptions,
  context: ArchiveContext
): Promise<void> {
  await writeArchive(archive, sink, options, validateDocumentWrite(archive, context));
}
