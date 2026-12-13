import { dictGet, PdfError, type PdfCosArray, type PdfCosNode, type PdfStoredItems } from "@poe-code/pdf-ast";

type ArrayItem = { kind: "array-item"; items: PdfStoredItems; position: number };
type Identity = string | PdfCosNode;

/** Only Kids edges participate: Parent and shared resource links are not cycles. */
export function* checkPageTree(root: PdfCosNode, maxDepth: number): Generator<PdfCosNode | ArrayItem | undefined, string | undefined, PdfCosNode | undefined> {
  const catalog = yield root;
  let node = catalog?.kind === "dict" ? dictGet(catalog, "Pages") : undefined;
  const active = new Set<Identity>(), completed = new Set<Identity>();
  const stack: { key: Identity; kids: PdfCosArray; index: number; position: number }[] = [];
  let turns = 0;
  while (node || stack.length) {
    if (++turns % 64 === 0) yield undefined;
    if (!node) {
      const frame = stack[stack.length - 1]!;
      const stored = frame.kids.storedItems;
      if (frame.index === (stored?.length ?? frame.kids.items.length)) {
        active.delete(frame.key); completed.add(frame.key); stack.pop(); continue;
      }
      if (stored) {
        const record = yield { kind: "array-item", items: stored, position: frame.position };
        if (record?.kind !== "array" || record.items[0]?.kind !== "number") throw new Error("Invalid stored page-tree item");
        frame.position = record.items[0].value; node = record.items[1];
      } else node = frame.kids.items[frame.index];
      frame.index++;
      if (!node) continue;
    }
    const current = node; node = undefined;
    const key = current.kind === "ref" ? `${current.objectNumber} ${current.generationNumber}` : current;
    if (active.has(key)) return "Loop detected in /Pages structure (getAllPages)";
    if (completed.has(key)) continue;
    if (stack.length > maxDepth) throw new PdfError("E_LIMIT", "PDF page tree depth limit exceeded");
    const value = yield current;
    const kids = yield value?.kind === "dict" ? dictGet(value, "Kids") : undefined;
    if (kids?.kind !== "array") { completed.add(key); continue; }
    active.add(key);
    // Keep sibling cursors, rather than copying wide Kids arrays or recursing.
    stack.push({ key, kids, index: 0, position: kids.storedItems?.position ?? -1 });
  }
}
