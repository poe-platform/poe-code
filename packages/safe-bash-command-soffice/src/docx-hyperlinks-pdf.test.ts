import assert from "node:assert/strict";
import { it } from "node:test";
import { PDFDocument, PDFDict, PDFName, PDFString, PDFHexString } from "pdf-lib";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, mkdirFusePath } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeCli, runSofficeFileCli } from "./index.js";

const target = "https://example.org/help?a=1&b=2";
const email = "mailto:support@example.org";
function document(linked: boolean, invalid = false, boldSupport = false) {
  const run = (text: string, style = "") => `<w:r><w:rPr>${style}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const link = (id: string, text: string) => linked ? `<w:hyperlink r:id="${id}">${text}</w:hyperlink>` : text;
  const body = `<w:p>${run("Contact ")}${link("help", run("sup", boldSupport ? "<w:b/>" : "") + run("port", "<w:b/>"))}${run(" and ")}${link("email", run("email"))}${run(" today")}</w:p>`
    + `<w:p>${run("Préface ")}${link("help", run("wrapped ".repeat(11) + "label", "<w:i/>"))}${run(" after")}</w:p>`;
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}<w:sectPr><w:pgSz w:w="${invalid ? "0" : "12240"}"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": new TextEncoder().encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="help" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${target.replaceAll("&", "&amp;")}" TargetMode="External"/><Relationship Id="email" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${email}" TargetMode="External"/></Relationships>`)
  });
}

