import { cosArray, cosDict, cosNumber, dictGet, dictSet, type PdfCosDict, type PdfCosNode, type PdfCosRef } from "../ast.js";
import { PdfError } from "../errors.js";

type Work = { key: number; page: PdfCosRef; depth: number } | { read: PdfCosNode | undefined; depth: number } | { value: PdfCosNode; reference: PdfCosRef | undefined; depth: number };
type Steps<T> = Generator<Work, T, PdfCosNode | undefined>;
const same = (a: PdfCosNode | undefined, b: PdfCosNode | undefined) => a?.kind === "ref" && b?.kind === "ref" && a.objectNumber === b.objectNumber && a.generationNumber === b.generationNumber;
function unsupported(): never { throw new PdfError("E_CAPABILITY", "Cannot preserve duplicated PDF structure: unsupported or inconsistent tags"); }
function integer(node: PdfCosNode | undefined): number {
  if (node?.kind !== "number" || !Number.isSafeInteger(node.value) || node.value < 0) unsupported();
  return node.value;
}

/** Repair one occurrence after annotations and the primary catalog have been copied.
 * IO is driven by the buffered document or the retained object store. */
export function* duplicateStructureSteps(catalog: PdfCosDict, pageRef: PdfCosRef): Steps<void> {
  function* read(node: PdfCosNode | undefined, depth = 0): Steps<PdfCosNode | undefined> { return yield { read: node, depth }; }
  function* dict(node: PdfCosNode | undefined, depth = 0): Steps<PdfCosDict> {
    const value = yield* read(node, depth); if (value?.kind !== "dict") unsupported();
    return { ...value, entries: value.entries.map(entry => ({ ...entry })) };
  }
  function* save(value: PdfCosNode, reference?: PdfCosRef, depth = 0): Steps<PdfCosRef> {
    const result = yield { value, reference, depth }; if (result?.kind !== "ref") unsupported(); return result;
  }
  const rootRef = dictGet(catalog, "StructTreeRoot");
  if (!rootRef) return;
  const page = yield* dict(pageRef), pageKey = dictGet(page, "StructParents");
  const annotations: { ref: PdfCosRef; dict: PdfCosDict; key: number; parent?: PdfCosRef }[] = [];
  const annots = yield* read(dictGet(page, "Annots"));
  for (const ref of annots?.kind === "array" ? annots.items : []) {
    const annot = yield* dict(ref), key = dictGet(annot, "StructParent");
    if (key === undefined) continue;
    if (ref.kind !== "ref") unsupported();
    annotations.push({ ref, dict: annot, key: integer(yield* read(key)) });
  }
  if (pageKey === undefined && !annotations.length) return;
  const keys = [...(pageKey === undefined ? [] : [integer(yield* read(pageKey))]), ...annotations.map(annot => annot.key)];
  let owner: PdfCosNode | undefined, repeated = 0;
  for (const key of keys) {
    const previous = yield { key, page: pageRef, depth: 0 };
    if (previous) {
      if (owner && !same(owner, previous)) unsupported();
      owner = previous; repeated++;
    }
  }
  if (!owner) return;
  if (repeated !== keys.length || same(owner, pageRef) || owner.kind !== "ref" || rootRef.kind !== "ref") unsupported();
  const root = yield* dict(rootRef), treeRef = dictGet(root, "ParentTree");
  const path = new Set<number>();
  function* lookup(node: PdfCosNode | undefined, key: number, depth = 0): Steps<PdfCosNode | undefined> {
    if (node?.kind === "ref") { if (path.has(node.objectNumber)) unsupported(); path.add(node.objectNumber); }
    const tree = yield* dict(node, depth);
    const nums = yield* read(dictGet(tree, "Nums"), depth);
    if (nums?.kind === "array") for (let i = 0; i < nums.items.length; i += 2) {
      if (integer(nums.items[i]) === key) { if (node?.kind === "ref") path.delete(node.objectNumber); return nums.items[i + 1]; }
    }
    const kids = yield* read(dictGet(tree, "Kids"), depth);
    for (const kid of kids?.kind === "array" ? kids.items : []) {
      const child = yield* dict(kid, depth + 1), limits = yield* read(dictGet(child, "Limits"), depth + 1);
      if (limits?.kind === "array" && (key < integer(limits.items[0]) || key > integer(limits.items[1]))) continue;
      const found = yield* lookup(kid, key, depth + 1);
      if (found !== undefined) { if (node?.kind === "ref") path.delete(node.objectNumber); return found; }
    }
    if (node?.kind === "ref") path.delete(node.objectNumber);
    return undefined;
  }
  const oldContent = pageKey === undefined ? undefined : yield* read(yield* lookup(treeRef, integer(yield* read(pageKey))));
  if (pageKey !== undefined && oldContent?.kind !== "array") unsupported();
  // IDs and cross-element references need document-wide reconciliation, not a local copy.
  if (dictGet(root, "IDTree")) unsupported();
  const originalPage = yield* dict(owner), originalAnnots = yield* read(dictGet(originalPage, "Annots"));
  const content: PdfCosNode[] = oldContent?.kind === "array" ? oldContent.items.map(() => ({ kind: "null" })) : [];
  const visited = new Set<number>();
  function* clone(node: PdfCosNode | undefined, parent: PdfCosRef, originalParent: PdfCosNode, inheritedPage?: PdfCosNode, depth = 0): Steps<PdfCosNode[]> {
    const value = yield* read(node, depth);
    if (value?.kind === "array") {
      const result: PdfCosNode[] = [];
      for (const kid of value.items) result.push(...yield* clone(kid, parent, originalParent, inheritedPage, depth + 1));
      return result;
    }
    if (value?.kind === "number" || (value?.kind === "dict" && dictGet(value, "MCID") !== undefined)) {
      const pg = value.kind === "dict" ? dictGet(value, "Pg") ?? inheritedPage : inheritedPage;
      if (!same(pg, owner)) return [];
      if (value.kind === "dict" && (dictGet(value, "Stm") || dictGet(value, "StmOwn"))) unsupported();
      const mcid = integer(value.kind === "number" ? value : dictGet(value, "MCID"));
      if (oldContent?.kind !== "array" || !same(oldContent.items[mcid], originalParent) || content[mcid]?.kind !== "null") unsupported();
      content[mcid] = parent;
      return [value.kind === "number" ? value : cosDict({ ...Object.fromEntries(value.entries.map(entry => [entry.key.decoded, entry.value])), Pg: pageRef })];
    }
    if (value?.kind !== "dict") unsupported();
    const type = dictGet(value, "Type"), pg = dictGet(value, "Pg") ?? inheritedPage;
    if (type?.kind === "name" && type.decoded === "OBJR") {
      if (!same(pg, owner)) return [];
      const object = dictGet(value, "Obj"), annot = yield* dict(object, depth);
      if (originalAnnots?.kind !== "array" || !originalAnnots.items.some(ref => same(ref, object))) unsupported();
      const key = integer(yield* read(dictGet(annot, "StructParent"), depth)), target = annotations.find(item => item.key === key);
      if (!target || target.parent) unsupported();
      const expected = yield* lookup(treeRef, key);
      if (!same(expected, originalParent)) unsupported();
      target.parent = parent;
      const cloned = { ...value, entries: value.entries.map(entry => ({ ...entry })) };
      dictSet(cloned, "Obj", target.ref); dictSet(cloned, "Pg", pageRef); return [cloned];
    }
    if (node?.kind !== "ref" || !same(dictGet(value, "P"), originalParent) || visited.has(node.objectNumber)) unsupported();
    visited.add(node.objectNumber);
    if (["ID", "Ref"].some(key => dictGet(value, key))) unsupported();
    const target = yield* save({ kind: "null" }, undefined, depth);
    const originalKids = yield* read(dictGet(value, "K"), depth);
    const empty = originalKids === undefined || originalKids.kind === "null" || (originalKids.kind === "array" && !originalKids.items.length);
    const kids = empty ? [] : yield* clone(dictGet(value, "K"), target, node, pg, depth + 1);
    if (!kids.length && (!empty || !same(pg, owner))) return [];
    const cloned = { ...value, entries: value.entries.map(entry => ({ ...entry })) };
    dictSet(cloned, "P", parent);
    if (pg) { if (!same(pg, owner)) unsupported(); dictSet(cloned, "Pg", pageRef); }
    if (!empty) dictSet(cloned, "K", originalKids?.kind === "array" ? cosArray(kids) : kids[0]!);
    yield* save(cloned, target, depth); return [target];
  }
  const extra = yield* clone(dictGet(root, "K"), rootRef, rootRef);
  if (!extra.length || annotations.some(annot => !annot.parent)) unsupported();
  if (oldContent?.kind === "array" && oldContent.items.some((item, index) => (item.kind === "null") !== (content[index]?.kind === "null"))) unsupported();
  // Keep the existing number tree, adding sorted leaves above its highest key.
  function* maximum(node: PdfCosNode | undefined, depth = 0): Steps<number> {
    if (node?.kind === "ref") { if (path.has(node.objectNumber)) unsupported(); path.add(node.objectNumber); }
    const tree = yield* dict(node, depth), nums = yield* read(dictGet(tree, "Nums"), depth), kids = yield* read(dictGet(tree, "Kids"), depth);
    let max = -1;
    if (nums?.kind === "array") for (let i = 0; i < nums.items.length; i += 2) max = Math.max(max, integer(nums.items[i]));
    if (kids?.kind === "array") for (const kid of kids.items) max = Math.max(max, yield* maximum(kid, depth + 1));
    if (node?.kind === "ref") path.delete(node.objectNumber);
    return max;
  }
  let next = Math.max((yield* maximum(treeRef)) + 1, dictGet(root, "ParentTreeNextKey") ? integer(yield* read(dictGet(root, "ParentTreeNextKey"))) : 0);
  const first = next, nums: PdfCosNode[] = [];
  if (pageKey !== undefined) { dictSet(page, "StructParents", cosNumber(next)); nums.push(cosNumber(next++), cosArray(content)); }
  for (const annot of annotations) {
    dictSet(annot.dict, "StructParent", cosNumber(next)); nums.push(cosNumber(next++), annot.parent!);
    yield* save(annot.dict, annot.ref);
  }
  if (!Number.isSafeInteger(next)) unsupported();
  const tree = yield* dict(treeRef), existing = yield* read(dictGet(tree, "Kids"));
  if (existing?.kind !== "array") {
    const entries = yield* read(dictGet(tree, "Nums"));
    if (entries?.kind !== "array" || entries.items.length < 2) unsupported();
    dictSet(tree, "Limits", cosArray([cosNumber(integer(entries.items[0])), cosNumber(integer(entries.items[entries.items.length - 2]))]));
  }
  const kids = existing?.kind === "array" ? [...existing.items] : [yield* save(tree)];
  kids.push(yield* save(cosDict({ Nums: cosArray(nums), Limits: cosArray([cosNumber(first), cosNumber(next - 1)]) })));
  // The root of a number tree does not require Limits.
  dictSet(root, "ParentTree", yield* save(cosDict({ Kids: cosArray(kids) })));
  dictSet(root, "ParentTreeNextKey", cosNumber(next));
  const rootKids = yield* read(dictGet(root, "K"));
  dictSet(root, "K", cosArray([...(rootKids?.kind === "array" ? rootKids.items : [dictGet(root, "K")!]), ...extra]));
  yield* save(root, rootRef); yield* save(page, pageRef);
}
