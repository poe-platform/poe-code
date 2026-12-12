import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"];
  let stderr = "";
  const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...streams}) :
    await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), ...streams});
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
}
function document(notes = true) {
  const note = (number: number, body: string) => notes ? `<text:note text:note-class="footnote"><text:note-citation>${number}</text:note-citation><text:note-body><text:p>${body}</text:p></text:note-body></text:note>` : "";
  return createStoredZipArchive({"content.xml": encode(`<office:document-content ${namespaces}><office:body><office:text><text:p>Before${note(1, "FIRST NOTE")}after.</text:p><text:p>Next${note(2, "SECOND NOTE")}paragraph.</text:p>${"<text:p>Filler</text:p>".repeat(65)}<text:p>Later${note(3, "LATER NOTE")}reference.</text:p></office:text></office:body></office:document-content>`)});
}
for (const route of ["command", "file"] as const) test(`ODT footnotes retain references and page-bottom stories (${route})`, async () => {
  const pdf = await convert(document(), route), plain = await convert(document(false), route);
  const first = pdf.getPage(0).evaluateDisplayList().glyphs;
  const body = first.filter(g => g.baselineY > 100);
  assert.ok(body.map(g => g.unicode).join("").startsWith("Before1after.Next2paragraph."));
  const baseline = plain.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(body[0]!.baselineY, baseline[0]!.baselineY);
  assert.equal(body[13]!.baselineY, baseline[12]!.baselineY);
  for (const offset of [6, 17]) {
    assert.ok(body[offset]!.fontSize < body[0]!.fontSize);
    assert.ok(body[offset]!.baselineY > body[offset - 1]!.baselineY);
    assert.equal(body[offset + 1]!.baselineY, body[offset - 1]!.baselineY);
  }
  const bottom = first.filter(g => g.baselineY < 100);
  assert.equal(bottom.map(g => g.unicode).join(""), "1FIRST NOTE2SECOND NOTE");
  assert.ok(bottom[0]!.baselineY > bottom.at(-1)!.baselineY);
  const last = pdf.getPage(pdf.pageCount - 1);
  assert.ok(last.evaluateDisplayList().glyphs.filter(g => g.baselineY > 100).map(g => g.unicode).join("").includes("Later3reference."));
  assert.ok(last.extractText().includes("LATER NOTE"));
  assert.equal(last.evaluateDisplayList().glyphs.filter(g => g.baselineY < 100).map(g => g.unicode).join(""), "3LATER NOTE");
  assert.ok(!pdf.getPage(0).extractText().includes("LATER NOTE"));
});

for (const route of ["command", "file"] as const) test(`ODT supplied footnote keeps body baselines (${route})`, async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-footnote/input.odt", import.meta.url))), route);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const body = glyphs.filter(g => g.baselineY > 100), note = glyphs.filter(g => g.baselineY < 100);
  assert.equal(body.map(g => g.unicode).join(""), "Before 1after.Second body paragraph.");
  assert.equal(note.map(g => g.unicode).join(""), "1FOOTNOTE MARKER");
  assert.ok(Math.abs(body[0]!.baselineY - body[14]!.baselineY - 13.8) < 0.001);
  assert.ok(body[7]!.fontSize < body[0]!.fontSize);
  assert.ok(body[7]!.baselineY > body[0]!.baselineY);
});

for (const failure of ["input limit", "output limit", "cancellation"] as const) test(`ODT footnote preserves source and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(), previous = encode("previous PDF");
  await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
  const reason = new Error("cancel ODT footnote");
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""),
    stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}}),
  error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});

// Recorded LibreOffice WASM baselines, measured from the top of a 792pt page.
// The sans and serif faces use the corresponding Standard 14 metric substitute.
for (const route of ["command", "file"] as const) for (const variant of ["input", "two", "later", "serif18"] as const)
  test(`ODT footnote story retains authored font and measured placement (${variant}, ${route})`, async () => {
    const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odt-footnote/${variant}.odt`, import.meta.url))), route);
    assert.equal(pdf.pageCount, variant === "later" ? 2 : 1);
    for (let page = 0; page < pdf.pageCount; page++) {
      const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
      const notes = glyphs.filter(glyph => glyph.baselineY < 100);
      const expected = variant === "serif18" ? [734.1] : variant === "two" ? [721.65, 735.45] : [735.45];
      const baselines = [...new Set(notes.map(glyph => glyph.baselineY))];
      assert.equal(baselines.length, expected.length);
      for (const [index, top] of expected.entries()) {
        const baseline = baselines[index]!;
        assert.ok(Math.abs(792 - baseline - top) <= 0.1, `expected baseline ${top}, got ${792 - baseline}`);
        const line = notes.filter(glyph => glyph.baselineY === baseline);
        assert.equal(line.map(glyph => glyph.unicode).join(""), `${page + index + 1}FOOTNOTE ${page + index ? "SECOND" : "MARKER"}`);
        assert.ok(line.every(glyph => glyph.fontSize === (variant === "serif18" ? 18 : 12)));
        assert.ok(line.every(glyph => glyph.fontName === (variant === "serif18" ? "Times-Roman" : "Helvetica")));
        assert.ok(Math.abs(line[1]!.bbox[0] - line[0]!.bbox[0] - (variant === "serif18" || variant === "later" ? 17 : 6.65)) < 0.15);
      }
      const body = glyphs.filter(glyph => glyph.baselineY > 100);
      assert.ok(Math.abs(792 - body[0]!.baselineY - 65.25) < 0.1);
      const marker = body.find(glyph => glyph.unicode === String(page + 1))!;
      assert.equal(marker.fontSize, 7);
      assert.ok(marker.baselineY > body[0]!.baselineY);
    }
  });