for (const route of ["sync", "bytes", "file", "soffice", "libreoffice"] as const) it(`preserves DOCX PDF link targets and per-line geometry (${route})`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Must not fetch destinations"); });
  let control: Uint8Array | undefined;
  for (const [linked, boldSupport] of [[false, false], [false, true], [true, false]] as const) {
    const source = document(linked, false, boldSupport), original = source.slice(), fs = createMemoryFuseFileSystem();
    const previous = Uint8Array.of(1, 2, 3), files = new Map([["/input.docx", source], ["/out/input.pdf", previous]]);
    await mkdirFusePath(fs, "/out");
    await writeFuseFile(fs, "/input.docx", source);
    await writeFuseFile(fs, "/out/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
    const convert = () => route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? runSofficeCli(args, files) : route === "file" ? runSofficeFileCli(args, {filesystem: fs, ...io}) :
      (route === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({command: route, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    const result = await convert();
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const output = route === "sync" || route === "bytes" ? files.get("/out/input.pdf")! : await readFuseFile(fs, "/out/input.pdf");
    const pdf = PdfDocument.load(output), display = pdf.getPage(0).evaluateDisplayList();
    assert.ok(pdf.extractText().includes("Contact support and email today"));
    // An independent PDF parser verifies /Link and /URI, not just extracted labels.
    const independent = await PDFDocument.load(output);
    const annotations = independent.getPage(0).node.Annots();
    assert.equal(annotations?.size() ?? 0, linked ? 4 : 0);
    if (linked) {
      const uris = [];
      for (let index = 0; index < annotations!.size(); index++) {
        const annotation = annotations!.lookup(index, PDFDict);
        assert.equal(annotation.lookup(PDFName.of("Subtype"), PDFName).toString(), "/Link");
        const action = annotation.lookup(PDFName.of("A"), PDFDict);
        assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/URI");
        uris.push(action.lookup(PDFName.of("URI"), PDFString, PDFHexString).decodeText());
      }
      assert.deepEqual(uris, [target, email, target, target]);
      const glyphs = display.glyphs.filter(glyph => glyph.unicode.trim());
      const label = glyphs.map(g => g.unicode).join("");
      for (const [text, uri] of [["support", target], ["email", email], ["wrapped ".repeat(11) + "label", target]]) {
        const compact = text!.split(" ").join("");
        const start = label.indexOf(compact);
        assert.ok(start >= 0, label);
        const linkedGlyphs = glyphs.slice(start, start + compact.length);
        // Writer selects the logical line box; font ink may extend outside it.
        for (const glyph of linkedGlyphs) {
          const x = (glyph.bbox[0] + glyph.bbox[2]) / 2, y = (glyph.bbox[1] + glyph.bbox[3]) / 2;
          assert.ok(display.annotations.some(a => a.uri === uri && x >= a.rect[0] - 0.01 && x <= a.rect[2] + 0.01 && y >= a.rect[1] - 0.01 && y <= a.rect[3] + 0.01), `uncovered ${glyph.unicode}`);
        }
      }
      // Actual Matbee 2.7.2 / LibreOffice WASM 24.8.8 imports implicit sup
      // using the native link's final bold run. These are recorded bounds.
      const firstLine = display.annotations.filter(a => Math.abs(a.rect[3] - 720) < 0.01).sort((a, b) => a.rect[0] - b.rect[0]);
      assert.equal(firstLine.length, 2);
      for (const [index, rect] of [[108.993, 706.55, 144.807, 720], [166.543, 706.55, 191.207, 720]].entries())
        for (const [edge, value] of rect.entries()) assert.ok(Math.abs(firstLine[index]!.rect[edge]! - value) < 0.01,
          `first-line link ${index}, edge ${edge}: ${firstLine[index]!.rect[edge]} vs ${value}`);
      for (const text of ["Contact", "and", "today", "Préface", "after"]) {
        const start = label.indexOf(text);
        for (const glyph of glyphs.slice(start, start + text.length)) assert.ok(!display.annotations.some(a => (glyph.bbox[0] + glyph.bbox[2]) / 2 > a.rect[0] && (glyph.bbox[0] + glyph.bbox[2]) / 2 < a.rect[2] && (glyph.bbox[1] + glyph.bbox[3]) / 2 > a.rect[1] && (glyph.bbox[1] + glyph.bbox[3]) / 2 < a.rect[3]), `unrelated ${text} linked`);
      }
    }
    const picture = pdf.renderPageToPng(0, {scale: 0.5});
    const painted = display.glyphs.flatMap(glyph => [...glyph.unicode].map(char => ({char, bold: glyph.fontName.endsWith("-Bold")})));
    const support = painted.map(glyph => glyph.char).join("").indexOf("support");
    assert.ok(support >= 0);
    assert.deepEqual(painted.slice(support, support + 7).map(glyph => glyph.bold),
      [linked || boldSupport, linked || boldSupport, linked || boldSupport, true, true, true, true]);
    if (linked) assert.deepEqual(picture, control, "inherited bold link matches explicitly bold plain paint");
    control = picture;
    const invalid = document(linked, true);
    files.set("/input.docx", invalid); await writeFuseFile(fs, "/input.docx", invalid);
    assert.notEqual((await convert()).exitCode, 0);
    assert.deepEqual(route === "sync" || route === "bytes" ? files.get("/out/input.pdf") : await readFuseFile(fs, "/out/input.pdf"), output);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), invalid);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

for (const route of ["sync", "file"] as const) it(`keeps exact URI metadata across DOCX page breaks and PDF page selection (${route})`, async () => {
  const expected = "https://example.org/é?q=&amp;#part";
  const source = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode('<w:document xmlns:w="w" xmlns:r="r"><w:body><w:p><w:r><w:t>Before </w:t></w:r><w:hyperlink r:id="external"><w:r><w:t>open</w:t><w:br w:type="page"/><w:t>continue</w:t></w:r></w:hyperlink><w:r><w:t> after</w:t></w:r></w:p><w:p><w:hyperlink w:anchor="local"><w:r><w:t>Internal</w:t></w:r></w:hyperlink><w:hyperlink r:id="image"><w:r><w:t>Image</w:t></w:r></w:hyperlink><w:hyperlink r:id="missing"><w:r><w:t>Missing</w:t></w:r></w:hyperlink></w:p></w:body></w:document>'),
    "word/_rels/document.xml.rels": new TextEncoder().encode('<Relationships><Relationship Id="external" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.org/é?q=&#x26;amp;#part" TargetMode="External"/><Relationship Id="image" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://example.org/image" TargetMode="External"/></Relationships>')
  });
  for (const selected of [false, true]) {
    const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", source]]);
    await writeFuseFile(fs, "/input.docx", source);
    const args = ["--convert-to", selected ? 'pdf:writer_pdf_Export:{"PageRange":{"type":"string","value":"2"}}' : "pdf", "/input.docx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const output = route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    const pdf = await PDFDocument.load(output);
    assert.equal(pdf.getPageCount(), selected ? 1 : 2);
    for (const page of pdf.getPages()) {
      const annotations = page.node.Annots()!;
      assert.equal(annotations.size(), 1);
      const action = annotations.lookup(0, PDFDict).lookup(PDFName.of("A"), PDFDict);
      assert.equal(action.lookup(PDFName.of("URI"), PDFString, PDFHexString).decodeText(), expected);
    }
  }
});
