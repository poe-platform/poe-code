import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import {odtPdfBlocks} from "./odt-blocks.js";
import reference from "./odt-sync-bookmark-links.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
function sync(input: Uint8Array, path = "/input.odt") {
  const original = input.slice(), files = new Map([[path, input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", path], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get(path), original);
  assert.equal(files.size, 2);
  return files.get(`/output/${path.split("/").at(-1)!.slice(0, -4)}.pdf`)!;
}
function internalLinks(pdf: PDFDocument) {
  return pdf.getPages().flatMap(page => {
    const annotations = page.node.Annots();
    return Array.from({length: annotations?.size() ?? 0}, (_, i) => annotations!.lookup(i, PDFDict))
      .filter(annotation => annotation.has(PDFName.of("Dest")) || annotation.lookupMaybe(PDFName.of("A"), PDFDict)?.get(PDFName.of("S")) === PDFName.of("GoTo"));
  });
}

// Navigation and page/text facts come from the original saved WASM PDFs.
// Compare paint with the same document without link ownership, not source-output goldens.
for (const sample of reference.records) for (const directory of ["/", "/documents/project/"])
it(`sync ODT retains recorded bookmark navigation for ${directory}${sample.name}`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("Bookmark navigation must not fetch");});
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/pdf-relative-links/${sample.name}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const output = sync(input, directory + sample.name), pdf = await PDFDocument.load(output), links = internalLinks(pdf);
  assert.equal(links.length, 1, "Internal summary must be clickable");
  assert.equal(pdf.getPageCount(), 1);
  const page = pdf.getPage(0), action = links[0]!.lookupMaybe(PDFName.of("A"), PDFDict);
  assert.equal(action?.has(PDFName.of("URI")) ?? false, false);
  const target = links[0]!.lookupMaybe(PDFName.of("Dest"), PDFArray) ?? action!.lookup(PDFName.of("D"), PDFArray);
  assert.equal(target.get(0).toString(), pdf.getPage(sample.destination.page).ref.toString());
  assert.equal(target.get(1).toString(), sample.destination.kind);
  assert.deepEqual([page.getWidth(), page.getHeight()], sample.pageSize);
  const display = PdfDocument.load(output), glyphs = display.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), sample.text);
  // Both saved references navigate to the start of Summary target. Preserve
  // this route's existing layout rather than imposing reference page margins.
  const first = glyphs[sample.text.indexOf(sample.destination.text)]!;
  assert.ok(Math.abs(target.lookup(2, PDFNumber).asNumber() - (first.matrix[4] - 0.1)) < 0.0001);
  assert.ok(target.lookup(3, PDFNumber).asNumber() > first.baselineY);
  assert.ok(target.lookup(3, PDFNumber).asNumber() <= first.baselineY + first.fontSize);
  const entries = readZipArchiveEntries(input);
  entries.set("content.xml", encode(new TextDecoder().decode(entries.get("content.xml")!).replace('ns4:href="#Summary"', 'ns4:href=""')));
  const control = PdfDocument.load(sync(createStoredZipArchive(Object.fromEntries(entries)), directory + sample.name));
  assert.deepEqual(display.getPage(0).getContentAst(), control.getPage(0).getContentAst());
  assert.deepEqual(glyphs, control.getPage(0).evaluateDisplayList().glyphs);
  assert.equal(fetch.mock.callCount(), 0);
});

it("keeps the command route's recorded internal destination", async () => {
  const sample = reference.records[0]!, input = new Uint8Array(readFileSync(new URL(`./fixtures/pdf-relative-links/${sample.name}`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      signal: new AbortController().signal, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    const pdf = await PDFDocument.load(await readFuseFile(fs, "/input.pdf")), links = internalLinks(pdf);
    assert.equal(links.length, 1);
    const target = links[0]!.lookup(PDFName.of("A"), PDFDict).lookup(PDFName.of("D"), PDFArray);
    assert.equal(target.get(0).toString(), pdf.getPage(0).ref.toString());
    const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
    const first = glyphs[sample.text.indexOf(sample.destination.text)]!;
    assert.ok(Math.abs(target.lookup(2, PDFNumber).asNumber() - (first.matrix[4] - 0.1)) < 0.0001);
    assert.ok(target.lookup(3, PDFNumber).asNumber() > first.baselineY);
    assert.ok(target.lookup(3, PDFNumber).asNumber() <= first.baselineY + first.fontSize);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  } finally {await fs.destroy();}
});

const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"';
for (const kind of ["bookmark", "bookmark-start"]) it(`retains ${kind} offsets and nested link ownership after whitespace normalization`, async () => {
  const content = encode(`<office:document-content ${ns}><office:body><office:text><text:p>  Before  <text:bookmark text:name="point"/><text:a xlink:href="#later">Go <text:span>now</text:span></text:a> after</text:p><text:p>  <text:${kind} text:name="later"/>Target<text:bookmark-end text:name="later"/></text:p><text:p><text:a xlink:href="#point">Back</text:a> <text:a xlink:href="#missing">Missing</text:a></text:p></office:text></office:body></office:document-content>`);
  const blocks = odtPdfBlocks(content, new Map());
  assert.equal(blocks[0]!.text, "Before Go now after");
  assert.deepEqual(blocks[0]!.bookmarks, [{name: "point", offset: 7, start: true}]);
  assert.deepEqual(blocks[1]!.bookmarks, [{name: "later", offset: 0, start: true}]);
  assert.equal(blocks[0]!.styles!.filter(style => style.uri === "#later").map(style => blocks[0]!.text!.slice(style.start, style.end)).join(""), "Go now");
  const pdf = await PDFDocument.load(sync(createStoredZipArchive({"content.xml": content})));
  assert.equal(internalLinks(pdf).length, 2, "forward/backward bookmarks resolve; missing targets create no link");
});

it("resolves long Unicode bookmark names on later pages without fetching", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("Must not fetch bookmarks");});
  const name = "Résumé&amp;" + "x".repeat(9000);
  const content = encode(`<office:document-content ${ns}><office:body><office:text><text:p><text:bookmark text:name="start"/><text:a xlink:href="#${name}">Forward</text:a></text:p>${"<text:p>Filler</text:p>".repeat(60)}<text:p><text:bookmark text:name="${name}"/>Target <text:a xlink:href="#start">Back</text:a></text:p></office:text></office:body></office:document-content>`);
  const output = sync(createStoredZipArchive({"content.xml": content})), pdf = await PDFDocument.load(output), links = internalLinks(pdf);
  assert.equal(links.length, 2);
  assert.ok(pdf.getPageCount() > 1);
  const forward = links[0]!.lookup(PDFName.of("Dest"), PDFArray), back = links[1]!.lookup(PDFName.of("Dest"), PDFArray);
  assert.equal(forward.get(0).toString(), pdf.getPage(pdf.getPageCount() - 1).ref.toString());
  assert.equal(back.get(0).toString(), pdf.getPage(0).ref.toString());
  assert.equal(fetch.mock.callCount(), 0);
});
