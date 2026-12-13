import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import {readFuseDirectory} from '@poe-code/safe-fs/runtime-core';
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { describe, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosArray, cosDict, cosName, cosNumber, cosStream, cosHexString, dictGet, dictSet } from "../ast.js";
import { PdfError } from "../errors.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { encodeFlate } from "../cos/filters.js";
import { resolveRetainedMaskParameters, resolveRetainedImageColor } from "./retained-color.js";
import { decodeSamplesToRgbaSteps } from "./images.js";
import { drainWork } from "../work.js";

describe.each([false, true])("retained colors (backed=%s)", backed => {
async function fixture() {
  const original = PdfDocument.create(); const page = original.addPage();
  const palette = original.cos.allocateObject(cosStream(cosDict({ Filter: cosName("FlateDecode") }), encodeFlate(new Uint8Array([255, 0, 0, 0, 255, 0]))));
  const unused = original.cos.allocateObject(cosStream(cosDict({ N: cosNumber(1), Filter: cosName("Unsupported") }), new Uint8Array([1, 2, 3])));
  const sampled = original.cos.allocateObject(cosStream(cosDict({ FunctionType: cosNumber(0), BitsPerSample: cosNumber(8),
    Size: cosArray([cosNumber(2)]), Domain: cosArray([0, 1].map(n => cosNumber(n))), Range: cosArray([0, 1, 0, 1, 0, 1].map(n => cosNumber(n))), Filter: cosName("FlateDecode"),
  }), encodeFlate(new Uint8Array([255, 0, 0, 0, 255, 0]))));
  const colors = cosDict({
    Sampled: cosArray([cosName("Separation"), cosName("Spot"), cosName("DeviceRGB"), sampled]),
    CalibratedPalette: cosArray([cosName("Indexed"), cosArray([cosName("CalGray"), cosDict()]), cosNumber(1), cosHexString(new Uint8Array([0, 255]))]),
    Alias: cosName("Palette"), Palette: cosArray([cosName("Indexed"), cosName("DeviceRGB"), cosNumber(1), palette]),
    Profile: cosArray([cosName("ICCBased"), unused]),
    Cycle: cosName("Cycle"),
    Lab: cosArray([cosName("Lab"), cosDict()]),
    Tint: cosArray([cosName("Separation"), cosName("Spot"), cosName("DeviceRGB"), original.cos.allocateObject(cosDict({
      FunctionType: cosNumber(2), C0: cosArray([0, 0, 0].map(n => cosNumber(n))), C1: cosArray([1, 0.5, 0].map(n => cosNumber(n))), N: cosNumber(1),
    }))]),
  });
  dictSet(page.pageDict, "Resources", cosDict({ ColorSpace: backed ? original.cos.allocateObject(colors) : colors }));
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", original.save());
  const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 32, cacheBytes: 64 });
  const storage = { fs: fs, directory: "/scratch" };
  const backing = new PagedStorage({fs:fs,cwd:"/scratch",env:{},signal:new AbortController().signal});
  const doc = await PdfRetainedDocument.open(source, storage, { chunkBytes: 32, cacheBytes: 64, ...(backed ? {valueArrays:{dictionaryStorage:backing,storedDictionaryPaths:[["Resources","*"]]}} : {}) });
  const retained = (await doc.pages().next()).value!;
  return { doc, resources: (await retained.attributes()).resources, storage, palette, unused, sampled,
    async close() { await doc.close(); await backing.close(); await source.close(); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); } };
}
it("resolves only the requested resource color and decoded palette", async () => {
  const f = await fixture(); const decode = vi.spyOn(f.doc.objects, "decodeStream");
  const create = vi.spyOn(f.storage.fs, "createAnonymous");
  const color = await resolveRetainedImageColor(f.doc, cosName("Palette"), f.resources, f.storage);
  expect(color).toMatchObject({ colorSpace: "index", components: 1, baseComponents: 3, palette: new Uint8Array([255, 0, 0, 0, 255, 0]) });
  expect(decode.mock.calls.map(call => call[0])).toEqual([f.palette.objectNumber]);
  expect(create).not.toHaveBeenCalled(); await f.close();
});
it("falls back to ICC component metadata for an unsupported profile filter", async () => {
  const f = await fixture(); const decode = vi.spyOn(f.doc.objects, "decodeStream");
  expect(await resolveRetainedImageColor(f.doc, cosName("Profile"), f.resources, f.storage)).toMatchObject({ colorSpace: "gray", colorSpaceLabel: "icc", components: 1 });
  expect(decode.mock.calls.map(call => call[0])).toEqual([f.unused.objectNumber]); await f.close();
});
it("does not swallow ICC profile limits or cancellation", async () => {
  const f = await fixture();
  try {
    for (const reason of [new PdfError("E_LIMIT", "ICC profile limit"), new Error("cancel ICC")]) {
      const decode = vi.spyOn(f.doc.objects, "decodeStream").mockImplementation(async function* () { yield new Uint8Array([0]); throw reason; });
      try { await expect(resolveRetainedImageColor(f.doc, cosName("Profile"), f.resources, f.storage)).rejects.toBe(reason); }
      finally { decode.mockRestore(); }
    }
    vi.spyOn(f.doc.objects, "decodeStream").mockImplementation(async function* () { yield new Uint8Array(1024); });
    await expect(resolveRetainedImageColor(f.doc, cosName("Profile"), f.resources, f.storage, { maxWorkingBytes: 1024 })).rejects.toThrow("limit");
    await expect(resolveRetainedImageColor(f.doc, cosName("Profile"), f.resources, f.storage, { maxStagingBytes: 1 })).rejects.toThrow("limit");
  } finally { vi.restoreAllMocks(); await f.close(); }
});
it("retains calibrated and tint state usable after closing the document", async () => {
  const f = await fixture();
  const lab = await resolveRetainedImageColor(f.doc, cosName("Lab"), f.resources, f.storage);
  const tint = await resolveRetainedImageColor(f.doc, cosName("Tint"), f.resources, f.storage);
  await f.close();
  expect(lab).toMatchObject({ colorSpaceLabel: "lab", calibrated: { name: "Lab" } });
  expect([...drainWork(decodeSamplesToRgbaSteps(new Uint8Array([255]), 1, 1, 8, tint))]).toEqual([255, 128, 0, 255]);
});
it("bounds aliases and codec-state admission and cleans staging on failure", async () => {
  const f = await fixture(); const before = await readFuseDirectory(f.storage.fs,"/scratch");
  await expect(resolveRetainedImageColor(f.doc, cosName("Cycle"), f.resources, f.storage, { maxDepth: 3 })).rejects.toThrow("Cyclic");
  await expect(resolveRetainedImageColor(f.doc, cosName("Palette"), f.resources, f.storage, { maxWorkingBytes: 1 })).rejects.toThrow("limit");
  expect(await readFuseDirectory(f.storage.fs,"/scratch")).toEqual(before); await f.close();
});
it("honors cancellation even when the default color requires no lookups", async () => {
  const f = await fixture(); const abort = new AbortController(); abort.abort(new Error("cancel color"));
  await expect(resolveRetainedImageColor(f.doc, undefined, f.resources, f.storage, { signal: abort.signal })).rejects.toThrow("cancel color"); await f.close();
});
it("admits node and staging limits and cleans cancelled palette producers", async () => {
  const f = await fixture(); const before = await readFuseDirectory(f.storage.fs,"/scratch");
  const lookup = vi.spyOn(f.doc, "lookup");
  await expect(resolveRetainedImageColor(f.doc, cosName("Palette"), f.resources, f.storage, { maxNodes: 0 })).rejects.toThrow("limit");
  expect(lookup).not.toHaveBeenCalled();
  await expect(resolveRetainedImageColor(f.doc, cosName("Palette"), f.resources, f.storage, { maxStagingBytes: 1 })).rejects.toThrow("limit");
  expect(await readFuseDirectory(f.storage.fs,"/scratch")).toEqual(before);
  const abort = new AbortController(); let returned = false;
  vi.spyOn(f.doc.objects, "decodeStream").mockImplementation(async function* () {
    try { yield new Uint8Array([255]); abort.abort(new Error("cancel palette")); yield new Uint8Array([0, 0]); } finally { returned = true; }
  });
  await expect(resolveRetainedImageColor(f.doc, cosName("Palette"), f.resources, f.storage, { signal: abort.signal })).rejects.toThrow("cancel palette");
  expect(returned).toBe(true); expect(await readFuseDirectory(f.storage.fs,"/scratch")).toEqual(before); await f.close();
});
it("owns decoded sampled tint functions and converts calibrated palettes", async () => {
  const f = await fixture(); const before = await readFuseDirectory(f.storage.fs,"/scratch");
  const sampled = await resolveRetainedImageColor(f.doc, cosName("Sampled"), f.resources, f.storage);
  const indexed = await resolveRetainedImageColor(f.doc, cosName("CalibratedPalette"), f.resources, f.storage);
  expect(await readFuseDirectory(f.storage.fs,"/scratch")).toEqual(before); await f.close();
  expect(sampled.tintFunctionNode?.kind).toBe("stream");
  if (sampled.tintFunctionNode?.kind === "stream") expect(dictGet(sampled.tintFunctionNode.dict, "Filter")).toBeUndefined();
  expect([...drainWork(decodeSamplesToRgbaSteps(new Uint8Array([0, 255]), 2, 1, 8, sampled))]).toEqual([255, 0, 0, 255, 0, 255, 0, 255]);
  expect(indexed).toMatchObject({ baseComponents: 3, palette: new Uint8Array([0, 0, 0, 255, 255, 255]) });
});
it("retains only addressable palette entries while validating the remaining stream", async () => {
  const f = await fixture(); const before = await readFuseDirectory(f.storage.fs,"/scratch"); let chunks = 0;
  const decode = vi.spyOn(f.doc.objects, "decodeStream").mockImplementation(async function* () {
    const reused = new Uint8Array(1024).fill(17);
    for (let i = 0; i < 1024; i++) { chunks++; yield reused; }
  });
  const color = await resolveRetainedImageColor(f.doc, cosName("Palette"), f.resources, f.storage, { maxWorkingBytes: 4096, maxStagingBytes: 768 });
  expect(color.palette).toEqual(new Uint8Array(6).fill(17)); expect(chunks).toBe(1024);
  decode.mockImplementation(async function* () { yield new Uint8Array(1024); throw new Error("malformed tail"); });
  await expect(resolveRetainedImageColor(f.doc, cosName("Palette"), f.resources, f.storage, { maxWorkingBytes: 4096, maxStagingBytes: 768 })).rejects.toThrow("malformed tail");
  expect(await readFuseDirectory(f.storage.fs,"/scratch")).toEqual(before); await f.close();
});

