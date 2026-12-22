import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

async function convert(kind: string, mode: string) {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-picture-bookmarks/${kind}-${mode}.odt`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/picture.odt", input);
  try {
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/picture.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/picture.odt"), input);
    return await readFuseFile(fs, "/picture.pdf");
  } finally { await fs.destroy(); }
}

for (const kind of ["png", "jpeg"]) it(`keeps the recorded ODT ${kind} picture bookmark clickable without changing its appearance`, async () => {
  const plain = await convert(kind, "plain"), linked = await convert(kind, "bookmark");
  const pdf = await PDFDocument.load(linked), display = PdfDocument.load(linked), control = PdfDocument.load(plain);
  assert.equal(pdf.getPageCount(), 1);
  const page = pdf.getPage(0), annotations = page.node.Annots();
  assert.equal(annotations?.size(), 1, "the picture has one clickable region");
  const annotation = annotations!.lookup(0, PDFDict), action = annotation.lookup(PDFName.of("A"), PDFDict);
  assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/GoTo");
  assert.equal(action.has(PDFName.of("URI")), false);
  const destination = action.lookup(PDFName.of("D"), PDFArray);
  assert.equal(destination.get(0).toString(), page.ref.toString());
  assert.equal(destination.get(1).toString(), "/XYZ");
  // Recorded LibreOffice WASM 2.7.2: top-origin bounds and bookmark position.
  const bounds = annotation.lookup(PDFName.of("Rect"), PDFArray);
  const expected = [105.043, page.getHeight() - 72, 177.057, page.getHeight() - 36];
  for (const [index, value] of expected.entries())
    assert.ok(Math.abs(bounds.lookup(index, PDFNumber).asNumber() - value) < 0.1, `picture bound ${index}`);
  assert.ok(Math.abs(destination.lookup(2, PDFNumber).asNumber() - 54) < 0.01);
  assert.ok(Math.abs(destination.lookup(3, PDFNumber).asNumber() - (page.getHeight() - 75.79999)) < 0.01);
  const imagePage = display.getPage(0).evaluateDisplayList(), plainPage = control.getPage(0).evaluateDisplayList();
  assert.equal(imagePage.images.length, 1);
  assert.deepEqual(imagePage.images, plainPage.images);
  assert.deepEqual(imagePage.glyphs, plainPage.glyphs);
  assert.deepEqual(display.renderPageToPng(0, {scale: 0.5}), control.renderPageToPng(0, {scale: 0.5}));
  for (const output of [plain, await convert(kind, "empty")]) {
    assert.equal((await PDFDocument.load(output)).getPage(0).node.Annots()?.size() ?? 0, 0);
    assert.deepEqual(PdfDocument.load(output).renderPageToPng(0, {scale: 0.5}), control.renderPageToPng(0, {scale: 0.5}));
  }
  const text = await PDFDocument.load(await convert(kind, "text-control"));
  assert.equal(text.getPage(0).node.Annots()?.size(), 1, "the existing text link stays clickable");
  assert.equal(text.getPage(0).node.Annots()!.lookup(0, PDFDict).lookup(PDFName.of("A"), PDFDict).lookup(PDFName.of("S"), PDFName).toString(), "/URI");
});

for (const missing of [false, true]) it(`handles a long Unicode picture bookmark without fetching its destination (missing: ${missing})`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("Must not fetch a document bookmark");});
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/odt-picture-bookmarks/png-bookmark.odt", import.meta.url))));
  const name = "é&amp;amp;" + "x".repeat(17000);
  const xml = new TextDecoder().decode(entries.get("content.xml")!).replaceAll("Destination", name);
  entries.set("content.xml", new TextEncoder().encode(missing ? xml.replace(`text:name="${name}"`, 'text:name="other"') : xml));
  const input = createStoredZipArchive(Object.fromEntries(entries)), files = new Map([["/picture.odt", input]]);
  const write = PagedStorage.prototype.write;
  let largest = 0;
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largest = Math.max(largest, bytes.length);
    await write.call(this, position, bytes);
  });
  assert.equal((await runSofficeCli(["--convert-to", "pdf", "/picture.odt"], files)).exitCode, 0);
  const pdf = await PDFDocument.load(files.get("/picture.pdf")!);
  assert.equal(pdf.getPage(0).node.Annots()?.size() ?? 0, missing ? 0 : 1);
  if (!missing) assert.equal(pdf.getPage(0).node.Annots()!.lookup(0, PDFDict).lookup(PDFName.of("A"), PDFDict).lookup(PDFName.of("S"), PDFName).toString(), "/GoTo");
  assert.deepEqual(files.get("/picture.odt"), input);
  assert.ok(largest <= 16384, `largest storage write: ${largest}`);
  assert.equal(fetch.mock.callCount(), 0);
});

for (const mode of ["cancel", "output-limit"] as const) it(`preserves picture bookmark input and prior output on ${mode}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-picture-bookmarks/png-bookmark.odt", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel picture bookmark export");
  const previous = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/picture.odt", input);
    await writeFuseFile(fs, "/picture.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/picture.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
      inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(failure), 0); }},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/picture.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/picture.pdf"), previous);
  } finally { await fs.destroy(); }
});
