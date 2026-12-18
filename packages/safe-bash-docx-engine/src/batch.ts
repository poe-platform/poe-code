import { measurePackageResourceSerialization } from "./ancillary-resources.js";
import { executeUtilityBatchItem } from "./utility-batch-item.js";
import { archiveSettings, InputTypeError, type DocumentArchive } from "./archive.js";
import { docxBatchMutates, validateDocxBatch, validateDocxInvocation, type DocxBatch } from "./invocation.js";
import { documentBatchActions } from "./batch-operations.js";
import { DocumentSession } from "./document-session.js";
import { publishDocumentArchive, type PublicationContext, type PublicationOptions } from "./publication.js";
import type { DocumentModelContext } from "./model-context.js";
import { closedRecord, type Location } from "./location-token.js";
import type { DocxBatchItem } from "./operation-types.js";
import { applyStyleModelBatch } from "./style-model-batch.js";
import type { ModelBatchItemResult } from "./model-batch-effects.js";

export interface DocumentBatchItemResult {
  readonly id: string;
  readonly version: 1;
  readonly operation: string;
  readonly ok: true;
  readonly data: unknown;
  readonly affected: number;
  readonly warnings: readonly { readonly code: string; readonly message: string }[];
  readonly errors: readonly never[];
  readonly locations: readonly Location[];
}
export interface DocumentBatchData {
  readonly results: readonly (DocumentBatchItemResult | ModelBatchItemResult)[];
  readonly publication: { readonly changed: boolean; readonly changes: readonly { readonly kind: "add" | "set" | "remove" | "replace"; readonly before: Location | null; readonly after: Location | null }[]; readonly dryRun: boolean; readonly output: { readonly path: string | null; readonly bytes: number; readonly sha256: string } | null } | null;
}
export interface DocumentBatchInput { readonly version: 1; readonly operations: readonly (DocxBatchItem & { readonly id?: string })[] }
export type DocumentBatchOptions = PublicationOptions & { readonly limit?: readonly { readonly name: import("./budget.js").DocumentLimitName; readonly value: number }[]; readonly author?: string; readonly timestamp?: string };

