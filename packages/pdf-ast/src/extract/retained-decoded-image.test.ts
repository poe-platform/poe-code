import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { anonymousFileSystem } from "../../testing/fuse.js";
import {readFuseDirectory} from '@poe-code/safe-fs/runtime-core';
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictSet, dictDelete, type PdfCosDict } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { decodeJbig2ToRgba, decodeXObjectImageToRgba } from "./images.js";
import { PdfRetainedDecodedImage } from "./retained-decoded-image.js";
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)));
async function open(bytes: Uint8Array, entries: PdfCosDict, amend?: (doc: PdfDocument, dict: PdfCosDict) => void, password = "", compare = true) {
  const original = PdfDocument.create(); const page = original.addPage();
  const dict = cosDict({ Subtype: cosName("Image"), Width: cosNumber(2), Height: cosNumber(2), BitsPerComponent: cosNumber(8), ColorSpace: cosName("DeviceRGB") });
  for (const entry of entries.entries) dictSet(dict, entry.key.decoded, entry.value); amend?.(original, dict);
  const stream = cosStream(dict, bytes); const ref = original.cos.allocateObject(stream);
  const resources = cosDict({ XObject: cosDict({ I: ref }) }); dictSet(page.pageDict, "Resources", resources);
  dictSet(page.pageDict, "Contents", original.cos.allocateObject(cosStream(new TextEncoder().encode("/I Do"))));
  const expected = compare ? decodeXObjectImageToRgba(original.cos, stream, resources) : { width: 0, height: 0, rgba: new Uint8Array() };
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", original.save(password ? { encrypt: { revision: 3, userPassword: password } } : undefined)); const storage = { fs: fs, directory: "/scratch" };
  const source = await PdfFileSource.open(fs, "/input"); const document = await PdfRetainedDocument.open(source, storage, { password }); const images = document.images(); const image = (await images.next()).value!;
  return { image, document, storage, expected, async close() { await images.return(); await document.close(); await source.close(); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); } };
}
async function collect(input: AsyncIterable<Uint8Array>) { const result: number[] = []; for await (const row of input) result.push(...row); return new Uint8Array(result); }
it.each([
  ["jpeg-RGB-0-0-17.jpg", "DCTDecode"], ["rgb-tiled.jp2", "JPXDecode"], ["jbig2-generic-stream.bin", "JBIG2Decode"],
] as const)("assembles retained %s decoding with buffered pixels", async (name, filter) => {
  const f = await open(fixture(name), cosDict({ Filter: cosName(filter), ...(filter === "JBIG2Decode" ? { Width: cosNumber(64), Height: cosNumber(32), ColorSpace: cosName("DeviceGray") } : {}) }));
  const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { chunkBytes: 31 });
  expect(await collect(image.nativeContents())).toEqual(fixture(name));
  expect(image.width).toBe(f.expected.width); expect(image.height).toBe(f.expected.height); expect(await collect(image.rows())).toEqual(f.expected.rgba);
  await image.close(); await f.close();
});
it("applies retained resampled soft and explicit masks with matte correction", async () => {
  const f = await open(new Uint8Array([100, 120, 140, 10, 20, 30, 40, 50, 60, 70, 80, 90]), cosDict(), (doc, dict) => {
    const soft = cosStream(cosDict({ Width: cosNumber(1), Height: cosNumber(2), ColorSpace: cosName("DeviceGray"), BitsPerComponent: cosNumber(8), Matte: cosArray([0.2, 0.2, 0.2].map(n => cosNumber(n))) }), new Uint8Array([128, 255]));
    const mask = cosStream(cosDict({ Width: cosNumber(2), Height: cosNumber(1), ColorSpace: cosName("DeviceGray"), BitsPerComponent: cosNumber(8) }), new Uint8Array([0, 255]));
    dictSet(dict, "SMask", doc.cos.allocateObject(soft)); dictSet(dict, "Mask", doc.cos.allocateObject(mask));
  });
  const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { chunkBytes: 31 });
  expect(await collect(image.rows())).toEqual(f.expected.rgba); await image.close(); await f.close();
});
it("recovers unsupported sample filters using raw bytes", async () => {
  const f = await open(new Uint8Array(12).fill(37), cosDict({ Filter: cosName("Unsupported") }));
  const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage); expect(await collect(image.rows())).toEqual(f.expected.rgba); await image.close(); await f.close();
});
it.each([false, true])("reclaims image stage cache budgets between filters (recovery=%s)", async recovery => {
  const { encodeAsciiHex } = await import("../cos/filters.js");
  const filters = ["ASCIIHexDecode", "ASCIIHexDecode", "ASCIIHexDecode"];
  if (recovery) filters.push("Unsupported");
  const f = await open(encodeAsciiHex(encodeAsciiHex(encodeAsciiHex(new Uint8Array(12).fill(37)))),
    cosDict({ Filter: cosArray(filters.map(name => cosName(name))) }));
  try {
    const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, {
      maxWorkingBytes: 3 * defaultStorageCacheBytes + 1024 * 1024,
    });
    try { expect(await collect(image.rows())).toEqual(f.expected.rgba); }
    finally { await image.close(); }
  } finally { await f.close(); }
});
it("retains successful native transport stages when a later wrapper is unsupported", async () => {
  const { encodeAsciiHex } = await import("../cos/filters.js");
  const f = await open(encodeAsciiHex(fixture("jpeg-RGB-0-0-17.jpg")), cosDict({ Filter: cosArray([cosName("ASCIIHexDecode"), cosName("Unsupported"), cosName("DCTDecode")]) }));
  const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage); expect(await collect(image.rows())).toEqual(f.expected.rgba); await image.close(); await f.close();
});
it("resolves JBIG2 globals from the matching filter parameter slot", async () => {
  const { encodeAsciiHex } = await import("../cos/filters.js");
  const f = await open(encodeAsciiHex(fixture("jbig2-symbols.0000")), cosDict({ Width: cosNumber(64), Height: cosNumber(32), ColorSpace: cosName("DeviceGray"), Filter: cosArray([cosName("ASCIIHexDecode"), cosName("JBIG2Decode")]) }), (doc, dict) => {
    dictSet(dict, "DecodeParms", cosArray([cosDict(), cosDict({ JBIG2Globals: doc.cos.allocateObject(cosStream(fixture("jbig2-symbols.sym"))) })]));
  });
  const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage);
  expect(await collect(image.nativeContents("globals"))).toEqual(fixture("jbig2-symbols.sym"));
  expect(await collect(image.rows())).toEqual(f.expected.rgba); await image.close(); await f.close();
});
it.each([[1,0], [0.25,0.75], [-1,2]])("maps JBIG2 Decode [%s %s] in buffered and retained images", async (low, high) => {
  const bytes = fixture("jbig2-generic-stream.bin"), expected = decodeJbig2ToRgba(bytes,64,32);
  for (let at = 0; at < expected.length; at += 4) {
    const value = Math.max(0,Math.min(255,Math.round(low * 255 + (high - low) * expected[at]!)));
    expected[at] = expected[at+1] = expected[at+2] = value;
  }
  const f = await open(bytes,cosDict({Width:cosNumber(64),Height:cosNumber(32),BitsPerComponent:cosNumber(1),ColorSpace:cosName("DeviceGray"),Filter:cosName("JBIG2Decode"),Decode:cosArray([cosNumber(low),cosNumber(high)])}));
  try {
    expect(f.expected.rgba).toEqual(expected);
    const image = await PdfRetainedDecodedImage.open(f.document,f.image,f.storage);
    try { expect(await collect(image.nativeContents())).toEqual(bytes); expect(await collect(image.rows())).toEqual(expected); }
    finally {await image.close();}
  } finally {await f.close();}
});
it.each([false,true])("paints retained JBIG2 stencils with caller alpha, inverted=%s",async inverted=>{
  const bytes=fixture("jbig2-generic-stream.bin"),source=decodeJbig2ToRgba(bytes,64,32);
  const f=await open(bytes,cosDict({Width:cosNumber(64),Height:cosNumber(32),BitsPerComponent:cosNumber(1),
    ImageMask:{kind:"boolean",value:true},Filter:cosName("JBIG2Decode"),Decode:cosArray([cosNumber(inverted?1:0),cosNumber(inverted?0:1)])}));
  try{
    const image=await PdfRetainedDecodedImage.open(f.document,f.image,f.storage,{fillColor:{r:0.2,g:0.6,b:0.8,alpha:0.5}});
    try{
      const pixels=await collect(image.rows());
      for(let at=0;at<source.length;at+=4){
        const painted=inverted?source[at]===255:source[at]===0;
        expect([...pixels.subarray(at,at+4)]).toEqual([51,153,204,painted?128:0]);
      }
    }finally{await image.close();}
  }finally{await f.close();}
});
it("preserves RGB color keys and caller alpha", async () => {
  const f = await open(new Uint8Array([1, 2, 3, 4, 5, 6, 1, 2, 3, 7, 8, 9]), cosDict({ Mask: cosArray([1, 1, 2, 2, 3, 3].map(n => cosNumber(n))) }));
  const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { fillColor: { r: 0, g: 0, b: 0, alpha: 0.5 } });
  const expected = f.expected.rgba.slice(); for (let i = 3; i < expected.length; i += 4) expected[i] = Math.round(expected[i]! * 0.5);
  expect(await collect(image.rows())).toEqual(expected); await image.close(); await f.close();
});
it("cleans decoder-owned staging on admission failure, early return and cancellation", async () => {
  const f = await open(new Uint8Array(12).fill(37), cosDict()); const baseline = await readFuseDirectory(f.storage.fs,"/scratch");
  for (const options of [{ maxWorkingBytes: 1 }, { maxStagingBytes: 1 }, { maxOutputBytes: 15 }]) {
    await expect(PdfRetainedDecodedImage.open(f.document, f.image, f.storage, options)).rejects.toThrow("limit"); expect(await readFuseDirectory(f.storage.fs,"/scratch")).toEqual(baseline);
  }
  const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage); const rows = image.rows(); await rows.next(); await rows.return();
  expect(await readFuseDirectory(f.storage.fs,"/scratch")).toEqual(baseline); await image.close();
  const controller = new AbortController(); const cancelled = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { signal: controller.signal }); const output = cancelled.rows(); await output.next();
  controller.abort(new Error("cancel pixels")); await expect(output.next()).rejects.toThrow("cancel pixels"); expect(await readFuseDirectory(f.storage.fs,"/scratch")).toEqual(baseline); await cancelled.close(); await f.close();
});
it("decodes encrypted native transport wrappers", async () => {
  const { encodeAsciiHex } = await import("../cos/filters.js");
  const f = await open(encodeAsciiHex(fixture("jpeg-RGB-0-0-17.jpg")), cosDict({ Filter: cosArray([cosName("ASCIIHexDecode"), cosName("DCTDecode")]) }), undefined, "secret");
  const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage); expect(await collect(image.rows())).toEqual(f.expected.rgba); await image.close(); await f.close();
});
it("propagates staging failures instead of treating them as malformed filter recovery", async () => {
  const f = await open(new Uint8Array(12), cosDict()); const baseline = await readFuseDirectory(f.storage.fs,"/scratch");
  const spy = vi.spyOn(f.storage.fs, "write").mockRejectedValue(new Error("storage write failed"));
  await expect(PdfRetainedDecodedImage.open(f.document, f.image, f.storage)).rejects.toThrow("storage write failed"); expect(spy).toHaveBeenCalledOnce(); spy.mockRestore();
  expect(await readFuseDirectory(f.storage.fs,"/scratch")).toEqual(baseline); await f.close();
});
it("applies stencil fill and Decode before emitting owned rows", async () => {
  const f = await open(new Uint8Array([128, 64]), cosDict({ ImageMask: { kind: "boolean", value: true }, BitsPerComponent: cosNumber(1), Decode: cosArray([cosNumber(1), cosNumber(0)]) }));
  const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { fillColor: { r: 1, g: 0.5, b: 0, alpha: 0.5 } });
  expect(await collect(image.rows())).toEqual(new Uint8Array([255,128,0,128,255,128,0,0,255,128,0,0,255,128,0,128])); await image.close(); await f.close();
});
it("preserves input read failures without retrying raw input", async () => {
  const f = await open(new Uint8Array(12), cosDict());
  const failure = new Error("external read unavailable");
  const contents = vi.fn(async function* () { throw failure; yield new Uint8Array(); });
  await expect(PdfRetainedDecodedImage.open(f.document, { ...f.image, contents }, f.storage)).rejects.toBe(failure);
  expect(contents).toHaveBeenCalledOnce(); await f.close();
});
it("batches indexed color-key reads across bounded source chunks", async () => {
  const { cosString } = await import("../ast.js");
  const f = await open(new Uint8Array([0, 1, 0, 1, 0, 1, 0, 1, 1, 0, 1, 0]), cosDict({ Width: cosNumber(6), Height: cosNumber(2), ColorSpace: cosArray([cosName("Indexed"), cosName("DeviceRGB"), cosNumber(1), cosString(new Uint8Array([0,0,0,255,255,255]))]), Mask: cosArray([cosNumber(1), cosNumber(1)]) }));
  const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { chunkBytes: 3 });
  expect(await collect(image.rows())).toEqual(f.expected.rgba); await image.close(); await f.close();
});
it.each([32, 4096])("decodes %i rows through external storage with fixed admission and a slow consumer", async height => {
  const f = await open(new Uint8Array(12), cosDict());
  const width = 17, chunkBytes = 64; let size = 0, live = false, pending = 0, reads = 0;
  const fs = anonymousFileSystem({
    create() { live = true; return null; }, size: () => size,
    async write(_state, at, bytes) { expect(at).toBe(size); expect(pending).toBe(0); pending++; expect(bytes.buffer.byteLength).toBeLessThanOrEqual(chunkBytes); expect(bytes.every(n => n === 37)).toBe(true); await Promise.resolve(); size += bytes.length; pending--; },
    async read(_state, at, length) { reads++; expect(length).toBeLessThanOrEqual(chunkBytes); return new Uint8Array(Math.min(length, size - at)).fill(37); },
    async release() { live = false; }
  });
  dictSet(f.image.dict, "Width", cosNumber(width)); dictSet(f.image.dict, "Height", cosNumber(height));
  async function* contents() { const chunk = new Uint8Array(chunkBytes).fill(37); for (let at = 0; at < width * height * 3; at += chunkBytes) { expect(pending).toBe(0); yield chunk.subarray(0, Math.min(chunkBytes, width * height * 3 - at)); } }
  const image = await PdfRetainedDecodedImage.open(f.document, { ...f.image, contents }, { fs, directory: "/external" }, { chunkBytes, maxWorkingBytes: defaultStorageCacheBytes + 1024 });
  let count = 0;
  for await (const row of image.rows()) { expect(row.buffer.byteLength).toBe(width * 4); expect(row.every((n, i) => n === (i % 4 === 3 ? 255 : 37))).toBe(true); const before = reads; await Promise.resolve(); expect(reads).toBe(before); count++; }
  expect(count).toBe(height); expect(live).toBe(false); await image.close(); await f.close();
});
it("bounds recursive masks", async () => {
  const f = await open(new Uint8Array(12), cosDict(), (doc, dict) => {
    const mask = cosStream(cosDict({ Width: cosNumber(2), Height: cosNumber(2), ColorSpace: cosName("DeviceGray") }), new Uint8Array(4));
    const reference = doc.cos.allocateObject(mask); dictSet(mask.dict, "SMask", reference); dictSet(dict, "SMask", reference);
  }, "", false);
  const baseline = await readFuseDirectory(f.storage.fs,"/scratch");
  await expect(PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { maxDepth: 3 })).rejects.toThrow("depth limit");
  expect(await readFuseDirectory(f.storage.fs,"/scratch")).toEqual(baseline); await f.close();
});
it("admits transport codec and predictor state before decoding", async () => {
  const { encodeFlate } = await import("../cos/filters.js");
  const f = await open(encodeFlate(new Uint8Array(12)), cosDict({ Filter: cosName("FlateDecode") }));
  await expect(PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { chunkBytes: 64, maxWorkingBytes: 1024 })).rejects.toThrow("working byte limit");
  await f.close();
});
it("propagates retained backend parse errors through native transport recovery", async () => {
  const { encodeAsciiHex } = await import("../cos/filters.js"); const { PdfError } = await import("../errors.js");
  const f = await open(encodeAsciiHex(fixture("jpeg-RGB-0-0-17.jpg")), cosDict({ Filter: cosArray([cosName("ASCIIHexDecode"), cosName("DCTDecode")]) }));
  const failure = new PdfError("E_PARSE", "retained read failure"); const stage = PdfFileSource.fromStream.bind(PdfFileSource);
  const spy = vi.spyOn(PdfFileSource, "fromStream").mockImplementation(async (...args) => { const source = await stage(...args); vi.spyOn(source, "read").mockRejectedValue(failure); return source; });
  await expect(PdfRetainedDecodedImage.open(f.document, f.image, f.storage)).rejects.toBe(failure); spy.mockRestore(); await f.close();
});
it("decodes CCITT packed sample rows through the combined owner", async () => {
  const f = await open(new Uint8Array([0xff]), cosDict({ Filter: cosName("CCITTFaxDecode"), ColorSpace: cosName("DeviceGray"), Width: cosNumber(8), Height: cosNumber(2), BitsPerComponent: cosNumber(1), DecodeParms: cosDict({ K: cosNumber(-1), Columns: cosNumber(8), Rows: cosNumber(2) }) }));
  const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { chunkBytes: 3 });
  expect(await collect(image.rows())).toEqual(f.expected.rgba); await image.close(); await f.close();
});
it.each([false, true])("applies Decode polarity to optional-EOL Group 3 images (inverted=%s)", async inverted => {
  const f = await open(Uint8Array.of(0, 0x1b, 0x60), cosDict({
    Filter: cosName("CCITTFaxDecode"), ColorSpace: cosName("DeviceGray"),
    Width: cosNumber(8), Height: cosNumber(1), BitsPerComponent: cosNumber(1),
    Decode: cosArray((inverted ? [1, 0] : [0, 1]).map(value => cosNumber(value))),
    DecodeParms: cosDict({ Columns: cosNumber(8), Rows: cosNumber(1) }),
  }));
  try {
    const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { chunkBytes: 3 });
    try {
      const expected = Uint8Array.from({ length: 8 * 4 }, (_, i) => {
        if (i % 4 === 3) return 255;
        const pixel = Math.floor(i / 4);
        const black = pixel >= 4;
        return black === inverted ? 255 : 0;
      });
      expect(f.expected.rgba).toEqual(expected);
      expect(await collect(image.rows())).toEqual(expected);
    } finally { await image.close(); }
  } finally { await f.close(); }
});
it.each([false, true])("validates CCITT without staging decoded samples (encrypted wrapper=%s)", async encrypted => {
  const { encodeAsciiHex } = await import("../cos/filters.js");
  // Group 4 vertical-zero codes, one white row per bit: 475,200 decoded bytes.
  const bytes = new Uint8Array(275).fill(255);
  const parms = cosDict({ K: cosNumber(-1), Columns: cosNumber(1728), Rows: cosNumber(2200) });
  const f = await open(encrypted ? encodeAsciiHex(bytes) : bytes, cosDict({
    Filter: encrypted ? cosArray([cosName("ASCIIHexDecode"), cosName("CCITTFaxDecode")]) : cosName("CCITTFaxDecode"),
    ColorSpace: cosName("DeviceGray"), Width: cosNumber(1728), Height: cosNumber(2200), BitsPerComponent: cosNumber(1),
    DecodeParms: encrypted ? cosArray([cosDict(), parms]) : parms,
  }), undefined, encrypted ? "secret" : "", false);
  const baseline = await readFuseDirectory(f.storage.fs, "/scratch");
  const write = vi.spyOn(f.storage.fs, "write");
  try {
    const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage);
    try {
      expect(await collect(image.nativeContents())).toEqual(bytes);
      const rows = image.rows();
      expect((await rows.next()).value).toEqual(new Uint8Array(1728 * 4).fill(255));
      await rows.return();
      expect(write.mock.calls.reduce((sum, call) => sum + call[3].length, 0)).toBe(encrypted ? encodeAsciiHex(bytes).length + bytes.length : bytes.length);
    } finally { await image.close(); }
    expect(await readFuseDirectory(f.storage.fs, "/scratch")).toEqual(baseline);
    await expect(PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { maxStagingBytes: 475_200 })).rejects.toThrow("staging");
    expect(await readFuseDirectory(f.storage.fs, "/scratch")).toEqual(baseline);
  } finally { write.mockRestore(); await f.close(); }
});
it.each(["cancel", "read"])("cleans validated CCITT replay after a %s failure", async mode => {
  const f = await open(new Uint8Array([255]), cosDict({
    Filter: cosName("CCITTFaxDecode"), ColorSpace: cosName("DeviceGray"), Width: cosNumber(8), Height: cosNumber(2), BitsPerComponent: cosNumber(1),
    DecodeParms: cosDict({ K: cosNumber(-1), Columns: cosNumber(8), Rows: cosNumber(2) }),
  }));
  const baseline = await readFuseDirectory(f.storage.fs, "/scratch");
  const controller = new AbortController(), failure = new Error("stop fax replay");
  const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { signal: controller.signal, chunkBytes: 1 });
  const rows = image.rows();
  const read = mode === "read" ? vi.spyOn(PdfFileSource.prototype, "read").mockRejectedValue(failure) : undefined;
  try {
    if (mode === "cancel") { await rows.next(); controller.abort(failure); }
    await expect(rows.next()).rejects.toBe(failure);
    expect(await readFuseDirectory(f.storage.fs, "/scratch")).toEqual(baseline);
    await expect(collect(image.nativeContents())).rejects.toThrow("closed");
  } finally { read?.mockRestore(); await image.close(); await f.close(); }
});
it.each(["CalRGB", "Lab", "Separation"])("preserves combined %s color resolution and conversion", async name => {
  const space = name === "Separation" ? cosArray([cosName(name), cosName("Spot"), cosName("DeviceRGB"), cosDict({ FunctionType: cosNumber(2), C0: cosArray([0,0,0].map(n => cosNumber(n))), C1: cosArray([1,0.5,0.2].map(n => cosNumber(n))), N: cosNumber(1) })]) : cosArray([cosName(name), cosDict()]);
  const f = await open(new Uint8Array([10,20,30,40,50,60,70,80,90,100,110,120]), cosDict({ ColorSpace: space }));
  const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { chunkBytes: 3 });
  expect(await collect(image.rows())).toEqual(f.expected.rgba); await image.close(); await f.close();
});
it("retains native payloads independently of decoded sample rows", async () => {
  const { encodeAsciiHex } = await import("../cos/filters.js");
  const bytes = new Uint8Array([0xff]);
  const f = await open(encodeAsciiHex(bytes), cosDict({ Filter: cosArray([cosName("ASCIIHexDecode"), cosName("CCITTFaxDecode")]), ColorSpace: cosName("DeviceGray"), Width: cosNumber(8), Height: cosNumber(2), BitsPerComponent: cosNumber(1), DecodeParms: cosArray([cosDict(), cosDict({ K: cosNumber(-1), Columns: cosNumber(8), Rows: cosNumber(2) })]) }));
  const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { chunkBytes: 3 });
  expect(image.nativeByteLength).toBe(1); expect(await collect(image.nativeContents())).toEqual(bytes);
  expect(await collect(image.rows())).toEqual(f.expected.rgba);
  await expect(collect(image.nativeContents())).rejects.toThrow("closed"); await image.close(); await f.close();
});

