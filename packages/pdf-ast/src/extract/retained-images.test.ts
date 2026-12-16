import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { anonymousFileSystem, trackAnonymousFiles } from "../../testing/fuse.js";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosArray, cosDict, cosName, cosNumber, cosRef, cosStream, dictGet, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { walkRetainedImages } from "./retained-images.js";

const bytes = (s: string) => new TextEncoder().encode(s);
async function fixture(content: string, amend?: (doc: PdfDocument) => void, backed = false) {
  const original = PdfDocument.create(); const page = original.addPage();
  const image = original.cos.allocateObject(cosStream(cosDict({ Subtype: cosName("Image"), Width: cosNumber(2), Height: cosNumber(1), Filter: cosArray([cosName("ASCIIHexDecode"), cosName("DCTDecode")]) }), bytes("FFD81117FFD9>")));
  const mask = original.cos.allocateObject(cosStream(cosDict({ Subtype: cosName("Image"), Width: cosNumber(2), Height: cosNumber(1) }), new Uint8Array([0, 255])));
  const imageObject = original.cos.resolve(image)!; if (imageObject.kind === "stream") dictSet(imageObject.dict, "SMask", mask);
  const form = original.cos.allocateObject(cosStream(cosDict({ Subtype: cosName("Form"), Matrix: cosArray([2, 0, 0, 3, 0, 0].map(n => cosNumber(n))) }), bytes("/I Do /Cycle Do")));
  const formObject = original.cos.resolve(form)!; if (formObject.kind === "stream") dictSet(formObject.dict, "Resources", cosDict({ XObject: cosDict({ I: image, Cycle: form }) }));
  dictSet(page.pageDict, "Resources", cosDict({ XObject: cosDict({ I: image, M: mask, F: form }) }));
  dictSet(page.pageDict, "Contents", original.cos.allocateObject(cosStream(cosDict(), bytes(content))));
  amend?.(original);
  if (backed) {
    const resources = original.cos.resolveDict(dictGet(page.pageDict,"Resources"))!;
    for (const key of ["Font","XObject","Pattern","ExtGState"]) {
      const map = dictGet(resources,key);
      if (map) dictSet(resources,key,original.cos.allocateObject(map));
    }
    dictSet(page.pageDict,"Resources",original.cos.allocateObject(resources));
  }
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const live = trackAnonymousFiles(fs); await writeFuseFile(fs, "/input", original.save());
  const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 64, cacheBytes: 128 });
  const backing = new PagedStorage({fs:fs,cwd:"/scratch",env:{},signal:new AbortController().signal});
  const document = await PdfRetainedDocument.open(source, { fs: fs, directory: "/scratch" }, { chunkBytes: 64, cacheBytes: 128, ...(backed ? {valueArrays:{dictionaryStorage:backing,storedDictionaryKeys:["Font","XObject","Properties"],storedDictionaryPaths:[["Resources","*"]]}} : {}) });
  return { document, fs, source, image, live, async close() { await document.close(); await backing.close(); expect(live.size).toBe(0); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); await source.close(); } };
}

it.each([false,true])("streams image occurrences and form cycles (backed resources=%s)", async backed => {
  const f = await fixture("q 4 0 0 5 0 0 cm /F Do Q /F Do /I Do",undefined,backed);
  const decode = vi.spyOn(f.document.objects, "decodeStream"); const rows = [];
  for await (const image of f.document.images()) {
    expect(decode.mock.calls.filter(call => call[0] === f.image.objectNumber)).toHaveLength(rows.length);
    const raw: number[] = []; for await (const chunk of image.contents({ native: true })) raw.push(...chunk);
    expect(raw).toEqual([255, 216, 17, 23, 255, 217]);
    rows.push([image.pageNumber, image.imageIndex, image.matrix]);
  }
  expect(rows).toEqual([[1, 0, [8, 0, 0, 15, 0, 0]], [1, 1, [2, 0, 0, 3, 0, 0]], [1, 2, [1, 0, 0, 1, 0, 0]]]);
  await f.close();
});

