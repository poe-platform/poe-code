import { cosArray, cosDict, cosName, cosNumber, dictGet, dictSet, type PdfCosDict, type PdfCosNode, type PdfCosRef } from "../ast.js";
import { PdfError } from "../errors.js";

type Work = { page: true; depth: number } | { read: PdfCosNode | undefined; depth: number } | { value: PdfCosNode; reference?: PdfCosRef; depth: number };
type Steps<T> = Generator<Work, T, PdfCosNode | undefined>;
const same = (a: PdfCosNode | undefined, b: PdfCosNode | undefined) => a?.kind === "ref" && b?.kind === "ref" && a.objectNumber === b.objectNumber && a.generationNumber === b.generationNumber;
function unsupported(detail: string): never { throw new PdfError("E_CAPABILITY", `Cannot merge PDF structure: ${detail}`); }
function integer(node: PdfCosNode | undefined): number {
  if (node?.kind !== "number" || !Number.isSafeInteger(node.value) || node.value < 0) unsupported("invalid structural index");
  return node.value;
}

/** Merge one complete input occurrence after cloning it with the page/annotation memo.
 * Both document implementations drive the same validation and reindexing steps. */
export function* mergeStructureSteps(catalog: PdfCosDict, source: PdfCosDict): Steps<void> {
  function* read(node: PdfCosNode | undefined, depth = 0): Steps<PdfCosNode | undefined> { return yield { read: node, depth }; }
  function* dict(node: PdfCosNode | undefined, depth = 0): Steps<PdfCosDict> {
    const value = yield* read(node, depth); if (value?.kind !== "dict") unsupported("expected a structure dictionary");
    return { ...value, entries: value.entries.map(entry => ({ ...entry })) };
  }
  function* save(value: PdfCosNode, reference?: PdfCosRef, depth = 0): Steps<PdfCosRef> {
    const result = yield { value, ...(reference ? { reference } : {}), depth };
    if (result?.kind !== "ref") unsupported("invalid structure reference"); return result;
  }
  const rootRef = dictGet(source, "StructTreeRoot");
  type Owner = { ref: PdfCosRef; dict: PdfCosDict; page: PdfCosRef; field: string; used: Set<number>; content?: readonly PdfCosNode[] };
  const owners = new Map<number, Owner>(), pages = new Map<number, PdfCosRef>(), pageOwners = new Map<number, Owner>();
  function* owner(ref: PdfCosNode, value: PdfCosDict, field: string, page: PdfCosRef): Steps<void> {
    const key = dictGet(value, field); if (key === undefined) return;
    if (!rootRef) unsupported(`${field} without StructTreeRoot`);
    if (ref.kind !== "ref") unsupported("direct tagged annotation");
    const index = integer(yield* read(key));
    if (owners.has(index)) unsupported("duplicate structural index within an input");
    const item = { ref, dict: value, page, field, used: new Set<number>() };
    owners.set(index, item);
    if (field === "StructParents") pageOwners.set(page.objectNumber, item);
  }
  while (true) {
    const ref = yield { page: true, depth: 0 }; if (!ref) break;
    if (ref.kind !== "ref" || pages.has(ref.objectNumber)) unsupported("expected unique full-document pages");
    pages.set(ref.objectNumber, ref);
    const page = yield* dict(ref); yield* owner(ref, page, "StructParents", ref);
    const annots = yield* read(dictGet(page, "Annots"));
    for (const annot of annots?.kind === "array" ? annots.items : []) yield* owner(annot, yield* dict(annot), "StructParent", ref);
  }
  if (!rootRef) return;
  if (rootRef.kind !== "ref") unsupported("direct StructTreeRoot");
  const root = yield* dict(rootRef);
  for (const { key } of root.entries) if (!["Type", "K", "ParentTree", "ParentTreeNextKey", "RoleMap", "ClassMap"].includes(key.decoded)) unsupported(`unsupported StructTreeRoot /${key.decoded}`);
  let targetRef = dictGet(catalog, "StructTreeRoot");
  if (!targetRef) targetRef = yield* save(cosDict({ Type: cosName("StructTreeRoot"), K: cosArray([]), ParentTree: cosDict({ Kids: cosArray([]) }), ParentTreeNextKey: cosNumber(0) }));
  if (targetRef.kind !== "ref") unsupported("direct destination StructTreeRoot");
  const target = yield* dict(targetRef);
  // Map names belong to the whole structure tree. Equal role names can be shared;
  // conflicting definitions and class collisions require an explicit diagnostic.
  for (const field of ["RoleMap", "ClassMap"]) if (dictGet(root, field)) {
    const incoming = yield* dict(dictGet(root, field)), combined = dictGet(target, field) ? yield* dict(dictGet(target, field)) : cosDict({});
    for (const { key, value } of incoming.entries) {
      const previous = dictGet(combined, key.decoded);
      if (previous) {
        const a = yield* read(previous), b = yield* read(value);
        if (!(a?.kind === "name" && b?.kind === "name" && a.decoded === b.decoded)) unsupported(`conflicting /${field} /${key.decoded}`);
      } else dictSet(combined, key.decoded, value);
    }
    dictSet(target, field, combined);
  }
  const parents = new Map<number, PdfCosNode>(), visitedTrees = new Set<number>();
  function* numberTree(node: PdfCosNode | undefined, depth = 0): Steps<void> {
    if (!node) { if (owners.size) unsupported("missing ParentTree"); return; }
    if (node.kind === "ref") { if (visitedTrees.has(node.objectNumber)) unsupported("cyclic ParentTree"); visitedTrees.add(node.objectNumber); }
    const tree = yield* dict(node, depth), nums = yield* read(dictGet(tree, "Nums"), depth), kids = yield* read(dictGet(tree, "Kids"), depth);
    if (nums && nums.kind !== "array" || kids && kids.kind !== "array") unsupported("invalid ParentTree node");
    if (nums?.kind === "array") {
      if (nums.items.length % 2) unsupported("odd ParentTree Nums length");
      for (let i = 0; i < nums.items.length; i += 2) {
        const key = integer(yield* read(nums.items[i], depth));
        if (parents.has(key) || !owners.has(key)) unsupported("ParentTree key has no unique copied page or annotation");
        parents.set(key, nums.items[i + 1]!);
      }
    }
    for (const kid of kids?.kind === "array" ? kids.items : []) yield* numberTree(kid, depth + 1);
  }
  yield* numberTree(dictGet(root, "ParentTree"));
  if (parents.size !== owners.size) unsupported("missing ParentTree mapping");
  for (const key of owners.keys()) {
    const owner = owners.get(key)!;
    if (owner.field !== "StructParents") continue;
    const entries = yield* read(parents.get(key));
    if (entries?.kind !== "array") unsupported("page ParentTree mapping is not an array");
    owner.content = entries.items;
  }
  const visited = new Set<number>();
  function* walk(node: PdfCosNode | undefined, parent: PdfCosRef, inheritedPage?: PdfCosNode, depth = 0): Steps<void> {
    if (!node) return;
    if (node.kind === "ref") { if (visited.has(node.objectNumber)) unsupported("cyclic or shared structure child"); visited.add(node.objectNumber); }
    const value = yield* read(node, depth);
    if (value?.kind === "array") { for (const kid of value.items) yield* walk(kid, parent, inheritedPage, depth + 1); return; }
    const page = value?.kind === "dict" ? dictGet(value, "Pg") ?? inheritedPage : inheritedPage;
    if (page && (page.kind !== "ref" || !same(pages.get(page.objectNumber), page))) unsupported("tag page is not in the copied page tree");
    if (value?.kind === "number" || value?.kind === "dict" && dictGet(value, "MCID") !== undefined) {
      if (!page || page.kind !== "ref") unsupported("marked content has no copied page");
      if (value.kind === "dict" && (dictGet(value, "Stm") || dictGet(value, "StmOwn"))) unsupported("marked content in a separate stream");
      const owner = pageOwners.get(page.objectNumber), mcid = integer(value.kind === "number" ? value : yield* read(dictGet(value, "MCID"), depth));
      if (!owner || !same(owner.content?.[mcid], parent) || owner.used.has(mcid)) unsupported("marked content disagrees with ParentTree");
      owner.used.add(mcid); return;
    }
    if (value?.kind !== "dict") unsupported("invalid structure child");
    const type = dictGet(value, "Type");
    if (type?.kind === "name" && type.decoded === "OBJR") {
      const object = dictGet(value, "Obj"), annot = yield* dict(object, depth), key = integer(yield* read(dictGet(annot, "StructParent"), depth)), owner = owners.get(key);
      if (!owner || owner.field !== "StructParent" || !same(owner.ref, object) || !same(owner.page, page) || !same(parents.get(key), parent) || owner.used.size) unsupported("OBJR is not the copied page annotation or disagrees with ParentTree");
      owner.used.add(0); return;
    }
    if (node.kind !== "ref" || !same(dictGet(value, "P"), parent)) unsupported("inconsistent structure ancestry");
    if (dictGet(value, "S")?.kind !== "name") unsupported("missing structure role");
    for (const field of ["ID", "Ref", "NS"]) if (dictGet(value, field)) unsupported(`unsupported structure element /${field}`);
    yield* walk(dictGet(value, "K"), node, page, depth + 1);
    if (same(parent, rootRef)) { dictSet(value, "P", targetRef!); yield* save(value, node, depth); }
  }
  yield* walk(dictGet(root, "K"), rootRef);
  let next = integer(yield* read(dictGet(target, "ParentTreeNextKey")));
  const first = next, nums: PdfCosNode[] = [];
  for (const [key, owner] of owners) {
    const mapping = parents.get(key)!;
    if (owner.field === "StructParents") {
      for (const [mcid, entry] of owner.content!.entries()) if (entry.kind !== "null" && !owner.used.has(mcid)) unsupported("ParentTree points to unreachable marked content");
    } else if (!owner.used.size) unsupported("ParentTree points to an unreachable annotation tag");
    if (!Number.isSafeInteger(next + 1)) unsupported("structural index overflow");
    dictSet(owner.dict, owner.field, cosNumber(next)); yield* save(owner.dict, owner.ref);
    nums.push(cosNumber(next++), mapping);
  }
  const tree = yield* dict(dictGet(target, "ParentTree")), branches = yield* read(dictGet(tree, "Kids"));
  if (branches?.kind !== "array") unsupported("invalid destination ParentTree");
  if (nums.length) branches.items.push(yield* save(cosDict({ Nums: cosArray(nums), Limits: cosArray([cosNumber(first), cosNumber(next - 1)]) })));
  dictSet(tree, "Kids", branches); dictSet(target, "ParentTree", tree); dictSet(target, "ParentTreeNextKey", cosNumber(next));
  const incoming = yield* read(dictGet(root, "K")), existing = yield* read(dictGet(target, "K"));
  dictSet(target, "K", cosArray([...(existing?.kind === "array" ? existing.items : existing ? [existing] : []), ...(incoming?.kind === "array" ? incoming.items : incoming ? [incoming] : [])]));
  yield* save(target, targetRef); dictSet(catalog, "StructTreeRoot", targetRef);
  const mark = dictGet(catalog, "MarkInfo") ? yield* dict(dictGet(catalog, "MarkInfo")) : cosDict({});
  dictSet(mark, "Marked", { kind: "boolean", value: true });
  if (dictGet(source, "MarkInfo")) {
    const sourceMark = yield* dict(dictGet(source, "MarkInfo"));
    for (const field of ["Suspects", "UserProperties"]) { const value = yield* read(dictGet(sourceMark, field)); if (value?.kind === "boolean" && value.value) dictSet(mark, field, value); }
  }
  dictSet(catalog, "MarkInfo", mark);
}
