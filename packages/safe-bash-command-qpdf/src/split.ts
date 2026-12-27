import { saveDeterministicRetainedDocumentChunks } from "./deterministic-id.js";
import { setRetainedPdfVersion } from "./pdf-version.js";
import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { iterateQpdfPageRange } from "./page-range.js";
import type { RetainedQpdfOptions } from "./retained.js";
import { dictGet, copyRetainedPagesChunks, createRetainedPageCopy, saveRetainedDocumentChunks, type PdfIndexStorage, type PdfOutputEntry, type PdfRetainedDocument } from "@poe-code/pdf-ast";

export function formatSplitName(template: string, total: number, group: number, start: number, end: number): string {
  const padLen = String(total).length;
  const first = String(start).padStart(padLen, "0"), last = String(end).padStart(padLen, "0");
  const range = group === 1 ? first : `${first}-${last}`;
  if (template.includes("%d")) return template.replace("%d", range);
  const extension = template.toLowerCase().endsWith(".pdf") ? template.slice(-4) : "";
  const stem = extension ? template.slice(0, -4) : template;
  return `${stem}-${range}${extension}`;
}

export async function* splitPageOutputs(document: PdfRetainedDocument, storage: PdfIndexStorage, target: string, group: number,
  edits: RetainedQpdfOptions["rotateSpecs"], signal: AbortSignal, decodeLevel: RetainedQpdfOptions["decodeLevel"], normalizeContent = false, linearize = false, objectStreams: RetainedQpdfOptions["objectStreamsMode"] = "preserve", qdf = false, streamDataMode: RetainedQpdfOptions["streamDataMode"] = "preserve", version?: string, compressionLevel?: number, deterministicId = false): AsyncGenerator<PdfOutputEntry> {
  const backing = edits.length ? new PagedStorage({ fs: storage.fs, cwd: storage.directory, env: {}, signal }) : undefined;
  const rotations = backing ? new IntegerTable(backing) : undefined;
  let failed = false;
  try {
    let count = 0;
    for await (const page of document.pages()) {
      if (rotations) {
        let rotation = 0;
        for await (const ancestor of document.pageAncestors(page.dict, ["Rotate"])) {
          const value = (await document.lookup(dictGet(ancestor, "Rotate")))?.value;
          if (value?.kind === "number" && value.isInteger && !value.raw.includes(".")) {
            rotation = value.value % 90 === 0 ? ((value.value % 360) + 360) % 360 : 0;
            break;
          }
        }
        await rotations.set(BigInt(count), BigInt(rotation / 90));
      }
      count++;
    }
    for (const edit of edits) for (const number of iterateQpdfPageRange(edit.range, count)) {
      signal.throwIfAborted();
      const index = BigInt(number - 1), current = edit.relative ? (await rotations!.get(index))! % 4n : 0n;
      const delta = BigInt(edit.angle / 90 * (edit.relative ? edit.sign : 1));
      await rotations!.set(index, ((current + delta) % 4n + 4n) % 4n + 4n);
    }
    const source = await document.info(), metadata: Record<string, string> = {};
    for (const key of ["Title", "Author", "Subject", "Keywords"]) if (source[key]) metadata[key] = source[key]!;
    const pageRotation = rotations ? async (ignoredDocument: PdfRetainedDocument, index: number) => {
      const value = await rotations.get(BigInt(index)); return value !== undefined && value >= 4n ? Number(value % 4n) * 90 : undefined;
    } : undefined;
    for (let start = 0; start < count; start += group) {
      signal.throwIfAborted(); const end = Math.min(count, start + group);
      function* indices() { for (let index = start; index < end; index++) yield index; }
      const configured = { ...(version ? { version: version.slice(0, 3) } : {}), metadata, signal, compressionLevel, selectPageLabels: true, normalizeContent, decodeLevel, compressStreams: streamDataMode === "compress", uncompressStreams: streamDataMode === "uncompress", linearize, objectStreams, qdf, ...(pageRotation ? { pageRotation } : {}) };
      async function* chunks() {
        if (!deterministicId && !Number(version?.split(".")[2] ?? 0)) { yield* copyRetainedPagesChunks(document, indices(), storage, configured); return; }
        const copy = await createRetainedPageCopy([{ document, indices: indices() }], storage, { ...configured, normalizeContent: false, uncompressStreams: false });
        let versioned: Awaited<ReturnType<typeof setRetainedPdfVersion>> | undefined;
        try {
          const copied = await copy.openDocument();
          if (Number(version?.split(".")[2] ?? 0)) versioned = await setRetainedPdfVersion(copied, storage, version!, signal);
          yield* (deterministicId ? saveDeterministicRetainedDocumentChunks : saveRetainedDocumentChunks)(versioned?.document ?? copied, storage, { ...configured, ...(streamDataMode === "uncompress" ? { streamMode: "uncompress" as const } : {}) });
        } finally { try { await versioned?.close(); } finally { await copy.close(); } }
      }
      yield { name: formatSplitName(target, count, group, start + 1, end), chunks: chunks() };
    }
  } catch (error) { failed = true; throw error; }
  finally { await backing?.close().catch(error => { if (!failed) return Promise.reject(error); }); }
}
