import { PdfError, serializeCosNodeBytes, cosArray, cosDict, cosName, cosNumber, dictGet, dictSet, type PdfCosDict, type PdfCosNode, type PdfCosRef } from "@poe-code/pdf-ast";

type Work = { source: boolean; node: PdfCosNode | undefined } | { value: PdfCosNode; reference?: PdfCosRef };
type Steps<T> = Generator<Work, T, PdfCosNode | undefined>;
export type StructurePage = { source: PdfCosRef; target: PdfCosRef };
const same = (a: PdfCosNode | undefined, b: PdfCosNode | undefined) => a?.kind === "ref" && b?.kind === "ref" && a.objectNumber === b.objectNumber && a.generationNumber === b.generationNumber;
function unsupported(reason: string): never { throw new PdfError("E_CAPABILITY", `Cannot preserve PDFtk tagged structure: ${reason}`); }
function integer(node: PdfCosNode | undefined): number {
  if (node?.kind !== "number" || !Number.isSafeInteger(node.value) || node.value < 0) unsupported("invalid parent key or MCID");
  return node.value;
}
function* read(node: PdfCosNode | undefined, source = true): Steps<PdfCosNode | undefined> { return yield { source, node }; }
function* dictionary(node: PdfCosNode | undefined, source = true): Steps<PdfCosDict> {
  const value = yield* read(node, source); if (value?.kind !== "dict") unsupported("missing dictionary");
  return { ...value, entries: value.entries.map(entry => ({ ...entry })) };
}
function* save(value: PdfCosNode, reference?: PdfCosRef): Steps<PdfCosRef> {
  const result = yield { value, ...(reference ? { reference } : {}) };
  if (result?.kind !== "ref") unsupported("missing output identity"); return result;
}
function* metadata(node: PdfCosNode, depth = 0): Steps<PdfCosNode> {
  if (depth > 128) unsupported("cyclic or excessively deep metadata");
  const value = yield* read(node);
  if (!value || value.kind === "stream") unsupported("stream metadata");
  if (value.kind === "array") { const items = []; for (const item of value.items) items.push(yield* metadata(item, depth + 1)); return cosArray(items); }
  if (value.kind === "dict") { const entries = []; for (const entry of value.entries) entries.push({ key: entry.key, value: yield* metadata(entry.value, depth + 1) }); return { kind: "dict", entries }; }
  return value;
}

/** Copy one source occurrence, preserving ancestry and rebuilding both directions
 * of the content/annotation relationship. IO is shared by buffered and retained callers. */