/** Syntax is admitted as a whole; effects stay local until the single outer publication. */
export async function executeDocumentBatch(input: Uint8Array, value: unknown, options: DocumentBatchOptions, context: PublicationContext & Pick<DocumentModelContext, "binaryResolver" | "registerCleanup" | "fontResolver">): Promise<DocumentBatchData> {
  const settings = archiveSettings(context);
  closedRecord(options, ["input", "output", "inPlace", "force", "dryRun", "json", "limit", "author", "timestamp"]);
  if (![Object.prototype, null].includes(Object.getPrototypeOf(options))) throw new InputTypeError("Expected owned batch options.");
  if (options.input !== undefined) {
    closedRecord(options.input, ["path", "stat"]);
    if (!options.input.stat || typeof options.input.stat !== "object" || Reflect.ownKeys(options.input.stat).some(key => !Object.hasOwn(Object.getOwnPropertyDescriptor(options.input!.stat, key)!, "value"))) throw new InputTypeError("Expected owned input identity.");
  }
  const { input: identity, ...operationOptions } = options;
  const initial = validateDocxBatch(value, settings.budget, { author: options.author, timestamp: options.timestamp });
  const invocation = validateDocxInvocation({ operation: "batch", inputs: [identity?.path ?? "document"], options: { ...operationOptions, ...initial } }, settings.budget);
  const batch = { version: 1, operations: invocation.options.operations } as DocxBatch;
  const budget = settings.budget.lower(Object.fromEntries((options.limit ?? []).map(item => [item.name, item.value])));
  if (batch.operations.length && batch.operations.some(item => !documentBatchActions.has(item.operation) || item.resultHandle)) {
    const model = await applyStyleModelBatch(input, batch, { ...settings, budget,
      ...(context.binaryResolver ? {binaryResolver: context.binaryResolver} : {}),
      ...(context.registerCleanup ? {registerCleanup: context.registerCleanup} : {}),
      ...(context.fontResolver ? {fontResolver: context.fontResolver} : {}),
      ...(options.timestamp === undefined ? {} : {timestamp: new Date(options.timestamp)}),
      ...(options.author === undefined ? {} : {author: options.author}) });
    const mutates = docxBatchMutates(batch);
    const publication: DocumentBatchData["publication"] = mutates ? {changed: model.affected > 0, changes: model.changes, dryRun: options.dryRun ?? false, output: null} : null;
    const prospective = publication ? {...publication, output: options.dryRun ? null : {path: options.inPlace ? identity?.path ?? null : options.output === "-" ? null : options.output ?? null, bytes: settings.limits.maxArchiveBytes, sha256: "0".repeat(64)}} : null;
    measurePackageResourceSerialization({version: 1, operation: "batch", ok: true,
      data: {results: model.operationResults, publication: prospective}, warnings: [], errors: [], affected: model.affected, locations: []}, budget, 1);
    if (publication) {
      const {limit: ignoredLimit, author: ignoredAuthor, timestamp: ignoredTimestamp, ...intent} = options;
      const published = await model.publish(intent, {...context, ...settings, budget});
      if (published.published.length) Object.assign(publication, {output: {path: options.output === "-" ? null : published.published[0]!.path, bytes: published.published[0]!.bytes, sha256: published.archiveSha256!}});
    }
    return {results: model.operationResults, publication};
  }
  budget.charge("batchOperations", batch.operations.length);
  if (!batch.operations.length) return { results: [], publication: null };
  const session = await DocumentSession.open(input, { ...context, ...settings, budget });
  let publicationSource: DocumentArchive = session.baseline;
  const results: DocumentBatchItemResult[] = [];
  const changes: NonNullable<DocumentBatchData["publication"]>["changes"][number][] = [];
  let changed = false;
  let resultsBytes = 2; // Array brackets; each result is measured only once.
  for (const [index, item] of batch.operations.entries()) {
    const id = item.id ?? `step${index + 1}`;
    try {
      await budget.checkpoint(1);
      const step = await executeUtilityBatchItem(input, item, id, session);
      results.push(step.result);
      changes.push(...step.changes);
      changed ||= step.changed;
      if (item.operation === "signatures.remove" && step.changed) publicationSource = await session.snapshot();
      const prefixBytes = resultsBytes + (index ? 1 : 0);
      resultsBytes = measurePackageResourceSerialization(step.result, budget, prefixBytes);
      budget.charge("retainedBytes", resultsBytes - prefixBytes);
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error("Document batch operation failed.", { cause });
      Object.assign(error, { operationIndex: index, operationId: id });
      throw error;
    }
  }
  const mutates = docxBatchMutates(batch);
  const publication: DocumentBatchData["publication"] = mutates ? { changed, changes, dryRun: options.dryRun ?? false, output: null } : null;
  const prospective = { results, publication: publication ? { ...publication, output: options.dryRun ? null : { path: options.inPlace ? identity?.path ?? null : options.output === "-" ? null : options.output ?? null, bytes: Math.min(settings.limits.maxArchiveBytes, Number.MAX_SAFE_INTEGER), sha256: "0".repeat(64) } } : null };
  measurePackageResourceSerialization({ version: 1, operation: "batch", ok: true, data: prospective, warnings: [], errors: [], affected: results.reduce((sum, result) => sum + result.affected, 0), locations: [] }, budget, 1);
  if (mutates) {
    const archive: DocumentArchive = await session.snapshot();
    const { limit: ignoredLimit, author: ignoredAuthor, timestamp: ignoredTimestamp, ...intent } = options;
    const published = await publishDocumentArchive(archive, intent, { ...context, ...settings, budget }, publicationSource);
    if (publication && published.published.length) Object.assign(publication, { output: { path: options.output === "-" ? null : published.published[0]!.path, bytes: published.published[0]!.bytes, sha256: published.archiveSha256! } });
  }
  return { results: Object.freeze(results), publication };
}