it("reports image allocation to a containing owner before payload reads", async () => {
  const f = await open(new Uint8Array(12).fill(37), cosDict()); const before = await readFuseDirectory(f.storage.fs,"/scratch");
  const contents = vi.spyOn(f.image, "contents"); const rejection = { rejected: true };
  await expect(PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { onAllocation() { throw rejection; } })).rejects.toBe(rejection);
  expect(contents).not.toHaveBeenCalled(); expect(await readFuseDirectory(f.storage.fs,"/scratch")).toEqual(before); await f.close();
});

it.each(['jpeg','jpx','jbig2'])('charges %s codec staging and cleans it on early return, cancellation and output failure',async kind=>{
 const {encodeJpeg}=await import('../render/raster.js');let width=129,height=129;
 const bytes=kind==='jpeg'?encodeJpeg({width,height,data:new Uint8Array(width*height*4).fill(123)}):fixture(kind==='jbig2'?'jbig2-generic-stream.bin':'rgb-tiled.jp2');
 if(kind==='jbig2'){width=64;height=32;}
 if(kind==='jpx'){const {JpxImage}=await import('../vendor/pdfjs-image-decoders.mjs');const image=new JpxImage();image.parse(bytes);width=image.width;height=image.height;}
 const f=await open(bytes,cosDict({Filter:cosName(kind==='jpeg'?'DCTDecode':kind==='jpx'?'JPXDecode':'JBIG2Decode'),Width:cosNumber(width),Height:cosNumber(height),...(kind==='jbig2'?{ColorSpace:cosName('DeviceGray')}:{})}));const baseline=await readFuseDirectory(f.storage.fs,'/scratch');
 try{
  await expect(PdfRetainedDecodedImage.open(f.document,f.image,f.storage,{maxStagingBytes:bytes.length+1})).rejects.toThrow('staging');expect(await readFuseDirectory(f.storage.fs,'/scratch')).toEqual(baseline);
  const image=await PdfRetainedDecodedImage.open(f.document,f.image,f.storage),rows=image.rows();await rows.next();await rows.return();await image.close();expect(await readFuseDirectory(f.storage.fs,'/scratch')).toEqual(baseline);
  const controller=new AbortController(),failure=new Error('cancel rows'),cancelled=await PdfRetainedDecodedImage.open(f.document,f.image,f.storage,{signal:controller.signal}),output=cancelled.rows();await output.next();controller.abort(failure);await expect(output.next()).rejects.toBe(failure);await cancelled.close();expect(await readFuseDirectory(f.storage.fs,'/scratch')).toEqual(baseline);
  const failed=await PdfRetainedDecodedImage.open(f.document,f.image,f.storage),sinkFailure=new Error('sink');await expect((async()=>{for await(const ignored of failed.rows()){void ignored;throw sinkFailure;}})()).rejects.toBe(sinkFailure);await failed.close();expect(await readFuseDirectory(f.storage.fs,'/scratch')).toEqual(baseline);
 }finally{await f.close();}
});

