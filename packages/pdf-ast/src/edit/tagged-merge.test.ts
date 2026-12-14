import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfFileSource, PdfRetainedDocument, createRetainedPageCopy, cosArray, cosDict, cosName, cosNumber, cosString, dictDelete, dictGet, dictSet, renderPdfPageToBitmap, type PdfCosNode } from "../index.js";

const identity = (node: PdfCosNode) => node.kind === "ref" ? { kind: "ref", objectNumber: node.objectNumber, generationNumber: node.generationNumber } : node;
const objects: string[] = JSON.parse(readFileSync(new URL("../../../../tests/fixtures/media/tagged-duplicates.json", import.meta.url), "utf8"));
function fixture(label: string, tagged = true) {
  const doc = PdfDocument.load(new TextEncoder().encode(`%PDF-1.7\n${objects.map((body, i) => `${i + 1} 0 obj\n${body}\nendobj\n`).join("")}trailer << /Root 1 0 R >>\n%%EOF`));
  const catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
  dictSet(catalog, "PageLabels", cosDict({ Nums: cosArray([cosNumber(0), cosDict({ P: cosString(label), S: cosName("D") })]) }));
  if (!tagged) {
    dictDelete(catalog, "StructTreeRoot"); dictDelete(catalog, "MarkInfo");
    for (const page of doc.getPages()) dictDelete(page.dict, "StructParents");
    dictDelete(doc.cos.resolveDict(doc.cos.resolveArray(dictGet(doc.getPage(0).dict, "Annots"))!.items[0])!, "StructParent");
  }
  return doc.save();
}

for (const mode of ["buffered", "retained"]) for (const names of [["A"], ["A", "A"], ["A", "B"], ["A", "U"], ["U", "B"]]) {
  it(`merges independently resolving tag trees (${mode}, ${names})`, async () => {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    const storage = { fs, directory: "/scratch" }, sources = names.map(name => fixture(name, name !== "U"));
    let output: PdfDocument;
    if (mode === "buffered") {
      output = PdfDocument.create();
      for (const bytes of sources) for (const step of output.copyPagesFromSteps(PdfDocument.load(bytes), [0, 1], { includeStructure: true })) void step;
      output = PdfDocument.load(output.save());
    } else {
      async function* inputs() {
        for (const bytes of sources) {
          await writeFuseFile(fs, "/source.pdf", bytes);
          const file = await PdfFileSource.open(fs, "/source.pdf"), document = await PdfRetainedDocument.open(file, storage);
          try { yield { document, indices: [0, 1] }; } finally { await document.close(); await file.close(); }
        }
      }
      const copy = await createRetainedPageCopy(inputs(), storage, { includeStructure: true });
      try { const chunks = []; for await (const chunk of copy.chunks()) chunks.push(chunk); output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks))); }
      finally { await copy.close(); }
    }
    const catalog = output.cos.resolveDict(output.cos.rootRef)!, rootRef = dictGet(catalog, "StructTreeRoot")!, root = output.cos.resolveDict(rootRef)!;
    expect(root).toBeDefined();
    const parents = new Map<number, PdfCosNode>(), reached = new Set<number>(), pageIds = new Set(output.getPages().map(page => page.ref.objectNumber));
    function tree(node: PdfCosNode) {
      const dict = output.cos.resolveDict(node)!;
      const nums = output.cos.resolveArray(dictGet(dict, "Nums"))?.items ?? [];
      for (let i = 0; i < nums.length; i += 2) {
        const key = nums[i]!; expect(key.kind).toBe("number");
        if (key.kind === "number") { expect(parents.has(key.value)).toBe(false); parents.set(key.value, nums[i + 1]!); }
      }
      for (const kid of output.cos.resolveArray(dictGet(dict, "Kids"))?.items ?? []) tree(kid);
    }
    tree(dictGet(root, "ParentTree")!);
    function walk(node: PdfCosNode, parent: PdfCosNode) {
      const value = output.cos.resolve(node);
      if (value?.kind === "array") { for (const kid of value.items) walk(kid, parent); return; }
      if (value?.kind !== "dict") return;
      const pg = dictGet(value, "Pg"); if (pg) expect(pg.kind === "ref" && pageIds.has(pg.objectNumber)).toBe(true);
      if (!dictGet(value, "S")) return;
      expect(dictGet(value, "P")).toMatchObject(identity(parent));
      expect(node.kind).toBe("ref"); if (node.kind === "ref") { expect(reached.has(node.objectNumber)).toBe(false); reached.add(node.objectNumber); }
      if (dictGet(value, "K")) walk(dictGet(value, "K")!, node);
    }
    walk(dictGet(root, "K")!, rootRef);
    const keys = new Set<number>();
    for (const [index, page] of output.getPages().entries()) {
      const original = PdfDocument.load(sources[Math.floor(index / 2)]!);
      expect(renderPdfPageToBitmap(output.cos, index, { dpi: 18 }).data).toEqual(renderPdfPageToBitmap(original.cos, index % 2, { dpi: 18 }).data);
      if (names[Math.floor(index / 2)] === "U") { expect(dictGet(page.dict, "StructParents")).toBeUndefined(); continue; }
      const key = dictGet(page.dict, "StructParents")!;
      expect(key.kind).toBe("number"); if (key.kind !== "number") continue;
      expect(keys.has(key.value)).toBe(false); keys.add(key.value);
      const parent = output.cos.resolveArray(parents.get(key.value))!.items[0]!;
      expect(parent.kind === "ref" && reached.has(parent.objectNumber)).toBe(true);
      expect(dictGet(output.cos.resolveDict(parent)!, "Pg")).toMatchObject(identity(page.ref));
      for (const ref of output.cos.resolveArray(dictGet(page.dict, "Annots"))?.items ?? []) {
        const annotation = output.cos.resolveDict(ref)!, key = dictGet(annotation, "StructParent")!;
        expect(key.kind).toBe("number"); if (key.kind !== "number") continue;
        expect(keys.has(key.value)).toBe(false); keys.add(key.value);
        const parent = parents.get(key.value)!; expect(parent.kind === "ref" && reached.has(parent.objectNumber)).toBe(true);
        const element = output.cos.resolveDict(parent)!, objr = output.cos.resolveDict(dictGet(element, "K"))!;
        expect(dictGet(element, "Pg")).toMatchObject(identity(page.ref)); expect(dictGet(objr, "Pg")).toMatchObject(identity(page.ref));
        expect(dictGet(objr, "Obj")).toMatchObject(identity(ref)); expect(dictGet(annotation, "P")).toMatchObject(identity(page.ref));
      }
    }
    expect(parents.size).toBe(keys.size);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); await fs.destroy();
  });
}
