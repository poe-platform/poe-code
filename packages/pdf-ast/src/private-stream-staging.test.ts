import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError } from "@poe-code/safe-fs/contracts";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it, vi } from "vitest";
import { trackAnonymousFiles } from "../testing/fuse.js";
import { cosStream, dictSet } from "./ast.js";
import { retainedCosObjects } from "./cos/retained-objects.js";
import { PdfDocument } from "./document.js";
import { editRetainedDocument } from "./edit/retained-graph.js";
import { saveRetainedDocumentChunks } from "./edit/retained-save.js";
import { PdfMemoryBudget } from "./memory-budget.js";
import { PdfRetainedDocument } from "./retained-document.js";
import { PdfFileSource } from "./source.js";

it.each([32, 240_000])("stages decrypted %i-byte streams only when they exceed one window", async length => {
  const original = PdfDocument.create(), page = original.addPage();
  const payload = new TextEncoder().encode(" ".repeat(length));
  dictSet(page.pageDict, "Contents", original.cos.allocateObject(cosStream(payload, { compress: false })));
  const input = original.save({ encrypt: { userPassword: "reader", ownerPassword: "owner" } });
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(256 * 1024 * 1024);
  const live = trackAnonymousFiles(fs);
  await writeFuseFile(fs, "/input", input);
  const storage = { fs, directory: "/", memoryBudget };
  const source = await PdfFileSource.open(fs, "/input", { memoryBudget });
  const document = await PdfRetainedDocument.open(source, storage, { password: "reader" });
  const create = vi.spyOn(fs, "createAnonymous"), write = vi.spyOn(fs, "write");
  try {
    const streams = [];
    for await (const object of retainedCosObjects(document, storage)) if (object.stream) {
      const chunks = []; for await (const chunk of object.stream.chunks) chunks.push(chunk);
      streams.push(Buffer.concat(chunks));
    }
    expect(streams).toHaveLength(2);
    expect(streams[1]).toEqual(Buffer.from(payload));
    expect(create).toHaveBeenCalledTimes(length <= 65536 ? 0 : 1);
    expect(write).toHaveBeenCalledTimes(length <= 65536 ? 0 : Math.ceil(length / 65536));
    expect(await readFuseFile(fs, "/input")).toEqual(input);
  } finally { await document.close(); await source.close(); await fs.destroy(); }
  expect(live.size).toBe(0);
  expect(memoryBudget.liveBytes).toBe(0);
});

it.each([8, 80_000])("stages a generated %i-character appearance only when it exceeds one window", async length => {
  const original = PdfDocument.create(); original.addPage(); original.setFormField("name", "before");
  const input = original.save(), value = "A".repeat(length);
  const expected = PdfDocument.load(input); expected.setFormField("name", value);
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(256 * 1024 * 1024);
  const live = trackAnonymousFiles(fs);
  await writeFuseFile(fs, "/input", input);
  const storage = { fs, directory: "/", memoryBudget };
  const source = await PdfFileSource.open(fs, "/input", { memoryBudget });
  const document = await PdfRetainedDocument.open(source, storage);
  const create = vi.spyOn(fs, "createAnonymous"), write = vi.spyOn(fs, "write");
  const fromStream = PdfFileSource.fromStream;
  let appearanceFiles = 0;
  // The mutable object store can spill independently with a smaller SafeFS cache.
  // Count real anonymous files created while staging the appearance itself.
  const spool = vi.spyOn(PdfFileSource, "fromStream").mockImplementation(async (...args) => {
    const before = create.mock.calls.length;
    try { return await fromStream(...args); }
    finally { appearanceFiles += create.mock.calls.length - before; }
  });
  try {
    const edited = await editRetainedDocument(document, storage, { formUpdates: [{ name: "name", value }] });
    try {
      expect(appearanceFiles).toBe(length <= 65536 ? 0 : 1);
      if (length <= 65536) {
        expect(create).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
      }
      const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
      expect(Buffer.concat(chunks)).toEqual(Buffer.from(expected.save()));
      expect(await readFuseFile(fs, "/input")).toEqual(input);
    } finally { await edited.close(); }
  } finally { spool.mockRestore(); await document.close(); await source.close(); await fs.destroy(); }
  expect(live.size).toBe(0);
  expect(memoryBudget.liveBytes).toBe(0);
});

it.each(["memory", "read", "quota"])("releases decrypted private storage after %s failure", async mode => {
  const original = PdfDocument.create(), page = original.addPage();
  dictSet(page.pageDict, "Contents", original.cos.allocateObject(cosStream(new Uint8Array(240_000).fill(32), { compress: false })));
  const input = original.save({ encrypt: { userPassword: "reader", ownerPassword: "owner" } });
  const fs = createMemoryFuseFileSystem(), live = trackAnonymousFiles(fs);
  await writeFuseFile(fs, "/input", input);
  const source = await PdfFileSource.open(fs, "/input");
  const document = await PdfRetainedDocument.open(source, { fs, directory: "/" }, { password: "reader" });
  const memoryBudget = new PdfMemoryBudget(mode === "memory" ? 65535 : 256 * 1024 * 1024);
  const failure = new FsError(mode === "quota" ? "ENOSPC" : "EIO");
  const read = fs.read.bind(fs);
  vi.spyOn(fs, "read").mockImplementation((...args) => {
    if (mode === "read" && live.has(args[1])) throw failure;
    return read(...args);
  });
  if (mode === "quota") vi.spyOn(fs, "write").mockRejectedValue(failure);
  try {
    const operation = (async () => {
      for await (const object of retainedCosObjects(document, { fs, directory: "/", memoryBudget })) {
        if (object.stream) for await (const ignored of object.stream.chunks) void ignored;
      }
    })();
    if (mode === "memory") await expect(operation).rejects.toMatchObject({ code: "E_LIMIT" });
    else await expect(operation).rejects.toBe(failure);
    expect(await readFuseFile(fs, "/input")).toEqual(input);
  } finally { await document.close(); await source.close(); await fs.destroy(); }
  expect(live.size).toBe(0);
  expect(memoryBudget.liveBytes).toBe(0);
});