it.each([1, 2, 4, 8])("applies Indexed %i-bit color keys to original padded samples before Decode", async bits => {
  const row = Math.ceil(3 * bits / 8), samples = new Uint8Array(row * 2);
  for (const [i, value] of [0, 1, 0, 1, 0, 1].entries()) {
    const bit = (i % 3) * bits;
    samples[Math.floor(i / 3) * row + (bit >> 3)]! |= value << (8 - bits - bit % 8);
  }
  const f = await open(samples, cosDict({ Width: cosNumber(3), BitsPerComponent: cosNumber(bits),
    ColorSpace: cosArray([cosName("Indexed"), cosName("DeviceRGB"), cosNumber(1), cosString(new Uint8Array([255, 0, 0, 0, 0, 255]))]),
    Mask: cosArray([cosNumber(1), cosNumber(1)]), Decode: cosArray([cosNumber(1), cosNumber(0)]),
  }));
  const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { chunkBytes: 1 });
  const actual = await collect(image.rows());
  expect(actual).toEqual(f.expected.rgba);
  expect([actual[3], actual[7], actual[11], actual[15], actual[19], actual[23]]).toEqual([255, 0, 255, 0, 255, 0]);
  expect([...actual.slice(0, 4)]).toEqual([0, 0, 255, 255]);
  await image.close(); await f.close();
});

