import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, decodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {retainPdfImage} from "./retained-pdf-image.js";

// Recorded LibreOffice WASM 2.7.2 / LO 24.8.8.0.0 inputs, stripped of unused
// styles and previews while retaining document and media bytes: each BMP's
// two-page PDF is pixel-identical to its PNG control. The 79x41 BMPs have
// three padding bytes per row and opposite signed heights.
const source = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-pdf-bmp/${name}.docx`, import.meta.url)));
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];

for (const name of ["body", "header", "footer", "bottom-up", "top-down"]) it(`exports ordinary BMP pictures to PDF (${name})`, async () => {
  const padded = name === "bottom-up" || name === "top-down";
  const input = source(padded ? name : `${name}-bmp`), original = input.slice();
  const control = source(padded ? "png-control" : `${name}-png`);
  const png = [...readZipArchiveEntries(control)].find(([path]) => path.endsWith(".png"))![1];
  const expected = decodePng(png);
  const files = new Map([["/doc.docx", control]]);
  const baseline = await runSofficeCli(args, files);
  assert.equal(baseline.exitCode, 0, baseline.stderr);
  const reference = PdfDocument.load(files.get("/doc.pdf")!);
  const fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/doc.pdf"));
    assert.equal(pdf.pageCount, 2);
    for (let page = 0; page < pdf.pageCount; page++) {
      const display = pdf.getPage(page).evaluateDisplayList(), before = reference.getPage(page).evaluateDisplayList();
      assert.deepEqual(display.glyphs, before.glyphs, "preserve surrounding text and layout");
      assert.equal(display.images.length, page === 1 && name !== "header" && name !== "footer" ? 0 : 1);
      for (const [index, image] of display.images.entries()) {
        assert.deepEqual([image.width, image.height], [expected.width, expected.height]);
        assert.deepEqual(image.matrix, before.images[index]!.matrix, "preserve picture placement in its story");
        assert.deepEqual(image.matrix.slice(0, 4), [48, 0, 0, 24]);
        assert.deepEqual(image.decodedRgba, expected.data, "preserve BGR channels, padding and row direction");
      }
    }
  } finally {await fs.destroy();}
});

for (const mode of ["read", "write", "allocate", "cancel"] as const) it(`propagates BMP decoder ${mode} failures`, async () => {
  const input = [...readZipArchiveEntries(source("top-down"))].find(([path]) => path.endsWith(".bmp"))![1];
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("BMP backing failure");
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: controller.signal});
  const position = await storage.append(input);
  let reads = 0;
  const backing = new Proxy(storage, {get(target, key) {
    if (key === "read") return async (offset: number, length: number) => {
      assert.ok(length <= 16384);
      if (++reads === 3) {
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

for (const mode of ["map", "file", "budget", "cancel"] as const) it(`retains BMP pictures through public APIs with atomic output (${mode})`, async () => {
  const input = source("header-bmp"), previous = new TextEncoder().encode("previous PDF");
  const files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel BMP output");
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
    const request = mode === "file" ? args.map(arg => arg === "pdf" ? 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}' : arg) : args;
    const pending = mode === "map" ? runSofficeCli(request, files) : runSofficeFileCli(request, {
      filesystem: backing, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (mode === "budget" || mode === "cancel") {
      await assert.rejects(pending, error => mode === "cancel" ? error === failure : error instanceof RangeError);
      if (mode === "cancel") assert.ok(publishing);
      assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
    } else {
      assert.equal((await pending).exitCode, 0);
      const pdf = PdfDocument.load(mode === "map" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
      assert.equal(pdf.pageCount, 2);
      assert.equal(pdf.getPage(1).evaluateDisplayList().images.length, 1);
    }
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(files.get("/doc.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally {await fs.destroy();}
});
