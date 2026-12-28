import { trackAnonymousFiles } from "../../testing/fuse.js";
import { randomFillSync } from "node:crypto";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";
import { dictGet } from "../ast.js";

it.each(["success", "producer", "write", "cancel"].flatMap(mode => [false, true].filter(incompressible => mode !== "write" || incompressible).map(incompressible => ({ mode, incompressible }))))("appends reused payload chunks (incompressible=$incompressible) with bounded writes and $mode cleanup", async ({ mode, incompressible }) => {
  const fs = createMemoryFuseFileSystem(), live = trackAnonymousFiles(fs); await mkdirFusePath(fs, "/scratch"); const original = PdfDocument.create(); original.addPage(); await writeFuseFile(fs, "/in", original.save());
  const controller = new AbortController(), reason = new Error("append failed"); let peak = 0, outstanding = 0, closed = false, injecting = false;
  const guarded = {...fs, async write(...args: Parameters<NonNullable<FuseFileSystem["write"]>>) {
    const bytes = args[3];
    if (mode === "write" && injecting) throw reason;
    expect(outstanding).toBe(0); outstanding += bytes.length; peak = Math.max(peak, bytes.buffer.byteLength);
    try { await Promise.resolve(); return await fs.write!(...args); } finally { outstanding -= bytes.length; }
  }};
  const storage = { fs:guarded, directory: "/scratch" }, source = await PdfFileSource.open(guarded, "/in"), document = await PdfRetainedDocument.open(source, storage);
  let edited: Awaited<ReturnType<typeof editRetainedDocument>> | undefined;
  const expected = incompressible ? randomFillSync(new Uint8Array(256 * 1024)) : Uint8Array.from({ length: 256 * 1024 }, (_, at) => Math.floor(at / 1024));
  async function* payload() {
    try { injecting = true; const bytes = new Uint8Array(1024); for (let i = 0; i < 256; i++) { bytes.set(expected.subarray(i * 1024, (i + 1) * 1024)); yield bytes; if (mode === "producer") throw reason; if (mode === "cancel") controller.abort(reason); } }
    finally { closed = true; }
  }
  async function* attachments() { yield { filename: "binary", chunks: payload() }; }
  try {
    const result = editRetainedDocument(document, storage, { appendAttachments: attachments(), ...(mode === "success" ? { attachments: [{ key: "existing", filename: "first", length: 1, chunks: [Uint8Array.of(7)] }] } : {}), attachmentPageIndex: 0, signal: controller.signal });
    if (mode !== "success") await expect(result).rejects.toBe(reason);
    else {
      edited = await result;
      if (incompressible) expect(peak).toBeGreaterThan(0); else expect(peak).toBe(0);
      expect(peak).toBeLessThanOrEqual(65536);
      const chunks = []; for await (const bytes of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(bytes);
      const loaded = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
      const embeddedObjects = [...loaded.cos.objects.values()].filter(object => object.value.kind === "stream" && dictGet(object.value.dict, "Type")?.kind === "name" && (dictGet(object.value.dict, "Type") as { decoded: string }).decoded === "EmbeddedFile");
      const root = loaded.cos.resolveDict(loaded.cos.rootRef)!;
      const names = loaded.cos.resolveDict(dictGet(root, "Names"))!;
      const tree = loaded.cos.resolveDict(dictGet(names, "EmbeddedFiles"))!;
      expect(loaded.cos.resolveArray(dictGet(tree, "Names"))!.items).toHaveLength(2);
      expect(loaded.cos.resolveArray(dictGet(loaded.getPage(0).pageDict, "Annots"))!.items).toHaveLength(1);
      expect(embeddedObjects.length).toBe(2); const embedded = embeddedObjects.at(-1)!;
      if (embedded.value.kind !== "stream") throw new Error("missing attachment");
      const bytes = loaded.cos.decodeStream(embedded.value); expect(bytes.length).toBe(256 * 1024);
      for (let i = 0; i < bytes.length; i++) if (bytes[i] !== expected[i]) throw new Error("attachment bytes changed");
      expect(peak).toBeLessThanOrEqual(65536);
    }
  } finally { await edited?.close(); await document.close(); await source.close(); }
  expect(closed).toBe(true); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); expect(live.size).toBe(0);
});

it("associates only attachments with a relationship and preserves existing AF entries", async () => {
  const { cosArray, cosDict, cosName, cosString, dictSet } = await import("../ast.js");
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const storage = { fs, directory: "/scratch" }, original = PdfDocument.create(); original.addPage();
  const existing = original.cos.allocateObject(cosDict({ F: cosString("external"), AFRelationship: cosName("Data") }));
  dictSet(original.cos.resolveDict(original.cos.rootRef)!, "AF", original.cos.allocateObject(cosArray([existing])));
  await writeFuseFile(fs, "/in", original.save());
  const source = await PdfFileSource.open(fs, "/in"), document = await PdfRetainedDocument.open(source, storage);
  async function* attachments() {
    yield { filename: "plain", chunks: (async function* () { yield Uint8Array.of(1); })() };
    yield { filename: "source", relationship: "Source", chunks: (async function* () { yield Uint8Array.of(2); })() };
  }
  let edited: Awaited<ReturnType<typeof editRetainedDocument>> | undefined;
  try {
    edited = await editRetainedDocument(document, storage, { appendAttachments: attachments() });
    const chunks = []; for await (const bytes of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(bytes);
    const loaded = PdfDocument.load(new Uint8Array(Buffer.concat(chunks))), root = loaded.cos.resolveDict(loaded.cos.rootRef)!;
    const names = loaded.cos.resolveDict(dictGet(root, "Names"))!, tree = loaded.cos.resolveDict(dictGet(names, "EmbeddedFiles"))!;
    const pairs = loaded.cos.resolveArray(dictGet(tree, "Names"))!.items;
    const associated = loaded.cos.resolveArray(dictGet(root, "AF"))!.items;
    expect(associated).toHaveLength(2);
    const reference = pairs[3]!; if (reference.kind !== "ref") throw new Error("Expected Filespec reference");
    expect(associated[1]).toMatchObject({ kind: "ref", objectNumber: reference.objectNumber, generationNumber: reference.generationNumber });
    expect(dictGet(loaded.cos.resolveDict(associated[0])!, "AFRelationship")).toMatchObject({ decoded: "Data" });
    expect(dictGet(loaded.cos.resolveDict(associated[1])!, "AFRelationship")).toMatchObject({ decoded: "Source" });
    expect(dictGet(loaded.cos.resolveDict(pairs[1])!, "AFRelationship")).toBeUndefined();
  } finally { await edited?.close(); await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