it.each([
  ["name", cosName("Bogus")],
  ["empty", cosArray([])],
  ["type", cosArray([cosNumber(0), cosName("Bogus")])],
  ["extra-type", cosArray([cosNumber(0), cosNumber(255), cosName("Bogus"), cosName("Bogus")])],
] as const)("rejects malformed Indexed Decode %s in buffered and retained readers", async (_name, decode) => {
  const bytes = new Uint8Array([0, 1, 1, 0]);
  const entries = cosDict({
    ColorSpace: cosArray([cosName("Indexed"), cosName("DeviceRGB"), cosNumber(1), cosString(new Uint8Array([255, 0, 0, 0, 0, 255]))]),
    Decode: decode,
  });
  await expect(open(bytes, entries)).rejects.toThrow("Invalid image Decode");
  const f = await open(bytes, entries, undefined, "", false);
  const baseline = await readFuseDirectory(f.storage.fs,"/scratch");
  try {
    await expect(PdfRetainedDecodedImage.open(f.document, f.image, f.storage)).rejects.toThrow("Invalid image Decode");
    expect(await readFuseDirectory(f.storage.fs,"/scratch")).toEqual(baseline);
  } finally { await f.close(); }
});

it.each([false, true])("uses default Indexed Decode for a null dictionary value, indirect=%s", async indirect => {
  const f = await open(new Uint8Array([0, 1, 1, 0]), cosDict({
    ColorSpace: cosArray([cosName("Indexed"), cosName("DeviceRGB"), cosNumber(1), cosString(new Uint8Array([255, 0, 0, 0, 0, 255]))]),
    Decode: { kind: "null" },
  }), indirect ? (doc, dict) => { dictSet(dict, "Decode", doc.cos.allocateObject({ kind: "null" })); } : undefined);
  const expected = new Uint8Array([255,0,0,255,0,0,255,255,0,0,255,255,255,0,0,255]);
  expect(f.expected.rgba).toEqual(expected);
  const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage);
  try { expect(await collect(image.rows())).toEqual(expected); }
  finally { await image.close(); await f.close(); }
});

