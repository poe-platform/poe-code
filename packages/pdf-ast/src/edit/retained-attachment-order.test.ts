import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { cosArray, cosDict, cosName, cosStream, cosString, decodePdfString, dictGet, dictSet, type PdfCosNode } from "../ast.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";
import { copyRetainedPagesChunks } from "./retained-page-copy.js";

// Exercise the owner's pinned storage; root consumers may use an older SafeFS.
vi.mock("@poe-code/safe-fs/storage", async () => {
  const { findPackageJSON } = await import("node:module"), { pathToFileURL } = await import("node:url");
  return import(new URL("./dist/storage.js", pathToFileURL(findPackageJSON("@poe-code/safe-fs", import.meta.url)!)).href);
});

const names = ["日本語", "é", "€", "a", "Z", "aa", ""];
const ordered = ["", "Z", "a", "aa", "€", "é", "日本語"];
function attach(document: PdfDocument, rows: readonly string[], nested: boolean) {
  const pairs: PdfCosNode[] = [];
  for (const name of rows) {
    const embedded = document.cos.allocateObject(cosStream(new TextEncoder().encode(`payload:${name}`), { dict: cosDict({ Type: cosName("EmbeddedFile") }) }));
    const spec = document.cos.allocateObject(cosDict({ F: cosString(`file:${name}`), UF: cosString(name), EF: cosDict({ F: embedded }) }));
    pairs.push(cosString(name), spec);
  }
  const leaf = cosDict({ Names: cosArray(pairs) });
  const tree = nested ? cosDict({ Kids: cosArray([document.cos.allocateObject(leaf)]) }) : leaf;
  dictSet(document.cos.resolveDict(document.cos.rootRef)!, "Names", cosDict({ EmbeddedFiles: document.cos.allocateObject(tree) }));
}
function inspect(bytes: Uint8Array) {
  const document = PdfDocument.load(bytes), root = document.cos.resolveDict(document.cos.rootRef)!;
  const names = document.cos.resolveDict(dictGet(root, "Names"))!, tree = document.cos.resolveDict(dictGet(names, "EmbeddedFiles"))!;
  expect(dictGet(tree, "Kids")).toBeUndefined();
  const pairs = document.cos.resolveArray(dictGet(tree, "Names"))!.items, result = [];
  for (let i = 0; i < pairs.length; i += 2) {
    const key = document.cos.resolve(pairs[i]); if (key?.kind !== "string") throw new Error("missing key");
    const spec = document.cos.resolveDict(pairs[i + 1])!, filename = document.cos.resolve(dictGet(spec, "UF"));
    if (filename?.kind !== "string") throw new Error("missing filename");
    const ef = document.cos.resolveDict(dictGet(spec, "EF"))!, stream = document.cos.resolve(dictGet(ef, "F"));
    if (stream?.kind !== "stream") throw new Error("missing payload");
    result.push({ key: decodePdfString(key), filename: decodePdfString(filename), payload: new TextDecoder().decode(document.cos.decodeStream(stream)) });
  }
  return result;
}

