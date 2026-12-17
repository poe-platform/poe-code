import { PdfError, PdfMemoryArena, dictGet, type PdfCosNode, type PdfMemoryBudget, type PdfStoredItems, type PdfRetainedDocument, type PdfIndexStorage } from "@poe-code/pdf-ast";

type Read = PdfCosNode | { kind: "array-item"; items: PdfStoredItems; position: number } | undefined;

/** qpdf's quick heuristic: inherited Resources, repeated indirect Resources or
 * XObject dictionaries, including those owned by nested Form XObjects. */
export function* sharedResources(root: PdfCosNode, maxDepth: number, budget?: PdfMemoryBudget): Generator<Read, boolean, PdfCosNode | undefined> {
  const nodes = new Set<string | PdfCosNode>(), resources = new Set<string>();
  const memory = new PdfMemoryArena(budget);
  function seen(node: PdfCosNode | undefined, owners: Set<string | PdfCosNode>): boolean {
    if (!node) return false;
    const key = node.kind === "ref" ? `${node.objectNumber} ${node.generationNumber}` : node;
    if (owners.has(key)) return true;
    memory.retain(128); owners.add(key); return false;
  }
  function* visit(node: PdfCosNode | undefined, depth: number): Generator<Read, boolean, PdfCosNode | undefined> {
    if (!node || seen(node, nodes)) return false;
    if (depth > maxDepth) throw new PdfError("E_LIMIT", "PDF resource traversal depth limit exceeded");
    const value = yield node;
    const dict = value?.kind === "stream" ? value.dict : value;
    if (dict?.kind !== "dict") return false;
    const kids = yield dictGet(dict, "Kids");
    if (kids?.kind === "array") {
      if (dictGet(dict, "Resources")) return true;
      if (kids.storedItems) {
        let position = kids.storedItems.position;
        for (let i = 0; i < kids.storedItems.length; i++) {
          const record = yield { kind: "array-item", items: kids.storedItems, position };
          if (record?.kind !== "array" || record.items[0]?.kind !== "number") throw new Error("Invalid stored page-tree item");
          position = record.items[0].value;
          if (yield* visit(record.items[1], depth + 1)) return true;
        }
      } else for (const child of kids.items) if (yield* visit(child, depth + 1)) return true;
    } else {
      const owner = dictGet(dict, "Resources");
      if (owner?.kind === "ref" && seen(owner, resources)) return true;
      const resolved = yield owner;
      const xobjects = resolved?.kind === "dict" ? dictGet(resolved, "XObject") : undefined;
      if (xobjects?.kind === "ref" && seen(xobjects, resources)) return true;
      const entries = yield xobjects;
      if (entries?.kind === "dict") for (const entry of entries.entries) {
        const object = yield entry.value;
        const form = object?.kind === "stream" ? object.dict : object;
        const subtype = form?.kind === "dict" ? dictGet(form, "Subtype") : undefined;
        if (subtype?.kind === "name" && subtype.decoded === "Form" && (yield* visit(entry.value, depth + 1))) return true;
      }
    }
    return false;
  }
  try {
    const catalog = yield root;
    return yield* visit(catalog?.kind === "dict" ? dictGet(catalog, "Pages") : undefined, 0);
  } finally { memory.close(); }
}

export async function retainedSharedResources(document: PdfRetainedDocument, storage: PdfIndexStorage, signal: AbortSignal): Promise<boolean> {
  const scan = sharedResources(document.crossReference.rootRef, document.depthLimit, storage.memoryBudget);
  try {
    let step = scan.next(), turns = 0;
    while (!step.done) {
      signal.throwIfAborted();
      if (++turns % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      const request = step.value;
      step = scan.next(request?.kind === "array-item" ? await document.readArrayItem(request.items, request.position) : (await document.lookup(request))?.value);
    }
    return step.value;
  } finally { scan.return(false); }
}
