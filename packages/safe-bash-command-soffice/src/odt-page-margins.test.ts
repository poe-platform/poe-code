import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(margins: string, body = "ODT marker", selection = "default", defaults = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Body" style:family="paragraph" ${selection === "inherited" ? 'style:parent-style-name="Parent"' : selection === "explicit" ? 'style:master-page-name="Selected"' : ""}/></office:automatic-styles><office:body><office:text><text:p text:style-name="Body">${body}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:style style:name="Parent" style:family="paragraph" style:master-page-name="Selected"/>${defaults ? `<style:default-page-layout><style:page-layout-properties ${defaults}/></style:default-page-layout>` : ""}</office:styles><office:automatic-styles><style:page-layout style:name="Wrong"><style:page-layout-properties fo:margin="3in"/></style:page-layout><style:page-layout style:name="Layout"><style:page-layout-properties ${margins}/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="${selection === "default" ? "Layout" : "Wrong"}"/><style:master-page style:name="Selected" style:page-layout-name="Layout"/></office:master-styles></office:document-styles>`)
  });
}

async function convert(input: Uint8Array, route: "command" | "file", success = true) {
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, success ? 0 : 1, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  const output = await readFuseFile(fs, "/input.pdf");
  if (!success) { assert.deepEqual(output, previous); return undefined!; }
  return PdfDocument.load(output);
}

// The 11pt default font places its baseline 10.3pt below an authored top margin.
for (const route of ["command", "file"] as const) {
  it(`uses the attached ODT page margins for body positioning (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-page-margins/input.odt", import.meta.url)));
    const pdf = await convert(input, route), page = pdf.getPage(0), glyph = page.evaluateDisplayList().glyphs[0]!;
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.extractText().trim(), "ODT marker");
    assert.equal(glyph.matrix[4], 144);
    assert.ok(Math.abs(page.height - glyph.baselineY - 118.3) < 0.01);
  });

  for (const selection of ["default", "explicit", "inherited"]) it(`resolves margins from the ${selection} master page (${route})`, async () => {
    const pdf = await convert(document('fo:margin-left="2.54cm" fo:margin-top="12.7mm"', undefined, selection), route);
    const page = pdf.getPage(0), glyph = page.evaluateDisplayList().glyphs[0]!;
    assert.ok(Math.abs(glyph.matrix[4] - 72) < 0.01);
    assert.ok(Math.abs(page.height - glyph.baselineY - 46.3) < 0.01);
  });

  it(`keeps absent margins and honors explicit zero and default page margins (${route})`, async () => {
    for (const [margins, defaults, left, top] of [
      ["", "", 54, 72],
      ['fo:margin="0pt"', "", 0, 10.3],
      ['fo:margin="1in" fo:margin-left="0in"', "", 0, 82.3],
      ['fo:margin-left="0pt"', 'fo:margin="1in"', 0, 82.3],
      ['fo:margin-left="0.75in" fo:margin-right="0.75in" fo:margin-top="1in" fo:margin-bottom="0.75in"', "", 54, 82.3]
    ] as const) {
      const pdf = await convert(document(margins, undefined, undefined, defaults), route), page = pdf.getPage(0), glyph = page.evaluateDisplayList().glyphs[0]!;
      assert.equal(glyph.matrix[4], left);
      assert.ok(Math.abs(page.height - glyph.baselineY - top) < 0.01);
    }
  });

  it(`uses both horizontal margins for wrapping and repeats vertical margins on every page (${route})`, async () => {
    const body = Array.from({length: 120}, () => "margin").join(" ");
    const wide = await convert(document('fo:margin="0pt"', body), route);
    const narrow = await convert(document('fo:margin-left="2in" fo:margin-right="4in" fo:margin-top="1.5in" fo:margin-bottom="7in"', body), route);
    assert.equal(wide.pageCount, 1);
    assert.ok(narrow.pageCount > wide.pageCount);
    let count = 0;
    for (let index = 0; index < narrow.pageCount; index++) {
      const page = narrow.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
      assert.equal(glyphs[0]!.matrix[4], 144);
      assert.ok(Math.abs(page.height - glyphs[0]!.baselineY - 118.3) < 0.01);
      assert.ok(glyphs.every(glyph => glyph.matrix[4] >= 144 && glyph.matrix[4] + glyph.advanceWidth <= page.width - 288 + 0.01));
      assert.ok(glyphs.every(glyph => glyph.baselineY >= 504));
      count += page.extractText().split("margin").length - 1;
    }
    assert.equal(count, 120);
    const lower = await convert(document('fo:margin-left="2in" fo:margin-right="4in" fo:margin-top="1.5in" fo:margin-bottom="0pt"', body), route);
    assert.ok(lower.pageCount < narrow.pageCount);
  });

  it(`does not publish partial output for invalid page margins (${route})`, async () => {
    for (const margins of ['fo:margin-left="-1in"', 'fo:margin="NaNpt"', 'fo:margin="10in"']) await convert(document(margins), route, false);
  });
}
