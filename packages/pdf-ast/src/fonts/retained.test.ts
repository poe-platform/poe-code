import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { trackAnonymousFiles } from "../../testing/fuse.js";
import { readPdfDictionaryValue } from "../content/stored-dictionary.js";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosArray, cosNumber, cosDict, cosName, cosStream } from "../ast.js";
import { PdfError } from "../errors.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { resolveRetainedFont } from "./retained.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const live = trackAnonymousFiles(fs);
  const original = PdfDocument.create(); original.addPage();
  const mapping = original.cos.allocateObject(cosStream(new TextEncoder().encode("1 beginbfchar <41> <03A9> endbfchar"), { compress: true }));
  const good = original.cos.allocateObject(cosDict({ Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"), ToUnicode: mapping }));
  const bad = original.cos.allocateObject(cosDict({ Subtype: cosName("TrueType"), FontDescriptor: cosDict({ FontFile2: original.cos.allocateObject(cosStream(cosDict({ Filter: cosName("Unsupported") }), new Uint8Array([1]))) }) }));
  await writeFuseFile(fs, "/input", original.save());
  const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 64, cacheBytes: 128 });
  const doc = await PdfRetainedDocument.open(source, { fs: fs, directory: "/scratch" }, { chunkBytes: 64, cacheBytes: 128 });
  const resources = cosDict({ Font: cosDict({ Good: good, Bad: bad }) });
  const readFile = vi.fn(async () => { throw new Error("whole file reads forbidden"); });
  const guarded = new Proxy(fs, { get(target, property) {
    if (property === "readFile") return readFile;
    const value = Reflect.get(target, property); return typeof value === "function" ? value.bind(target) : value;
  } });
  return { live, fs: guarded, source, doc, resources, readFile, mapping, async close() { await doc.close(); await source.close(); expect(live.size).toBe(0); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); } };
}

it("resolves only the requested font through retained objects and staged streams", async () => {
  const f = await fixture(); let admitted = 0;
  const decode = vi.spyOn(f.doc.objects, "decodeStream");
  try {
    const font = await resolveRetainedFont(f.doc, { fs: f.fs, directory: "/scratch" }, f.resources, "Good", { chunkBytes: 64, onAllocation(bytes) { admitted += bytes; } });
    expect(font?.baseFont).toBe("Helvetica"); expect(font?.cmap?.map.get(65)).toBe("Ω");
    expect(font?.standardOutlines?.getGlyphOutline(65).length).toBeGreaterThan(0);
    expect(decode.mock.calls).toEqual([[f.mapping.objectNumber, f.mapping.generationNumber]]);
    expect(admitted).toBeGreaterThan(0); expect(f.readFile).not.toHaveBeenCalled();
    expect(f.live.size).toBe(0); // The small document index stays resident.
  } finally { await f.close(); }
});

