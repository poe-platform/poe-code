import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PDFDocument, PDFRef, PDFDict, PDFName, PDFString, PDFHexString } from "pdf-lib";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

// Recorded inputs were compared with @matbee/libreoffice-converter 2.7.2 (LibreOfficeDev 24.8.8.0.0).
// Its default/ExportNotes=true output has one Text annotation; ExportNotes=false has none and identical body text.
const encode = (value: string) => new TextEncoder().encode(value);
const note = (author = "Zoë 李 😀", content = "Review &amp; café 😀") => `<office:annotation><dc:creator>${author}</dc:creator><dc:date>2026-01-01T00:00:00</dc:date><text:p>${content}</text:p></office:annotation>`;
function document(body: string) {
  return createStoredZipArchive({"mimetype": encode("application/vnd.oasis.opendocument.text"), "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});
}
async function convert(source: Uint8Array, filter: unknown = undefined, route = "command") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", source);
  const args = ["--headless", "--convert-to", filter === undefined ? "pdf" : `pdf:writer_pdf_Export:${JSON.stringify({ExportNotes: filter})}`, "--outdir", "/output", "/input.odt"];
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "output"]);
  return readFuseFile(fs, "/output/input.pdf");
}
async function annotations(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes);
  return pdf.getPages().flatMap((page, pageIndex) => {
    const values = page.node.Annots();
    return Array.from({length: values?.size() ?? 0}, (_, i) => {
      assert.ok(values!.get(i) instanceof PDFRef, "comments must be indirect objects for reader enumeration and editing");
      const value = values!.lookup(i, PDFDict);
      const string = (key: string) => value.lookupMaybe(PDFName.of(key), PDFString, PDFHexString)?.decodeText();
      return {page: pageIndex, subtype: value.lookup(PDFName.of("Subtype"), PDFName).toString(), contents: string("Contents"), author: string("T"), date: string("M"), rect: value.lookup(PDFName.of("Rect"))!.toString()};
    });
  });
}
function sameBody(actual: Uint8Array, expected: Uint8Array) {
  const a = PdfDocument.load(actual), b = PdfDocument.load(expected);
  assert.equal(a.pageCount, b.pageCount);
  for (let page = 0; page < a.pageCount; page++) {
    const body = (pdf: PdfDocument) => pdf.getPage(page).evaluateDisplayList().glyphs.map(({unicode, bbox, fontSize, fontName}) => ({unicode, bbox, fontSize, fontName}));
    assert.deepEqual(body(a), body(b));
    assert.deepEqual(a.getPage(page).renderToPng( {scale: 0.5, hideAnnotations: true}), b.getPage(page).renderToPng( {scale: 0.5, hideAnnotations: true}));
  }
}
for (const route of ["command", "file"]) for (const filter of [undefined, {type: "boolean", value: "true"}, {type: "boolean", value: "false"}, false]) {
  it(`retains recorded ODT comments outside the body (${route}, ${JSON.stringify(filter)})`, async () => {
    const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odt-comments/odt-note-${name}.odt`, import.meta.url)));
    const plain = await convert(await fixture("plain"), undefined, route), output = await convert(await fixture("comment"), filter, route);
    sameBody(output, plain);
    const notes = await annotations(output), enabled = filter === undefined || typeof filter === "object" && filter.value === "true";
    assert.equal(notes.length, enabled ? 1 : 0);
    if (enabled) {
      assert.equal(notes[0]!.subtype, "/Text");
      assert.equal(notes[0]!.contents, "COMMENT MARKER");
      assert.equal(notes[0]!.author, "Review Author");
      assert.equal(notes[0]!.date, "D:20260101000000Z");
      const anchor = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs.find(g => g.unicode === "a")!;
      const rect = notes[0]!.rect.slice(1, -1).trim().split(" ").map(Number);
      assert.ok(Math.abs(rect[0]! - anchor.bbox[0]) < 1, "comment is anchored before 'after'");
      assert.ok(rect[1]! <= anchor.bbox[3] && rect[3]! >= anchor.bbox[1]);
    }
  });
}
it("retains multiple Unicode comments at inline, end and empty-paragraph anchors", async () => {
  const body = (withNotes: boolean) => `<text:p>  Pré${withNotes ? note() + note("Second", "Other") : ""}face${withNotes ? note("End", "Last") : ""}</text:p><text:p>${withNotes ? note("Empty", "Only comment") : ""}</text:p>`;
  const output = await convert(document(body(true)));
  sameBody(output, await convert(document(body(false))));
  const notes = await annotations(output);
  assert.deepEqual(notes.map(n => [n.author, n.contents]), [["Zoë 李 😀", "Review & café 😀"], ["Second", "Other"], ["End", "Last"], ["Empty", "Only comment"]]);
  assert.equal(notes[0]!.rect, notes[1]!.rect);
  assert.notEqual(notes[1]!.rect, notes[2]!.rect);
  assert.notEqual(notes[2]!.rect, notes[3]!.rect);
});
for (const mode of ["cancel", "output-limit"] as const) it(`preserves source and existing output on comment ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel comments");
  const source = document(`<text:p>Body${note()}</text:p>`), previous = encode("previous output");
  await writeFuseFile(fs, "/input.odt", source); await writeFuseFile(fs, "/input.pdf", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {filesystem: fs, signal: controller.signal,
    limits: mode === "output-limit" ? {maxOutputBytes: 100} : {}, inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(failure), 0); }}, stdout: {async write() {}}, stderr: {async write() {}}}),
    error => mode === "cancel" ? error === failure : error instanceof RangeError);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), source); assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
});
it("keeps comments with their wrapped line and page", async () => {
  const body = (withNotes: boolean) => `<text:p>${"word ".repeat(900)}${withNotes ? note("Wrapped", "Later page") : ""}ANCHOR</text:p>`;
  const output = await convert(document(body(true))), control = await convert(document(body(false)));
  sameBody(output, control);
  const pdf = PdfDocument.load(output), notes = await annotations(output);
  assert.equal(notes.length, 1);
  assert.ok(notes[0]!.page > 0);
  const page = pdf.getPage(notes[0]!.page), glyph = page.evaluateDisplayList().glyphs.find(g => g.unicode === "A")!;
  const rect = notes[0]!.rect.slice(1, -1).trim().split(" ").map(Number);
  assert.ok(Math.abs(rect[0]! - glyph.bbox[0]) < 1);
  assert.ok(rect[1]! <= glyph.bbox[3] && rect[3]! >= glyph.bbox[1]);
});
it("retains comments in table cells", async () => {
  const body = (withNotes: boolean) => `<table:table xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><table:table-row><table:table-cell><text:p>Cell ${withNotes ? note("Cell", "Table note") : ""}ANCHOR</text:p></table:table-cell></table:table-row></table:table>`;
  const output = await convert(document(body(true)));
  sameBody(output, await convert(document(body(false))));
  const notes = await annotations(output);
  assert.deepEqual(notes.map(n => n.contents), ["Table note"]);
  const glyph = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs.find(g => g.unicode === "A")!;
  assert.ok(Math.abs(Number(notes[0]!.rect.slice(1, -1).trim().split(" ")[0]) - glyph.bbox[0]) < 1);
});
it("streams long Unicode comment content without truncation or double entity decoding", async () => {
  const content = "é😀&amp;".repeat(2000);
  const output = await convert(document(`<text:p>Body${note("Author", content.replaceAll("&", "&amp;"))}</text:p>`));
  assert.equal((await annotations(output))[0]!.contents, content);
});
it("anchors comments within bidirectional text", async () => {
  const body = (withNotes: boolean) => `<text:p>Before سلام ${withNotes ? note() : ""}AFTER end.</text:p>`;
  const output = await convert(document(body(true)));
  sameBody(output, await convert(document(body(false))));
  const notes = await annotations(output), glyph = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs.find(g => g.unicode === "A")!;
  assert.equal(notes.length, 1);
  assert.ok(Math.abs(Number(notes[0]!.rect.slice(1, -1).trim().split(" ")[0]) - glyph.bbox[0]) < 1);
});
