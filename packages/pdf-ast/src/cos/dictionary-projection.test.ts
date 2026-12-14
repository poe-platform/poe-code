import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosArray, cosDict, cosNumber, cosRef, dictGet, dictSet } from "../ast.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { PdfRetainedDocument, PdfRetainedPage } from "../retained-document.js";
import { PdfMutableObjectStore } from "./mutable-object-store.js";

it("keeps projections fresh across edits, deletion, key changes and LRU eviction", async () => {
  const fs = createMemoryFuseFileSystem(), store = new PdfMutableObjectStore({ fs, directory: "/" });
  const value = cosDict({ Rotate: cosNumber(90), Kids: cosArray([cosRef(3)]) });
  try {
    const ref = await store.allocate(value);
    const first = (await store.get(ref.objectNumber, undefined, ["Rotate"]))!;
    expect(first.value).toMatchObject({ entries: [{ key: { decoded: "Rotate" }, value: { value: 90 } }] });
    if (first.value.kind !== "dict") throw new Error("Expected dictionary");
    dictSet(first.value, "Rotate", cosNumber(180));
    expect((await store.get(ref.objectNumber, undefined, ["Rotate"]))!.value).not.toEqual(first.value);
    expect((await store.get(ref.objectNumber, undefined, ["Kids"]))!.value).toMatchObject({ entries: [{ key: { decoded: "Kids" } }] });
    dictSet(value, "Rotate", cosNumber(270));
    await store.set({ objectNumber: ref.objectNumber, generationNumber: 2, value });
    expect(await store.get(ref.objectNumber, undefined, ["Rotate"])).toMatchObject({ generationNumber: 2, value: { entries: [{ value: { value: 270 } }] } });
    for (let i = 0; i < 17; i++) { const other = await store.allocate(value); await store.get(other.objectNumber, undefined, ["Rotate"]); }
    expect(await store.get(ref.objectNumber, undefined, ["Rotate"])).toMatchObject({ generationNumber: 2, value: { entries: [{ value: { value: 270 } }] } });
    const bytes = new TextEncoder().encode("<< /Rotate 0 >>");
    await store.setSerializedValue({ objectNumber: ref.objectNumber, generationNumber: 0, body: { length: bytes.length, chunks: [bytes] } });
    expect(await store.get(ref.objectNumber, undefined, ["Rotate"])).toMatchObject({ generationNumber: 0, value: { entries: [{ value: { value: 0 } }] } });
    await store.delete(ref.objectNumber);
    expect(await store.get(ref.objectNumber, undefined, ["Rotate"])).toBeUndefined();
    expect(dictGet(first.value, "Rotate")).toMatchObject({ value: 180 });
  } finally { await store.close(); await fs.destroy(); }
});

it("preserves inherited attributes and live ancestor/resource edits", async () => {
  const fs = createMemoryFuseFileSystem(), store = new PdfMutableObjectStore({ fs, directory: "/" });
  let document: PdfRetainedDocument | undefined;
  try {
    const resources = await store.allocate(cosDict({ Marker: cosNumber(1) }));
    const parent = await store.allocate(cosDict({ MediaBox: cosArray([0, 0, 200, 300].map(value => cosNumber(value))), Rotate: cosNumber(90), Resources: resources }));
    const root = await store.allocate(cosDict({ Pages: parent }));
    document = await PdfRetainedDocument.openStore(store, { fs, directory: "/" }, { rootRef: root });
    const page = new PdfRetainedPage(document, 0, cosDict({ Parent: parent }));
    const first = await page.attributes();
    expect(first).toMatchObject({ mediaBox: [0, 0, 200, 300], cropBox: [0, 0, 200, 300], rotation: 90 });
    const ancestor = (await store.get(parent.objectNumber))!;
    if (ancestor.value.kind !== "dict") throw new Error("Expected dictionary");
    dictSet(ancestor.value, "CropBox", cosArray([10, 20, 100, 200].map(value => cosNumber(value))));
    dictSet(ancestor.value, "Rotate", cosNumber(270));
    await store.set(ancestor);
    await store.set({ objectNumber: resources.objectNumber, generationNumber: 0, value: cosDict({ Marker: cosNumber(2) }) });
    const next = await page.attributes();
    expect(next).toMatchObject({ mediaBox: [0, 0, 200, 300], cropBox: [10, 20, 100, 200], trimBox: [10, 20, 100, 200], rotation: 270 });
    expect(dictGet(next.resources, "Marker")).toMatchObject({ value: 2 });
    expect(dictGet(first.resources, "Marker")).toMatchObject({ value: 1 });
    expect(dictGet(ancestor.value, "Resources")).toMatchObject({ kind: "ref", objectNumber: resources.objectNumber, generationNumber: resources.generationNumber });
  } finally { await document?.close(); await store.close(); await fs.destroy(); }
});

it("keeps held ASTs admitted while reusing projected syntax", async () => {
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
  const store = new PdfMutableObjectStore({ fs, directory: "/", memoryBudget });
  try {
    const ref = await store.allocate(cosDict({ Rotate: cosNumber(90), Kids: cosArray(Array.from({ length: 1000 }, (_, i) => cosRef(i + 2))) }));
    const held = (await store.get(ref.objectNumber))!, before = memoryBudget.liveBytes;
    await store.get(ref.objectNumber, undefined, ["Rotate"]);
    const warm = memoryBudget.liveBytes;
    for (let i = 0; i < 100; i++) await store.get(ref.objectNumber, undefined, ["Rotate"]);
    expect(memoryBudget.liveBytes).toBeGreaterThan(warm);
    expect(memoryBudget.liveBytes - warm).toBeLessThan(100 * 4096);
    expect(memoryBudget.liveBytes).toBeGreaterThanOrEqual(before);
    expect(held.value.kind === "dict" && dictGet(held.value, "Kids")).toMatchObject({ items: { length: 1000 } });
  } finally { await store.close(); await fs.destroy(); }
  expect(memoryBudget.liveBytes).toBe(0);
});