it("rejects working admission before decoding a font stream", async () => {
  const f = await fixture(); const decode = vi.spyOn(f.doc.objects, "decodeStream");
  try {
    await expect(resolveRetainedFont(f.doc, { fs: f.fs, directory: "/scratch" }, f.resources, "Good", { chunkBytes: 64, maxWorkingBytes: 1 })).rejects.toMatchObject({ code: "E_LIMIT" });
    expect(decode).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it("cleans staging on limit rejection without recovering it as an optional CMap", async () => {
  const f = await fixture();
  try {
    await expect(resolveRetainedFont(f.doc, { fs: f.fs, directory: "/scratch" }, f.resources, "Good", { chunkBytes: 64, maxStagingBytes: 1 })).rejects.toMatchObject({ code: "E_LIMIT" });
    expect(f.live.size).toBe(0); // The small document index stays resident.
  } finally { await f.close(); }
});

it("preserves backend errors and cancellation while decoding an optional map", async () => {
  const f = await fixture(); const failure = new Error("backend unavailable");
  const decode = vi.spyOn(f.doc.objects, "decodeStream").mockImplementation(async function* () { yield new Uint8Array([1]); throw failure; });
  try {
    await expect(resolveRetainedFont(f.doc, { fs: f.fs, directory: "/scratch" }, f.resources, "Good", { chunkBytes: 64 })).rejects.toBe(failure);
    expect(f.live.size).toBe(0); // The small document index stays resident.
    const controller = new AbortController();
    decode.mockImplementation(async function* () { yield new Uint8Array([1]); controller.abort(failure); yield new Uint8Array([2]); });
    await expect(resolveRetainedFont(f.doc, { fs: f.fs, directory: "/scratch" }, f.resources, "Good", { chunkBytes: 64, signal: controller.signal })).rejects.toBe(failure);
    expect(f.live.size).toBe(0); // The small document index stays resident.
  } finally { await f.close(); }
});

it("preserves malformed optional-map decoding recovery", async () => {
  const f = await fixture();
  vi.spyOn(f.doc.objects, "decodeStream").mockImplementation(async function* () { yield new Uint8Array([1]); throw new PdfError("E_PARSE", "malformed stream"); });
  try {
    const font = await resolveRetainedFont(f.doc, { fs: f.fs, directory: "/scratch" }, f.resources, "Good", { chunkBytes: 64 });
    expect(font?.baseFont).toBe("Helvetica"); expect(font?.cmap).toBeUndefined();
    expect(f.live.size).toBe(0); // The small document index stays resident.
  } finally { await f.close(); }
});

it("supplies a retained font to evaluation without a buffered document", async () => {
  const { evaluateContentSteps } = await import("../content/evaluator.js");
  const { parseContentStream } = await import("../content/parser.js");
  const f = await fixture();
  const nodes = parseContentStream(new TextEncoder().encode("BT /Good 12 Tf (A) Tj ET"))[Symbol.iterator]();
  const work = evaluateContentSteps({ pageIndex: 0, width: 100, height: 100, resourcesDict: f.resources });
  const glyphs = [];
  try {
    let step = work.next();
    while (!step.done) {
      if (step.value.kind === "node") { const next = nodes.next(); step = work.next(next.done ? undefined : next.value); }
      else if (step.value.kind === "font") step = work.next(await resolveRetainedFont(f.doc, { fs: f.fs, directory: "/scratch" }, step.value.resources, step.value.name, { chunkBytes: 64 }));
      else if (step.value.kind === "resolve" || step.value.kind === "catalog") step = work.next({ kind: "resolved", node: (await f.doc.lookup(step.value.kind === "catalog" ? f.doc.crossReference.rootRef : step.value.node))?.value });
      else if ((step.value.kind === "dictionary-value" || step.value.kind === "dash-array" || step.value.kind === "array-reference" || step.value.kind === "array-item" || step.value.kind === "string-bytes" || step.value.kind === "font-width" || step.value.kind === "font-unicode" || step.value.kind === "cmap-lookup" || step.value.kind === "cmap-character" || step.value.kind === "truetype-number" || step.value.kind === "truetype-path" || step.value.kind === "cid-gid" || step.value.kind === "frame-push" || step.value.kind === "frame-pop" || step.value.kind === "capture-append" || step.value.kind === "append-clip" || step.value.kind === "path-append" || step.value.kind === "path-finish" || step.value.kind === "transform-path" || step.value.kind === "close-content" || step.value.kind === "image" || step.value.kind === "mask-parameters" || step.value.kind === "transfer-functions" || step.value.kind === "color" || step.value.kind === "inline-image" || step.value.kind === "shading")) throw new Error("Unexpected nested content");
      else { if (step.value.operation.kind === "glyph") glyphs.push(step.value.operation.value); step = work.next(); }
    }
    expect(glyphs).toHaveLength(1); expect(glyphs[0]).toMatchObject({ unicode: "Ω", fontName: "Helvetica" });
    expect(f.readFile).not.toHaveBeenCalled();
  } finally { work.return(); await f.close(); }
});

it.each(["unicode","encoding"])("parses growing %s CMap sources without admitting the complete stream",async mode=>{
 const f=await fixture(),lookup=f.doc.lookup.bind(f.doc);
 if(mode==="encoding")vi.spyOn(f.doc,"lookup").mockImplementation(async node=>{
  const value=await lookup(node);
  if(value?.value.kind==="dict"&&value.value.entries.some(entry=>entry.key.decoded==="BaseFont"))return {value:cosDict({Subtype:cosName("Type0"),BaseFont:cosName("Helvetica"),Encoding:f.mapping})};
  return value;
 });
 const tail=new TextEncoder().encode(mode==="unicode"?'1 beginbfchar <41> <03A9> endbfchar':'1 begincidchar <41> 123 endcidchar');
 vi.spyOn(f.doc.objects,"decodeStream").mockImplementation(async function*(){const chunk=new TextEncoder().encode('%'+'x'.repeat(4094)+'\n');for(let i=0;i<32;i++)yield chunk;yield tail;});
 try{
  const font=await resolveRetainedFont(f.doc,{fs:f.fs,directory:"/scratch"},f.resources,"Good",{chunkBytes:4096,onAllocation(bytes){if(bytes===32*4096+tail.length)throw Error("whole CMap source allocation "+bytes);}});
  if(mode==="unicode")expect(font?.cmap?.map.get(65)).toBe("Ω");else expect(font?.encodingCMap?.lookup(65)).toBe(123);
 }finally{await f.close();}
});


it("preserves malformed optional CMap token recovery",async()=>{
 const f=await fixture();vi.spyOn(f.doc.objects,"decodeStream").mockImplementation(async function*(){yield new TextEncoder().encode(')');});
 try{const font=await resolveRetainedFont(f.doc,{fs:f.fs,directory:"/scratch"},f.resources,"Good",{chunkBytes:64});expect(font?.cmap).toBeUndefined();expect(font?.baseFont).toBe("Helvetica");}finally{await f.close();}
});

it("does not recover retained CMap storage failures as optional syntax errors",async()=>{
 const f=await fixture(),failure=new PdfError("E_PARSE","backend read failed");
 const fs={...f.fs, async read(){throw failure;}};
 try{await expect(resolveRetainedFont(f.doc,{fs,directory:"/scratch"},f.resources,"Good",{chunkBytes:16})).rejects.toBe(failure);}finally{await f.close();}
});
it("does not recover retained CMap token admission rejection",async()=>{
 const f=await fixture(),failure={tokenOwner:true};
 try{await expect(resolveRetainedFont(f.doc,{fs:f.fs,directory:"/scratch"},f.resources,"Good",{chunkBytes:64,onAllocation(bytes){if(bytes===32)throw failure;}})).rejects.toBe(failure);}finally{await f.close();}
});

it.each([new Error('backend'),new PdfError('E_PARSE','backend parse'),new RangeError('backend range')])('does not recover caller storage failures as malformed Unicode: %s',async failure=>{
 const f=await fixture();
 try{await expect(resolveRetainedFont(f.doc,{fs:f.fs,directory:'/scratch'},f.resources,'Good',{chunkBytes:64,resourceStorage:{allocate(){return 0;},async read(){throw failure;},async write(){throw failure;}}})).rejects.toBe(failure);}
 finally{await f.close();}
});

it("keeps retained font widths in caller storage without building resident width records", async () => {
  const { FontWidths } = await import("./widths.js");
  const f = await fixture(), data = new Uint8Array(1024 * 1024);
  let end = 0;
  const storage = {allocate(n:number){const at=end;end+=n;return at;},async read(at:number,n:number){return data.slice(at,at+n);},async write(at:number,bytes:Uint8Array){data.set(bytes,at);}};
  const resident = vi.spyOn(FontWidths.prototype, "set").mockImplementation(() => {throw new Error("resident width record");});
  try {
    const font = await resolveRetainedFont(f.doc, {fs:f.fs,directory:"/scratch"}, f.resources, "Good", {resourceStorage:storage,chunkBytes:64});
    expect(await font!.widths.get(65)).toBe(667);
    expect(await font!.widths.has(65)).toBe(true);
    expect(await font!.widths.get(999)).toBeUndefined();
    expect(resident).not.toHaveBeenCalled();
  } finally {resident.mockRestore();await f.close();}
});

it.each(["simple", "indirect", "cid", "encrypted"])("reads %s source width arrays incrementally", async mode => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const original = PdfDocument.create(); original.addPage();
  const widths = cosArray(Array.from({length:1024}, (_, i) => cosNumber(i + 100)));
  const table = mode === "indirect" ? original.cos.allocateObject(widths) : widths;
  const fontDict = mode === "cid"
    ? cosDict({Subtype:cosName("Type0"), DescendantFonts:cosArray([cosDict({W:cosArray([cosNumber(65), widths, cosNumber(2000), cosNumber(2010), cosNumber(777)])})])})
    : cosDict({Subtype:cosName("Type1"),FirstChar:cosNumber(65),Widths:table});
  const ref = original.cos.allocateObject(fontDict);
  const {encryptCosDocument} = await import("../cos/security.js");
  await writeFuseFile(fs, "/input", mode === "encrypted" ? encryptCosDocument(original.cos,{userPassword:"pw",revision:3}) : original.save());
  const source = await PdfFileSource.open(fs,"/input",{chunkBytes:64,cacheBytes:128});
  const document = await PdfRetainedDocument.open(source,{fs:fs,directory:"/scratch"},{chunkBytes:64,cacheBytes:128,password:"pw",recovery:"repair"});
  const bytes = new Uint8Array(2_000_000); let end = 0;
  const storage = {allocate(n:number){const at=end;end+=n;return at;},async read(at:number,n:number){return bytes.subarray(at,at+n);},async write(at:number,data:Uint8Array){expect(data.length).toBeLessThanOrEqual(4096);bytes.set(data,at);}};
  const lookup = vi.spyOn(document,"lookup");
  try {
    const font = await resolveRetainedFont(document,{fs:fs,directory:"/scratch"},cosDict({Font:cosDict({F:ref})}),"F",{resourceStorage:storage});
    expect(await font!.widths.get(65)).toBe(100);
    expect(await font!.widths.get(1088)).toBe(1123);
    if(mode === "cid") expect(await font!.widths.get(2005)).toBe(777);
    const resolved = await lookup.mock.results.find((_, i) => lookup.mock.calls[i]![0] === ref)!.value;
    const value = resolved.value;
    expect(value.kind).toBe("dict");
    if(mode === "simple") {
      const array = await readPdfDictionaryValue(value, "Widths", undefined, {preserveDeferred:true});
      expect(array).toMatchObject({kind:"array",items:[],storedItems:{length:1024}});
    }
    if (mode !== "indirect") {
      const failure = new PdfError("E_PARSE", "caller storage failure");
      await expect(document.lookup(ref, {arrayStorage:{...storage,async write(){throw failure;}},storedArrayKeys:["Widths","W"]})).rejects.toBe(failure);
    }
  } finally {await document.close();await source.close();expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);}
});

it.each([false, true])("resolves selected fonts from caller-backed resource dictionaries (indirect=%s)", async indirect => {
  const {dictGet, dictSet} = await import("../ast.js");
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const document = PdfDocument.create(), page = document.addPage();
  const fonts = cosDict({Good: cosDict({Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"), Encoding: cosDict({Differences: cosArray([cosNumber(65), cosName("B")])})})});
  for (let i = 0; i < 512; i++) dictSet(fonts, `Unused${i}`, cosNumber(731));
  dictSet(page.pageDict, "Resources", cosDict({Font: indirect ? document.cos.allocateObject(fonts) : fonts}));
  await writeFuseFile(fs, "/input", document.save({encrypt: {userPassword: "secret", revision: 3}}));
  const bytes = new Uint8Array(2_000_000); let end = 0;
  const storage = {allocate(n: number) {const at = end; end += n; return at;}, async read(at: number, n: number) {return bytes.subarray(at, at + n);}, async write(at: number, data: Uint8Array) {bytes.set(data, at);}};
  const source = await PdfFileSource.open(fs, "/input");
  const retained = await PdfRetainedDocument.open(source, {fs:fs, directory: "/scratch"}, {password: "secret", valueArrays: {arrayStorage: storage, storedArrayKeys: ["Differences"], dictionaryStorage: storage, storedDictionaryKeys: ["Font"]}});
  try {
    for await (const retainedPage of retained.pages()) {
      const {resources} = await retainedPage.attributes();
      if (!indirect) expect(dictGet(resources, "Font")).toMatchObject({entries: [], storedEntries: {length: 513}});
      const font = await resolveRetainedFont(retained, {fs:fs, directory: "/scratch"}, resources, "Good", {resourceStorage: storage});
      expect(font?.baseFont).toBe("Helvetica");
      expect(await font?.storedEncoding?.glyphName(65)).toBe("B");
      expect(await font?.storedEncoding?.unicode(65)).toBe("B");
      expect(font?.standardOutlines?.getGlyphOutline(65).length).toBeGreaterThan(0);
      expect(await resolveRetainedFont(retained, {fs:fs, directory: "/scratch"}, resources, "Missing", {resourceStorage: storage})).toBeUndefined();
    }
  } finally {await retained.close(); await source.close();}
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("preserves ordinary font results when deferred resources are supplied without a font backing option", async () => {
  const {parseCosRangeValue} = await import("../cos/range-parser.js");
  const bytes = new Uint8Array(65536); let end = 0;
  const backing = {allocate(n:number){const at=end;end+=n;return at;},async read(at:number,n:number){return bytes.subarray(at,at+n);},async write(at:number,data:Uint8Array){bytes.set(data,at);}};
  const encoded = new TextEncoder().encode("<< /Font << /Good << /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Differences [65 /B] >> >> >> >>");
  const {value} = await parseCosRangeValue({size:encoded.length,chunkBytes:4096,async read(at:number,n:number){return encoded.subarray(at,at+n);}},0,{dictionaryStorage:backing,arrayStorage:backing,stringStorage:backing,containerStorage:backing,storedDictionaryKeys:["Font"],deferDictionaryValues:true});
  if(value?.kind!=="dict")throw Error("resources expected");
  const f=await fixture();
  try{
    const font=await resolveRetainedFont(f.doc,{fs:f.fs,directory:"/scratch"},value,"Good");
    expect(font?.glyphNames.get(65)).toBe("B");
    expect(font?.differences.get(65)).toBe("B");
  }finally{await f.close();}
});


it.each([false, true])("retires decoded font staging while keeping sequential font mappings live (shared=%s)", async shared => {
  const f = await fixture(), parent = new PdfMemoryBudget(32 * 1024 * 1024);
  const retained = new PdfMemoryBudget(undefined, parent);
  const staging = new PdfMemoryBudget(undefined, parent);
  const fonts = [];
  let retainedBytes = 0;
  try {
    for (let i = 0; i < 12; i++) {
      fonts.push(await resolveRetainedFont(f.doc, { fs: f.fs, directory: "/scratch", ...(shared ? { memoryBudget: staging } : {}) }, f.resources, "Good", {
        maxWorkingBytes: 2 * 1024 * 1024,
        onAllocation(bytes) { retainedBytes += bytes; const release = retained.reserve(bytes); return () => { retainedBytes -= bytes; release(); }; },
      }));
      expect(staging.liveBytes).toBe(0);
      expect(parent.liveBytes).toBe(retainedBytes);
      expect(parent.liveBytes).toBeGreaterThan(0);
      expect(parent.liveBytes).toBeLessThan((i + 1) * 2 * 1024 * 1024);
      expect(f.live.size).toBe(0);
    }
    for (const font of fonts) {
      expect(font?.cmap?.map.get(65)).toBe("Ω");
      expect(await font?.widths.get(65)).toBe(667);
      expect(font?.standardOutlines?.getGlyphOutline(65).length).toBeGreaterThan(0);
    }
  } finally { staging.close(); retained.close(); await f.close(); }
  expect(parent.liveBytes).toBe(0);
});

it("retires the spool cache after parsing a larger CMap", async () => {
  const f = await fixture(), parent = new PdfMemoryBudget(2 * 1024 * 1024), retained = new PdfMemoryBudget(undefined, parent);
  const staging = new PdfMemoryBudget(undefined, parent), create = vi.spyOn(f.fs, "createAnonymous");
  const decode = f.doc.objects.decodeStream.bind(f.doc.objects);
  vi.spyOn(f.doc.objects, "decodeStream").mockImplementation(async function* (...args) {
    yield new TextEncoder().encode("%" + "x".repeat(8190) + "\n");
    yield* decode(...args);
  });
  try {
    const font = await resolveRetainedFont(f.doc, { fs: f.fs, directory: "/scratch", memoryBudget: staging }, f.resources, "Good", {
      chunkBytes: 4096, maxWorkingBytes: 2 * 1024 * 1024, onAllocation: bytes => retained.reserve(bytes),
    });
    expect(create).toHaveBeenCalled();
    expect(font?.cmap?.map.get(65)).toBe("Ω");
    expect(staging.liveBytes).toBe(0);
    expect(retained.liveBytes).toBeGreaterThan(0);
    expect(parent.liveBytes).toBe(retained.liveBytes);
    expect(f.live.size).toBe(0);
  } finally { staging.close(); retained.close(); await f.close(); }
  expect(parent.liveBytes).toBe(0);
});

it.each(["local", "parent"])("rejects decoded staging against a held %s allowance before decoding", async owner => {
  const f = await fixture(), parent = new PdfMemoryBudget(128 * 1024), staging = new PdfMemoryBudget(undefined, parent);
  const retained = new PdfMemoryBudget(undefined, parent), decode = vi.spyOn(f.doc.objects, "decodeStream");
  const release = parent.reserve(owner === "parent" ? 100 * 1024 : 0);
  try {
    await expect(resolveRetainedFont(f.doc, { fs: f.fs, directory: "/scratch", memoryBudget: staging }, f.resources, "Good", {
      maxWorkingBytes: owner === "local" ? 32 * 1024 : Infinity, onAllocation: bytes => retained.reserve(bytes),
    })).rejects.toMatchObject({ code: "E_LIMIT" });
    expect(decode).not.toHaveBeenCalled();
    expect(staging.liveBytes).toBe(0);
    expect(f.live.size).toBe(0);
  } finally { release(); staging.close(); retained.close(); await f.close(); }
  expect(parent.liveBytes).toBe(0);
});

it.each(["error", "cancel", "malformed"])("retires decoded font staging after %s", async mode => {
  const f = await fixture(), parent = new PdfMemoryBudget(2 * 1024 * 1024), retained = new PdfMemoryBudget(undefined, parent);
  const staging = new PdfMemoryBudget(undefined, parent), controller = new AbortController();
  const failure = mode === "malformed" ? new PdfError("E_PARSE", "malformed stream") : new Error("decode failed");
  vi.spyOn(f.doc.objects, "decodeStream").mockImplementation(async function* () {
    yield new Uint8Array(8192);
    if (mode === "cancel") controller.abort(failure);
    throw failure;
  });
  try {
    const result = resolveRetainedFont(f.doc, { fs: f.fs, directory: "/scratch", memoryBudget: staging }, f.resources, "Good", {
      chunkBytes: 4096, signal: controller.signal, onAllocation: bytes => retained.reserve(bytes),
    });
    if (mode === "malformed") { expect((await result)?.baseFont).toBe("Helvetica"); }
    else await expect(result).rejects.toBe(failure);
    expect(staging.liveBytes).toBe(0);
    expect(parent.liveBytes).toBe(retained.liveBytes);
    expect(f.live.size).toBe(0);
  } finally { staging.close(); retained.close(); await f.close(); }
  expect(parent.liveBytes).toBe(0);
});
