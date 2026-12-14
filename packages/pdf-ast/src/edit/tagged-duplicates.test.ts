import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { PdfMutableObjectStore } from "../cos/mutable-object-store.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfMemoryBudget, cosDict, cosArray, cosName, dictSet, PdfDocument, PdfFileSource, PdfRetainedDocument, createRetainedPageCopy, dictGet, renderPdfPageToBitmap, type PdfCosNode } from "../index.js";

const objects: string[] = JSON.parse(readFileSync(new URL("../../../../tests/fixtures/media/tagged-duplicates.json", import.meta.url), "utf8"));
const input = PdfDocument.load(new TextEncoder().encode(`%PDF-1.7\n${objects.map((body, i) => `${i + 1} 0 obj\n${body}\nendobj\n`).join("")}trailer << /Root 1 0 R >>\n%%EOF`)).save();

for (const mode of ["buffered", "retained", "batches"]) for (const indices of [[0, 0, 0], [0, 1, 0, 1], [1, 0, 1], [1, 0], [0], [1]]) {
  it(`gives every tagged occurrence its own consistent structure (${mode}, ${indices})`, async () => {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    const storage = { fs, directory: "/scratch" };
    const source = PdfDocument.load(input);
    let bytes: Uint8Array;
    if (mode === "buffered") {
      const target = PdfDocument.create(), pageMap = new Map();
      for (const step of target.copyPagesFromSteps(source, indices, { pageMap })) void step;
      for (const step of target.copyPagesFromSteps(source, [], { pageMap, copyCatalog: true })) void step;
      bytes = target.save();
    } else {
      await writeFuseFile(fs, "/input.pdf", input);
      const file = await PdfFileSource.open(fs, "/input.pdf"), document = await PdfRetainedDocument.open(file, storage);
      const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }), pageMap = new IntegerTable(backing);
      try {
        const copy = await createRetainedPageCopy([
          ...(mode === "batches" ? indices.map(index => [index]) : [indices]).map(indices => ({ document, indices, pageMap })),
          { document, indices: [], pageMap, copyCatalog: true },
        ], storage);
        try { const chunks = []; for await (const chunk of copy.chunks()) chunks.push(chunk); bytes = new Uint8Array(Buffer.concat(chunks)); }
        finally { await copy.close(); }
      } finally { await document.close(); await file.close(); await backing.close(); }
    }
    const output = PdfDocument.load(bytes), catalog = output.cos.resolveDict(output.cos.rootRef)!;
    const rootRef = dictGet(catalog, "StructTreeRoot")!, root = output.cos.resolveDict(rootRef)!;
    const parents = new Map<number, PdfCosNode>();
    function numberTree(node: PdfCosNode) {
      const tree = output.cos.resolveDict(node)!;
      const nums = output.cos.resolveArray(dictGet(tree, "Nums"))?.items ?? [];
      for (let i = 0; i < nums.length; i += 2) {
        const key = nums[i]!; expect(key.kind).toBe("number");
        if (key.kind === "number") { expect(parents.has(key.value)).toBe(false); parents.set(key.value, nums[i + 1]!); }
      }
      for (const kid of output.cos.resolveArray(dictGet(tree, "Kids"))?.items ?? []) numberTree(kid);
    }
    numberTree(dictGet(root, "ParentTree")!);
    const reached = new Set<number>();
    function walk(node: PdfCosNode, parent: PdfCosNode) {
      const value = output.cos.resolve(node);
      if (value?.kind === "array") { for (const child of value.items) walk(child, parent); return; }
      if (value?.kind !== "dict" || dictGet(value, "S") === undefined) return;
      expect(dictGet(value, "P")).toMatchObject({ kind: "ref", objectNumber: parent.kind === "ref" ? parent.objectNumber : -1 });
      expect(node.kind).toBe("ref"); if (node.kind === "ref") { expect(reached.has(node.objectNumber)).toBe(false); reached.add(node.objectNumber); }
      const kids = dictGet(value, "K"); if (kids) walk(kids, node);
    }
    walk(dictGet(root, "K")!, rootRef);
    const keys = new Set<number>();
    for (const [i, page] of output.getPages().entries()) {
      const key = dictGet(page.dict, "StructParents")!; expect(key.kind).toBe("number"); if (key.kind !== "number") continue;
      expect(keys.has(key.value)).toBe(false); keys.add(key.value);
      const content = output.cos.resolveArray(parents.get(key.value))!.items[0]!;
      expect(content.kind === "ref" && reached.has(content.objectNumber)).toBe(true);
      const element = output.cos.resolveDict(content)!;
      expect(dictGet(element, "Pg")).toMatchObject({ kind: "ref", objectNumber: page.ref.objectNumber });
      const kid = output.cos.resolve(dictGet(element, "K"))!;
      if (kid.kind === "dict") { expect(dictGet(kid, "MCID")).toMatchObject({ value: 0 }); expect(dictGet(kid, "Pg")).toMatchObject({ kind: "ref", objectNumber: page.ref.objectNumber }); }
      else expect(kid).toMatchObject({ kind: "number", value: 0 });
      for (const annotation of output.cos.resolveArray(dictGet(page.dict, "Annots"))?.items ?? []) {
        const annot = output.cos.resolveDict(annotation)!, key = dictGet(annot, "StructParent")!;
        expect(key.kind).toBe("number"); if (key.kind !== "number") continue;
        expect(keys.has(key.value)).toBe(false); keys.add(key.value);
        const parent = parents.get(key.value)!; expect(parent.kind === "ref" && reached.has(parent.objectNumber)).toBe(true);
        const element = output.cos.resolveDict(parent)!, objr = output.cos.resolveDict(dictGet(element, "K"))!;
        expect(dictGet(element, "Pg")).toMatchObject({ kind: "ref", objectNumber: page.ref.objectNumber });
        expect(dictGet(objr, "Pg")).toMatchObject({ kind: "ref", objectNumber: page.ref.objectNumber });
        expect(dictGet(objr, "Obj")).toMatchObject({ kind: "ref", objectNumber: annotation.kind === "ref" ? annotation.objectNumber : -1 });
        expect(dictGet(annot, "P")).toMatchObject({ kind: "ref", objectNumber: page.ref.objectNumber });
      }
      expect(renderPdfPageToBitmap(output.cos, i, { dpi: 18 }).data).toEqual(renderPdfPageToBitmap(source.cos, indices[i]!, { dpi: 18 }).data);
    }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); await fs.destroy();
  });
}

