import { cosArray, dictDelete, dictGet, dictSet, type PdfCosDict, type PdfCosNode, type PdfCosRef } from "../ast.js";

type Work = { read: PdfCosNode | undefined; depth: number } | { reference: PdfCosRef; value: PdfCosNode; depth: number };
type Steps<T> = Generator<Work, T, PdfCosNode | undefined>;

/** Page copying has already mapped omitted pages to null. Walk each article in
 * source reading order, then reconnect only its surviving beads. Page B arrays
 * retain these same bead identities; page order never determines article order.
 * The copy drivers account for every read and bound reference resolution. */
export function* pruneArticleSteps(catalog: PdfCosDict): Steps<void> {
  function* read(node: PdfCosNode | undefined): Steps<PdfCosNode | undefined> { return yield { read: node, depth: 0 }; }
  function* save(reference: PdfCosRef, value: PdfCosNode): Steps<void> { yield { reference, value, depth: 0 }; }
  const threadsRef = dictGet(catalog, "Threads");
  if (!threadsRef) return;
  const threads = yield* read(threadsRef);
  if (threads?.kind !== "array") return;
  const kept: PdfCosNode[] = [];
  for (const threadRef of threads.items) {
    const thread = yield* read(threadRef);
    if (threadRef.kind !== "ref" || thread?.kind !== "dict") { kept.push(threadRef); continue; }
    const beads: PdfCosRef[] = [], visited = new Set<string>();
    let current = dictGet(thread, "F");
    while (current?.kind === "ref") {
      const key = `${current.objectNumber}:${current.generationNumber}`;
      if (visited.has(key)) break;
      const bead = yield* read(current);
      visited.add(key);
      if (bead?.kind !== "dict") break;
      const next = dictGet(bead, "N"), pageRef = dictGet(bead, "P");
      const page = pageRef?.kind === "ref" ? yield* read(pageRef) : undefined;
      if (page?.kind === "dict") beads.push(current);
      else yield* save(current, { kind: "null" });
      current = next;
    }
    if (!beads.length) { yield* save(threadRef, { kind: "null" }); continue; }
    for (const [index, reference] of beads.entries()) {
      const bead = (yield* read(reference)) as PdfCosDict;
      dictSet(bead, "N", beads[(index + 1) % beads.length]!);
      dictSet(bead, "V", beads[(index + beads.length - 1) % beads.length]!);
      if (!index || dictGet(bead, "T")) dictSet(bead, "T", threadRef);
      yield* save(reference, bead);
    }
    dictSet(thread, "F", beads[0]!);
    yield* save(threadRef, thread); kept.push(threadRef);
  }
  const value = cosArray(kept);
  if (threadsRef?.kind === "ref") yield* save(threadsRef, value);
  if (kept.length) dictSet(catalog, "Threads", threadsRef?.kind === "ref" ? threadsRef : value);
  else dictDelete(catalog, "Threads");
}
