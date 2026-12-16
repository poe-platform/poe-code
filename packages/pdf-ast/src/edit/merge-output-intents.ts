import { cosArray, dictDelete, dictGet, dictSet, type PdfCosDict, type PdfCosNode } from "../ast.js";

export type PdfOutputIntentWarning = { readonly kind: "missing"; readonly identifier: Uint8Array } | { readonly kind: "invalid" | "different" };
export type OutputIntentMergeMode = "first" | "merge" | "done";
type Request = { read: PdfCosNode | undefined; source: boolean } | { copy: PdfCosNode } | { warning: PdfOutputIntentWarning };

/** Poppler pdfunite keeps the first source's profiles and compares identifier bytes. */
export function* mergeOutputIntentsSteps(catalog: PdfCosDict, incoming: PdfCosNode | undefined, mode: OutputIntentMergeMode): Generator<Request, OutputIntentMergeMode, PdfCosNode | undefined> {
  if (mode === "done") return mode;
  const source = yield { read: incoming, source: true };
  if (mode === "first") {
    if (source?.kind !== "array" || !source.items.length) return "done";
    const intents = cosArray([]);
    for (const item of source.items) {
      const intent = yield { read: item, source: true };
      if (intent?.kind === "dict") {
        const copied = yield { copy: item };
        if (copied) intents.items.push(copied);
      }
    }
    if (!intents.items.length) return "done";
    dictSet(catalog, "OutputIntents", intents);
    return "merge";
  }
  if (source?.kind !== "array" || !source.items.length) {
    // 24.08 warns but leaves the existing array intact and breaks its source loop.
    yield { warning: { kind: "different" } };
    return "done";
  }
  const intents = dictGet(catalog, "OutputIntents");
  if (intents?.kind !== "array") return "done";
  for (let index = intents.items.length - 1; index >= 0; index--) {
    const intent = yield { read: intents.items[index], source: false };
    const identifier = intent?.kind === "dict" ? yield { read: dictGet(intent, "OutputConditionIdentifier"), source: false } : undefined;
    let found = false;
    if (identifier?.kind === "string") {
      for (const item of source.items) {
        const candidate = yield { read: item, source: true };
        const id = candidate?.kind === "dict" ? yield { read: dictGet(candidate, "OutputConditionIdentifier"), source: true } : undefined;
        if (id?.kind === "string" && id.bytes.length === identifier.bytes.length && id.bytes.every((byte, at) => byte === identifier.bytes[at])) { found = true; break; }
      }
    }
    if (!found) {
      intents.items.splice(index, 1);
      if (intent?.kind === "dict") yield { warning: identifier?.kind === "string" ? { kind: "missing", identifier: identifier.bytes } : { kind: "invalid" } };
    }
  }
  if (!intents.items.length) dictDelete(catalog, "OutputIntents");
  return "merge";
}