async function formDagFixture(withImages: boolean) {
  return fixture("/Root Do", doc => {
    const resources = doc.getPage(0).getResourcesDict();
    let form = doc.cos.allocateObject(cosStream(cosDict({
      Subtype: cosName("Form"), Resources: resources,
      Matrix: cosArray([2, 0, 0, 3, 0, 0].map(n => cosNumber(n))),
    }), bytes(withImages ? "/I Do" : "0 0 1 1 re f")));
    // Seven distinct Forms, 64 leaf invocations, all streams below parser yield thresholds.
    for (let level = 0; level < 6; level++) {
      form = doc.cos.allocateObject(cosStream(cosDict({
        Subtype: cosName("Form"), Resources: cosDict({ XObject: cosDict({ Next: form }) }),
      }), bytes(`/Next Do q 1 0 0 1 ${2 ** level} 0 cm /Next Do Q`)));
    }
    dictSet(doc.cos.resolveDict(dictGet(resources, "XObject"))!, "Root", form);
  });
}

it.each([false, true])("yields across short Form visits and preserves every occurrence (images=%s)", async withImages => {
  const f = await formDagFixture(withImages);
  const decode = vi.spyOn(f.document.objects, "decodeStream");
  let visitsAtHeartbeat = 0;
  const timer = setTimeout(() => { visitsAtHeartbeat = decode.mock.calls.length; }, 0);
  try {
    const rows = [];
    for await (const image of f.document.images()) rows.push([image.imageIndex, image.reference?.objectNumber, image.matrix]);
    expect(visitsAtHeartbeat).toBeGreaterThan(0);
    expect(visitsAtHeartbeat).toBeLessThan(decode.mock.calls.length);
    expect(rows).toEqual(withImages ? Array.from({ length: 64 }, (_, i) => [i, f.image.objectNumber, [2, 0, 0, 3, i, 0]]) : []);
  } finally { clearTimeout(timer); await f.close(); }
});

it.each([false, true])("observes queued cancellation during short Form visits (images=%s)", async withImages => {
  const f = await formDagFixture(withImages), controller = new AbortController();
  const reason = new Error("cancel repeated Forms");
  const decode = vi.spyOn(f.document.objects, "decodeStream");
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    const walk = walkRetainedImages(f.document, { fs: f.fs, directory: "/scratch" }, { maxDepth: 10, signal: controller.signal });
    await expect((async () => { for await (const image of walk) expect(image.reference).toMatchObject(f.image); })()).rejects.toBe(reason);
    expect(decode.mock.calls.length).toBeGreaterThan(0);
    expect(decode.mock.calls.length).toBeLessThan(127);
  } finally { clearTimeout(timer); await f.close(); }
});

it("yields while visiting annotations without appearance streams", async () => {
  const f = await fixture("", doc => {
    dictSet(doc.getPage(0).pageDict, "Annots", cosArray(Array.from({ length: 128 }, () => cosDict())));
  });
  const controller = new AbortController(), reason = new Error("cancel auxiliary visits");
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await expect(walkRetainedImages(f.document, { fs: f.fs, directory: "/scratch" }, { maxDepth: 10, signal: controller.signal }).next()).rejects.toBe(reason);
  } finally { clearTimeout(timer); await f.close(); }
});

it.each(["abort", "decode failure"])("cleans nested Form staging after direct %s", async mode => {
  const f = await formDagFixture(false), controller = new AbortController();
  const reason = new Error(mode), decode = f.document.objects.decodeStream.bind(f.document.objects);
  let visits = 0, active = 0;
  vi.spyOn(f.document.objects, "decodeStream").mockImplementation(async function* (...args) {
    active++;
    try {
      if (++visits === 10) {
        if (mode === "abort") controller.abort(reason);
        else throw reason;
      }
      yield* decode(...args);
    } finally { active--; }
  });
  try {
    await expect(walkRetainedImages(f.document, { fs: f.fs, directory: "/scratch" }, { maxDepth: 10, signal: controller.signal }).next()).rejects.toBe(reason);
    expect(visits).toBe(10);
    expect(active).toBe(0);
  } finally { await f.close(); }
});

it("keeps inline image ranges alive only during their occurrence", async () => {
  const f = await fixture("BI /W 1 /H 1 /BPC 8 /CS /RGB ID abc EI");
  const images = f.document.images(); const first = (await images.next()).value;
  expect(first?.inline).toBe(true);
  const raw: number[] = []; for await (const chunk of first!.contents()) raw.push(...chunk);
  expect(raw).toEqual([97, 98, 99]);
  await images.next();
  await expect(first!.contents().next()).rejects.toThrow("expired");
  await f.close(); expect((await images.next()).done).toBe(true);
});