it("reads only the selected vector palette entry into admitted memory", async () => {
  const { convertRetainedContentColor } = await import("./retained-color.js");
  const f = await fixture();
  const original = f.doc.objects.decodeStream.bind(f.doc.objects);
  const decode = vi.spyOn(f.doc.objects, "decodeStream").mockImplementation(function (objectNumber, generationNumber, options) {
    if (objectNumber !== f.palette.objectNumber) return original(objectNumber, generationNumber, options);
    return (async function* () {
      const bytes = new Uint8Array(4096).fill(127);
      for (let i = 0; i < 32; i++) yield bytes;
    })();
  });
  try {
    expect(await convertRetainedContentColor(f.doc, undefined, "Palette", [1], f.resources, f.storage, { maxWorkingBytes: 16384, chunkBytes: 4096 })).toEqual([127 / 255, 127 / 255, 127 / 255]);
    expect(decode).toHaveBeenCalledOnce();
  } finally { await f.close(); }
});

it("validates the palette tail and preserves cancellation and owner rejection", async () => {
  const { convertRetainedContentColor } = await import("./retained-color.js");
  const f = await fixture(); const failure = new Error("bad palette tail");
  const decode = vi.spyOn(f.doc.objects, "decodeStream").mockImplementation(() => (async function* () {
    yield new Uint8Array([255, 0, 0, 0, 255, 0]); throw failure;
  })());
  try {
    await expect(convertRetainedContentColor(f.doc, undefined, "Palette", [0], f.resources, f.storage)).rejects.toBe(failure);
    decode.mockClear();
    await expect(convertRetainedContentColor(f.doc, undefined, "Palette", [0], f.resources, f.storage, { onAllocation() { throw failure; } })).rejects.toBe(failure);
    expect(decode).not.toHaveBeenCalled();
    const controller = new AbortController(); controller.abort(failure);
    await expect(convertRetainedContentColor(f.doc, undefined, "DeviceRGB", [1, 0, 0], undefined, f.storage, { signal: controller.signal })).rejects.toBe(failure);
  } finally { await f.close(); }
});

