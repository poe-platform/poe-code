import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosArray, cosDict, cosName, cosStream, cosRef, dictSet, dictDelete, dictGet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { readFile } from "node:fs/promises";

it.each(["font-annot-states", "font-annot-rollover-down"])("preserves full inspection while selecting normal appearances for %s", async fixture => {
  const bytes = await readFile(new URL(`../../../safe-bash-command-pdfinfo/src/fixtures/appearances/${fixture}.pdf`, import.meta.url));
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
  const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 64, cacheBytes: 128 });
  const document = await PdfRetainedDocument.open(source, { fs, directory: "/scratch" }, { chunkBytes: 64, cacheBytes: 128 });
  try {
    const all = []; for await (const font of document.fonts()) all.push(font.name);
    expect(all).toEqual(fixture === "font-annot-states" ? ["Courier", "Times-Roman"] : ["Courier", "Times-Roman", "Helvetica"]);
    const selected = []; for await (const font of document.fonts({ annotationAppearances: "normal" })) selected.push(font);
    expect(selected).toMatchObject([{ name: "Courier", type: "Type 1", encoding: "WinAnsi", embedded: false, unicode: false, reference: { kind: "ref", objectNumber: 3, generationNumber: 0 } }]);
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

async function fixture(count = 3, amend?: (document: PdfDocument) => void, backed = false) {
  const original = PdfDocument.create(); const page = original.addPage();
  const fonts = Array.from({ length: count }, (_, i) => original.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName(`Font${i}`) })));
  const resources = cosDict({ Font: cosDict({ F: fonts[0]! }) });
  const form = original.cos.allocateObject(cosStream(resources, new Uint8Array()));
  const stored = original.cos.resolve(form)!; if (stored.kind !== "stream") throw new Error("fixture form missing");
  dictSet(stored.dict, "Subtype", cosName("Form"));
  dictSet(stored.dict, "Resources", cosDict({ Font: cosDict({ F: fonts[1]! }), XObject: cosDict({ Cycle: form }) }));
  dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F: fonts[0]! }), XObject: cosDict({ Form: form }) }));
  dictSet(page.pageDict, "Annots", cosArray([cosDict({ AP: cosDict({ N: original.cos.allocateObject(cosStream(cosDict({ Resources: cosDict({ Font: cosDict({ F: fonts[2]! }) }) }), new Uint8Array())) }) })]));
  dictSet(original.cos.resolveDict(original.cos.rootRef)!, "AcroForm", cosDict({ DR: cosDict({ Font: cosDict(Object.fromEntries(fonts.map((font, i) => [`F${i}`, font]))) }) }));
  amend?.(original);
  if (backed) {
    const resources = original.cos.resolveDict(dictGet(page.pageDict,"Resources"))!;
    for (const key of ["Font","XObject","Pattern","ExtGState"]) {
      const map = dictGet(resources,key);
      if (map) dictSet(resources,key,original.cos.allocateObject(map));
    }
    dictSet(page.pageDict,"Resources",original.cos.allocateObject(resources));
  }
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", original.save());
  const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 64, cacheBytes: 128 });
  const backing = new PagedStorage({fs:fs,cwd:"/scratch",env:{},signal:new AbortController().signal});
  const document = await PdfRetainedDocument.open(source, { fs: fs, directory: "/scratch" }, { chunkBytes: 64, cacheBytes: 128, ...(backed ? {valueArrays:{dictionaryStorage:backing,storedDictionaryKeys:["Font","XObject","Properties"],storedDictionaryPaths:[["Resources","*"]]}} : {}) });
  return { document, fs, source, async close() { await document.close(); await backing.close(); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); await source.close(); } };
}

it.each([false,true])("visits page, form and annotation fonts but excludes unused AcroForm defaults (backed resources=%s)", async backed => {
  const f = await fixture(4,undefined,backed); const decode = vi.spyOn(f.document.objects, "decodeStream"); const names = [];
  for await (const font of f.document.fonts()) { names.push(font.name); expect(font.embedded).toBe(false); expect(font.type).toBe("Type 1"); }
  expect(names).toEqual(["Font0", "Font1", "Font2"]); expect(decode).not.toHaveBeenCalled(); await f.close();
});

it("releases suspended font traversal indexes on document close", async () => {
  const f = await fixture(80, doc => {
    const root = doc.cos.resolveDict(doc.cos.rootRef)!;
    const form = doc.cos.resolveDict(dictGet(root, "AcroForm"))!;
    dictSet(doc.getPage(0).pageDict, "Resources", dictGet(form, "DR")!);
  }); const iterator = f.document.fonts();
  for (let i = 0; i < 60; i++) expect((await iterator.next()).done).toBe(false);
  await f.close(); expect((await iterator.next()).done).toBe(true);
});