it("spills deep graphics saves without extracting unpainted masks", async () => {
  const f = await fixture(`${"q 2 0 0 2 0 0 cm ".repeat(70)}/I Do ${"Q ".repeat(70)}/I Do`);
  const matrices = []; for await (const image of f.document.images()) matrices.push(image.matrix);
  expect(matrices).toEqual([[2 ** 70, 0, 0, 2 ** 70, 0, 0], [1, 0, 0, 1, 0, 0]]); await f.close();
});

it.each([false,true])("ignores unpainted resource images and selects pages (backed=%s)", async backed => {
  const f = await fixture("", doc => { doc.addPage(); },backed);
  const rows = []; for await (const image of f.document.images({ firstPage: 1, lastPage: 1 })) rows.push(image.matrix);
  expect(rows).toEqual([]);
  const empty = []; for await (const image of f.document.images({ firstPage: 2 })) empty.push(image);
  expect(empty).toEqual([]); await f.close();
});

// Poppler ImageOutputDev skips tilingPatternFill and interpretType3Chars.
it.each([false, true])("ignores pattern and Type 3 programs, including used resources (backed=%s)", async backed => {
  const f = await fixture("/Pattern cs /P scn 0 0 10 10 re f BT /F 10 Tf (A) Tj ET /I Do", doc => {
    const resources = doc.getPage(0).getResourcesDict();
    const stream = () => doc.cos.allocateObject(cosStream(cosDict(), bytes("/I Do")));
    dictSet(resources, "Pattern", cosDict({ P: stream(), Unused: stream() }));
    dictSet(resources, "Font", cosDict({ F: cosDict({ Subtype: cosName("Type3"), CharProcs: cosDict({ A: stream(), B: stream() }) }) }));
  }, backed);
  try {
    const rows = []; for await (const image of f.document.images()) rows.push([image.imageIndex, image.reference?.objectNumber]);
    expect(rows).toEqual([[0, f.image.objectNumber]]);
  } finally { await f.close(); }
});

it.each(["On", "Off", "Missing", undefined, "sole appearance"])("selects only the %s normal annotation state", async state => {
  const f = await fixture("/I Do", doc => {
    const stream = (content: string) => doc.cos.allocateObject(cosStream(cosDict({
      BBox: cosArray([0, 0, 10, 10].map(n => cosNumber(n))),
    }), bytes(content)));
    const annotation = cosDict({
      Rect: cosArray([10, 20, 30, 50].map(n => cosNumber(n))),
      AP: cosDict({ N: cosDict({ On: stream("2 0 0 3 0 0 cm /I Do"), ...(state === "sole appearance" ? {} : { Off: stream("/I Do") }) }), R: stream("/I Do") }),
    });
    if (state && state !== "sole appearance") dictSet(annotation, "AS", cosName(state));
    dictSet(doc.getPage(0).pageDict, "Annots", cosArray([annotation]));
  });
  try {
    const rows = []; for await (const image of f.document.images()) rows.push([image.imageIndex, image.matrix]);
    expect(rows).toEqual([[0, [1, 0, 0, 1, 0, 0]], ...((state === "On" || state === "sole appearance") ? [[1, [4, 0, 0, 9, 10, 20]]] : (state === "Off" || state === undefined) ? [[1, [2, 0, 0, 3, 10, 20]]] : [])]);
  } finally { await f.close(); }
});

it.each([false, true])("places direct appearances using Matrix, BBox and normalized Rect (reversed=%s)", async reversed => {
  const f = await fixture("9 0 0 9 0 0 cm /I Do", doc => {
    const resources = doc.getPage(0).getResourcesDict();
    const stream = doc.cos.allocateObject(cosStream(cosDict({
      BBox: cosArray([2, 3, 12, 23].map(n => cosNumber(n))),
      Matrix: cosArray([0, 2, -3, 0, 7, 11].map(n => cosNumber(n))),
      Resources: resources,
    }), bytes("/F Do")));
    dictSet(doc.getPage(0).pageDict, "Annots", cosArray([cosDict({
      Rect: cosArray((reversed ? [140, 80, 20, 40] : [20, 40, 140, 80]).map(n => cosNumber(n))),
      AP: cosDict({ N: stream }),
    })]));
  });
  try {
    const rows = []; for await (const image of f.document.images()) rows.push(image.matrix);
    expect(rows).toEqual([[9, 0, 0, 9, 0, 0], [0, 8, -18, 0, 158, 32]]);
  } finally { await f.close(); }
});