it("resolves soft-mask backdrop and transfer without reading Form payloads", async () => {
  const f = await fixture();
  const decode = vi.spyOn(f.doc.objects, "decodeStream");
  const form = cosStream(cosDict({ Group: cosDict({ CS: cosName("DeviceRGB") }) }), new Uint8Array([255]));
  const mask = cosDict({ BC: cosArray([0.25, 0.5, 0.75].map(value => cosNumber(value))), TR: cosDict({
    FunctionType: cosNumber(2), C0: cosArray([cosNumber(1)]), C1: cosArray([cosNumber(0)]), N: cosNumber(1),
  }) });
  const result = await resolveRetainedMaskParameters(f.doc, mask, form, f.resources, f.storage);
  expect(result.backdrop).toEqual({ r: 0.25, g: 0.5, b: 0.75 });
  expect(result.transferMap).toEqual(Uint8Array.from({ length: 256 }, (_, i) => Math.floor(Math.fround(1 - Math.fround(i / 255)) * 255)));
  expect(decode).not.toHaveBeenCalled();
  await f.close();
});
it("admits mask transfer storage before allocation and preserves rejection identity", async () => {
  const f = await fixture(); const rejection = { rejected: true };
  const mask = cosDict({ TR: cosDict({ FunctionType: cosNumber(2), N: cosNumber(1) }) });
  const form = cosStream(cosDict(), new Uint8Array());
  await expect(resolveRetainedMaskParameters(f.doc, mask, form, f.resources, f.storage, {
    onAllocation(bytes) { if (bytes === 256) throw rejection; },
  })).rejects.toBe(rejection);
  const abort = new AbortController(); abort.abort(rejection);
  await expect(resolveRetainedMaskParameters(f.doc, mask, form, f.resources, f.storage, { signal: abort.signal })).rejects.toBe(rejection);
  await f.close();
});