for (const failure of ["unsupported", "memory", "depth", "cancel"]) it(`cleans retained structure staging on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const source = PdfDocument.load(input);
  if (failure === "unsupported") dictSet(source.cos.resolveDict(dictGet(source.cos.resolveDict(source.cos.rootRef)!, "StructTreeRoot"))!, "IDTree", cosDict({ Names: cosArray([]) }));
  const bytes = source.save(); await writeFuseFile(fs, "/in.pdf", bytes);
  const file = await PdfFileSource.open(fs, "/in.pdf"), document = await PdfRetainedDocument.open(file, { fs, directory: "/scratch" });
  const before = await readFuseDirectory(fs, "/scratch"), budget = new PdfMemoryBudget(failure === "memory" ? 65536 : 16 * 1024 * 1024);
  const controller = new AbortController();
  const get = PdfMutableObjectStore.prototype.get;
  const spy = vi.spyOn(PdfMutableObjectStore.prototype, "get").mockImplementation(async function (this: PdfMutableObjectStore, ...args) {
    const object = await get.apply(this, args), type = object?.value.kind === "dict" && dictGet(object.value, "Type");
    if (failure === "cancel" && type && type.kind === "name" && type.decoded === "StructTreeRoot") controller.abort(new Error("cancel structure repair"));
    return object;
  });
  try {
    await expect(createRetainedPageCopy(document, [0, 0], { fs, directory: "/scratch", memoryBudget: budget }, {
      preserveCatalog: true, signal: controller.signal, ...(failure === "depth" ? { maxRecursionDepth: 3 } : {}),
    })).rejects.toThrow(failure === "unsupported" ? /duplicated PDF structure/ : failure === "memory" ? /memory/ : failure === "depth" ? /depth/ : /cancel structure repair/);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual(before);
    expect(budget.liveBytes).toBe(0);
  } finally { spy.mockRestore(); await document.close(); await file.close(); budget.close(); await fs.destroy(); }
});

it.each([false, true])("duplicates page-associated empty structure elements (array=%s)", array => {
  const source = PdfDocument.load(input), catalog = source.cos.resolveDict(source.cos.rootRef)!;
  const rootRef = dictGet(catalog, "StructTreeRoot")!, root = source.cos.resolveDict(rootRef)!;
  const empty = source.cos.allocateObject(cosDict({ Type: cosName("StructElem"), S: cosName("P"),
    P: rootRef, Pg: source.getPage(0).ref, ...(array ? { K: cosArray([]) } : {}) }));
  source.cos.resolveArray(dictGet(root, "K"))!.items.push(empty);
  const target = PdfDocument.create(), pageMap = new Map();
  for (const step of target.copyPagesFromSteps(source, [0, 0], { pageMap })) void step;
  for (const step of target.copyPagesFromSteps(source, [], { pageMap, copyCatalog: true })) void step;
  const copiedRoot = target.cos.resolveDict(dictGet(target.cos.resolveDict(target.cos.rootRef)!, "StructTreeRoot"))!;
  const emptyPages = target.cos.resolveArray(dictGet(copiedRoot, "K"))!.items.flatMap(ref => {
    const element = target.cos.resolveDict(ref)!, kids = target.cos.resolve(dictGet(element, "K"));
    return kids === undefined || (kids.kind === "array" && !kids.items.length) ? [dictGet(element, "Pg")] : [];
  });
  expect(emptyPages).toEqual(target.getPages().map(page => page.ref));
});
