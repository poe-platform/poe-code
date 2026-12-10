import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { cosDict, cosName, cosStream, dictGet } from "../ast.js";
import { parseCosDocument } from "./parser.js";
import { decodeStreamObject } from "./filters.js";
import { saveRetainedDocumentChunks } from "../edit/retained-save.js";

const payload = new TextEncoder().encode("embedded ODS payload\u0000\u00ff");
function fixture() {
  const doc = PdfDocument.create(); doc.addPage([100, 200]);
  const ref = doc.cos.allocateObject(cosStream(payload, { dict: cosDict({ Type: cosName("EmbeddedFile") }), compress: false }));
  const bytes = doc.save();
  const text = Buffer.from(bytes).toString("latin1").replace("trailer\n<<", `trailer\n<< /AdditionalStreams [/application#2Fvnd.oasis.opendocument.spreadsheet ${ref.objectNumber} 0 R] /Custom << /Nested [${ref.objectNumber} 0 R] >> /DocChecksum (stale)`);
  return new Uint8Array(Buffer.from(text, "latin1"));
}
function verify(bytes: Uint8Array, password = "") {
  const doc = parseCosDocument(bytes, { password });
  const trailer = doc.revisions[0]!.trailer;
  const additional = dictGet(trailer, "AdditionalStreams");
  expect(additional?.kind).toBe("array");
  if (additional?.kind !== "array") throw new Error("Missing hybrid stream reference");
  const stream = doc.resolve(additional.items[1]);
  expect(stream?.kind).toBe("stream");
  if (stream?.kind !== "stream") throw new Error("Missing embedded stream");
  expect(decodeStreamObject(stream)).toEqual(payload);
  const custom = dictGet(trailer, "Custom");
  const nested = custom?.kind === "dict" ? dictGet(custom, "Nested") : undefined;
  expect(nested?.kind === "array" && doc.resolve(nested.items[0])).toBe(stream);
  expect(dictGet(trailer, "DocChecksum")).toBeUndefined();
  expect(dictGet(trailer, "XRefStm")).toBeUndefined();
}
const modes = [{}, { objectStreams: "generate" as const }, { linearize: true }, { linearize: true, objectStreams: "generate" as const }, { qdf: true }, { incremental: true }];
it.each(modes)("preserves application trailer references through buffered and streamed saves: %j", async options => {
  const doc = PdfDocument.load(fixture());
  verify(doc.save(options));
  const chunks = []; for await (const bytes of doc.saveStream(options)) chunks.push(bytes);
  verify(new Uint8Array(Buffer.concat(chunks)));
  verify(PdfDocument.load(doc.save(options)).save());
});
it.each(modes.slice(0, -1))("preserves retained application trailer references: %j", async options => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", fixture());
  const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
  const doc = await PdfRetainedDocument.open(source, storage);
  try {
    const chunks = []; for await (const bytes of saveRetainedDocumentChunks(doc, storage, options)) chunks.push(bytes);
    verify(new Uint8Array(Buffer.concat(chunks)));
  } finally { await doc.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
it("preserves trailer-only streams through garbage collection and AES256 encryption", () => {
  const doc = PdfDocument.load(fixture()); doc.cos.requiresFullRewrite = true;
  verify(doc.save());
  verify(doc.save({ encrypt: { userPassword: "reader", ownerPassword: "owner", revision: 6 } }), "reader");
});
