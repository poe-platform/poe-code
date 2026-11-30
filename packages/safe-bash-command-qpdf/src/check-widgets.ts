import { dictGet, type PdfCosDict, type PdfCosNode } from "@poe-code/pdf-ast";

type ReachableFields = Set<string | PdfCosNode>;
const identity = (node: PdfCosNode) => node.kind === "ref" ? `${node.objectNumber} ${node.generationNumber}` : node;

/** Yield lookups so buffered and retained checks use the same traversal. */
export function* reachableFormFields(root: PdfCosNode, warn: (message: string) => void): Generator<PdfCosNode | undefined, ReachableFields, PdfCosNode | undefined> {
  const reachable: ReachableFields = new Set();
  const catalog = yield root;
  const form = yield catalog?.kind === "dict" ? dictGet(catalog, "AcroForm") : undefined;
  if (!form || form.kind === "null") return reachable;
  if (form.kind !== "dict") { warn("/AcroForm is not a dictionary"); return reachable; }
  const fields = yield dictGet(form, "Fields");
  if (fields?.kind !== "array") { warn("/AcroForm /Fields is not an array"); return reachable; }
  // Iterators keep wide trees from duplicating the input arrays on the stack.
  const stack = [fields.items[Symbol.iterator]()];
  while (stack.length) {
    const next = stack[stack.length - 1]!.next();
    if (next.done) { stack.pop(); continue; }
    const node = next.value, key = identity(node);
    const field = yield node;
    if (reachable.has(key)) { warn("repeated or cyclic field in /AcroForm /Fields /Kids"); continue; }
    reachable.add(key);
    if (field?.kind !== "dict") { warn("/AcroForm field is not a dictionary"); continue; }
    const kids = yield dictGet(field, "Kids");
    if (!kids || kids.kind === "null") continue;
    if (kids.kind !== "array") { warn("/AcroForm field /Kids is not an array"); continue; }
    stack.push(kids.items[Symbol.iterator]());
  }
  return reachable;
}

export function* checkPageWidgets(page: PdfCosDict, reachable: ReachableFields, warn: (message: string) => void): Generator<PdfCosNode | undefined, void, PdfCosNode | undefined> {
  const annotations = yield dictGet(page, "Annots");
  if (!annotations || annotations.kind === "null") return;
  if (annotations.kind !== "array") { warn("page /Annots is not an array"); return; }
  for (const node of annotations.items) {
    const annotation = yield node;
    if (annotation?.kind !== "dict") { warn("page annotation is not a dictionary"); continue; }
    const subtype = yield dictGet(annotation, "Subtype");
    if (subtype?.kind !== "name") { warn("page annotation /Subtype is not a name"); continue; }
    if (subtype.decoded === "Widget" && !reachable.has(identity(node))) {
      const location = node.kind === "ref" ? `object ${node.objectNumber} ${node.generationNumber}: ` : "";
      warn(`${location}this widget annotation is not reachable from /AcroForm in the document catalog`);
    }
  }
}