it.each([false,true])("inspects Type 3, CID, pattern and graphics-state fonts (backed=%s)", async backed => {
  const f = await fixture(3, doc => {
    const program = doc.cos.allocateObject(cosStream(cosDict({ Filter: cosName("Unsupported") }), new Uint8Array([1, 2, 3])));
    const cid = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type0"), BaseFont: cosName("ABCDEF+CID"), Encoding: cosName("Identity-H"),
      DescendantFonts: cosArray([cosDict({ Subtype: cosName("CIDFontType2"), FontDescriptor: cosDict({ FontFile2: program }) })]), ToUnicode: program }));
    const simple = doc.cos.allocateObject(cosDict({ Subtype: cosName("TrueType"), BaseFont: cosName("Simple"), Encoding: cosDict() }));
    const type3 = doc.cos.allocateObject(cosDict({ Subtype: cosName("Type3"), BaseFont: cosName("Glyphs"), Resources: cosDict({ Font: cosDict({ CID: cid }) }) }));
    const pattern = doc.cos.allocateObject(cosStream(cosDict({ Resources: cosDict({ Font: cosDict({ Simple: simple }) }) }), new Uint8Array()));
    dictSet(doc.getPage(0).pageDict, "Resources", cosDict({ Font: cosDict({ Type3: type3 }), ExtGState: cosDict({ State: cosDict({ Font: cosArray([cid]) }) }), Pattern: cosDict({ P: pattern }) }));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict());
    dictSet(doc.getPage(0).pageDict, "Annots", cosArray([]));
  }, backed);
  const rows = []; for await (const font of f.document.fonts()) rows.push([font.name, font.type, font.encoding, font.embedded, font.unicode]);
  expect(rows).toEqual([["Glyphs", "Type 3", "Standard", true, false], ["ABCDEF+CID", "CID TrueType", "Identity-H", true, true], ["Simple", "TrueType", "Custom", false, false]]);
  await f.close();
});

it("selects pages while inheriting resource dictionaries", async () => {
  const f = await fixture(3, doc => {
    const second = doc.addPage(); const font = doc.cos.allocateObject(cosDict({ Subtype: cosName("Type1"), BaseFont: cosName("Second") }));
    dictDelete(second.pageDict, "Resources");
    dictSet(doc.cos.resolveDict(dictGet(second.pageDict, "Parent"))!, "Resources", cosDict({ Font: cosDict({ F: font }) }));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict());
  });
  const names = []; for await (const font of f.document.fonts({ firstPage: 2, lastPage: 2 })) names.push(font.name);
  expect(names).toEqual(["Second"]);
  await expect(f.document.fonts({ firstPage: 0 }).next()).rejects.toThrow("range"); await f.close();
});

it("does not mistake stream dictionaries for font dictionaries", async () => {
  const f = await fixture(3, doc => {
    const invalid = doc.cos.allocateObject(cosStream(cosDict({ BaseFont: cosName("Invalid") }), new Uint8Array()));
    dictSet(doc.getPage(0).pageDict, "Resources", cosDict({ Font: cosDict({ Invalid: invalid }) }));
  });
  try { await expect(f.document.fonts().next()).rejects.toThrow("Invalid"); }
  finally { await f.close(); }
});

it.each([
  ["TrueType", "Example", undefined, "WinAnsi"],
  ["Type1", "Helvetica", undefined, "Standard"],
  ["MMType1", "Example", undefined, "Standard"],
  ["Type1", "Symbol", undefined, "Symbol"],
  ["Type1", "ZapfDingbats", undefined, "ZapfDingbats"],
  ["TrueType", "Example", "MacRomanEncoding", "MacRoman"],
  ["Type1", "Example", "StandardEncoding", "Standard"],
  ["Type0", "Example", "Identity-H", "Identity-H"],
])("infers %s %s encoding while preserving %s", async (subtype, name, encoding, expected) => {
  const f = await fixture(3, doc => {
    const font = cosDict({ Subtype: cosName(subtype!), BaseFont: cosName(name!) });
    if (encoding) dictSet(font, "Encoding", cosName(encoding));
    dictSet(doc.getPage(0).pageDict, "Resources", cosDict({ Font: cosDict({ Test: font }) }));
  });
  try { expect((await f.document.fonts().next()).value?.encoding).toBe(expected); }
  finally { await f.close(); }
});

it.each([false, true])("rejects a dangling font reference and releases traversal state (backed=%s)", async backed => {
  const f = await fixture(3, doc => {
    dictSet(doc.getPage(0).pageDict, "Resources", cosDict({ Font: cosDict({ F1: cosRef(98, 0) }) }));
  }, backed);
  try { await expect(f.document.fonts().next()).rejects.toThrow("PDF font resource /F1 (98:0) is not a dictionary"); }
  finally { await f.close(); }
});
