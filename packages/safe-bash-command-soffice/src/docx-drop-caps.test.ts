import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli} from "./index.js";
import reference from "./fixtures/docx-drop-caps/reference.json" with {type: "json"};

// Recorded Matbee 2.7.2 / LibreOffice WASM controls, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no reference runtime in tests.
for (const expected of reference) it(`flows DOCX drop caps with their paragraph: ${expected.id}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-drop-caps/docx-drop-caps-${expected.id}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    const characters = (text: string) => [...text].filter(c => c.trim()).sort();
    assert.deepEqual(characters(glyphs.map(g => g.unicode).join("")), characters(expected.spans.map(s => s.text).join("")));
    const caps = glyphs.filter(g => g.fontSize > 20);
    assert.equal(caps.length, expected.capGlyphs.length);
    for (const [index, cap] of caps.entries()) {
      assert.equal(cap.unicode, expected.capGlyphs[index]!.text);
      assert.ok(Math.abs(cap.matrix[4] - expected.capGlyphs[index]!.x) < 0.001, `cap glyph X ${cap.unicode}`);
    }
    for (const span of expected.spans) {
      const line = glyphs.filter(g => Math.abs(page.height - g.baselineY - span.y) < 0.01 && Math.abs(g.fontSize - span.size) < 0.01);
      assert.equal(line.map(g => g.unicode).join("").trimEnd(), span.text.trimEnd(), `line ${span.text}`);
      assert.ok(Math.abs(line[0]!.matrix[4] - span.x) < 0.01, `line X ${span.text}: ${line[0]!.matrix[4]} versus ${span.x}`);
      assert.equal(line[0]!.fontName.replace("-Regular", ""), span.font.replace("-Regular", ""));
      assert.deepEqual(line[0]!.color, {r: (span.color >> 16) / 255, g: (span.color >> 8 & 255) / 255, b: (span.color & 255) / 255});
    }
  } finally {await fs.destroy();}
});

for (const frame of ['w:dropCap="drop" w:lines="1"', 'w:dropCap="drop"', 'w:dropCap="drop" w:lines="0"', 'w:dropCap="none" w:lines="3"', 'w:x="100"'])
it(`joins only drop-cap frames and keeps run formatting (${frame})`, async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
    `<w:p><w:pPr><w:framePr ${frame}/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="0066CC"/></w:rPr><w:t>A</w:t></w:r></w:p>` +
    `<w:p><w:r><w:t>mber</w:t></w:r></w:p><w:p><w:r><w:t>FOLLOWING</w:t></w:r></w:p></w:body></w:document>`)});
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), input);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "AmberFOLLOWING");
  assert.equal(glyphs[0]!.baselineY === glyphs[1]!.baselineY, frame.startsWith('w:dropCap="drop"'));
  assert.ok(glyphs[0]!.fontName.includes("Bold"));
  assert.deepEqual(glyphs[0]!.color, {r: 0, g: 0.4, b: 0.8});
  assert.ok(glyphs.slice(1).every(g => !g.fontName.includes("Bold")));
  assert.ok(glyphs[5]!.baselineY < glyphs[4]!.baselineY);
});

it("keeps an unpaired drop-cap paragraph before a table or at the document end", async () => {
  const paragraph = '<w:p><w:pPr><w:framePr w:dropCap="drop" w:lines="3"/></w:pPr><w:r><w:t>A</w:t></w:r></w:p>';
  const table = '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>CELL</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph}${table}${paragraph}</w:body></w:document>`)});
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "ACELLA");
  assert.ok(glyphs.every(g => g.fontSize <= 11));
  assert.ok(glyphs[0]!.baselineY > glyphs[1]!.baselineY && glyphs[1]!.baselineY > glyphs.at(-1)!.baselineY);
});
