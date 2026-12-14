import { mergePdfResourceDictionaries, readPdfDictionaryValue } from "./stored-dictionary.js";
import { StoredReferenceMembership } from "./stored-reference-membership.js";
import { readStoredRecord } from "./stored-record.js";
import { cosBool, cosArray, cosNumber, cosDict, type PdfDictEntry, type PdfCosDict, type PdfCosNode, type PdfCosRef, type PdfCosStream } from "../ast.js";
import { decodePdfStreamChunks } from "../cos/filter-stream.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import type { PdfRetainedReader, PdfRetainedPage } from "../retained-reader.js";
import { preparePageAppearanceSteps, type PdfAppearanceResult } from "./appearance.js";
import type { PdfContentEvent } from "./parser.js";
import { parseContentStreamEvents } from "./range-events.js";
import type { PdfRetainedEvaluationOptions } from "./retained-evaluator.js";

export interface PdfRetainedPageEvaluationOptions extends PdfRetainedEvaluationOptions {
  readonly hideAnnotations?: boolean;
}

/** Generated widget resources precede base-page evaluation, just
 * as in the buffered API. A prepass avoids retaining an appearance plan or its
 * content: each cursor closes before the next annotation. */
export async function prepareRetainedPageContent(document: PdfRetainedReader, page: PdfRetainedPage,
  pageResources: PdfCosDict, rotation: number, storage: PdfIndexStorage, options: PdfRetainedPageEvaluationOptions) {
  options.onAllocation?.(64);
  const resources = cosDict(); const identities = new WeakMap<PdfCosStream, PdfCosRef>();
  const chunkBytes = options.chunkBytes ?? 4096;
  async function resolve(node: PdfCosNode | undefined, arrayPathPrefix?: readonly string[]) {
    options.signal?.throwIfAborted(); options.onAllocation?.(64);
    const resolved = await document.lookup(node, undefined, arrayPathPrefix);
    if (resolved?.stream && resolved.reference && resolved.value.kind === "dict") {
      options.onAllocation?.(128);
      const stream: PdfCosStream = { kind: "stream", dict: resolved.value, rawBytes: new Uint8Array() };
      identities.set(stream, resolved.reference); return stream;
    }
    return resolved?.value;
  }
  async function* cursor(stream: PdfCosStream) {
    const reference = identities.get(stream);
    const chunks = reference ? document.objects.decodeStream(reference.objectNumber, reference.generationNumber)
      : decodePdfStreamChunks(stream.dict, async function* () { yield stream.rawBytes; }, { chunkBytes, ...(options.signal ? { signal: options.signal } : {}) });
    const release = options.onAllocation?.(chunkBytes * 5);
    try { yield* parseContentStreamEvents(chunks, storage, { ...options, ...(options.imageStorage ? {pathStorage:options.imageStorage} : {}) }); }
    finally { release?.(); }
  }
  async function* appearances(outputResources: PdfCosDict, emit: boolean): AsyncGenerator<PdfContentEvent, void, void> {
    const work = preparePageAppearanceSteps(page.dict, pageResources, outputResources, rotation, options.hideAnnotations, options.onAllocation);
    let content: AsyncGenerator<PdfContentEvent, void, void> | undefined;
    let first: IteratorResult<PdfContentEvent, void> | undefined;
    const memberships = new StoredReferenceMembership(storage, options.signal, options.onAllocation);
    let failed = false;
    try {
      let step = work.next(), requests = 0;
      while (!step.done) {
        if (++requests % 256 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        options.signal?.throwIfAborted();
        const request = step.value; let result: PdfAppearanceResult;
        if (request.kind === "resolve" || request.kind === "catalog") result = await resolve(request.kind === "catalog" ? document.crossReference.rootRef : request.node, request.kind === "resolve" ? request.arrayPathPrefix : undefined);
        else if (request.kind === "dictionary-entry") {
          const record = await readStoredRecord<PdfDictEntry>(request.entries.storage, request.position, options.signal);
          result = cosArray([record.value.key, record.value.value, cosNumber(record.next)]);
        }
        else if (request.kind === "dictionary-value") result = await readPdfDictionaryValue(request.dict, request.key, options.signal, request.preserveDeferred ? {preserveDeferred:true} : {});
        else if (request.kind === "dictionary-merge") result = await mergePdfResourceDictionaries(request.destination, request.source, storage, options.signal);
        else if (request.kind === "array-reference") result = cosBool(await memberships.has(request.items, request.objectNumber));
        else if (request.kind === "array-item") {
          const record = await readStoredRecord<PdfCosNode>(request.items.storage, request.position, options.signal);
          result = cosArray([cosNumber(record.next), record.value]);
        }
        else if (request.kind === "appearance-content") {
          content = cursor(request.stream); first = await content.next(); result = !first.done;
          if (!emit || first.done) { await content.return(); content = undefined; }
        } else if (emit) {
          if (request.stream) {
            yield { kind: "begin-group", group: { kind: "graphics-group", ...(request.resources ? { resources: request.resources } : {}), ops: [] } };
            yield* request.nodes;
            // Appearance q/Q operators cannot restore the enclosing placement
            // and clip. Match the buffered parser's stream-local graphics scope.
            let depth = 0;
            while (first && !first.done) {
              const event = first.value;
              if (event.kind === "begin-group" && event.group.kind === "graphics-group") depth++;
              if (event.kind === "end-group" && event.groupKind === "graphics-group") {
                if (depth > 0) { depth--; yield event; }
              } else yield event;
              first = await content!.next();
            }
            content = undefined;
            while (depth > 0) { depth--; yield { kind: "end-group", groupKind: "graphics-group" }; }
            yield { kind: "end-group", groupKind: "graphics-group" };
          } else yield* request.nodes;
        }
        step = work.next(result);
      }
    } catch (error) { failed = true; throw error; }
    finally {
      work.return();
      const cleanup = await Promise.allSettled([content?.return(), memberships.close()]);
      if (!failed) for (const result of cleanup) if (result.status === "rejected") await Promise.reject(result.reason);
    }
  }
  for await (const ignored of appearances(resources, false)) { void ignored; }
  async function* events(): AsyncGenerator<PdfContentEvent, void, void> {
    yield { kind: "begin-group", group: { kind: "graphics-group", ops: [] } };
    const release = options.onAllocation?.(chunkBytes * 5);
    try { yield* parseContentStreamEvents(page.streamContents(), storage, { ...options, ...(options.imageStorage ? {pathStorage:options.imageStorage} : {}) }); }
    finally { release?.(); }
    yield { kind: "end-group", groupKind: "graphics-group" };
    // Keep generated widget resources from the prepass intact.
    options.onAllocation?.(64);
    yield* appearances(cosDict(), true);
  }
  return { resources, events: events() };
}
