import { cosArray, cosDict, cosName, cosNumber, dictGet, dictSet, type PdfCosDict, type PdfCosNode, type PdfDocument } from "@poe-code/pdf-ast";

/** A one-page output starts at zero, carrying the selected page's effective label. */
export function* selectPageLabel(source: PdfDocument, page: number): Generator<void, PdfCosDict | undefined, void> {
  const root = source.cos.resolveDict(source.cos.rootRef)!;
  const labels = dictGet(root, "PageLabels");
  if (!labels) return;
  const pending = [labels], visited = new Set<number>();
  let start = -1, selected: PdfCosDict | undefined;
  while (pending.length) {
    yield;
    const node = pending.pop()!;
    if (node.kind === "ref") { if (visited.has(node.objectNumber)) continue; visited.add(node.objectNumber); }
    const tree = source.cos.resolveDict(node);
    if (!tree) continue;
    const nums = source.cos.resolveArray(dictGet(tree, "Nums"));
    if (nums) for (let i = 0; i + 1 < nums.items.length; i += 2) {
      yield;
      const index = source.cos.resolve(nums.items[i]), label = source.cos.resolveDict(nums.items[i + 1]);
      if (index?.kind === "number" && Number.isSafeInteger(index.value) && index.value >= 0 && index.value <= page && index.value >= start && label) {
        start = index.value; selected = label;
      }
    }
    const kids = source.cos.resolveArray(dictGet(tree, "Kids"));
    if (kids) for (let i = kids.items.length - 1; i >= 0; i--) { yield; pending.push(kids.items[i]!); }
  }
  const fields: Record<string, PdfCosNode> = {};
  if (selected) for (const key of ["S", "P", "St"]) {
    const value = source.cos.resolve(dictGet(selected, key));
    if (value) fields[key] = value;
  }
  else { fields.S = cosName("D"); start = 0; }
  const label = cosDict(fields);
  if (fields.S) dictSet(label, "St", cosNumber((fields.St?.kind === "number" ? fields.St.value : 1) + page - start));
  return cosDict({ Nums: cosArray([cosNumber(0), label]) });
}
