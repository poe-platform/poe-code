import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfFileSource, PdfRetainedDocument, createRetainedPageCopy, PdfMemoryBudget, dictDelete, dictGet, renderPdfPageToBitmap, serializeCosNodeBytes, type PdfCosNode } from "../index.js";

const objects: string[] = JSON.parse(readFileSync(new URL("../../../../tests/fixtures/media/tagged-selection.json", import.meta.url), "utf8"));
const input = new TextEncoder().encode(`%PDF-1.7\n${objects.map((body, i) => `${i + 1} 0 obj\n${body}\nendobj\n`).join("")}trailer << /Root 1 0 R >>\n%%EOF`);

for (const retained of [false, true]) for (const selected of [0, 1]) for (const tagged of [false, true]) {
  it(`prunes discarded tags and keeps selected content (${retained ? "retained" : "buffered"}, page ${selected + 1}, tagged=${tagged})`, async () => {
    const source = PdfDocument.load(input);
    if (!tagged) {
      dictDelete(source.cos.resolveDict(source.cos.rootRef)!, "StructTreeRoot");
      for (const page of source.getPages()) dictDelete(page.dict, "StructParents");
      dictDelete(source.cos.resolveDict({ kind: "ref", objectNumber: 7, generationNumber: 0 })!, "StructParent");
    }
    const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(8 * 1024 * 1024); await mkdirFusePath(fs, "/scratch");
    let bytes: Uint8Array;
    if (!retained) {
      const target = PdfDocument.create();
      for (const step of target.copyPagesFromSteps(source, [selected], { preserveCatalog: true })) void step;
      bytes = target.save();
    } else {
      await writeFuseFile(fs, "/input", source.save());
      const storage = { fs, directory: "/scratch", memoryBudget }, file = await PdfFileSource.open(fs, "/input");
      const doc = await PdfRetainedDocument.open(file, storage);
      try {
        const copy = await createRetainedPageCopy(doc, [selected], storage, { preserveCatalog: true });
        try { const chunks = []; for await (const chunk of copy.chunks()) chunks.push(chunk); bytes = new Uint8Array(Buffer.concat(chunks)); }
        finally { await copy.close(); }
      } finally { await doc.close(); await file.close(); }
    }
    const output = PdfDocument.load(bytes), page = output.getPage(0);
    expect(output.pageCount).toBe(1);
    expect(renderPdfPageToBitmap(output.cos, 0, { dpi: 18 }).data).toEqual(renderPdfPageToBitmap(source.cos, selected, { dpi: 18 }).data);
    const annots = output.cos.resolveArray(dictGet(page.dict, "Annots"))?.items ?? [];
    expect(annots).toHaveLength(selected === 0 ? 2 : 0);
    const catalog = output.cos.resolveDict(output.cos.rootRef)!, rootRef = dictGet(catalog, "StructTreeRoot");
    if (tagged) {
      const root = output.cos.resolveDict(rootRef)!;
      expect(output.cos.resolveDict(dictGet(root, "RoleMap"))).toMatchObject({ entries: [{ key: { decoded: "Custom" }, value: { decoded: "P" } }] });
      expect(dictGet(root, "ClassMap")).toBeDefined();
      const parents = new Map<number, PdfCosNode>();
      function tree(node: PdfCosNode) {
        const value = output.cos.resolveDict(node)!;
        const nums = output.cos.resolveArray(dictGet(value, "Nums"))?.items ?? [];
        for (let i = 0; i < nums.length; i += 2) { const key = nums[i]!; if (key.kind !== "number") throw new Error("number tree key"); parents.set(key.value, nums[i + 1]!); }
        for (const kid of output.cos.resolveArray(dictGet(value, "Kids"))?.items ?? []) tree(kid);
      }
      tree(dictGet(root, "ParentTree")!);
      expect([...parents.keys()]).toEqual(selected === 0 ? [0, 2] : [1]);
      const reached: string[] = [];
      const identity = (node: PdfCosNode) => new TextDecoder().decode(serializeCosNodeBytes(node));
      function walk(node: PdfCosNode, parent: PdfCosNode, inherited?: PdfCosNode) {
        const value = output.cos.resolve(node);
        if (value?.kind === "array") { for (const kid of value.items) walk(kid, parent, inherited); return; }
        if (value?.kind === "number") { expect(identity(inherited!)).toBe(identity(page.ref)); return; }
        if (value?.kind !== "dict") throw new Error("invalid structure child");
        const pg = dictGet(value, "Pg") ?? inherited;
        if (dictGet(value, "S")) {
          reached.push(identity(node)); expect(identity(dictGet(value, "P")!)).toBe(identity(parent));
          if (dictGet(value, "Pg")) expect(identity(dictGet(value, "Pg")!)).toBe(identity(page.ref));
          walk(dictGet(value, "K")!, node, pg);
        } else {
          expect(identity(pg!)).toBe(identity(page.ref));
          const obj = dictGet(value, "Obj");
          if (obj) expect(annots.map(identity)).toContain(identity(obj));
          else expect(dictGet(value, "MCID")).toMatchObject({ value: 0 });
        }
      }
      walk(dictGet(root, "K")!, rootRef!);
      expect(reached).toHaveLength(selected === 0 ? 4 : 3);
      for (const [key, parent] of parents) {
        const value = output.cos.resolve(parent);
        if (value?.kind === "array") for (const entry of value.items) expect(reached).toContain(identity(entry));
        else { expect(key).toBe(2); expect(reached).toContain(identity(parent)); expect(dictGet(output.cos.resolveDict(annots[0])!, "StructParent")).toMatchObject({ value: 2 }); }
      }
      const ids = output.cos.resolveDict(dictGet(root, "IDTree"))!;
      const names = output.cos.resolveArray(dictGet(ids, "Names"))!.items;
      expect(names).toHaveLength(2); expect(reached).toContain(identity(names[1]!));
    } else expect(rootRef).toBeUndefined();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); expect(memoryBudget.liveBytes).toBe(0); await fs.destroy();
  });
}