it("decodes an indirect sampled mask transfer once and retains exact bytes", async () => {
  const f = await fixture(); const decode = vi.spyOn(f.doc.objects, "decodeStream");
  const result = await resolveRetainedMaskParameters(f.doc, cosDict({ TR: f.sampled }), cosStream(cosDict(), new Uint8Array()), f.resources, f.storage);
  expect(result.transferMap?.[0]).toBe(255);
  expect(result.transferMap?.[255]).toBe(0);
  expect(decode.mock.calls.map(call => call[0])).toEqual([f.sampled.objectNumber]);
  await f.close();
});

it("shares admission across mask backdrop and transfer resolution", async () => {
  const f = await fixture();
  const mask = cosDict({ BC: cosArray([cosNumber(1)]), TR: f.sampled });
  const form = cosStream(cosDict({ Group: cosDict({ CS: cosName("Palette") }) }), new Uint8Array());
  let admitted = 0;
  const result = await resolveRetainedMaskParameters(f.doc, mask, form, f.resources, f.storage, { onAllocation(bytes) { admitted += bytes; } });
  expect(result.backdrop).toEqual({ r: 0, g: 1, b: 0 });
  await expect(resolveRetainedMaskParameters(f.doc, mask, form, f.resources, f.storage, { maxWorkingBytes: admitted - 1 })).rejects.toThrow("limit");
  expect(await resolveRetainedMaskParameters(f.doc, mask, form, f.resources, f.storage, { maxWorkingBytes: admitted })).toEqual(result);
  await f.close();
});
it("preserves late mask transfer decode failures and cleans staging", async () => {
  const f = await fixture(); const rejection = new Error("transfer tail"); let closed = false;
  vi.spyOn(f.doc.objects, "decodeStream").mockImplementation(async function* () {
    try { yield new Uint8Array([255, 0, 0]); throw rejection; } finally { closed = true; }
  });
  await expect(resolveRetainedMaskParameters(f.doc, cosDict({ TR: f.sampled }), cosStream(cosDict(), new Uint8Array()), f.resources, f.storage)).rejects.toBe(rejection);
  expect(closed).toBe(true); await f.close();
});

