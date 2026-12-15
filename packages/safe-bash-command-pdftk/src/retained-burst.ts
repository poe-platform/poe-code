import { PdfFileSource, encryptRetainedPdfChunks, editRetainedDocument, createRetainedPageCopy, saveRetainedDocumentChunks, type PdfRetainedDocument } from "@poe-code/pdf-ast";
import { formatBurstFilename } from "./burst-filename.js";
import { retainedInspectionReport } from "./retained-inspection.js";
import type { PdftkArguments } from "./arguments.js";

type Storage = Parameters<typeof saveRetainedDocumentChunks>[1];

/** Retain only one copied graph while the caller consumes each output. */
export async function* retainedBurst(document: PdfRetainedDocument, storage: Storage, options: PdftkArguments, pageCount: number, signal: AbortSignal): AsyncGenerator<{ path: string; chunks: AsyncIterable<Uint8Array> }> {
  const pattern = options.outputTarget ?? "pg_%04d.pdf";
  const slash = pattern.lastIndexOf("/");
  const report = slash < 0 ? "doc_data.txt" : `${pattern.slice(0, slash + 1)}doc_data.txt`;
  const repeated = formatBurstFilename(pattern, 1) === formatBurstFilename(pattern, 2);
  for (let index = repeated ? Math.max(0, pageCount - 1) : 0; index < pageCount; index++) {
    signal.throwIfAborted();
    const path = formatBurstFilename(pattern, index + 1);
    // The compatibility runner publishes only the final value of a repeated
    // filename, and never publishes the stdin/stdout sentinel as a file.
    if (path === "-" || path === report) continue;
    const copy = await createRetainedPageCopy(document, [index], storage, { signal, preserveCatalog: true });
    let edited: Awaited<ReturnType<typeof editRetainedDocument>> | undefined;
    let plaintext: PdfFileSource | undefined;
    let failed = false;
    try {
      edited = await editRetainedDocument(await copy.openDocument(), storage, {
        signal, flattenForms: options.shouldFlatten,
        infoUpdates: ([0, 1] as const).map(index => ({ kind: "id", index, bytes: crypto.getRandomValues(new Uint8Array(16)) })),
      });
      const chunks = saveRetainedDocumentChunks(edited.document, storage, { signal, streamMode: options.uncompressStreams ? "uncompress" : options.compressStreams ? "compress" : "preserve" });
      if (options.encryption) {
        plaintext = await PdfFileSource.fromStream(storage.fs, storage.directory, chunks, { signal });
        yield { path, chunks: encryptRetainedPdfChunks(plaintext, storage, { ...options.encryption, signal }) };
      } else yield { path, chunks };
    } catch (error) { failed = true; throw error; }
    finally { const results = await Promise.allSettled([plaintext?.close(), edited?.close(), copy.close()]); if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason); }
  }
  yield { path: report, chunks: retainedInspectionReport(document, storage, false, signal, "document") };
}
