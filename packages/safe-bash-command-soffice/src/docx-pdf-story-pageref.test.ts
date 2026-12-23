import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-pdf-story-pageref.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-pageref/${name}.docx`, import.meta.url)));
function edit(source: Uint8Array, transform: (xml: string) => string) {
  const entries = readZipArchiveEntries(source);
  for (const [name, bytes] of entries) if (name.endsWith(".xml")) entries.set(name, encode(transform(decode(bytes))));
  return createStoredZipArchive(Object.fromEntries(entries));
}
async function convert(source: Uint8Array, route = "command", format = "pdf") {
  const args = ["--headless", "--convert-to", format, "--outdir", "/output", "/input.docx"];
  if (route === "bytes") {
    const files = new Map([["/input.docx", source.slice()]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), source);
    return files.get(`/output/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "output"]);
    return await readFuseFile(fs, `/output/input.${format}`);
  } finally {await fs.destroy();}
}
async function check(output: Uint8Array, expected: typeof reference.cases[number]) {
  const display = PdfDocument.load(output), pdf = await PDFDocument.load(output);
  assert.equal(pdf.getPageCount(), expected.pages.length);
  for (const [index, page] of expected.pages.entries()) {
    const glyphs = display.getPage(index).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), page.text);
    const first = glyphs[0]!;
    assert.ok(Math.abs(first.matrix[4] - page.origin[0]!) < 0.1);
    assert.ok(Math.abs(pdf.getPage(index).getHeight() - first.baselineY - page.origin[1]!) < 0.1);
    const links = pdf.getPage(index).node.Annots()!;
    assert.equal(links.size(), 1);
    const link = links.lookup(0, PDFDict), action = link.lookup(PDFName.of("A"), PDFDict);
    assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/GoTo");
    const destination = action.lookup(PDFName.of("D"), PDFArray), target = pdf.getPage(expected.targetPage);
    assert.equal(destination.get(0).toString(), target.ref.toString());
    assert.equal(destination.get(1).toString(), "/XYZ");
    assert.ok(Math.abs(destination.lookup(2, PDFNumber).asNumber() - expected.destination[0]!) < 0.1);
    assert.ok(Math.abs(target.getHeight() - destination.lookup(3, PDFNumber).asNumber() - expected.destination[1]!) < 0.1);
    const rect = link.lookup(PDFName.of("Rect"), PDFArray);
    const linked = glyphs.filter(glyph => {
      const x = (glyph.bbox[0] + glyph.bbox[2]) / 2, y = (glyph.bbox[1] + glyph.bbox[3]) / 2;
      return x > rect.lookup(0, PDFNumber).asNumber() && x < rect.lookup(2, PDFNumber).asNumber()
        && y > rect.lookup(1, PDFNumber).asNumber() && y < rect.lookup(3, PDFNumber).asNumber();
    }).map(glyph => glyph.unicode).join("");
    assert.equal(linked, "8", "only the resolved reference is clickable");
  }
}
for (const expected of reference.cases) it(`resolves PDF story PAGEREF text, position and navigation (${expected.name})`, async () => {
  const source = fixture(expected.name);
  assert.equal(createHash("sha256").update(source).digest("hex"), expected.sourceSha256);
  await check(await convert(source), expected);
});

for (const route of ["file", "bytes"]) it(`resolves story PAGEREF through the ${route} API`, async () => {
  await check(await convert(fixture(reference.cases[0]!.name), route), reference.cases[0]!);
});

for (const encoding of ["simple", "complex"]) it(`resolves empty and split story caches once (${encoding})`, async () => {
  for (const cache of ["", '7</w:t></w:r><w:r><w:t>7']) {
    const source = edit(fixture(`header-pageref-${encoding}-target-later`), xml => xml.replace(">77</w:t>", `>${cache}</w:t>`));
    await check(await convert(source), reference.cases[0]!);
  }
});