for (const decode of [[0, 1], [1, 0], [0.25, 0.75], [1.5, -0.5]]) {
  it(`maps JBIG2 Decode ${decode} like independent raw one-bit samples before masks`, async () => {
    const { decodePng } = await import("../index.js");
    const source = decodePng(fixture("jbig2-source.png"));
    const raw = new Uint8Array(64 * 32 / 8);
    for (let p = 0; p < 64 * 32; p++) if (source.data[p * 4]) raw[p >> 3]! |= 128 >> (p % 8);
    const dict = cosDict({ Width: cosNumber(64), Height: cosNumber(32), BitsPerComponent: cosNumber(1), ColorSpace: cosName("DeviceGray"), Decode: cosArray(decode.map(value => cosNumber(value))) });
    const mask = (doc: PdfDocument, dict: PdfCosDict) => dictSet(dict, "SMask", doc.cos.allocateObject(cosStream(cosDict({ Width: cosNumber(1), Height: cosNumber(1), BitsPerComponent: cosNumber(8), ColorSpace: cosName("DeviceGray"), Matte: cosArray([cosNumber(0.25)]) }), new Uint8Array([128]))));
    const reference = await open(raw, dict, mask);
    dictSet(dict, "Filter", cosName("JBIG2Decode"));
    const f = await open(fixture("jbig2-generic-stream.bin"), dict, mask);
    const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { chunkBytes: 31 });
    try {
      expect(f.expected.rgba).toEqual(reference.expected.rgba);
      expect(await collect(image.nativeContents())).toEqual(fixture("jbig2-generic-stream.bin"));
      expect(await collect(image.rows())).toEqual(reference.expected.rgba);
    } finally { await image.close(); await f.close(); await reference.close(); }
  });
}

it.each([[1, 0], [0.25, 0.75]])("maps wrapped JBIG2 global-symbol samples with Decode %s,%s", async (low, high) => {
  const { createHash } = await import("node:crypto");
  const { decodeJbig2ToRgba } = await import("./images.js");
  const { encodeAsciiHex } = await import("../cos/filters.js");
  const bytes = fixture("jbig2-symbols.0000"), globals = fixture("jbig2-symbols.sym");
  const independent = decodeJbig2ToRgba(bytes, 64, 32, globals);
  // The independent PyMuPDF reference for this lossy symbol fixture.
  expect(createHash("sha256").update(independent).digest("hex")).toBe("2f6fdd7e5b7bf087b4c8511e64986052aa0cbd4f267346c39906e27bc99d21ce");
  for (let p = 0; p < independent.length; p += 4) {
    const gray = Math.round(255 * (independent[p] === 0 ? low : high));
    independent[p] = independent[p + 1] = independent[p + 2] = gray;
  }
  const f = await open(encodeAsciiHex(bytes), cosDict({ Width: cosNumber(64), Height: cosNumber(32), BitsPerComponent: cosNumber(1), ColorSpace: cosName("DeviceGray"), Decode: cosArray([cosNumber(low), cosNumber(high)]), Filter: cosArray([cosName("ASCIIHexDecode"), cosName("JBIG2Decode")]) }), (doc, dict) => {
    dictSet(dict, "DecodeParms", cosArray([{ kind: "null" }, cosDict({ JBIG2Globals: doc.cos.allocateObject(cosStream(globals)) })]));
  });
  const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage);
  try {
    expect(f.expected.rgba).toEqual(independent);
    expect(await collect(image.nativeContents())).toEqual(bytes);
    expect(await collect(image.nativeContents("globals"))).toEqual(globals);
    expect(await collect(image.rows())).toEqual(independent);
  } finally { await image.close(); await f.close(); }
});

for (const name of ["jbig2-generic-stream.bin", "jbig2-mmr-stream.bin", "jbig2-symbols.0000"]) {
  for (const inverted of [false, true]) it(`paints ${name} stencils with caller alpha once (inverted=${inverted})`, async () => {
    const { decodeJbig2ToRgba } = await import("./images.js");
    const bytes = fixture(name), globals = name.includes("symbols") ? fixture("jbig2-symbols.sym") : undefined;
    const gray = decodeJbig2ToRgba(bytes, 64, 32, globals);
    const raw = new Uint8Array(256);
    for (let p = 0; p < 2048; p++) if (gray[p * 4]) raw[p >> 3]! |= 128 >> (p % 8);
    const dict = cosDict({ Width: cosNumber(64), Height: cosNumber(32), BitsPerComponent: cosNumber(1), ImageMask: { kind: "boolean", value: true }, Decode: cosArray([cosNumber(inverted ? 1 : 0), cosNumber(inverted ? 0 : 1)]) });
    const doc = PdfDocument.create();
    const fillColor = { r: 0.9, g: 0.2, b: 0.3, alpha: 0.5 };
    const expected = decodeXObjectImageToRgba(doc.cos, cosStream(dict, raw), undefined, fillColor).rgba;
    expect(expected.some((value, i) => i % 4 === 3 && value === 128)).toBe(true);
    expect(expected.some((value, i) => i % 4 === 3 && value === 0)).toBe(true);
    dictSet(dict, "Filter", cosName("JBIG2Decode"));
    if (globals) dictSet(dict, "DecodeParms", cosDict({ JBIG2Globals: cosStream(globals) }));
    expect(decodeXObjectImageToRgba(doc.cos, cosStream(dict, bytes), undefined, fillColor).rgba).toEqual(expected);
    const f = await open(bytes, dict, (document, entries) => {
      if (globals) dictSet(entries, "DecodeParms", cosDict({ JBIG2Globals: document.cos.allocateObject(cosStream(globals)) }));
    });
    const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { fillColor });
    try {
      expect(await collect(image.nativeContents())).toEqual(bytes);
      if (globals) expect(await collect(image.nativeContents("globals"))).toEqual(globals);
      expect(await collect(image.rows())).toEqual(expected);
    } finally { await image.close(); await f.close(); }
  });
}

