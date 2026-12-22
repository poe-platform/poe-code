import { dictGet, type PdfCosDict, type PdfCosNode } from "../ast.js";

/** Only share images whose dictionaries cannot capture page-local identities.
 * Masks, indirect color spaces and other referenced dependencies keep the
 * ordinary copy path. Deep dictionaries conservatively keep that path too. */
export function* sharedImageSteps(dict: PdfCosDict): Generator<void, boolean, void> {
  const subtype = dictGet(dict, "Subtype");
  if (subtype?.kind !== "name" || subtype.decoded !== "Image") return false;
  function* direct(node: PdfCosNode, depth: number): Generator<void, boolean, void> {
    yield;
    if (depth >= 64 || node.kind === "ref" || node.kind === "stream") return false;
    if (node.kind === "dict") {
      for (const entry of node.entries) {
        // Stream writers replace only this top-level operand with the byte count.
        // Parsing and copying have already validated/resolved the source stream.
        if (depth === 0 && entry.key.decoded === "Length") { yield; continue; }
        if (!(yield* direct(entry.value, depth + 1))) return false;
      }
    } else if (node.kind === "array") {
      for (const item of node.items) if (!(yield* direct(item, depth + 1))) return false;
    }
    return true;
  }
  return yield* direct(dict, 0);
}