export function* assembleStructure(sourceCatalog: PdfCosDict, targetCatalog: PdfCosRef, pages: readonly StructurePage[]): Steps<void> {
  const sourceRootRef = dictGet(sourceCatalog, "StructTreeRoot");
  if (!sourceRootRef) {
    for (const page of pages) {
      const source = yield* dictionary(page.source);
      if (dictGet(source, "StructParents")) unsupported("page tags without StructTreeRoot");
      const annotations = yield* read(dictGet(source, "Annots"));
      for (const ref of annotations?.kind === "array" ? annotations.items : []) if (dictGet(yield* dictionary(ref), "StructParent")) unsupported("annotation tags without StructTreeRoot");
    }
    return;
  }
  const sourceRoot = yield* dictionary(sourceRootRef);
  for (const { key } of sourceRoot.entries) if (!["Type", "K", "ParentTree", "ParentTreeNextKey", "RoleMap", "ClassMap"].includes(key.decoded)) unsupported(`${key.decoded} relationships`);
  const catalog = yield* dictionary(targetCatalog, false);
  const rootRef = dictGet(catalog, "StructTreeRoot") ?? (yield* save(cosDict({ Type: cosName("StructTreeRoot"), K: cosArray([]), ParentTree: cosDict({ Nums: cosArray([]) }), ParentTreeNextKey: cosNumber(0) })));
  if (rootRef.kind !== "ref") unsupported("direct output structure root");
  const root = yield* dictionary(rootRef, false);
  for (const key of ["RoleMap", "ClassMap"]) {
    const original = dictGet(sourceRoot, key); if (!original) continue;
    const incoming = yield* metadata(original), existing = dictGet(root, key) ?? cosDict({});
    if (incoming.kind !== "dict" || existing.kind !== "dict") unsupported(`invalid ${key}`);
    for (const entry of incoming.entries) {
      const previous = dictGet(existing, entry.key.decoded);
      if (previous && serializeCosNodeBytes(previous).toString() !== serializeCosNodeBytes(entry.value).toString()) unsupported(`conflicting ${key} entry ${entry.key.decoded}`);
      dictSet(existing, entry.key.decoded, entry.value);
    }
    dictSet(root, key, existing);
  }
  const parents = new Map<number, PdfCosNode>(), parentNodes = new Set<number>();
  function* numberTree(node: PdfCosNode | undefined, depth = 0): Steps<void> {
    if (depth > 128 || (node?.kind === "ref" && parentNodes.has(node.objectNumber))) unsupported("cyclic or excessively deep ParentTree");
    if (node?.kind === "ref") parentNodes.add(node.objectNumber);
    const tree = yield* dictionary(node), nums = yield* read(dictGet(tree, "Nums")), kids = yield* read(dictGet(tree, "Kids"));
    if (nums && nums.kind !== "array" || kids && kids.kind !== "array") unsupported("invalid ParentTree node");
    if (nums?.kind === "array") {
      if (nums.items.length % 2) unsupported("odd ParentTree Nums length");
      for (let i = 0; i < nums.items.length; i += 2) {
        const key = integer(yield* read(nums.items[i]));
        if (parents.has(key)) unsupported("duplicate ParentTree key");
        parents.set(key, nums.items[i + 1]!);
      }
    }
    for (const kid of kids?.kind === "array" ? kids.items : []) yield* numberTree(kid, depth + 1);
  }
  if (dictGet(sourceRoot, "ParentTree")) yield* numberTree(dictGet(sourceRoot, "ParentTree"));
  type Annotation = { source: PdfCosNode; target: PdfCosRef; value: PdfCosDict; key: number; parent?: PdfCosRef };
  const selected = new Map<number, { page: StructurePage; value: PdfCosDict; expected?: PdfCosNode[]; content: PdfCosNode[]; annotations: Annotation[] }>();
  const sourceKeys = new Set<number>();
  for (const page of pages) {
    const source = yield* dictionary(page.source), value = yield* dictionary(page.target, false), key = dictGet(source, "StructParents");
    let expected: PdfCosNode[] | undefined;
    if (key !== undefined) {
      const number = integer(yield* read(key)); if (sourceKeys.has(number)) unsupported("reused source ParentTree key"); sourceKeys.add(number);
      const content = yield* read(parents.get(number));
      if (content?.kind !== "array") unsupported("missing page ParentTree array"); expected = content.items;
    }
    const sourceAnnotations = yield* read(dictGet(source, "Annots")), targetAnnotations = yield* read(dictGet(value, "Annots"), false);
    const annotations: Annotation[] = [];
    if (sourceAnnotations?.kind === "array") for (const [index, ref] of sourceAnnotations.items.entries()) {
      const original = yield* dictionary(ref), key = dictGet(original, "StructParent"); if (key === undefined) continue;
      const target = targetAnnotations?.kind === "array" ? targetAnnotations.items[index] : undefined;
      if (ref.kind !== "ref" || target?.kind !== "ref") unsupported("annotation occurrence identity");
      const number = integer(yield* read(key)); if (sourceKeys.has(number)) unsupported("reused source ParentTree key"); sourceKeys.add(number);
      annotations.push({ source: ref, target, value: yield* dictionary(target, false), key: number });
    }
    selected.set(page.source.objectNumber, { page, value, ...(expected ? { expected } : {}), content: expected?.map(() => ({ kind: "null" })) ?? [], annotations });
  }
  const visited = new Set<number>();
  function* branch(node: PdfCosNode | undefined, parent: PdfCosRef, originalParent: PdfCosNode, inherited?: PdfCosNode, depth = 0): Steps<PdfCosNode[]> {
    if (depth > 128) unsupported("cyclic or excessively deep structure");
    const value = yield* read(node);
    if (value?.kind === "array") { const kids = []; for (const kid of value.items) kids.push(...yield* branch(kid, parent, originalParent, inherited, depth + 1)); return kids; }
    if (!value) return [];
    const pg = value.kind === "dict" ? dictGet(value, "Pg") ?? inherited : inherited;
    const record = pg?.kind === "ref" ? selected.get(pg.objectNumber) : undefined;
    if (record && !same(pg, record.page.source)) unsupported("invalid page generation");
    if (value.kind === "number" || (value.kind === "dict" && dictGet(value, "MCID") !== undefined)) {
      if (!record) return [];
      if (value.kind === "dict" && (dictGet(value, "Stm") || dictGet(value, "StmOwn"))) unsupported("marked content in external streams");
      const mcid = integer(value.kind === "number" ? value : yield* read(dictGet(value, "MCID")));
      if (!same(record.expected?.[mcid], originalParent) || record.content[mcid]?.kind !== "null") unsupported("inconsistent MCID parent");
      record.content[mcid] = parent;
      return [value.kind === "number" ? value : cosDict({ Type: cosName("MCR"), Pg: record.page.target, MCID: cosNumber(mcid) })];
    }
    if (value.kind !== "dict") unsupported("invalid structure child");
    const type = dictGet(value, "Type");
    if (type?.kind === "name" && type.decoded === "OBJR") {
      if (!record) return [];
      const annotation = record.annotations.find(annot => same(annot.source, dictGet(value, "Obj")));
      if (!annotation || annotation.parent || !same(parents.get(annotation.key), originalParent)) unsupported("inconsistent OBJR parent");
      annotation.parent = parent;
      return [cosDict({ Type: cosName("OBJR"), Pg: record.page.target, Obj: annotation.target })];
    }
    if (node?.kind !== "ref" || !same(dictGet(value, "P"), originalParent) || visited.has(node.objectNumber)) unsupported("inconsistent structure ancestry");
    visited.add(node.objectNumber);
    for (const key of ["ID", "Ref", "NS", "AF"]) if (dictGet(value, key)) unsupported(`${key} relationships`);
    const target = yield* save({ kind: "null" });
    const kids = yield* branch(dictGet(value, "K"), target, node, pg, depth + 1);
    const originalKids = yield* read(dictGet(value, "K"));
    if (!kids.length && !(record && (originalKids === undefined || (originalKids.kind === "array" && !originalKids.items.length)))) return [];
    const result = cosDict({});
    for (const entry of value.entries) if (!["P", "Pg", "K"].includes(entry.key.decoded)) dictSet(result, entry.key.decoded, yield* metadata(entry.value));
    dictSet(result, "P", parent);
    if (dictGet(value, "Pg") && record) dictSet(result, "Pg", record.page.target);
    if (same(originalParent, sourceRootRef) && !dictGet(result, "Lang") && dictGet(sourceCatalog, "Lang")) dictSet(result, "Lang", yield* metadata(dictGet(sourceCatalog, "Lang")!));
    dictSet(result, "K", originalKids?.kind === "array" || !kids.length ? cosArray(kids) : kids[0]!);
    yield* save(result, target); return [target];
  }
  const added = yield* branch(dictGet(sourceRoot, "K"), rootRef, sourceRootRef);
  const oldKids = yield* read(dictGet(root, "K"), false);
  dictSet(root, "K", cosArray([...(oldKids?.kind === "array" ? oldKids.items : []), ...added]));
  const tree = yield* dictionary(dictGet(root, "ParentTree"), false), nums = yield* read(dictGet(tree, "Nums"), false);
  if (nums?.kind !== "array") unsupported("invalid output ParentTree");
  let next = integer(dictGet(root, "ParentTreeNextKey"));
  for (const record of selected.values()) {
    if (record.expected) {
      if (record.expected.some((entry, index) => (entry.kind === "null") !== (record.content[index]?.kind === "null"))) unsupported("unmapped marked content");
      dictSet(record.value, "StructParents", cosNumber(next)); nums.items.push(cosNumber(next++), cosArray(record.content));
      yield* save(record.value, record.page.target);
    }
    for (const annotation of record.annotations) {
      if (!annotation.parent) unsupported("unmapped tagged annotation");
      dictSet(annotation.value, "StructParent", cosNumber(next)); nums.items.push(cosNumber(next++), annotation.parent);
      yield* save(annotation.value, annotation.target);
    }
  }
  if (!Number.isSafeInteger(next)) unsupported("ParentTree key overflow");
  dictSet(root, "ParentTree", cosDict({ Nums: nums })); dictSet(root, "ParentTreeNextKey", cosNumber(next));
  yield* save(root, rootRef);
  const markInfo = dictGet(catalog, "MarkInfo") ? yield* dictionary(dictGet(catalog, "MarkInfo"), false) : cosDict({});
  const incomingMark = dictGet(sourceCatalog, "MarkInfo");
  if (incomingMark) {
    const incoming = yield* metadata(incomingMark); if (incoming.kind !== "dict") unsupported("invalid MarkInfo");
    for (const entry of incoming.entries) {
      const previous = dictGet(markInfo, entry.key.decoded);
      if (entry.value.kind !== "boolean" || (previous && previous.kind !== "boolean")) unsupported(`invalid MarkInfo ${entry.key.decoded}`);
      dictSet(markInfo, entry.key.decoded, { kind: "boolean", value: entry.value.value || previous?.value === true });
    }
  }
  dictSet(markInfo, "Marked", { kind: "boolean", value: true });
  dictSet(catalog, "StructTreeRoot", rootRef); dictSet(catalog, "MarkInfo", markInfo);
  yield* save(catalog, targetCatalog);
}