it.each(["tint","shading"])("samples large %s tables without admitting their full decoded payload",async mode=>{
 const {convertRetainedContentColor,renderRetainedShading}=await import("./retained-color.js");
 const f=await fixture(),count=262144,lookup=f.doc.lookup.bind(f.doc);
 vi.spyOn(f.doc,"lookup").mockImplementation(async node=>{
  const result=await lookup(node);
  if(node?.kind==="ref"&&node.objectNumber===f.sampled.objectNumber&&result?.value.kind==="dict")dictSet(result.value,"Size",cosArray([cosNumber(count)]));
  return result;
 });
 vi.spyOn(f.doc.objects,"decodeStream").mockImplementation(async function*(){const chunk=new Uint8Array(4096).fill(128);for(let at=0;at<count*3;at+=chunk.length)yield chunk.subarray(0,Math.min(chunk.length,count*3-at));});
 let peak=0;
 try{
  const options={onAllocation:(n:number)=>{if(n!==defaultStorageCacheBytes)peak=Math.max(peak,n);}};
  if(mode==="tint")expect(await convertRetainedContentColor(f.doc,cosName("Sampled"),"Sampled",[0.5],f.resources,f.storage,options)).toEqual([128/255,128/255,128/255]);
  else {
    const shading=cosDict({ShadingType:cosNumber(2),ColorSpace:cosName("DeviceRGB"),Coords:cosArray([0,0,1,0].map(n=>cosNumber(n))),Function:f.sampled});
    const image=await renderRetainedShading(f.doc,shading,{matrix:[1,0,0,1,0,0],bounds:[0,0,1,1],alpha:1,name:"test",clipRect:undefined,blendMode:undefined},f.storage,options);
    expect(image?.decodedRgba).toEqual(new Uint8Array([128,128,128,255]));
  }
  expect(peak).toBeLessThanOrEqual(65536);
 }finally{await f.close();}
});

it.each(["error", "abort"])("cleans spilled sampled tables after a late %s", async mode => {
  const f = await fixture(), before = await readFuseDirectory(f.storage.fs,"/scratch");
  const failure = new Error("sample producer stopped"), controller = new AbortController();
  let returned = false;
  const opened = vi.spyOn(f.storage.fs, "createAnonymous"), closed = vi.spyOn(f.storage.fs, "release");
  vi.spyOn(f.doc.objects, "decodeStream").mockImplementation(async function* () {
    try {
      for (let i = 0; i < 20; i++) yield new Uint8Array(4096);
      if (mode === "abort") { controller.abort(failure); yield new Uint8Array(4096); }
      else throw failure;
    } finally { returned = true; }
  });
  try {
    await expect(resolveRetainedMaskParameters(f.doc, cosDict({ TR: f.sampled }), cosStream(cosDict(), new Uint8Array()), f.resources, f.storage, { signal: controller.signal })).rejects.toBe(failure);
    expect(opened).toHaveBeenCalledOnce(); expect(closed).toHaveBeenCalledOnce(); expect(returned).toBe(true);
    expect(await readFuseDirectory(f.storage.fs,"/scratch")).toEqual(before);
  } finally { await f.close(); }
});

