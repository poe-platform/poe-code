import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { cosArray, cosDict, cosName, cosNumber, cosRef, dictGet } from "../ast.js";
import { serializeCosDocument } from "../cos/writer.js";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { createRetainedPageCopy } from "./retained-page-copy.js";

function taggedInput(count: number, type: "Page" | "Pages") {
  const target = type === "Page" ? cosRef(4, 7) : cosRef(6, 2);
  const resources = cosDict({ Font: cosDict(Object.fromEntries(Array.from({ length: count }, (_, index) => [`F${index}`, cosRef(5)]))) });
  const invalid = cosArray([cosRef(3, 1), cosRef(4), cosRef(6), cosRef(0), cosRef(10000)]);
  const box = cosArray([0, 0, 100, 100].map(value => cosNumber(value)));
  return serializeCosDocument({ rootRef: cosRef(1), objects: [
    { objectNumber: 1, generationNumber: 0, value: cosDict({ Type: cosName("Catalog"), Pages: cosRef(2),
      InvalidBefore: invalid, StructTreeRoot: cosRef(7), StructureAlias: cosRef(7), PageTreeAlias: cosRef(2), InvalidAfter: invalid }) },
    { objectNumber: 2, generationNumber: 0, value: cosDict({ Type: cosName("Pages"), Count: cosNumber(2), Kids: cosArray([cosRef(3), cosRef(6, 2)]) }) },
    { objectNumber: 3, generationNumber: 0, value: cosDict({ Type: cosName("Page"), Parent: cosRef(2), MediaBox: box, Resources: cosDict({}) }) },
    { objectNumber: 4, generationNumber: 7, value: cosDict({ Type: cosName("Page"), Parent: cosRef(6, 2), MediaBox: box, Resources: resources }) },
    { objectNumber: 5, generationNumber: 0, value: cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica") }) },
    { objectNumber: 6, generationNumber: 2, value: cosDict({ Type: cosName("Pages"), Parent: cosRef(2), Count: cosNumber(1), Kids: cosArray([cosRef(4, 7)]), Resources: resources }) },
    { objectNumber: 7, generationNumber: 0, value: cosDict({ Type: cosName("StructTreeRoot"), K: cosArray(Array.from({ length: count }, (_, index) => cosRef(8 + index))) }) },
    ...Array.from({ length: count }, (_, index) => ({ objectNumber: 8 + index, generationNumber: 0,
      value: cosDict({ Type: cosName("StructElem"), S: cosName("Div"), P: cosRef(7), Pg: target, Alias: cosRef(8 + count), K: cosArray([]) }) })),
    { objectNumber: 8 + count, generationNumber: 0, value: target }
  ] });
}

for (const type of ["Page", "Pages"] as const) for (const count of [16, 64]) for (const selected of [0, 1]) {
  it(`bounds catalog ${type} parsing with ${count} references/resources and selected page ${selected}`, async () => {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input", taggedInput(count, type));
    const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
    const document = await PdfRetainedDocument.open(source, storage);
    const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal });
    const pageMap = new IntegerTable(backing), pageDestination = vi.fn(() => 0);
    const get = vi.spyOn(document.objects, "get");
    let catalogReads = 0;
    async function* selections() {
      yield { document, indices: [selected], pageMap };
      get.mockClear();
      yield { document, indices: [], pageMap, copyCatalog: true, pageDestination };
      catalogReads = get.mock.calls.filter(([number]) => number === (type === "Page" ? 4 : 6)).length;
    }
    try {
      const copy = await createRetainedPageCopy(selections(), storage, { metadata: {} });
      try {
        const chunks = []; for await (const chunk of copy.chunks()) chunks.push(chunk);
        const output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
        expect(output.getPageCount()).toBe(1);
        const catalog = output.cos.resolveDict(output.cos.rootRef)!;
        const root = dictGet(catalog, "StructTreeRoot")!;
        expect(output.cos.resolve(dictGet(catalog, "StructureAlias"))).toBe(output.cos.resolve(root));
        expect(output.cos.resolve(dictGet(catalog, "PageTreeAlias"))).toBe(output.cos.resolve(dictGet(catalog, "Pages")));
        const children = output.cos.resolveArray(dictGet(output.cos.resolveDict(root)!, "K"))!;
        expect(children.items).toHaveLength(type === "Page" && selected === 1 ? count : 0);
        const expected = type === "Page" && selected === 1 ? { kind: "ref", objectNumber: output.getPage(0).ref.objectNumber, generationNumber: 0 } : { kind: "null" };
        for (const child of children.items) {
          const entry = output.cos.resolveDict(child)!;
          expect(dictGet(entry, "S")).toMatchObject({ kind: "name", decoded: "Div" });
          expect(output.cos.resolve(dictGet(entry, "P"))).toBe(output.cos.resolve(root));
          expect(dictGet(entry, "Pg")).toMatchObject(expected);
          const alias = dictGet(entry, "Alias")!;
          expect(output.cos.resolve(alias)).toMatchObject(expected.kind === "ref" ? output.getPage(0).dict : expected);
        }
        for (const key of ["InvalidBefore", "InvalidAfter"]) {
          expect(output.cos.resolveArray(dictGet(catalog, key))!.items).toEqual(Array.from({ length: 5 }, () => expect.objectContaining({ kind: "null" })));
        }
        expect(catalogReads).toBe(type === "Page" && selected === 1 ? 0 : 1);
        expect(pageDestination).not.toHaveBeenCalled();
        if (selected === 0) expect(await pageMap.get(4n)).toBeUndefined();
        expect(await pageMap.get(6n)).toBeUndefined();
      } finally { await copy.close(); }
    } finally { await document.close(); await source.close(); await backing.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    await fs.destroy();
  });
}

it("cancels catalog copying after encountering an omitted page and releases its backing", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input", taggedInput(64, "Page"));
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
  const document = await PdfRetainedDocument.open(source, storage);
  const before = await readFuseDirectory(fs, "/scratch"), controller = new AbortController(), reason = new Error("cancel catalog copy");
  const get = document.objects.get.bind(document.objects);
  let timer: ReturnType<typeof setTimeout> | undefined;
  vi.spyOn(document.objects, "get").mockImplementation(async (...args) => {
    const result = await get(...args);
    if (args[0] === 4 && timer === undefined) timer = setTimeout(() => controller.abort(reason), 0);
    return result;
  });
  try {
    await expect(createRetainedPageCopy([{ document, indices: [], copyCatalog: true }], storage,
      { metadata: {}, signal: controller.signal })).rejects.toBe(reason);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual(before);
  } finally { clearTimeout(timer); await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  await fs.destroy();
});
