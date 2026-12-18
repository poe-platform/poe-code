import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosArray, cosDict, cosNumber, cosRef, cosStream } from "../ast.js";
import { PdfMutableObjectStore } from "./mutable-object-store.js";
import { discardUnreachableRetainedObjects } from "./garbage-collection.js";

it("preserves shared resources and trailer roots while sweeping detached cycles beyond the resident index", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const storage = { fs: fs, directory: "/scratch" }, store = new PdfMutableObjectStore(storage);
  try {
    const rootRef = await store.allocate(), infoRef = await store.allocate(cosDict({ Count: cosNumber(1) }));
    const id = await store.allocate(cosNumber(17));
    let tail = rootRef;
    for (let i = 0; i < 130; i++) tail = await store.allocate(cosDict({ Next: tail }));
    const detached = await store.allocate(), child = await store.allocate(cosDict({ Parent: detached, Resource: tail }));
    await store.set({ objectNumber: detached.objectNumber, generationNumber: 0, value: cosDict({ Kids: cosArray([child]) }) });
    await store.set({ objectNumber: rootRef.objectNumber, generationNumber: 0,
      value: cosDict({ Resources: cosArray([tail, tail]), Stale: cosRef(child.objectNumber, 1) }) });
    await discardUnreachableRetainedObjects(store, storage, { rootRef, infoRef, idArray: cosArray([id]) }, new AbortController().signal);
    const numbers = []; for await (const object of store.objects()) numbers.push(object.objectNumber);
    expect(numbers).toEqual(Array.from({ length: 133 }, (_, index) => index + 1));
  } finally { await store.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

for (const streamed of [false, true]) for (const incremental of [false, true]) {
  it(`prunes buffered save objects after page preparation (streamed=${streamed}, incremental=${incremental})`, async () => {
    const original = PdfDocument.create(); original.addPage();
    const orphan = original.cos.allocateObject(cosStream(new TextEncoder().encode("deleted content")));
    const input = original.save(), doc = PdfDocument.load(input);
    expect(doc.cos.objects.has(orphan.objectNumber)).toBe(true);
    const options = { removeUnreferencedObjects: true, incremental };
    const chunks = [];
    if (streamed) for await (const bytes of doc.saveStream(options)) chunks.push(bytes);
    else chunks.push(doc.save(options));
    const bytes = new Uint8Array(Buffer.concat(chunks)), saved = PdfDocument.load(bytes);
    expect(saved.getPageCount()).toBe(1);
    expect(saved.cos.objects.has(orphan.objectNumber)).toBe(false);
    expect(new TextDecoder().decode(bytes)).not.toContain("deleted content");
    expect(PdfDocument.load(input).cos.objects.has(orphan.objectNumber)).toBe(true);
  });
}


it.each([512, 2048])("sweeps %i scattered reachable objects without rebuilding membership indexes", async count => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const storage = { fs, directory: "/scratch" }, store = new PdfMutableObjectStore(storage);
  const number = (index: number) => index * 8191 % 65521 + 1;
  let requested = 0;
  try {
    for (let i = 0; i < count; i++) await store.set({ objectNumber: number(i), generationNumber: 0,
      value: cosDict({ Next: cosRef(number((i + 1) % count)), Root: cosRef(1) }) });
    await store.set({ objectNumber: 70000, generationNumber: 0, value: cosNumber(-1) });
    const read = fs.read.bind(fs);
    const spy = vi.spyOn(fs, "read").mockImplementation((...args) => { requested += args[3]; return read(...args); });
    try { await discardUnreachableRetainedObjects(store, storage, { rootRef: cosRef(1) }, new AbortController().signal); }
    finally { spy.mockRestore(); }
    expect(await store.get(70000)).toBeUndefined();
    let visited = 0; for await (const ignored of store.identities()) { void ignored; visited++; }
    expect(visited).toBe(count);
    expect(requested).toBeLessThan(count * 16384);
  } finally { await store.close(); await fs.destroy(); }
});

it("does not timer-delay a small cached reachability sweep", async () => {
  const fs = createMemoryFuseFileSystem(), storage = { fs, directory: "/" }, store = new PdfMutableObjectStore(storage);
  try {
    const rootRef = await store.allocate(cosNumber(1));
    const clock = vi.spyOn(performance, "now").mockReturnValue(0), timer = vi.spyOn(globalThis, "setTimeout");
    try {
      await discardUnreachableRetainedObjects(store, storage, { rootRef }, new AbortController().signal);
      expect((await store.get(1))!.value).toMatchObject({ value: 1 });
      expect(timer).not.toHaveBeenCalled();
    } finally { timer.mockRestore(); clock.mockRestore(); }
  } finally { await store.close(); }
});