it.each([false,true])("decodes image tint tables through retained ranges (indexed=%s)",async indexed=>{
 const {PdfRetainedDecodedImage}=await import("./retained-decoded-image.js");
 const f=await fixture(),count=131072,lookup=f.doc.lookup.bind(f.doc);
 vi.spyOn(f.doc,"lookup").mockImplementation(async node=>{const result=await lookup(node);if(node?.kind==="ref"&&node.objectNumber===f.sampled.objectNumber&&result?.value.kind==="dict")dictSet(result.value,"Size",cosArray([cosNumber(count)]));return result;});
 vi.spyOn(f.doc.objects,"decodeStream").mockImplementation(async function*(){for(let at=0;at<count*3;at+=4096)yield new Uint8Array(Math.min(4096,count*3-at)).fill(128);});
 const tint=cosArray([cosName("Separation"),cosName("Spot"),cosName("DeviceRGB"),f.sampled]);
 const color=indexed?cosArray([cosName("Indexed"),tint,cosNumber(1),cosHexString(new Uint8Array([0,255]))]):tint;
 const input={dict:cosDict({Width:cosNumber(2),Height:cosNumber(1),BitsPerComponent:cosNumber(8),ColorSpace:color}),resources:f.resources,async *contents(){yield new Uint8Array([0,indexed?1:255]);}};
 try{
  const owner=await PdfRetainedDecodedImage.open(f.doc,input,f.storage,{onAllocation(bytes){if(bytes!==defaultStorageCacheBytes&&bytes>65536)throw Error("whole tint allocation "+bytes);}});
  try{const rows=[];for await(const row of owner.rows())rows.push([...row]);expect(rows).toEqual([[128,128,128,255,128,128,128,255]]);}finally{await owner.close();}
 }finally{await f.close();}
});

it("shares image staging admission with live tint resources",async()=>{
 const {PdfRetainedDecodedImage}=await import("./retained-decoded-image.js");const f=await fixture();
 const input={dict:cosDict({Width:cosNumber(2),Height:cosNumber(1),BitsPerComponent:cosNumber(8),ColorSpace:cosName("Sampled")}),resources:f.resources,async *contents(){yield new Uint8Array([0,255]);}};
 try{
  await expect(PdfRetainedDecodedImage.open(f.doc,input,f.storage,{maxStagingBytes:7})).rejects.toThrow("staging byte limit");
  const owner=await PdfRetainedDecodedImage.open(f.doc,input,f.storage,{maxStagingBytes:8});await owner.close();
 }finally{await f.close();}
});

it("evaluates growing PostScript programs without materializing their source or syntax tree",async()=>{
 const {convertRetainedContentColor}=await import("./retained-color.js");const f=await fixture(),lookup=f.doc.lookup.bind(f.doc);
 vi.spyOn(f.doc,"lookup").mockImplementation(async node=>{const result=await lookup(node);if(node?.kind==="ref"&&node.objectNumber===f.sampled.objectNumber&&result?.value.kind==="dict")dictSet(result.value,"FunctionType",cosNumber(4));return result;});
 vi.spyOn(f.doc.objects,"decodeStream").mockImplementation(async function*(){const encode=new TextEncoder();yield encode.encode('{ pop ');const block=encode.encode('1 pop '.repeat(1024));for(let i=0;i<32;i++)yield block;yield encode.encode('0.5 dup dup }');});
 try{expect(await convertRetainedContentColor(f.doc,cosName("Sampled"),"Sampled",[0.5],f.resources,f.storage,{onAllocation(bytes){if(bytes!==defaultStorageCacheBytes&&bytes>65536)throw Error("whole PostScript allocation "+bytes);}})).toEqual([0.5,0.5,0.5]);}finally{await f.close();}
});

});

// Exercise cleanup after spill with an explicit one-page cache.
vi.mock("@poe-code/safe-fs/storage", async importOriginal => {
  const storage = await importOriginal<typeof import("@poe-code/safe-fs/storage")>();
  return { ...storage, PagedStorage: class extends storage.PagedStorage {
    constructor(...args: ConstructorParameters<typeof storage.PagedStorage>) { super(args[0], args[1] ?? 1, args[2]); }
  } };
});
