import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import {rangeFileSystem} from '../../testing/fuse.js';
import { describe, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosArray, cosDict, cosName, cosString, cosStream, dictSet, type PdfCosNode } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { walkRetainedAttachments } from "./retained-attachments.js";

async function fixture(count = 3, duplicateNames = false, nested = false, filenames?: Record<string, PdfCosNode>, sharedFilespec = false) {
  const original = PdfDocument.create(); const page = original.addPage();
  const specs = Array.from({ length: count }, (_, i) => original.cos.allocateObject(cosDict({
    ...(filenames ?? { F: cosString(duplicateNames ? "same.txt" : `file-${i}`) }), EF: cosDict({ Unix: original.cos.allocateObject(cosStream(new TextEncoder().encode(`payload-${i}`), { compress: true })) }),
  })));
  if (sharedFilespec) specs[1] = specs[0]!;
  const pairs = (duplicateNames ? specs : specs.slice(0, 1)).flatMap((spec, i) => [cosString(`key-${i}`), spec]);
  const kids = nested ? specs.map((spec, i) => original.cos.allocateObject(cosDict({ Names: cosArray([cosString(`key-${i}`), spec]) }))) : [];
  const tree = original.cos.allocateObject(cosDict(nested ? {} : { Names: cosArray(pairs) }));
  dictSet(original.cos.resolveDict(tree)!, "Kids", cosArray([...kids, tree]));
  dictSet(original.cos.resolveDict(original.cos.rootRef)!, "Names", cosDict({ EmbeddedFiles: tree }));
  dictSet(original.cos.resolveDict(original.cos.rootRef)!, "AF", duplicateNames && nested ? specs[0]! : cosArray(specs));
  dictSet(page.pageDict, "AF", cosArray([specs[2]!]));
  dictSet(page.pageDict, "Annots", cosArray([cosDict({ Subtype: cosName("FileAttachment"), FS: specs[1]! })]));
  const bytes = original.save(); const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const source = await PdfFileSource.open(rangeFileSystem(()=>(bytes.length),async (at: number, count: number) => bytes.slice(at, at + count),async () => {}), "/input", { chunkBytes: 64, cacheBytes: 128 });
  const document = await PdfRetainedDocument.open(source, { fs: fs, directory: "/scratch" }, { chunkBytes: 64, cacheBytes: 128 });
  return { document, fs, source, async close() { await document.close(); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); await source.close(); } };
}

describe("retained attachment discovery", () => {
  it.each([false, true])("keeps same-named filespecs and suppresses AF/annotation aliases (nested=%s)", async nested => {
    const f = await fixture(3, true, nested);
    const files = [];
    for await (const attachment of f.document.attachments()) {
      const bytes = [];
      for await (const chunk of attachment.contents()) bytes.push(...chunk);
      files.push([attachment.index, attachment.key, attachment.name, new TextDecoder().decode(new Uint8Array(bytes))]);
    }
    expect(files).toEqual([0, 1, 2].map(index => [index, `key-${index}`, "same.txt", `payload-${index}`]));
    await f.close();
  });

  it.each([false, true])("preserves keyed aliases of one filespec while suppressing AF/annotation aliases (nested=%s)", async nested => {
    const f = await fixture(3, true, nested, undefined, true);
    try {
      const decode = vi.spyOn(f.document.objects, "decodeStream");
      const attachments = [];
      for await (const attachment of f.document.attachments()) attachments.push(attachment);
      expect(attachments.map(({ index, key, name }) => [index, key, name])).toEqual(
        [0, 1, 2].map(index => [index, `key-${index}`, "same.txt"]));
      expect(decode).not.toHaveBeenCalled();
      for (const [index, attachment] of attachments.entries()) {
        const bytes = [];
        for await (const chunk of attachment.contents()) {
          expect(chunk.length).toBeLessThanOrEqual(64);
          bytes.push(...chunk);
        }
        expect(new TextDecoder().decode(new Uint8Array(bytes))).toBe(`payload-${index === 1 ? 0 : index}`);
      }
    } finally { await f.close(); }
  });

  it("preserves name-tree, associated-file and annotation order without decoding payloads", async () => {
    const f = await fixture(); const decode = vi.spyOn(f.document.objects, "decodeStream");
    const names = [];
    for await (const attachment of f.document.attachments()) names.push(attachment.name);
    expect(names).toEqual(["file-0", "file-1", "file-2"]); expect(decode).not.toHaveBeenCalled(); await f.close();
  });

  it("exposes original name-tree key bytes separately from filenames", async () => {
    const f = await fixture();
    try {
      const keys = [];
      for await (const attachment of f.document.attachments()) keys.push(attachment.keyBytes);
      expect(keys).toEqual([new TextEncoder().encode("key-0"), undefined, undefined]);
    } finally { await f.close(); }
  });

  it("excludes associated files without shifting annotation indices", async () => {
    const f = await fixture();
    const files = [];
    for await (const attachment of f.document.attachments({ includeAssociatedFiles: false })) {
      const bytes = [];
      for await (const chunk of attachment.contents()) bytes.push(...chunk);
      files.push([attachment.index, attachment.name, new TextDecoder().decode(new Uint8Array(bytes))]);
    }
    expect(files).toEqual([[0, "file-0", "payload-0"], [1, "file-1", "payload-1"]]);
    await f.close();
  });

  it("streams only selected attachment payloads in bounded chunks", async () => {
    const f = await fixture(); const iterator = f.document.attachments();
    const attachment = (await iterator.next()).value!;
    const bytes = []; for await (const chunk of attachment.contents()) { expect(chunk.length).toBeLessThanOrEqual(64); bytes.push(...chunk); }
    expect(new TextDecoder().decode(new Uint8Array(bytes))).toBe("payload-0");
    await iterator.return(); await f.close();
  });

  it("cleans suspended attachment indexes when the document closes", async () => {
    const f = await fixture(80); const iterator = f.document.attachments();
    for (let i = 0; i < 70; i++) await iterator.next();
    await f.close(); expect((await iterator.next()).done).toBe(true);
  });

  it("refuses identity-index spills above the staging allowance and cleans scratch", async () => {
    const f = await fixture(80);
    await expect(async () => {
      for await (const ignored of walkRetainedAttachments(f.document, { fs: f.fs, directory: "/scratch" }, { maxDepth: 64, maxStagingBytes: 0 })) { /* enumerate */ }
    }).rejects.toThrow(/limit/i);
    await f.close();
  });
});

for (const [label, fields, expected] of [
  ["null UF", { F: cosString("fallback.txt"), UF: { kind: "null" } }, "fallback.txt"],
  ["null F", { F: { kind: "null" }, UF: cosString("display.txt") }, "display.txt"],
  ["empty F", { F: cosString("") }, ""],
  ["different names", { F: cosString("fallback.txt"), UF: cosString("展示 Ω.txt") }, "展示 Ω.txt"],
] satisfies [string, Record<string, PdfCosNode>, string][]) {
  it(`resolves attachment names with ${label}`, async () => {
    const f = await fixture(3, false, false, fields);
    try {
      const names = [];
      for await (const attachment of f.document.attachments()) names.push(attachment.name);
      expect(names).toEqual([expected, expected, expected]);
    } finally { await f.close(); }
  });
}
