import { cosArray, cosNumber, dictDelete, dictGet, dictSet, type PdfCosDict, type PdfCosNode, type PdfCosRef } from "../ast.js";

type Work = { read: PdfCosNode | undefined; depth: number }
  | { value: PdfCosNode; reference: PdfCosRef; depth: number }
  | { key: number; keep: boolean; depth: number };
type Steps<T> = Generator<Work, T, PdfCosNode | undefined>;
const same = (a: PdfCosNode | undefined, b: PdfCosNode | undefined) => a?.kind === "ref" && b?.kind === "ref" && a.objectNumber === b.objectNumber && a.generationNumber === b.generationNumber;

/** Remove discarded-page branches after page references have been remapped.
 * Removed objects become null so secondary indexes cannot resurrect their tags.
 * The caller backs key membership with its bounded storage or memory accounting. */
export function* pruneStructureSteps(catalog: PdfCosDict): Steps<void> {
  function* read(node: PdfCosNode | undefined, depth: number): Steps<PdfCosNode | undefined> { return yield { read: node, depth }; }
  function* save(node: PdfCosNode | undefined, value: PdfCosNode, depth: number): Steps<PdfCosNode> {
    if (node?.kind !== "ref") return value;
    yield { reference: node, value, depth }; return node;
  }
  function* keepKey(node: PdfCosNode | undefined, depth: number): Steps<void> {
    const key = yield* read(node, depth);
    if (key?.kind === "number" && Number.isSafeInteger(key.value) && key.value >= 0) yield { key: key.value, keep: true, depth };
  }
  function* branch(node: PdfCosNode | undefined, inherited: PdfCosNode | undefined, depth: number): Steps<PdfCosNode | undefined> {
    const original = yield* read(node, depth);
    if (original?.kind === "array") {
      const items: PdfCosNode[] = [];
      for (const child of original.items) { const kept = yield* branch(child, inherited, depth + 1); if (kept !== undefined) items.push(kept); }
      if (items.length) return yield* save(node, cosArray(items), depth);
    } else if (original?.kind === "dict" || original?.kind === "number") {
      const value = original.kind === "dict" ? { ...original, entries: original.entries.map(entry => ({ ...entry })) } : original;
      const pg = value.kind === "dict" ? dictGet(value, "Pg") ?? inherited : inherited;
      const page = pg?.kind === "ref" ? yield* read(pg, depth) : undefined;
      const type = value.kind === "dict" ? dictGet(value, "Type") : undefined;
      if (value.kind === "number" || dictGet(value, "MCID") !== undefined) {
        if (page?.kind === "dict") {
          const stream = value.kind === "dict" ? yield* read(dictGet(value, "Stm"), depth) : undefined;
          yield* keepKey(stream?.kind === "stream" ? dictGet(stream.dict, "StructParents") : dictGet(page, "StructParents"), depth);
          return node ?? value;
        }
      } else if (type?.kind === "name" && type.decoded === "OBJR") {
        const object = dictGet(value, "Obj"), annotation = yield* read(object, depth);
        const annots = page?.kind === "dict" ? yield* read(dictGet(page, "Annots"), depth) : undefined;
        if (annots?.kind === "array" && annots.items.some(item => same(item, object))) {
          if (annotation?.kind === "dict") yield* keepKey(dictGet(annotation, "StructParent"), depth);
          return node ?? value;
        }
      } else {
        const originalKids = dictGet(value, "K"), resolvedKids = yield* read(originalKids, depth);
        const empty = originalKids === undefined || (resolvedKids?.kind === "array" && !resolvedKids.items.length);
        const kids = yield* branch(originalKids, pg, depth + 1);
        if (kids !== undefined || (page?.kind === "dict" && empty)) {
          if (kids !== undefined) dictSet(value, "K", kids); else dictDelete(value, "K");
          if (dictGet(value, "Pg") && !page) dictDelete(value, "Pg");
          return yield* save(node, value, depth);
        }
      }
    }
    if (node?.kind === "ref") yield* save(node, { kind: "null" }, depth);
    return undefined;
  }
  function* index(node: PdfCosNode | undefined, names: boolean, depth: number): Steps<{ node: PdfCosNode; first?: PdfCosNode; last?: PdfCosNode }> {
    const original = yield* read(node, depth);
    if (original?.kind !== "dict") return { node: { kind: "null" } };
    const value = { ...original, entries: original.entries.map(entry => ({ ...entry })) };
    const field = names ? "Names" : "Nums", pairs = yield* read(dictGet(value, field), depth);
    let first: PdfCosNode | undefined, last: PdfCosNode | undefined;
    if (pairs?.kind === "array") {
      const kept: PdfCosNode[] = [];
      for (let i = 0; i + 1 < pairs.items.length; i += 2) {
        const key = pairs.items[i]!, target = pairs.items[i + 1]!, resolved = yield* read(target, depth);
        const membership = !names && key.kind === "number" ? yield { key: key.value, keep: false, depth } : undefined;
        const included = names ? resolved?.kind === "dict" : membership?.kind === "boolean" && membership.value;
        if (!included) continue;
        if (resolved?.kind === "array") {
          const entries: PdfCosNode[] = [];
          for (const entry of resolved.items) entries.push((yield* read(entry, depth))?.kind === "dict" ? entry : { kind: "null" });
          kept.push(key, yield* save(target, cosArray(entries), depth));
        } else if (resolved?.kind === "dict") kept.push(key, target);
        else continue;
        first ??= key; last = key;
      }
      dictSet(value, field, cosArray(kept));
    }
    const children = yield* read(dictGet(value, "Kids"), depth);
    if (children?.kind === "array") {
      const kept: PdfCosNode[] = [];
      for (const child of children.items) {
        const result = yield* index(child, names, depth + 1);
        if (result.first !== undefined) { kept.push(result.node); first ??= result.first; last = result.last; }
      }
      dictSet(value, "Kids", cosArray(kept));
    }
    if (depth > 0 && first && last) dictSet(value, "Limits", cosArray([first, last])); else dictDelete(value, "Limits");
    return { node: yield* save(node, value, depth), ...(first ? { first } : {}), ...(last ? { last } : {}) };
  }
  const rootRef = dictGet(catalog, "StructTreeRoot"), original = yield* read(rootRef, 0);
  if (original?.kind !== "dict") return;
  const root = { ...original, entries: original.entries.map(entry => ({ ...entry })) };
  if (dictGet(root, "K")) dictSet(root, "K", (yield* branch(dictGet(root, "K"), undefined, 0)) ?? cosArray([]));
  for (const field of ["ParentTree", "IDTree"]) if (dictGet(root, field)) {
    const result = yield* index(dictGet(root, field), field === "IDTree", 0);
    dictSet(root, field, result.node);
    if (field === "ParentTree") dictSet(root, "ParentTreeNextKey", cosNumber(result.last?.kind === "number" ? result.last.value + 1 : 0));
  }
  dictSet(catalog, "StructTreeRoot", yield* save(rootRef, root, 0));
}
