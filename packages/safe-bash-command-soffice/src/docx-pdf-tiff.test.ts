import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, decodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {retainPdfImage} from "./retained-pdf-image.js";

// Recorded LibreOffice WASM 2.7.2 / LO 24.8.8.0.0 inputs, with unused styles
// and previews removed. Lossless reference exports decode to the PNG controls:
// single-page, little-endian, contiguous 8-bit RGB TIFF, raw or LZW strips.
const source = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-pdf-tiff/${name}.docx`, import.meta.url)));
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
const losslessArgs = args.map(arg => arg === "pdf" ? 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}' : arg);

for (const story of ["body", "header", "footer"]) for (const codec of ["raw", "lzw"]) it(`exports RGB TIFF pictures to PDF (${story}, ${codec})`, async () => {
  const input = source(`${story}-tiff-${codec}`), original = input.slice(), control = source(`${story}-png-plain`);
  const png = [...readZipArchiveEntries(control)].find(([path]) => path.endsWith(".png"))![1];
  const expected = decodePng(png), files = new Map([["/doc.docx", control]]);
  const baseline = await runSofficeCli(losslessArgs, files);
  assert.equal(baseline.exitCode, 0, baseline.stderr);
  const reference = PdfDocument.load(files.get("/doc.pdf")!);
  const fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(losslessArgs), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/doc.pdf"));
    assert.equal(pdf.pageCount, 2);
    for (let page = 0; page < pdf.pageCount; page++) {
      const display = pdf.getPage(page).evaluateDisplayList(), before = reference.getPage(page).evaluateDisplayList();
      assert.deepEqual(display.glyphs, before.glyphs, "preserve surrounding text and layout");
      assert.equal(display.images.length, page === 1 && story === "body" ? 0 : 1);
      for (const [index, image] of display.images.entries()) {
        assert.deepEqual([image.width, image.height], [80, 40]);
        assert.deepEqual(image.matrix, before.images[index]!.matrix, "preserve picture ownership and placement");
        assert.deepEqual(image.matrix.slice(0, 4), [48, 0, 0, 24]);
        assert.deepEqual(image.decodedRgba, expected.data, "preserve exact lossless RGB and full opacity");
      }
    }
  } finally {await fs.destroy();}
});

for (const mode of ["read", "write", "allocate", "cancel"] as const) it(`propagates TIFF decoder ${mode} failures`, async () => {
  const input = [...readZipArchiveEntries(source("body-tiff-lzw"))].find(([path]) => path.endsWith(".tiff"))![1];
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("TIFF backing failure");
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: controller.signal});
  const position = await storage.append(input);
  let reads = 0;
  const backing = new Proxy(storage, {get(target, key) {
    if (key === "read") return async (offset: number, length: number) => {
      assert.ok(length <= 16384);
      if (++reads === 2) {
        if (mode === "cancel") controller.abort(failure);
        if (mode === "read") throw failure;
      }
      return target.read(offset, length);
    };
    if (key === "write" && mode === "write") return async () => {throw failure;};
    if (key === "allocate" && mode === "allocate") return () => {throw failure;};
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    await assert.rejects(retainPdfImage(backing, {position, size: input.length, width: 48, height: 24}, controller.signal), error => error === failure);
    if (mode !== "cancel") assert.deepEqual(await storage.read(position, input.length), input);
  } finally {await storage.close(); await fs.destroy();}
});

for (const mode of ["map", "file", "budget", "cancel", "malformed"] as const) it(`retains TIFF pictures through public APIs with atomic output (${mode})`, async () => {
  let input: Uint8Array = source("header-tiff-lzw");
  if (mode === "malformed") {
    const entries = readZipArchiveEntries(input);
    for (const [path, bytes] of entries) if (path.endsWith(".tiff")) entries.set(path, bytes.subarray(0, 12));
    input = createStoredZipArchive(Object.fromEntries(entries));
  }
  const previous = new TextEncoder().encode("previous PDF"), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel TIFF output");
  const handles = new Set<unknown>();
  let publishing = false;
  const backing = {...fs,
    async createAnonymous(...params: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...params); handles.add(entry.fh); return entry;},
    async release(...params: Parameters<typeof fs.release>) {handles.delete(params[1]); return fs.release(...params);},
    async read(...params: Parameters<typeof fs.read>) {assert.ok(params[3] <= 16384); return fs.read(...params);},
    async write(...params: Parameters<NonNullable<typeof fs.write>>) {assert.ok(params[3].length <= 16384); return fs.write!(...params);},
    async publish(...params: Parameters<NonNullable<typeof fs.publish>>) {
      publishing = true;
      if (mode === "cancel") controller.abort(failure);
      return fs.publish!(...params);
    }
  };
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const pending = mode === "map" ? runSofficeCli(args, files) : runSofficeFileCli(args, {
      filesystem: backing, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (mode === "budget" || mode === "cancel") {
      await assert.rejects(pending, error => mode === "cancel" ? error === failure : error instanceof RangeError);
      if (mode === "cancel") assert.ok(publishing);
      assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
    } else if (mode === "malformed") {
      assert.equal((await pending).exitCode, 1);
      assert.equal(publishing, false);
      assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
    } else {
      assert.equal((await pending).exitCode, 0);
      const pdf = PdfDocument.load(mode === "map" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
      assert.equal(pdf.pageCount, 2);
      for (let page = 0; page < pdf.pageCount; page++) {
        const images = pdf.getPage(page).evaluateDisplayList().images;
        assert.equal(images.length, 1);
        assert.deepEqual([images[0]!.width, images[0]!.height], [80, 40]);
        assert.equal(images[0]!.decodedRgba!.length, 80 * 40 * 4);
      }
    }
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(files.get("/doc.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally {await fs.destroy();}
});