it.each(["SMask", "Mask"])("preserves a higher-resolution %s in both decoders", async key => {
  const alpha = [0, 255, 0, 255, 255, 0, 255, 0, 0, 255, 255, 0];
  const f = await open(new Uint8Array([20, 60, 100]), cosDict({ Width: cosNumber(1), Height: cosNumber(1) }), (doc, dict) => {
    dictSet(dict, key, doc.cos.allocateObject(cosStream(cosDict({ Width: cosNumber(4), Height: cosNumber(3), BitsPerComponent: cosNumber(8), ColorSpace: cosName("DeviceGray") }), new Uint8Array(alpha))));
  });
  const expected = new Uint8Array(alpha.flatMap(a => [20, 60, 100, key === "Mask" ? 255 - a : a]));
  const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage);
  try {
    expect([image.width, image.height]).toEqual([4, 3]);
    expect(await collect(image.rows())).toEqual(expected);
    expect([f.expected.width, f.expected.height]).toEqual([4, 3]);
    expect(f.expected.rgba).toEqual(expected);
  } finally { await image.close(); await f.close(); }
});

it.each([[1, 1], [4, 3], [4, 1], [1, 3]])("unmattes expanded and equal-size soft masks over %sx%s color samples", async (width, height) => {
  const alpha = [0, 128, 255, 128, 255, 0, 128, 255, 0, 128, 255, 0];
  const f = await open(new Uint8Array(width * height * 3).fill(192), cosDict({ Width: cosNumber(width), Height: cosNumber(height) }), (doc, dict) => {
    dictSet(dict, "SMask", doc.cos.allocateObject(cosStream(cosDict({ Width: cosNumber(4), Height: cosNumber(3), BitsPerComponent: cosNumber(8), ColorSpace: cosName("DeviceGray"), Matte: cosArray([1, 1, 1].map(value => cosNumber(value))) }), new Uint8Array(alpha))));
  });
  const expected = new Uint8Array(alpha.flatMap(a => { const c = a === 128 ? 129 : 192; return [c, c, c, a]; }));
  const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage);
  try {
    expect([image.width, image.height]).toEqual([4, 3]);
    expect(await collect(image.rows())).toEqual(expected);
    expect(f.expected.rgba).toEqual(expected);
  } finally { await image.close(); await f.close(); }
});

it("admits the combined mask dimensions before allocating output and cleans staging on rejection", async () => {
  const f = await open(new Uint8Array(12).fill(60), cosDict({ Width: cosNumber(4), Height: cosNumber(1) }), (doc, dict) => {
    dictSet(dict, "SMask", doc.cos.allocateObject(cosStream(cosDict({ Width: cosNumber(1), Height: cosNumber(4), BitsPerComponent: cosNumber(8), ColorSpace: cosName("DeviceGray") }), new Uint8Array([0, 128, 255, 0]))));
  });
  const baseline = await readFuseDirectory(f.storage.fs,"/scratch");
  try {
    await expect(PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { maxOutputBytes: 63 })).rejects.toThrow("output byte limit");
    expect(await readFuseDirectory(f.storage.fs,"/scratch")).toEqual(baseline);
    const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { applyMasks: false, maxOutputBytes: 16 });
    try { expect([image.width, image.height]).toEqual([4, 1]); expect((await collect(image.rows())).length).toBe(16); }
    finally { await image.close(); }
  } finally { await f.close(); }
});

it("defers JPX pixels while preserving native bytes, row decoding, limits and cancellation", async () => {
  const bytes = fixture("rgb-lossless.jp2");
  const f = await open(bytes, cosDict({ Filter: cosName("JPXDecode") }));
  const options = { deferJpxPixels: true, applyMasks: false };
  const baseline = await readFuseDirectory(f.storage.fs,"/scratch");
  await expect(PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { ...options, maxOutputBytes: 191 })).rejects.toThrow("limit");
  await expect(PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { ...options, maxStagingBytes: bytes.length - 1 })).rejects.toThrow("limit");
  expect(await readFuseDirectory(f.storage.fs,"/scratch")).toEqual(baseline);
  const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, options);
  expect(await collect(image.nativeContents())).toEqual(bytes);
  expect(await collect(image.rows())).toEqual(f.expected.rgba);
  await image.close();
  const controller = new AbortController();
  const cancelled = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { ...options, signal: controller.signal });
  controller.abort(new Error("cancel native JPX"));
  await expect(collect(cancelled.nativeContents())).rejects.toThrow("cancel native JPX");
  await cancelled.close();
  expect(await readFuseDirectory(f.storage.fs,"/scratch")).toEqual(baseline);
  await f.close();
});

it.each([false, true])("preserves embedded alpha in deferred JPX metadata and rows (explicit color=%s)", async explicit => {
  const bytes = fixture("jpx-alpha/jpx-alpha.jp2");
  const f = await open(bytes, cosDict({ Filter: cosName("JPXDecode"), SMaskInData: cosNumber(1) }), (_doc, dict) => {
    if (!explicit) dictDelete(dict, "ColorSpace");
  }, "", false);
  try {
    const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { deferJpxPixels: true, applyMasks: false });
    try {
      expect(image.color).toMatchObject({ colorSpace: "rgb", components: 3 });
      expect(await collect(image.nativeContents())).toEqual(bytes);
      const rgba = await collect(image.rows());
      const expected = Uint8Array.from({ length: 193 * 129 * 4 }, (_, at) => {
        const x = Math.floor(at / 4) % 193, y = Math.floor(at / (193 * 4));
        return [(x * 13 + y * 3) % 256, (x * 5 + y * 17) % 256, (x * 7 + y * 11) % 256, Math.floor(x * 255 / 192)][at % 4]!;
      });
      expect(rgba).toEqual(expected);
    } finally { await image.close(); }
  } finally { await f.close(); }
});

it("keeps explicit Flate output, working and actual decoded-size admission", async () => {
  const { encodeFlate } = await import("../cos/filters.js");
  // The payload deliberately exceeds the declared image plane: the quota must
  // count actual decoded bytes, not infer their size from Width and Height.
  const bytes = encodeFlate(new Uint8Array(8192));
  const f = await open(bytes, cosDict({ Filter: cosName("FlateDecode") }));
  const baseline = await readFuseDirectory(f.storage.fs, "/scratch");
  try {
    for (const limits of [{ maxOutputBytes: 15 }, { maxWorkingBytes: 1024 }, { maxStagingBytes: 4096 }]) {
      await expect(PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { applyMasks: false, ...limits })).rejects.toMatchObject({ code: "E_LIMIT" });
      expect(await readFuseDirectory(f.storage.fs, "/scratch")).toEqual(baseline);
    }
    // Metadata fits, but row decoding must still admit the Flate decoder state.
    const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { applyMasks: false, maxWorkingBytes: defaultStorageCacheBytes + 32768 });
    await expect(collect(image.rows())).rejects.toThrow("working byte limit");
    await image.close();
    expect(await readFuseDirectory(f.storage.fs, "/scratch")).toEqual(baseline);
  } finally { await f.close(); }
});

