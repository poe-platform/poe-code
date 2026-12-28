import { PdfDocument, cosArray, cosDict, cosNumber, dictGet, dictSet, type PdfCosDict, type PdfCosNode } from "@poe-code/pdf-ast";

/** Labels belong to source pages, so each discontinuity starts a new output range. */
export function* copySelectedPageLabels(target: PdfDocument, source: PdfDocument, indices: readonly number[]): Generator<void, void, void> {
  const ranges = new Map<number, PdfCosDict>(), visited = new Set<number>();
  const root = source.cos.resolveDict(source.cos.rootRef)!;
  const pending: PdfCosNode[] = [];
  const labels = dictGet(root, "PageLabels"); if (labels) pending.push(labels);
  while (pending.length) {
    yield;
    const node = pending.pop()!;
    if (node.kind === "ref") { if (visited.has(node.objectNumber)) continue; visited.add(node.objectNumber); }
    const tree = source.cos.resolveDict(node); if (!tree) continue;
    const nums = source.cos.resolveArray(dictGet(tree, "Nums"));
    if (nums) for (let i = 0; i + 1 < nums.items.length; i += 2) {
      yield;
      const index = source.cos.resolve(nums.items[i]), label = source.cos.resolveDict(nums.items[i + 1]);
      if (index?.kind === "number" && label) ranges.set(index.value, label);
    }
    const kids = source.cos.resolveArray(dictGet(tree, "Kids"));
    if (kids) for (let i = kids.items.length - 1; i >= 0; i--) pending.push(kids.items[i]!);
  }
  const catalog = target.cos.resolveDict(target.cos.rootRef)!;
  const tree = target.cos.resolveDict(dictGet(catalog, "PageLabels"));
  let nums = tree && target.cos.resolveArray(dictGet(tree, "Nums"));
  if ((!ranges.size && !nums) || !indices.length) return;
  if (!nums) {
    nums = cosArray(target.getPageCount() ? [cosNumber(0), cosDict({ St: cosNumber(1) })] : []);
    dictSet(catalog, "PageLabels", target.cos.allocateObject(cosDict({ Nums: nums })));
  }
  const starts = [...ranges.keys()].sort((a, b) => a - b);
  let previous = -2, previousStart = -1;
  for (const [position, index] of indices.entries()) {
    yield;
    let low = 0, high = starts.length;
    while (low < high) { const middle = Math.floor((low + high) / 2); if (starts[middle]! <= index) low = middle + 1; else high = middle; }
    const start = starts[low - 1] ?? 0;
    if (index !== previous + 1 || start !== previousStart) {
      const original = low ? ranges.get(start)! : cosDict({ St: cosNumber(target.getPageCount() + position + 1) });
      const label = cosDict({});
      for (const key of ["S", "P", "St"]) { const value = source.cos.resolve(dictGet(original, key)); if (value) dictSet(label, key, value); }
      if (dictGet(label, "S")) {
        const number = dictGet(label, "St");
        dictSet(label, "St", cosNumber((number?.kind === "number" ? number.value : 1) + index - start));
      }
      nums.items.push(cosNumber(target.getPageCount() + position), label);
    }
    previous = index; previousStart = start;
  }
}
