import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { it, expect } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosDict, cosNumber, cosRef, type PdfCosNode } from "../ast.js";
import { PdfMutableObjectStore } from "../cos/mutable-object-store.js";
import type { PdfRetainedDocument } from "../retained-document.js";
import { flattenRetainedRotations } from "./retained-flatten-rotation.js";

for (const patterns of [false, true]) it.each(["producer", "cancel"])(`cleans flattened content staging after %s failure (patterns=${patterns})`, async mode => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const storage = { fs: fs, directory: "/scratch" };
  const store = new PdfMutableObjectStore(storage), ref = await store.allocate(cosDict({ Rotate: cosNumber(90), Contents: cosRef(9) }));
  const page = (await store.get(ref.objectNumber))!;
  const before = await readFuseDirectory(fs, "/scratch"), controller = new AbortController(), reason = new Error("Content production failed");
  const document = {
    async lookup(node: PdfCosNode | undefined) { return node?.kind === "dict" ? { value: node } : undefined; },
    async *pages() { yield { reference: ref, dict: page.value, async attributes() { return { resources: cosDict(patterns ? { Pattern: cosDict({ P: cosRef(12) }) } : {}), rotation: 90, mediaBox: [0, 0, 100, 200], cropBox: [10, 20, 80, 170] }; },
      async *streamContents() { yield new Uint8Array(65536); if (mode === "cancel") controller.abort(reason); throw reason; } }; },
  } as unknown as PdfRetainedDocument;
  try {
    await expect(flattenRetainedRotations(document, store, storage, controller.signal)).rejects.toBe(reason);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual(before);
  } finally { await store.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
