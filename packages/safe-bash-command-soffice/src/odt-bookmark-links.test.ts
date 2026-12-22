import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PDFDocument, PDFDict, PDFName, PDFArray, PDFNumber, PDFString, PDFHexString } from "pdf-lib";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

function document(linked = true, prefix = "Before ", name = "target") {
  // Keep text portion boundaries identical when disabling the annotations.
  const link = (target: string, text: string) => `<text:a xlink:href="${linked ? target : ""}">${text}</text:a>`;
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><office:automatic-styles><style:style style:name="Next" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style></office:automatic-styles><office:body><office:text>
  <text:p>Before <text:bookmark text:name="start"/>START ${link(`#${name}`, "FORWARD")} ${link("#missing", "MISSING")} ${link("https://example.test/target", "EXTERNAL")}</text:p>
  <text:p text:style-name="Next">Second page</text:p>
  <text:p>${prefix}<text:bookmark-start text:name="${name}"/>TARGET<text:bookmark-end text:name="${name}"/> ${link("#start", "BACKWARD")}</text:p>
  </office:text></office:body></office:document-content>`)});
}

async function convert(source = document(), range?: string) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", source);
  let diagnostic = "";
  const args = ["--headless", "--convert-to", range ? `pdf:writer_pdf_Export:${JSON.stringify({PageRange: range})}` : "pdf", "/input.odt"];
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
  return readFuseFile(fs, "/input.pdf");
}

it("resolves forward and backward ODT bookmarks to their paginated text coordinates", async () => {
  const output = await convert(), pdf = await PDFDocument.load(output), rendered = PdfDocument.load(output);
  const control = PdfDocument.load(await convert(document(false)));
  assert.equal(pdf.getPageCount(), 2);
  for (const [page, targetPage, label] of [[0, 1, "TARGET"], [1, 0, "START"]] as const) {
    assert.deepEqual(rendered.renderPageToPng(page, {scale: 0.5}), control.renderPageToPng(page, {scale: 0.5}));
    const annotations = pdf.getPage(page).node.Annots()!;
    assert.equal(annotations?.size(), page ? 1 : 2);
    const action = annotations.lookup(0, PDFDict).lookup(PDFName.of("A"), PDFDict);
    assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/GoTo");
    const destination = action.lookup(PDFName.of("D"), PDFArray);
    assert.equal(destination.get(0).toString(), pdf.getPage(targetPage).ref.toString());
    assert.equal(destination.get(1).toString(), "/XYZ");
    const glyphs = rendered.getPage(targetPage).evaluateDisplayList().glyphs;
    const text = glyphs.map(g => g.unicode).join("");
    const glyph = glyphs[text.indexOf(label)]!;
    assert.ok(Math.abs(destination.lookup(2, PDFNumber).asNumber() - glyph.bbox[0]) < 2);
    const top = Math.max(...glyphs.slice(text.indexOf(label), text.indexOf(label) + label.length).map(g => g.bbox[3]));
    const target = destination.lookup(3, PDFNumber).asNumber();
    assert.ok(target >= top, `${label}: navigation must not clip the target text`);
    assert.ok(target <= top + glyph.fontSize / 2, `${label}: destination must stay near the target line`);
  }
  const external = pdf.getPage(0).node.Annots()!.lookup(1, PDFDict).lookup(PDFName.of("A"), PDFDict);
  assert.equal(external.lookup(PDFName.of("S"), PDFName).toString(), "/URI");
});

for (const range of ["1", "2", "2,1"]) it(`remaps or removes ODT bookmark destinations for PageRange ${range}`, async () => {
  const pdf = await PDFDocument.load(await convert(document(), range));
  if (range === "1") assert.equal(pdf.getPage(0).node.Annots()?.size(), 1);
  else if (range === "2") assert.equal(pdf.getPage(0).node.Annots()?.size() ?? 0, 0);
  else {
    const action = pdf.getPage(0).node.Annots()!.lookup(0, PDFDict).lookup(PDFName.of("A"), PDFDict);
    assert.equal(action.lookup(PDFName.of("D"), PDFArray).get(0).toString(), pdf.getPage(1).ref.toString());
  }
});

for (const kind of ["internal", "external"]) it(`matches the supplied ODT ${kind} link reference`, async () => {
  const source = new Uint8Array(await readFile(new URL(`./fixtures/odt-navigation-${kind}-link.odt`, import.meta.url)));
  const output = await convert(source), pdf = await PDFDocument.load(output), display = PdfDocument.load(output);
  assert.equal(pdf.getPageCount(), 2);
  assert.equal(display.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "Read TARGET LINK");
  assert.equal(display.getPage(1).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "TARGET PARAGRAPH");
  const annotations = pdf.getPage(0).node.Annots()!;
  assert.equal(annotations.size(), 1);
  const action = annotations.lookup(0, PDFDict).lookup(PDFName.of("A"), PDFDict);
  assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), kind === "internal" ? "/GoTo" : "/URI");
  if (kind === "internal") {
    const destination = action.lookup(PDFName.of("D"), PDFArray);
    assert.equal(destination.get(0).toString(), pdf.getPage(1).ref.toString());
    // The recorded LibreOffice WASM destination is the line top, 54pt from the page top.
    assert.ok(Math.abs(destination.lookup(3, PDFNumber).asNumber() - (pdf.getPage(1).getHeight() - 54)) < 0.01);
  }
  else assert.equal(action.lookup(PDFName.of("URI"), PDFString, PDFHexString).decodeText(), "https://example.test/target");
});

it("resolves a bookmark after natural pagination within a wrapped paragraph and decodes its name once", async () => {
  const output = await convert(document(true, "padding ".repeat(1000), "é&amp;amp;target"));
  const pdf = await PDFDocument.load(output), display = PdfDocument.load(output);
  const targetPage = Array.from({length: pdf.getPageCount()}, (_, i) => i).find(i => display.getPage(i).evaluateDisplayList().glyphs.map(g => g.unicode).join("").includes("TARGET"))!;
  assert.ok(targetPage > 1);
  const action = pdf.getPage(0).node.Annots()!.lookup(0, PDFDict).lookup(PDFName.of("A"), PDFDict);
  assert.equal(action.lookup(PDFName.of("D"), PDFArray).get(0).toString(), pdf.getPage(targetPage).ref.toString());
});

for (const mode of ["cancel", "output-limit"] as const) it(`keeps input and prior PDF intact on internal bookmark ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel bookmark export");
  const source = document(), previous = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.odt", source);
  await writeFuseFile(fs, "/input.pdf", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
    filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
    inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(failure), 0); }},
    stdout: {async write() {}}, stderr: {async write() {}}
  }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
});
