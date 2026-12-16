import { cosArray, cosDict, dictGet, dictSet, type PdfCosDict, type PdfCosNode, type PdfCosString } from "../ast.js";

type Request = { read: PdfCosNode | undefined; source: boolean; depth: number } | { copy: PdfCosNode } | { write: PdfCosDict };

function compare(left: PdfCosString, right: PdfCosString): number {
  for (let index = 0; index < Math.min(left.bytes.length, right.bytes.length); index++) {
    if (left.bytes[index] !== right.bytes[index]) return left.bytes[index]! - right.bytes[index]!;
  }
  return left.bytes.length - right.bytes.length;
}

/** Merge every name-tree category, retaining the first value for equal byte keys.
 * Values are copied through the page copier so destinations retain page identity.
 * Drivers admit all yielded structural values before resuming this traversal. */
export function* mergeNamesSteps(catalog: PdfCosDict, incoming: PdfCosNode | undefined, includeEmbeddedFiles = true): Generator<Request, void, PdfCosNode | undefined> {
  const sourceNames = yield { read: incoming, source: true, depth: 0 };
  if (sourceNames?.kind !== "dict") return;
  const previous = yield { read: dictGet(catalog, "Names"), source: false, depth: 0 };
  const names = previous?.kind === "dict" ? previous : cosDict({});
  for (const entry of sourceNames.entries) {
    if (!includeEmbeddedFiles && entry.key.decoded === "EmbeddedFiles") continue;
    const pairs: { key: PdfCosString; value: PdfCosNode; source: boolean }[] = [];
    function* collect(node: PdfCosNode | undefined, source: boolean, depth: number, seen: Set<number>): Generator<Request, void, PdfCosNode | undefined> {
      if (node?.kind === "ref") {
        if (seen.has(node.objectNumber)) return;
        seen.add(node.objectNumber);
      }
      const tree = yield { read: node, source, depth };
      if (tree?.kind !== "dict") return;
      const values = yield { read: dictGet(tree, "Names"), source, depth };
      if (values?.kind === "array") for (let at = 0; at + 1 < values.items.length; at += 2) {
        const key = yield { read: values.items[at], source, depth };
        if (key?.kind === "string") pairs.push({ key, value: values.items[at + 1]!, source });
      }
      const kids = yield { read: dictGet(tree, "Kids"), source, depth };
      if (kids?.kind === "array") for (const kid of kids.items) yield* collect(kid, source, depth + 1, seen);
    }
    yield* collect(dictGet(names, entry.key.decoded), false, 0, new Set());
    yield* collect(entry.value, true, 0, new Set());
    pairs.sort((a, b) => compare(a.key, b.key));
    const values: PdfCosNode[] = [];
    let last: PdfCosString | undefined;
    for (const pair of pairs) {
      if (last && compare(last, pair.key) === 0) continue;
      const value = pair.source ? yield { copy: pair.value } : pair.value;
      if (value) values.push(pair.key, value);
      last = pair.key;
    }
    const tree = yield { write: cosDict({ Names: cosArray(values) }) };
    if (tree) dictSet(names, entry.key.decoded, tree);
  }
  if (!names.entries.length) return;
  const reference = yield { write: names };
  if (reference) dictSet(catalog, "Names", reference);
}