for (const route of ["command", "file"] as const) test(`ODT footnote retains inherited paragraph and inline styles (${route})`, async () => {
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content ${namespaces}>
    <office:automatic-styles>
      <style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="Times New Roman" fo:font-size="18pt"/></style:style>
      <style:style style:name="Note" style:family="paragraph" style:parent-style-name="Base"/>
      <style:style style:name="Emphasis" style:family="text"><style:text-properties fo:font-family="Arial" fo:font-size="12pt" fo:font-weight="bold" fo:font-style="italic" fo:color="#ff0000"/></style:style>
    </office:automatic-styles>
    <office:body><office:text><text:p>Body<text:note text:note-class="footnote"><text:note-citation>1</text:note-citation>
      <text:note-body><text:p text:style-name="Note">Serif <text:span text:style-name="Emphasis">red</text:span> serif</text:p><text:p text:style-name="Note">Second line</text:p></text:note-body>
    </text:note>after.</text:p></office:text></office:body></office:document-content>`)});
  const pdf = await convert(input, route);
  const note = pdf.getPage(0).evaluateDisplayList().glyphs.filter(glyph => glyph.baselineY < 100);
  assert.equal(note.map(glyph => glyph.unicode).join(""), "1Serif red serifSecond line");
  const emphasized = note.slice(7, 10);
  assert.equal(emphasized.map(glyph => glyph.unicode).join(""), "red");
  assert.ok(emphasized.every(glyph => glyph.fontName === "Helvetica-BoldOblique" && glyph.fontSize === 12));
  assert.ok(emphasized.every(glyph => glyph.color.r === 1 && glyph.color.g === 0 && glyph.color.b === 0));
  assert.ok([...note.slice(0, 7), ...note.slice(10)].every(glyph => glyph.fontName === "Times-Roman" && glyph.fontSize === 18));
  assert.ok(note[0]!.baselineY > note.at(-1)!.baselineY);
  assert.equal(note[0]!.bbox[0], note[16]!.bbox[0]);
  assert.equal(note[1]!.bbox[0] - note[0]!.bbox[0], 17);
});

for (const route of ["command", "file"] as const) for (const variant of ["indent36", "two-lines"] as const)
  test(`ODT footnote retains paragraph indents and continuation origins (${variant}, ${route})`, async () => {
    const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odt-footnote/${variant}.odt`, import.meta.url))), route);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const note = glyphs.filter(glyph => glyph.baselineY < 100);
    const expected = variant === "indent36" ? [75.7, 90.1] : [54.1, 60.75];
    for (const [index, x] of expected.entries())
      assert.ok(Math.abs(note[index]!.bbox[0] - x) < 0.15, `expected x ${x}, got ${note[index]!.bbox[0]}`);
    if (variant === "two-lines") {
      const continuation = note.find(glyph => glyph.baselineY !== note[0]!.baselineY)!;
      assert.equal(continuation.unicode, "S");
      assert.ok(Math.abs(continuation.bbox[0] - 54.1) < 0.15);
      assert.ok(Math.abs(note[0]!.baselineY - continuation.baselineY - 13.8) < 0.1);
    }
    assert.equal(glyphs.filter(glyph => glyph.baselineY > 100).map(glyph => glyph.unicode).join(""), "Before 1after.Second body paragraph.");
  });

for (const route of ["command", "file"] as const) test(`ODT footnote wraps within inherited margins (${route})`, async () => {
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content ${namespaces}>
    <office:automatic-styles>
      <style:style style:name="Base" style:family="paragraph"><style:paragraph-properties fo:margin-left="36pt" fo:margin-right="360pt" fo:text-indent="-14.4pt"/><style:text-properties fo:font-family="Arial" fo:font-size="12pt"/></style:style>
      <style:style style:name="Note" style:family="paragraph" style:parent-style-name="Base"/>
    </office:automatic-styles>
    <office:body><office:text><text:p>Body<text:note text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body>
      <text:p text:style-name="Note">${"word ".repeat(12)}end</text:p>
    </text:note-body></text:note>after.</text:p></office:text></office:body></office:document-content>`)});
  const pdf = await convert(input, route);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const marker = glyphs.find(glyph => glyph.unicode === "1" && glyph.fontSize === 12)!;
  const note = glyphs.filter(glyph => glyph.baselineY <= marker.baselineY);
  assert.ok(Math.abs(marker.bbox[0] - 75.6) < 0.01);
  assert.ok(Math.abs(note[1]!.bbox[0] - 90) < 0.01);
  const baselines = [...new Set(note.map(glyph => glyph.baselineY))];
  assert.ok(baselines.length > 1);
  for (const baseline of baselines.slice(1)) {
    const line = note.filter(glyph => glyph.baselineY === baseline);
    assert.equal(line[0]!.bbox[0], 90);
    assert.ok(line.at(-1)!.bbox[2] <= 198);
  }
  assert.equal(note.map(glyph => glyph.unicode).join("").split(" ").join(""), `1${"word".repeat(12)}end`);
});