it("cleans suspended content and graphics-state staging on early return and cancellation", async () => {
  const f = await fixture(`${"q ".repeat(100)}/I Do`);
  const images = f.document.images(); const first = (await images.next()).value!;
  expect(first.inline).toBe(false); expect(f.live.size).toBeGreaterThan(1);
  await images.return(); await expect(first.contents().next()).rejects.toThrow("expired");
  const again = f.document.images(); await again.next(); await f.close(); expect((await again.next()).done).toBe(true);
});

it("propagates storage failure and cleans partially staged content", async () => {
  const f = await fixture("/I Do");
  vi.spyOn(f.fs, "createAnonymous").mockRejectedValueOnce(new Error("external quota"));
  await expect(f.document.images().next()).rejects.toThrow("external quota"); await f.close();
});

it.each([8192, 262144])("walks %i generated content bytes with external staging and no retained payload", async length => {
  const f = await fixture("/I Do");
  const { walkRetainedImages } = await import("./retained-images.js");
  const page = (await f.document.pages().next()).value!;
  const pattern = bytes("% padded content\n"); const ending = bytes("\n/I Do");
  const byteAt = (at: number) => at < length ? pattern[at % pattern.length]! : ending[at - length]!;
  async function* content() {
    const scratch = new Uint8Array(64);
    for (let at = 0; at < length + ending.length; at += scratch.length) {
      const count = Math.min(scratch.length, length + ending.length - at);
      for (let i = 0; i < count; i++) scratch[i] = byteAt(at + i);
      yield scratch.subarray(0, count);
    }
  }
  vi.spyOn(page, "streamContents").mockImplementation(content);
  vi.spyOn(f.document, "pages").mockImplementation(async function* () { yield page; });
  let outstanding = 0, peak = 0;
  const live = new Set<{size:number}>();
  const fs = anonymousFileSystem({
    create() { const run = {size:0}; live.add(run); return run; }, size: run => run.size,
    async write(run, at, chunk) {
      expect(at).toBe(run.size); outstanding += chunk.length; peak = Math.max(peak, outstanding); expect(chunk.buffer.byteLength).toBeLessThanOrEqual(64);
      await Promise.resolve(); let valid = true; for (const value of chunk) if (value !== byteAt(run.size++)) valid = false;
      expect(valid).toBe(true); outstanding -= chunk.length;
    },
    async read(run, at, count) { expect(count).toBeLessThanOrEqual(64); return Uint8Array.from({length:Math.min(count,run.size-at)},(_,i)=>byteAt(at+i)); },
    async release(run) { live.delete(run); }
  });
  let images = 0;
  for await (const image of walkRetainedImages(f.document, { fs, directory: "/external" }, { chunkBytes: 64, maxDepth: 10 })) {
    expect(image.reference).toMatchObject(f.image); images++;
  }
  expect(images).toBe(1); expect(peak).toBeLessThanOrEqual(64); expect(live.size).toBe(0); await f.close();
});

