import { fieldReportSteps } from "./field-report.js";
import type { PdfCosNode, PdfMemoryBudget, PdfRetainedDocument } from "@poe-code/pdf-ast";

/** Resolve and encode bounded report chunks without collecting the report. */
export async function* retainedFieldReport(document: PdfRetainedDocument, utf8: boolean, signal: AbortSignal, memoryBudget?: PdfMemoryBudget): AsyncGenerator<Uint8Array> {
  const encoder = new TextEncoder(), steps = fieldReportSteps(document.crossReference.rootRef, utf8, document.depthLimit, memoryBudget);
  let resolved: PdfCosNode | undefined, work = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      const next = steps.next(resolved); if (next.done) return;
      resolved = undefined;
      if (typeof next.value === "string") yield encoder.encode(next.value);
      else { const found = await document.lookup(next.value); if (!found?.stream) resolved = found?.value; }
    }
  } finally { steps.return(); }
}
