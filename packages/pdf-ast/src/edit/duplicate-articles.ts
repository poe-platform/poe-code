import { cosArray, dictGet, dictSet, type PdfCosDict, type PdfCosNode, type PdfCosRef } from "../ast.js";
import { PdfError } from "../errors.js";

type Work = { page: true } | { read: PdfCosNode | undefined } | { value: PdfCosNode; reference?: PdfCosRef };
type Steps<T> = Generator<Work, T, PdfCosNode | undefined>;
function unsupported(): never { throw new PdfError("E_CAPABILITY", "Cannot preserve duplicated PDF articles: inconsistent bead ownership or thread links"); }
function reference(node: PdfCosNode | undefined): PdfCosRef { if (node?.kind !== "ref") unsupported(); return node; }

/** Repeated pages own new beads. Their threads follow source reading order,
 * grouping the nth copy of each bead into the nth independent article. */
export function* duplicateArticleSteps(catalog: PdfCosDict): Steps<void> {
  if (!dictGet(catalog, "Threads")) return;
  function* dict(node: PdfCosNode | undefined): Steps<PdfCosDict> {
    const value = yield { read: node }; if (value?.kind !== "dict") unsupported();
    return { ...value, entries: value.entries.map(entry => ({ ...entry })) };
  }
  const copies = new Map<number, PdfCosRef[]>();
  for (;;) {
    const next = yield { page: true }; if (!next) break;
    const pageRef = reference(next), page = yield* dict(pageRef);
    const beads = yield { read: dictGet(page, "B") };
    if (beads?.kind !== "array") continue;
    const items = [...beads.items]; let changed = false;
    for (let i = 0; i < items.length; i++) {
      const ref = reference(items[i]), bead = yield* dict(ref), owner = reference(dictGet(bead, "P"));
      if (owner.objectNumber === pageRef.objectNumber) continue;
      // A separate copy batch can have cloned the same source bead again.
      const original = yield* dict(owner), owned = yield { read: dictGet(original, "B") };
      if (owned?.kind !== "array") unsupported();
      const canonical = reference(owned.items[i]);
      dictSet(bead, "P", pageRef);
      const copy = reference(yield { value: bead });
      const occurrences = copies.get(canonical.objectNumber) ?? [];
      occurrences.push(copy); copies.set(canonical.objectNumber, occurrences);
      items[i] = copy; changed = true;
    }
    if (changed) { dictSet(page, "B", cosArray(items)); yield { value: page, reference: pageRef }; }
  }
  if (!copies.size) return;
  const threads = yield { read: dictGet(catalog, "Threads") }; if (threads?.kind !== "array") unsupported();
  const extra: PdfCosRef[] = [], reached = new Set<number>();
  for (const threadRef of threads.items) {
    const thread = yield* dict(threadRef), first = reference(dictGet(thread, "F"));
    const occurrences: PdfCosRef[][] = [];
    let current = first;
    do {
      if (reached.has(current.objectNumber)) unsupported(); reached.add(current.objectNumber);
      const bead = yield* dict(current), duplicates = copies.get(current.objectNumber) ?? [];
      for (const [index, copy] of duplicates.entries()) (occurrences[index] ??= []).push(copy);
      copies.delete(current.objectNumber);
      current = reference(dictGet(bead, "N"));
    } while (current.objectNumber !== first.objectNumber);
    for (const beads of occurrences) {
      const cloned = { ...thread, entries: thread.entries.map(entry => ({ ...entry })) };
      dictSet(cloned, "F", beads[0]!);
      const threadCopy = reference(yield { value: cloned }); extra.push(threadCopy);
      for (const [index, ref] of beads.entries()) {
        const bead = yield* dict(ref);
        dictSet(bead, "T", threadCopy);
        dictSet(bead, "N", beads[(index + 1) % beads.length]!);
        dictSet(bead, "V", beads[(index + beads.length - 1) % beads.length]!);
        yield { value: bead, reference: ref };
      }
    }
  }
  if (copies.size) unsupported();
  dictSet(catalog, "Threads", cosArray([...threads.items, ...extra]));
}