it.each(["append", "edit", "merge"])("orders %s attachment keys by PDF bytes and keeps payload associations", async mode => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const storage = { fs, directory: "/scratch" };
  const original = PdfDocument.create(); original.addPage();
  attach(original, mode === "merge" ? names : ["aa"], mode === "append");
  await writeFuseFile(fs, "/input", original.save());
  const source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage);
  let edited: Awaited<ReturnType<typeof editRetainedDocument>> | undefined;
  try {
    const additions = names.filter(name => name !== "aa");
    async function* append() { for (const filename of additions) yield { filename, chunks: (async function* () { yield new TextEncoder().encode(`payload:${filename}`); })() }; }
    async function* sources() { yield { document, indices: [0] }; }
    if (mode !== "merge") edited = await editRetainedDocument(document, storage, mode === "append" ? { appendAttachments: append() } : { attachments: additions.map(key => ({ key, filename: key, length: new TextEncoder().encode(`payload:${key}`).length, chunks: [new TextEncoder().encode(`payload:${key}`)] })) });
    const chunks = [];
    for await (const bytes of edited ? saveRetainedDocumentChunks(edited.document, storage) : copyRetainedPagesChunks(sources(), storage, { includeAttachments: true })) chunks.push(bytes);
    expect(inspect(new Uint8Array(Buffer.concat(chunks)))).toEqual(ordered.map(key => ({ key, filename: key, payload: `payload:${key}` })));
  } finally { await edited?.close(); await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["append", "edit"])("%s compares existing encoded bytes and preserves duplicate precedence", async mode => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const storage = { fs, directory: "/scratch" };
  const original = PdfDocument.create(); original.addPage(); attach(original, ["A", "same", "same"], false);
  const names = original.cos.resolveDict(dictGet(original.cos.resolveDict(original.cos.rootRef)!, "Names"))!;
  const tree = original.cos.resolveDict(dictGet(names, "EmbeddedFiles"))!;
  original.cos.resolveArray(dictGet(tree, "Names"))!.items[0] = cosString(Uint8Array.of(254, 255, 0, 65));
  await writeFuseFile(fs, "/input", original.save());
  const source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage);
  let edited: Awaited<ReturnType<typeof editRetainedDocument>> | undefined;
  try {
    async function* append() { for (const filename of ["same", "B"]) yield { filename, chunks: (async function* () { yield new TextEncoder().encode("new"); })() }; }
    edited = await editRetainedDocument(document, storage, mode === "append" ? { appendAttachments: append() } : { attachments: ["same", "B"].map(key => ({ key, filename: key, replace: true, length: 3, chunks: [new TextEncoder().encode("new")] })) });
    const chunks = []; for await (const bytes of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(bytes);
    const result = inspect(new Uint8Array(Buffer.concat(chunks)));
    expect(result.map(row => row.key)).toEqual(mode === "append" ? ["B", "same", "same", "same", "A"] : ["B", "same", "same", "A"]);
    expect(result.filter(row => row.key === "same").map(row => row.payload)).toEqual(mode === "append" ? ["payload:same", "payload:same", "new"] : ["new", "payload:same"]);
    expect(result.at(-1)).toEqual({ key: "A", filename: "A", payload: "payload:A" });
  } finally { await edited?.close(); await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["cancel", "memory"])("releases ordering backing after %s failure", async mode => {
  const { PdfMutableObjectStore } = await import("../cos/mutable-object-store.js"), { PdfMemoryBudget } = await import("../memory-budget.js");
  const { orderRetainedAttachmentNames } = await import("./retained-attachment-order.js");
  const { trackAnonymousFiles } = await import("../../testing/fuse.js");
  const fs = createMemoryFuseFileSystem(), live = trackAnonymousFiles(fs); await mkdirFusePath(fs, "/scratch");
  const storage = { fs, directory: "/scratch" }, objects = new PdfMutableObjectStore(storage);
  const controller = new AbortController(), reason = new Error("cancel sorting"), memoryBudget = new PdfMemoryBudget(mode === "memory" ? 1 : 1024 * 1024);
  try {
    for (const name of ["z", "b", "a"]) await objects.allocate(cosString(name));
    let reads = 0;
    const pending = orderRetainedAttachmentNames(objects, { ...storage, memoryBudget }, controller.signal, value => {
      if (++reads > 3 && mode === "cancel") controller.abort(reason);
      return value.kind === "string" ? value : undefined;
    });
    if (mode === "cancel") await expect(pending).rejects.toBe(reason);
    else await expect(pending).rejects.toMatchObject({ code: "E_LIMIT" });
    expect(memoryBudget.liveBytes).toBe(0);
  } finally { await objects.close(); }
  expect(live.size).toBe(0); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
