import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { trackAnonymousFiles } from "../../testing/fuse.js";
import { PdfDocument, PdfFileSource, PdfRetainedDocument, copyRetainedAttachments, editRetainedDocument, saveRetainedDocumentChunks } from "../index.js";
import { cosArray, cosDict, cosName, cosStream, cosString, decodePdfString, dictGet, dictSet, type PdfCosNode } from "../ast.js";

// Exercise the owner's pinned storage; root consumers may use an older SafeFS.
vi.mock("@poe-code/safe-fs/storage", async () => {
  const { findPackageJSON } = await import("node:module"), { pathToFileURL } = await import("node:url");
  return import(new URL("./dist/storage.js", pathToFileURL(findPackageJSON("@poe-code/safe-fs", import.meta.url)!)).href);
});

function stringValue(node: PdfCosNode | undefined) {
  if (node?.kind !== "string") throw new Error("Expected PDF string");
  return decodePdfString(node);
}

it.each([
  { mode: "direct", description: "Receipt Ω 東京" },
  { mode: "indirect", description: "Receipt Ω 東京" },
  { mode: "direct", description: "" },
  { mode: "indirect", description: "" },
  { mode: "absent", description: undefined },
  { mode: "explicit", description: "Override Ω 東京" }
] as const)("copies $mode attachment description '$description' through edit and save", async ({ mode, description }) => {
  const fs = createMemoryFuseFileSystem(), live = trackAnonymousFiles(fs);
  await mkdirFusePath(fs, "/scratch");
  const storage = { fs, directory: "/scratch" }, payload = Uint8Array.of(0, 65, 66, 67, 255);
  const original = PdfDocument.create(); original.addPage();
  const embedded = original.cos.allocateObject(cosStream(payload, { compress: true, dict: cosDict({
    Type: cosName("EmbeddedFile"), Subtype: cosName("application/octet-stream"),
    Params: cosDict({ CreationDate: cosString("D:20261214000000Z"), ModDate: cosString("D:20261214120000Z") })
  }) }));
  const spec = cosDict({ Type: cosName("Filespec"), F: cosString("fallback.bin"), UF: cosString("display.bin"), EF: cosDict({ F: embedded }) });
  if (description !== undefined && mode !== "explicit") {
    const value = cosString(description);
    dictSet(spec, "Desc", mode === "indirect" ? original.cos.allocateObject(value) : value);
  }
  dictSet(original.cos.resolveDict(original.cos.rootRef)!, "Names", cosDict({
    EmbeddedFiles: cosDict({ Names: cosArray([cosString("A"), original.cos.allocateObject(spec)]) })
  }));
  const base = PdfDocument.create(); base.addPage();
  await writeFuseFile(fs, "/original", original.save()); await writeFuseFile(fs, "/base", base.save());
  const source = await PdfFileSource.open(fs, "/original"), targetSource = await PdfFileSource.open(fs, "/base");
  const document = await PdfRetainedDocument.open(source, storage), target = await PdfRetainedDocument.open(targetSource, storage);
  const sourceClose = vi.spyOn(source, "close"), documentClose = vi.spyOn(document, "close");
  let edited: Awaited<ReturnType<typeof editRetainedDocument>> | undefined;
  try {
    async function* copies() {
      for await (const entry of copyRetainedAttachments(document, storage, { prefix: "copy-" })) {
        expect(entry.description).toBe(mode === "explicit" ? undefined : description);
        expect(dictGet(entry.metadata!, "Desc")).toBeUndefined();
        yield mode === "explicit" ? { ...entry, description } : entry;
      }
    }
    edited = await editRetainedDocument(target, storage, { attachmentCopies: copies() });
    const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
    const loaded = PdfDocument.load(new Uint8Array(Buffer.concat(chunks))), cos = loaded.cos;
    const names = cos.resolveDict(dictGet(cos.resolveDict(cos.rootRef)!, "Names"))!;
    const tree = cos.resolveDict(dictGet(names, "EmbeddedFiles"))!;
    const pairs = cos.resolveArray(dictGet(tree, "Names"))!.items;
    expect(pairs).toHaveLength(2); expect(stringValue(pairs[0])).toBe("copy-A");
    const copied = cos.resolveDict(pairs[1])!;
    expect(stringValue(dictGet(copied, "F"))).toBe("display.bin");
    expect(stringValue(dictGet(copied, "UF"))).toBe("display.bin");
    const desc = cos.resolve(dictGet(copied, "Desc"));
    if (description === undefined) expect(desc).toBeUndefined();
    else expect(stringValue(desc)).toBe(description);
    const stream = cos.resolve(dictGet(cos.resolveDict(dictGet(copied, "EF"))!, "F"));
    if (stream?.kind !== "stream") throw new Error("Missing copied attachment");
    expect(cos.decodeStream(stream)).toEqual(payload);
    expect(dictGet(stream.dict, "Subtype")).toMatchObject({ kind: "name", decoded: "application/octet-stream" });
    expect(dictGet(stream.dict, "Desc")).toBeUndefined();
    const params = cos.resolveDict(dictGet(stream.dict, "Params"))!;
    expect(stringValue(dictGet(params, "CreationDate"))).toBe("D:20261214000000Z");
    expect(stringValue(dictGet(params, "ModDate"))).toBe("D:20261214120000Z");
    await edited.close();
    expect(sourceClose).not.toHaveBeenCalled(); expect(documentClose).not.toHaveBeenCalled();
  } finally { await edited?.close(); await target.close(); await document.close(); await targetSource.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); expect(live.size).toBe(0);
});
