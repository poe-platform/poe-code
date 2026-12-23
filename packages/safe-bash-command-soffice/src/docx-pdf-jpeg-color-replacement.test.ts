import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, dictGet, type PdfDisplayList} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync} from "./index.js";
import {retainPdfImage} from "./retained-pdf-image.js";

// Recorded lossless LibreOfficeDev 24.8.8.0.0 (Matbee 2.7.2) RGB JPEG controls.
// Reuse the ODT controls with original document/story XML and 80x40 JPEG.
// Each channel matches within 15 inclusive, and replaced pixels stay opaque.
const cases = [
  {name: "plain"},
  {name: "exact", from: "404040", changed: true},
  {name: "near15", from: "4F4F4F", changed: true},
  {name: "outside16", from: "505050"},
  {name: "absent", from: "00FF00"},
  {name: "same", from: "404040", to: "404040"},
  {name: "red15", from: "4F4040", changed: true},
  {name: "red16", from: "504040"},
  {name: "green15", from: "404F40", changed: true},
  {name: "green16", from: "405040"},
  {name: "blue15", from: "40404F", changed: true},
  {name: "blue16", from: "404050"}
];
const lossless = 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}';
const encode = (text: string) => new TextEncoder().encode(text);
function document(story: string, from?: string, to = "B03050", shared = false) {
  const parts = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-jpeg-colors/${story}.docx`, import.meta.url))));
  const path = story === "body" ? "word/document.xml" : `word/audit-${story}.xml`;
  let xml = new TextDecoder().decode(parts.get(path));
  const original = '<a:clrChange><a:clrFrom><a:srgbClr val="404040"/></a:clrFrom><a:clrTo><a:srgbClr val="B03050"/></a:clrTo></a:clrChange>';
  const effect = from === undefined ? "" : `<a:clrChange><a:clrFrom><a:srgbClr val="${from}"/></a:clrFrom><a:clrTo><a:srgbClr val="${to}"/></a:clrTo></a:clrChange>`;
  assert.ok(xml.includes(original));
  xml = xml.replace(original, effect);
  if (shared) {
    const drawing = xml.slice(xml.indexOf("<w:drawing>"), xml.indexOf("</w:drawing>") + "</w:drawing>".length);
    xml = xml.replace(drawing, drawing + drawing.replace('val="B03050"', 'val="00AA55"') + drawing.replace(effect, ""));
  }
  parts.set(path, encode(xml));
  return createStoredZipArchive(Object.fromEntries(parts));
}
async function convert(input: Uint8Array, filter = lossless, failure?: "storage" | "cancel" | "limit") {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), handles = new Set<unknown>();
  const previous = encode("previous PDF"), fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "storage") throw new Error("JPEG publication failed");
      if (failure === "cancel") {controller.abort(); controller.signal.throwIfAborted();}
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/input.docx", input);
    await writeFuseFile(backing, "/input.pdf", previous);
    let stderr = "";
    const operation = createSofficeCommand(failure === "limit" ? {limits: {maxOutputBytes: 100}} : {}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", filter, "--outdir", "/", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    if (failure) await assert.rejects(async () => operation, failure === "storage" ? {message: "JPEG publication failed"} : {name: failure === "cancel" ? "AbortError" : "RangeError"});
    else assert.equal((await operation).exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = await readFuseFile(backing, "/input.pdf");
    if (failure) {assert.deepEqual(output, previous); return;}
    return PdfDocument.load(output);
  } finally {await backing.destroy();}
}
function pixels(image: PdfDisplayList["images"][number], changed: boolean, tolerance = 0) {
  assert.deepEqual([image.width, image.height], [80, 40]);
  const rgba = image.decodedRgba!;
  assert.equal(rgba.length, 80 * 40 * 4);
  for (let y = 0; y < 40; y++) for (let x = 0; x < 80; x++) {
    // Lossy compression can blend the two colors at their boundary.
    if (tolerance && x >= 36 && x < 44) continue;
    const expected = x >= 40 ? [192, 192, 192] : changed ? [176, 48, 80] : [64, 64, 64];
    const at = (y * 80 + x) * 4;
    assert.equal(rgba[at + 3], 255, `opaque pixel ${x},${y}`);
    for (let channel = 0; channel < 3; channel++)
      assert.ok(Math.abs(rgba[at + channel]! - expected[channel]!) <= tolerance, `pixel ${x},${y}: ${rgba.slice(at, at + 3)} expected ${expected}`);
  }
}
for (const story of ["body", "header", "footer"]) it(`replaces JPEG colors within 15 per channel in ${story} PDF pictures`, async () => {
  const baseline = (await convert(document(story)))!;
  for (const expected of story === "body" ? cases : cases.slice(0, 6)) {
    const pdf = expected.name === "plain" ? baseline : (await convert(document(story, expected.from, expected.to)))!;
    assert.equal(pdf.pageCount, 2);
    for (let page = 0; page < pdf.pageCount; page++) {
      const display = pdf.getPage(page).evaluateDisplayList(), original = baseline.getPage(page).evaluateDisplayList();
      assert.deepEqual(display.glyphs, original.glyphs, "unchanged text and geometry");
      assert.equal(display.images.length, story === "body" && page === 1 ? 0 : 1);
      for (const image of display.images) {
        assert.deepEqual(image.matrix, original.images[0]!.matrix);
        assert.deepEqual(image.matrix.slice(0, 4), [48, 0, 0, 24]);
        pixels(image, !!expected.changed);
      }
    }
  }
});

it("keeps shared JPEG replacements separate and honors lossy PDF export", async () => {
  const shared = (await convert(document("header", "404040", "B03050", true)))!;
  for (let page = 0; page < 2; page++) {
    const images = shared.getPage(page).evaluateDisplayList().images;
    assert.equal(images.length, 3);
    for (const [index, expected] of [[176, 48, 80, 255], [0, 170, 85, 255], [64, 64, 64, 255]].entries())
      assert.deepEqual([...images[index]!.decodedRgba!.subarray(0, 4)], expected);
  }
  const input = document("body", "4F4F4F");
  for (const filter of ["pdf", 'pdf:writer_pdf_Export:{"Quality":10}']) {
    const pdf = (await convert(input, filter))!;
    pixels(pdf.getPage(0).evaluateDisplayList().images[0]!, true, filter === "pdf" ? 3 : 12);
    assert.ok([...pdf.cos.objects.values()].some(({value}) => {
      if (value.kind !== "stream") return false;
      const filter = dictGet(value.dict, "Filter");
      return filter?.kind === "name" && filter.decoded === "DCTDecode";
    }));
  }
});

it("recolors JPEG pictures through buffered and synchronous public APIs", async () => {
  const input = document("footer", "4F4F4F"), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", lossless, "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  pixels(PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().images[0]!, true);
  assert.deepEqual(files.get("/input.docx"), input);
  for (const expected of cases) {
    const source = document("body", expected.from, expected.to), syncFiles = new Map([["/input.docx", source]]);
    const sync = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], syncFiles);
    assert.equal(sync.exitCode, 0, sync.stderr);
    pixels(PdfDocument.load(syncFiles.get("/input.pdf")!).getPage(0).evaluateDisplayList().images[0]!, !!expected.changed);
    assert.deepEqual(syncFiles.get("/input.docx"), source);
  }
});

for (const failure of ["storage", "cancel", "limit"] as const) it(`preserves JPEG source and previous PDF on ${failure}`, async () => {
  await convert(document("header", "404040"), lossless, failure);
});

for (const cancel of [false, true]) it(`propagates JPEG replacement ${cancel ? "cancellation" : "storage failure"}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: controller.signal});
  const jpeg = readZipArchiveEntries(document("body")).get("word/media/image1.jpeg")!;
  const position = await storage.append(jpeg), failure = new Error("JPEG replacement interrupted");
  let interrupted = false;
  const backing = new Proxy(storage, {get(target, key) {
    if (key === "write") return async (offset: number, bytes: Uint8Array) => {
      if (bytes[0] === 176 && bytes[1] === 48 && bytes[2] === 80) {
        interrupted = true;
        if (cancel) controller.abort(failure); else throw failure;
      }
      return target.write(offset, bytes);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    await assert.rejects(retainPdfImage(backing, {position, size: jpeg.length, width: 48, height: 24, colorReplacement: [0x404040, 0xb03050]}, controller.signal), error => error === failure);
    assert.ok(interrupted);
    if (!cancel) assert.deepEqual(await storage.read(position, jpeg.length), jpeg);
  } finally {await storage.close(); await fs.destroy();}
});
