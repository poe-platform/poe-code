import { cosName, decodePdfString, dictGet, resolveDestinationPageIndex, type PdfDocument, type PdfCosNode } from "@poe-code/pdf-ast";

/** Detach the bounded view operands before the input document is discarded. */
export function outlineDestination(document: PdfDocument, value: PdfCosNode | undefined): { pageIndex: number; view: PdfCosNode[] } | undefined {
  const cos = document.cos;
  let node = cos.resolve(value);
  if (node?.kind === "dict") {
    const action = cos.resolve(dictGet(node, "S"));
    if (action?.kind === "name" && action.decoded !== "GoTo") return undefined;
    node = cos.resolve(dictGet(node, "D") ?? dictGet(node, "Dest"));
  }
  if (node?.kind === "name" || node?.kind === "string") {
    const name = node.kind === "name" ? node.decoded : decodePdfString(node);
    const catalog = cos.resolveDict(cos.rootRef)!;
    const legacy = cos.resolveDict(dictGet(catalog, "Dests"));
    let found = legacy && dictGet(legacy, name);
    if (!found) {
      const names = cos.resolveDict(dictGet(catalog, "Names"));
      const stack = names ? [dictGet(names, "Dests")] : [], seen = new Set<number>();
      while (stack.length && !found) {
        const entry = stack.pop();
        if (entry?.kind === "ref") {
          if (seen.has(entry.objectNumber)) continue;
          seen.add(entry.objectNumber);
        }
        const tree = cos.resolveDict(entry); if (!tree) continue;
        const pairs = cos.resolveArray(dictGet(tree, "Names"));
        for (let i = 0; pairs && i + 1 < pairs.items.length; i += 2) {
          const key = cos.resolve(pairs.items[i]);
          if ((key?.kind === "string" ? decodePdfString(key) : key?.kind === "name" ? key.decoded : undefined) === name) { found = pairs.items[i + 1]; break; }
        }
        const kids = cos.resolveArray(dictGet(tree, "Kids"));
        if (kids) for (let i = kids.items.length - 1; i >= 0; i--) stack.push(kids.items[i]);
      }
    }
    node = cos.resolve(found);
    if (node?.kind === "dict") node = cos.resolve(dictGet(node, "D"));
  }
  if (node?.kind !== "array" || node.items.length > 6) return undefined;
  const pageIndex = resolveDestinationPageIndex(document, node);
  if (pageIndex === undefined) return undefined;
  const view: PdfCosNode[] = [];
  for (const item of node.items.slice(1)) {
    const scalar = cos.resolve(item);
    if (!scalar || (view.length === 0 ? scalar.kind !== "name" : scalar.kind !== "number" && scalar.kind !== "null")) return undefined;
    view.push(scalar);
  }
  return { pageIndex, view: view.length ? view : [cosName("Fit")] };
}