it.each(["abort", "read"])("preserves deferred Flate %s failure and cleanup", async mode => {
  const { encodeFlate } = await import("../cos/filters.js");
  const { PdfError } = await import("../errors.js");
  const f = await open(encodeFlate(new Uint8Array(12)), cosDict({ Filter: cosName("FlateDecode") }));
  const baseline = await readFuseDirectory(f.storage.fs, "/scratch");
  const controller = new AbortController(), failure = new PdfError("E_PARSE", "image source failed");
  try {
    const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { applyMasks: false, signal: controller.signal });
    const read = vi.spyOn(PdfFileSource.prototype, "read");
    try {
      if (mode === "abort") controller.abort(failure);
      else read.mockRejectedValue(failure);
      await expect(collect(image.rows())).rejects.toBe(failure);
    } finally { read.mockRestore(); await image.close(); }
    expect(await readFuseDirectory(f.storage.fs, "/scratch")).toEqual(baseline);
    const failedContents = vi.spyOn(f.image, "contents").mockImplementation(async function* () { throw failure; yield new Uint8Array(); });
    try { await expect(PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { applyMasks: false })).rejects.toBe(failure); }
    finally { failedContents.mockRestore(); }
    expect(await readFuseDirectory(f.storage.fs, "/scratch")).toEqual(baseline);
  } finally { await f.close(); }
});

it("lists malformed Flate payload metadata and retains pixel recovery", async () => {
  const f = await open(new Uint8Array([0, 0, 32, 64, 128]), cosDict({ Filter: cosName("FlateDecode") }));
  try {
    const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { applyMasks: false });
    try {
      expect([image.width, image.height, image.bitsPerComponent, image.color.colorSpace]).toEqual([2, 2, 8, "rgb"]);
      expect(await collect(image.rows())).toEqual(f.expected.rgba);
    } finally { await image.close(); }
  } finally { await f.close(); }
});

it.each(["RGB-0-0-17", "RGB-1-0-17", "L-0-0-17", "L-1-0-17", "CMYK-0-0-17", "CMYK-1-0-17", "rgb-direct"])("defers JPEG %s coefficients and reuses its staged source for exact rows", async name => {
  const { PdfRetainedJpeg } = await import("./retained-jpeg.js");
  const bytes = fixture(`jpeg-${name}.jpg`);
  const f = await open(bytes, cosDict({ Filter: cosName("DCTDecode"), Width: cosNumber(17), Height: cosNumber(13),
    ColorSpace: cosName(name.startsWith("CMYK") ? "DeviceCMYK" : name.startsWith("L") ? "DeviceGray" : "DeviceRGB") }));
  const decoder = vi.spyOn(PdfRetainedJpeg, "open"), contents = vi.spyOn(f.image, "contents");
  try {
    const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { applyMasks: false, chunkBytes: 31 });
    try {
      expect(decoder).not.toHaveBeenCalled();
      expect(await collect(image.nativeContents())).toEqual(bytes);
      expect(await collect(image.rows())).toEqual(f.expected.rgba);
      expect(decoder).toHaveBeenCalledTimes(1); expect(contents).toHaveBeenCalledTimes(1);
    } finally { await image.close(); }
  } finally { decoder.mockRestore(); contents.mockRestore(); await f.close(); }
});

it.each([false, true])("defers encrypted wrapped JPEGs with PDF dimensions, Decode and ColorTransform intact (metadata=%s)", async metadataOnly => {
  const { encodeAsciiHex } = await import("../cos/filters.js");
  const bytes = fixture("jpeg-RGB-0-0-17.jpg");
  const f = await open(encodeAsciiHex(bytes), cosDict({
    Filter: cosArray([cosName("ASCIIHexDecode"), cosName("DCTDecode")]),
    DecodeParms: cosArray([cosDict(), cosDict({ ColorTransform: cosNumber(0) })]),
    Decode: cosArray([1, 0, 1, 0, 1, 0].map(value => cosNumber(value))),
  }), undefined, "secret");
  try {
    const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { applyMasks: false, metadataOnly });
    try {
      expect([image.width, image.height]).toEqual([2, 2]);
      expect(await collect(image.nativeContents())).toEqual(bytes);
      expect(await collect(image.rows())).toEqual(f.expected.rgba);
    } finally { await image.close(); }
  } finally { await f.close(); }
});

it("admits JPEG headers and retains working, staging and output limits for deferred rows", async () => {
  const bytes = fixture("jpeg-RGB-0-0-17.jpg"), f = await open(bytes, cosDict({ Filter: cosName("DCTDecode") }));
  const baseline = await readFuseDirectory(f.storage.fs, "/scratch");
  try {
    for (const limits of [{ maxOutputBytes: 17 * 13 * 4 - 1 }, { maxWorkingBytes: 1024 }, { maxStagingBytes: bytes.length - 1 }]) {
      await expect(PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { applyMasks: false, ...limits })).rejects.toMatchObject({ code: "E_LIMIT" });
      expect(await readFuseDirectory(f.storage.fs, "/scratch")).toEqual(baseline);
    }
    for (const limits of [{ maxWorkingBytes: defaultStorageCacheBytes + 65536 }, { maxStagingBytes: bytes.length }]) {
      const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { applyMasks: false, ...limits });
      try {
        expect(await collect(image.nativeContents())).toEqual(bytes);
        await expect(collect(image.rows())).rejects.toMatchObject({ code: "E_LIMIT" });
      } finally { await image.close(); }
      expect(await readFuseDirectory(f.storage.fs, "/scratch")).toEqual(baseline);
    }
  } finally { await f.close(); }
});

it.each(["header", "native", "pixels"])("cleans deferred JPEG %s read faults and cancellation", async phase => {
  const f = await open(fixture("jpeg-RGB-0-0-17.jpg"), cosDict({ Filter: cosName("DCTDecode") }));
  const baseline = await readFuseDirectory(f.storage.fs, "/scratch");
  const failure = new Error("JPEG source failed");
  try {
    for (const mode of ["read", "abort"]) {
      const controller = new AbortController();
      const image = phase === "header" ? undefined : await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { applyMasks: false, signal: controller.signal });
      const read = vi.spyOn(PdfFileSource.prototype, "read");
      try {
        if (mode === "read") read.mockRejectedValue(failure);
        else controller.abort(failure);
        await expect(phase === "header"
          ? PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { applyMasks: false, signal: controller.signal })
          : collect(phase === "native" ? image!.nativeContents() : image!.rows())).rejects.toBe(failure);
      } finally { read.mockRestore(); await image?.close(); }
      expect(await readFuseDirectory(f.storage.fs, "/scratch")).toEqual(baseline);
    }
  } finally { await f.close(); }
});

it.each([false, true])("keeps full JPEG table validation on the deferred pixel path (metadata=%s)", async metadataOnly => {
  const bytes = fixture("jpeg-RGB-0-0-17.jpg");
  const table = Buffer.from(bytes).indexOf(Uint8Array.of(0xff, 0xdb));
  expect(table).toBeGreaterThan(0); bytes[table + 4] = 0xf0;
  const f = await open(bytes, cosDict({ Filter: cosName("DCTDecode") }), undefined, "", false);
  try {
    const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { applyMasks: false, metadataOnly });
    try {
      expect(await collect(image.nativeContents())).toEqual(bytes);
      await expect(collect(image.rows())).rejects.toThrow("DQT");
    } finally { await image.close(); }
  } finally { await f.close(); }
});