it("keeps the target page label distinct from the current story PAGE", async () => {
  const source = edit(fixture(reference.cases[0]!.name), xml => xml.replace('w:fmt="decimal"', 'w:fmt="upperRoman"')
    .replace('w:instr="PAGEREF Topic"', 'w:instr="PAGEREF &quot;Topic&quot; \\h \\* MERGEFORMAT"')
    .replace(' End.</w:t></w:r>', ' End.</w:t></w:r><w:fldSimple w:instr="PAGE"><w:r><w:t>99</w:t></w:r></w:fldSimple>'));
  const output = PdfDocument.load(await convert(source));
  assert.equal(output.pageCount, 2);
  for (const [page, current] of ["VII", "VIII"].entries()) {
    const text = output.getPage(page).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("");
    assert.ok(text.startsWith(`Reference: VIII End.${current}`), text);
  }
});

it("shares target resolution with a body PAGEREF and keeps TXT stories omitted", async () => {
  const source = edit(fixture(reference.cases[0]!.name), xml => xml.replace('Body page 1.</w:t></w:r>',
    'Body page 1.</w:t></w:r><w:fldSimple w:instr="PAGEREF Topic"><w:r><w:t>77</w:t></w:r></w:fldSimple>'));
  const bytes = await convert(source), display = PdfDocument.load(bytes), pdf = await PDFDocument.load(bytes);
  assert.equal(display.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), "Reference: 8 End.Body page 1.8");
  assert.equal(pdf.getPage(0).node.Annots()!.size(), 2);
  const text = decode(await convert(fixture(reference.cases[0]!.name), "command", "txt"));
  assert.equal(text.replaceAll("\r\n", "\n").replaceAll("\ufeff", ""), "Body page 1.\nBefore target Target phrase after target.\n");
});

it("reports a missing story bookmark without retaining stale cache digits", async () => {
  const source = edit(fixture(reference.cases[0]!.name), xml => xml.replace("PAGEREF Topic", "PAGEREF Missing"));
  const output = PdfDocument.load(await convert(source));
  for (let page = 0; page < output.pageCount; page++) {
    const text = output.getPage(page).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("");
    assert.ok(text.startsWith("Reference: Error: Reference source not found End."), text);
  }
});

for (const mode of ["cancel", "publish failure", "output limit"] as const)
it(`keeps story PAGEREF publication atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const source = fixture(reference.cases[0]!.name), saved = encode("previous PDF"), failure = new Error(mode);
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 16384); return fs.read(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      if (mode === "publish failure") throw failure;
      if (mode === "cancel") controller.abort(failure);
      return fs.publish!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.pdf", saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: backing, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

it("follows the bookmark after natural pagination changes its physical page", async () => {
  const source = edit(fixture(reference.cases[0]!.name), xml => xml.replace('w:h="15840"', 'w:h="4320"')
    .replace('w:top="1440" w:bottom="1440"', 'w:top="720" w:bottom="720"')
    .replace('<w:p><w:pPr><w:pageBreakBefore /></w:pPr>', '<w:p><w:r><w:t>Middle paragraph.</w:t></w:r></w:p>'.repeat(20) + '<w:p>'));
  const bytes = await convert(source), display = PdfDocument.load(bytes), pdf = await PDFDocument.load(bytes);
  const pages = Array.from({length: display.pageCount}, (_, index) => display.getPage(index).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""));
  const target = pages.findIndex(text => text.includes("Target phrase"));
  assert.ok(target > 1);
  for (const [index, text] of pages.entries()) {
    assert.ok(text.startsWith(`Reference: ${7 + target} End.`), text);
    const action = pdf.getPage(index).node.Annots()!.lookup(0, PDFDict).lookup(PDFName.of("A"), PDFDict);
    assert.equal(action.lookup(PDFName.of("D"), PDFArray).get(0).toString(), pdf.getPage(target).ref.toString());
  }
});
