import { PagedStorage } from "@poe-code/safe-fs/storage";
import { dictGet, type PdfCosDict } from "../ast.js";
import { PdfRetainedJpeg } from "../extract/retained-jpeg.js";
import { PdfFileSource } from "../source.js";
import type { PdfIndexStorage } from "./object-index.js";
import type { PdfInflateOptions } from "./flate-stream.js";

export async function* decodePdfJpegChunks(input: AsyncIterable<Uint8Array>, parms: PdfCosDict | undefined, storage: PdfIndexStorage, options: PdfInflateOptions): AsyncGenerator<Uint8Array> {
  const source = await PdfFileSource.fromStream(storage.fs, storage.directory, input, { ...options, ...(options.maxDecodedBytes === undefined ? {} : { maxInputBytes: options.maxDecodedBytes }) });
  const releases: Array<() => void> = [];
  let backing: PagedStorage | undefined, jpeg: PdfRetainedJpeg | undefined;
  try {
    backing = new PagedStorage({ fs: storage.fs, cwd: storage.directory, env: {}, signal: options.signal ?? new AbortController().signal, ...(options.memoryBudget ? { memoryBudget: options.memoryBudget } : {}) });
    const colorTransform = parms && dictGet(parms, "ColorTransform");
    jpeg = await PdfRetainedJpeg.open(source, { preserveSamples: true, isSourcePdf: true, coefficientStorage: backing,
      ...(options.signal ? { signal: options.signal } : {}), ...(options.maxDecodedBytes === undefined ? {} : { maxOutputBytes: options.maxDecodedBytes }),
      colorTransform: colorTransform?.kind === "number" ? colorTransform.value : undefined,
      onDecoderAllocation(bytes) { const release = options.memoryBudget?.reserve(bytes); if (release) releases.push(release); } });
    const release = options.memoryBudget?.reserve(jpeg.width * (jpeg.components + 4));
    try { yield* jpeg.rows(); } finally { release?.(); }
  } finally {
    jpeg?.close();
    try { await backing?.close(); } finally { try { await source.close(); } finally { for (const release of releases) release(); } }
  }
}