it.each([false, true])("preserves JPEG malformed-comment recovery and rejects truncated frames without leaking staging (metadata=%s)", async metadataOnly => {
  const original = fixture("jpeg-RGB-0-0-17.jpg"), bytes = new Uint8Array(original.length + 100);
  bytes.set([255, 216, 255, 254, 0, 4]); bytes.set(original.subarray(2), 102);
  const recovered = await open(bytes, cosDict({ Filter: cosName("DCTDecode") }));
  try {
    const image = await PdfRetainedDecodedImage.open(recovered.document, recovered.image, recovered.storage, { applyMasks: false, metadataOnly });
    try { expect(await collect(image.rows())).toEqual(recovered.expected.rgba); }
    finally { await image.close(); }
  } finally { await recovered.close(); }
  const truncated = await open(original.subarray(0, 20), cosDict({ Filter: cosName("DCTDecode") }), undefined, "", false);
  try { await expect(PdfRetainedDecodedImage.open(truncated.document, truncated.image, truncated.storage, { applyMasks: false, metadataOnly })).rejects.toThrow(); }
  finally { await truncated.close(); }
});

it.each(["", "secret"])("does not retain external Flate metadata sources (password=%s)", async password => {
  const { encodeFlate } = await import("../cos/filters.js");
  const f = await open(encodeFlate(new Uint8Array(12).fill(37)), cosDict({ Filter: cosName("FlateDecode") }), undefined, password);
  const staged = vi.spyOn(PdfFileSource, "fromStream");
  try {
    const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { metadataOnly: true, applyMasks: false });
    expect([image.width, image.height, image.color.colorSpace]).toEqual([2, 2, "rgb"]);
    expect(staged).not.toHaveBeenCalled();
    expect(await collect(image.rows())).toEqual(f.expected.rgba);
    expect(staged).toHaveBeenCalledTimes(1);
    await image.close();
  } finally { staged.mockRestore(); await f.close(); }
});

it.each(["read", "abort", "empty-abort"])("propagates metadata source %s without staging", async mode => {
  const { encodeFlate } = await import("../cos/filters.js");
  const f = await open(encodeFlate(new Uint8Array(12)), cosDict({ Filter: cosName("FlateDecode") }));
  const failure = new Error("source failure"), controller = new AbortController();
  const contents = vi.spyOn(f.image, "contents").mockImplementation(async function* () {
    if (mode === "read") throw failure;
    controller.abort(failure);
    if (mode !== "empty-abort") yield new Uint8Array(12);
  });
  const staged = vi.spyOn(PdfFileSource, "fromStream");
  try {
    await expect(PdfRetainedDecodedImage.open(f.document, f.image, f.storage, {
      metadataOnly: true, applyMasks: false, signal: controller.signal,
    })).rejects.toBe(failure);
    expect(staged).not.toHaveBeenCalled();
  } finally { contents.mockRestore(); staged.mockRestore(); await f.close(); }
});

it.each([16, 4096])("keeps finite metadata staging admission (%s bytes)", async maxStagingBytes => {
  const { encodeFlate } = await import("../cos/filters.js");
  const f = await open(encodeFlate(new Uint8Array(8192)), cosDict({ Filter: cosName("FlateDecode") }));
  try {
    await expect(PdfRetainedDecodedImage.open(f.document, f.image, f.storage, {
      metadataOnly: true, applyMasks: false, maxStagingBytes,
    })).rejects.toMatchObject({ code: "E_LIMIT" });
  } finally { await f.close(); }
});

it.each(["RGB-0-0-17", "RGB-1-0-17", "L-0-0-17", "L-1-0-17", "CMYK-0-0-17", "CMYK-1-0-17"])("lists external JPEG %s without staging, then retains exact native bytes and pixels", async name => {
  const bytes = fixture(`jpeg-${name}.jpg`);
  const f = await open(bytes, cosDict({ Filter: cosName("DCTDecode"),
    ColorSpace: cosName(name.startsWith("CMYK") ? "DeviceCMYK" : name.startsWith("L") ? "DeviceGray" : "DeviceRGB") }));
  const staged = vi.spyOn(PdfFileSource, "fromStream");
  try {
    const image = await PdfRetainedDecodedImage.open(f.document, f.image, f.storage, { metadataOnly: true, applyMasks: false });
    try {
      expect([image.width, image.height, image.bitsPerComponent, image.nativeByteLength]).toEqual([2, 2, 8, bytes.length]);
      expect(staged).not.toHaveBeenCalled();
      expect(await collect(image.nativeContents())).toEqual(bytes);
      expect(await collect(image.rows())).toEqual(f.expected.rgba);
      expect(staged).toHaveBeenCalledTimes(1);
    } finally { await image.close(); }
  } finally { staged.mockRestore(); await f.close(); }
});

it.each(["", "secret"])("inspects long JPEG headers with bounded shared memory (password=%s)", async password => {
  const { PdfMemoryBudget } = await import("../memory-budget.js");
  const original = fixture("jpeg-RGB-0-0-17.jpg"), bytes = new Uint8Array(original.length + 65537);
  bytes.set([255, 216, 255, 225, 255, 255]); bytes.set(original.subarray(2), 65539);
  const f = await open(bytes, cosDict({ Filter: cosName("DCTDecode") }), undefined, password);
  const memoryBudget = new PdfMemoryBudget(256), staged = vi.spyOn(PdfFileSource, "fromStream");
  try {
    const image = await PdfRetainedDecodedImage.open(f.document, f.image, { ...f.storage, memoryBudget }, {
      metadataOnly: true, applyMasks: false, maxWorkingBytes: 1024, maxStagingBytes: bytes.length,
    });
    expect(image.nativeByteLength).toBe(bytes.length);
    expect(staged).not.toHaveBeenCalled(); expect(memoryBudget.liveBytes).toBe(0);
    await image.close();
  } finally { staged.mockRestore(); memoryBudget.close(); await f.close(); }
});

it.each(["staging", "working", "shared", "parent", "output", "late-read", "abort", "empty-abort"])("cleans JPEG metadata admission after %s failure", async mode => {
  const { PdfMemoryBudget } = await import("../memory-budget.js");
  const bytes = fixture("jpeg-RGB-0-0-17.jpg");
  const f = await open(bytes, cosDict({ Filter: cosName("DCTDecode") }));
  const memoryBudget = new PdfMemoryBudget(mode === "shared" ? 255 : 4096);
  const controller = new AbortController(), failure = new Error("JPEG source unavailable");
  const contents = vi.spyOn(f.image, "contents").mockImplementation(async function* () {
    if (mode !== "empty-abort") yield bytes;
    if (mode === "late-read") throw failure;
    if (mode === "abort" || mode === "empty-abort") controller.abort(failure);
  });
  const staged = vi.spyOn(PdfFileSource, "fromStream");
  try {
    const result = PdfRetainedDecodedImage.open(f.document, f.image, { ...f.storage, memoryBudget }, {
      metadataOnly: true, applyMasks: false, signal: controller.signal,
      ...(mode === "staging" ? { maxStagingBytes: bytes.length - 1 } : {}),
      ...(mode === "working" ? { maxWorkingBytes: 255 } : {}),
      ...(mode === "output" ? { maxOutputBytes: 17 * 13 * 4 - 1 } : {}),
      ...(mode === "parent" ? { onAllocation() { throw failure; } } : {}),
    });
    if (["late-read", "abort", "empty-abort", "parent"].includes(mode)) await expect(result).rejects.toBe(failure);
    else await expect(result).rejects.toMatchObject({ code: "E_LIMIT" });
    expect(memoryBudget.liveBytes).toBe(0); expect(staged).not.toHaveBeenCalled();
  } finally { contents.mockRestore(); staged.mockRestore(); memoryBudget.close(); await f.close(); }
});
