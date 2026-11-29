import { expect, it } from "vitest";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { cosArray, cosDict, cosNumber, cosRef } from "../ast.js";
import { PdfMutableObjectStore } from "./mutable-object-store.js";
import { discardUnreachableRetainedObjects } from "./garbage-collection.js";

it("preserves shared resources and trailer roots while sweeping detached cycles beyond the resident index", async () => {
  const fs = createMemoryFileSystem(); await fs.mkdir("/scratch");
  const storage = { fs, directory: "/scratch" }, store = new PdfMutableObjectStore(storage);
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
  expect(await fs.readdir("/scratch")).toEqual([]);
});