it("extracts unchanged native JPEG bytes from an encrypted document", async () => {
  const { readFileSync } = await import("node:fs");
  const jpeg = readFileSync(new URL("../fixtures/jpeg-RGB-0-0-17.jpg", import.meta.url));
  const original = PdfDocument.create(); const page = original.addPage();
  const handle = original.embedJpeg(jpeg);
  const name = page.ensureXObjectResource(handle.xobjectRef);
  page.setRawContentStream(`/${name} Do`);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input", original.save({ encrypt: { revision: 3, userPassword: "secret" } }));
  const source = await PdfFileSource.open(fs, "/input");
  const document = await PdfRetainedDocument.open(source, { fs: fs, directory: "/scratch" }, { password: "secret", chunkBytes: 64 });
  let count = 0;
  for await (const image of document.images()) {
    const output: number[] = []; for await (const chunk of image.contents({ native: true })) { expect(chunk.buffer.byteLength).toBeLessThanOrEqual(64); output.push(...chunk); }
    expect(Uint8Array.from(output)).toEqual(new Uint8Array(jpeg)); count++;
  }
  expect(count).toBe(1); await document.close(); await source.close(); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("admits content staging before writes and removes it when cancelled", async () => {
  const f = await fixture("/I Do"); const { walkRetainedImages } = await import("./retained-images.js");
  const before = await readFuseDirectory(f.fs, "/scratch");
  await expect(walkRetainedImages(f.document, { fs: f.fs, directory: "/scratch" }, { maxDepth: 10, maxStagingBytes: 1 }).next()).rejects.toThrow("limit");
  expect(await readFuseDirectory(f.fs, "/scratch")).toEqual(before);
  const abort = new AbortController();
  const page = (await f.document.pages().next()).value!;
  vi.spyOn(f.document, "pages").mockImplementation(async function* () { yield page; });
  let returned = false;
  vi.spyOn(page, "streamContents").mockImplementation(async function* () {
    try { yield bytes("q "); abort.abort(new Error("cancel content")); yield bytes("/I Do"); } finally { returned = true; }
  });
  await expect(walkRetainedImages(f.document, { fs: f.fs, directory: "/scratch" }, { maxDepth: 10, signal: abort.signal }).next()).rejects.toThrow("cancel content");
  expect(returned).toBe(true); expect(await readFuseDirectory(f.fs, "/scratch")).toEqual(before); await f.close();
});
it("exposes retained raw bytes for inline and XObject decoder recovery", async () => {
  const f = await fixture("/I Do BI /W 1 /H 1 /F /Unsupported ID abc EI");
  const result: string[] = [];
  for await (const image of f.document.images()) {
    const raw: number[] = []; for await (const chunk of image.contents({ raw: true })) raw.push(...chunk);
    result.push(new TextDecoder().decode(new Uint8Array(raw)));
  }
  expect(result).toEqual(["FFD81117FFD9>", "abc"]); await f.close();
});

it.each([false, true])("walks invoked soft-mask forms with scoped resources and cycles (backed=%s)", async backed => {
  const f = await fixture("q 4 0 0 5 0 0 cm /GS gs Q /I Do /GS gs /None gs /Missing gs", doc => {
    const resources = doc.getPage(0).getResourcesDict();
    const objects = doc.cos.resolveDict(dictGet(resources, "XObject"))!;
    const form = dictGet(objects, "F")!;
    const states = cosDict({ GS: doc.cos.allocateObject(cosDict({ SMask: doc.cos.allocateObject(cosDict({ S: cosName("Luminosity"), G: form })) })), None: cosDict({ SMask: cosName("None") }) });
    dictSet(resources, "ExtGState", states);
    const stream = doc.cos.resolve(form)!;
    if (stream.kind === "stream") {
      const local = doc.cos.resolveDict(dictGet(stream.dict, "Resources"))!;
      dictSet(local, "ExtGState", states);
    }
  }, backed);
  const rows = [];
  for await (const image of f.document.images()) rows.push([image.imageIndex, image.matrix]);
  expect(rows).toEqual([[0, [8, 0, 0, 15, 0, 0]], [1, [1, 0, 0, 1, 0, 0]], [2, [2, 0, 0, 3, 0, 0]]]);
  await f.close();
});

it.each([
  ["missing reference", cosRef(99)],
  ["non-dictionary", cosNumber(7)],
  ["dictionary without stream", cosDict({ Subtype: cosName("Image") })],
] as const)("rejects a used XObject with %s and releases traversal scratch", async (_label, target) => {
  const f = await fixture("/Missing Do", doc => {
    dictSet(doc.getPage(0).getResourcesDict(), "XObject", cosDict({ Missing: target }));
  });
  try {
    await expect(f.document.images().next()).rejects.toMatchObject({
      code: "E_PARSE", message: "Cannot resolve XObject 'Missing' on page 1 to an indirect stream",
    });
  } finally { await f.close(); }
});

it("ignores unused unresolved XObjects and graphics states without soft masks", async () => {
  const f = await fixture("/Plain gs /I Do", doc => {
    const resources = doc.getPage(0).getResourcesDict();
    dictSet(doc.cos.resolveDict(dictGet(resources, "XObject"))!, "Unused", cosRef(99));
    dictSet(resources, "ExtGState", cosDict({ Plain: cosDict({ CA: cosNumber(1) }) }));
  });
  try {
    const images = [];
    for await (const image of f.document.images()) images.push(image.reference);
    expect(images).toMatchObject([f.image]);
  } finally { await f.close(); }
});
