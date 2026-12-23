import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-note-distribute/reference.json" with {type: "json"};

// Recorded Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with verified reference fonts.
// Target paragraphs surround an explicit left reset; both and left are controls.
// The original endnote control has a separate 0.2pt baseline discrepancy.
for (const mode of ["sync", "command"] as const)
for (const sample of reference)
it(`${mode} retains note distribution: ${sample.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-distribute/${sample.name}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.ok(Math.abs(page.width - 300) < 0.01);
    assert.equal(page.height, 792);
    const glyphs = page.evaluateDisplayList().glyphs.filter(glyph => glyph.color.b > glyph.color.r && glyph.unicode.trim());
    const lines: {text: string; y: number; x: number[]}[] = [];
    for (const glyph of glyphs) {
      const y = 792 - glyph.baselineY;
      if (!lines.length || Math.abs(lines.at(-1)!.y - y) > 0.1) lines.push({text: "", y, x: []});
      lines.at(-1)!.text += glyph.unicode;
      lines.at(-1)!.x.push(glyph.matrix[4]);
      assert.equal(glyph.fontSize, 12);
      assert.ok(glyph.fontName?.includes(sample.font === "Courier New" ? "LiberationMono" : sample.font === "Arial" ? "LiberationSans" : "LiberationSerif"));
    }
    assert.deepEqual(lines.map(line => line.text), sample.lines.map(line => line.text));
    for (const [index, line] of lines.entries()) {
      const expected = sample.lines[index]!;
      assert.ok(Math.abs(line.y - expected.y) < 0.3, `line ${index} baseline: ${line.y} vs ${expected.y}`);
      const error = Math.max(...line.x.map((x, i) => Math.abs(x - expected.x[i]!)));
      assert.ok(error < 0.5, `line ${index} glyph X error: ${error}pt`);
    }
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
      mode === "sync" ? ["input.docx"] : ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const kind of ["footnote", "endnote"])
it(`distributes the first ${kind} paragraph and honors unexpanded manual breaks`, async () => {
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${ns}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="6000"/><w:pgMar w:left="1080" w:right="1080"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${ns}"><w:${kind} w:id="1"><w:p><w:pPr><w:pStyle w:val="Child"/><w:ind w:left="120" w:right="240" w:firstLine="120"/></w:pPr><w:r><w:${kind}Ref/><w:t>Short line</w:t><w:br/><w:t xml:space="preserve">Final </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r></w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${ns}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:jc w:val="distribute"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`,
    "word/settings.xml": `<w:settings xmlns:w="${ns}"><w:compat><w:doNotExpandShiftReturn/></w:compat></w:settings>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
    const text = glyphs.map(glyph => glyph.unicode).join("");
    assert.ok(text.includes("Short lineFinal bold"));
    const first = glyphs[text.indexOf("Short") - 1]!, final = glyphs[text.indexOf("Final")]!, last = glyphs.at(-1)!;
    assert.ok(Math.abs(first.matrix[4] - 66.1) < 0.2, "first-line indentation survives distribution");
    assert.ok(Math.abs(final.matrix[4] - 60.1) < 0.2, "wrapped indentation survives distribution");
    assert.ok(glyphs[text.indexOf("Final") - 1]!.matrix[4] < 160, "manual break stays unexpanded");
    assert.ok(Math.abs(last.matrix[4] + last.advanceWidth - 234.1) < 0.3, "final line fills the indented width");
    assert.notEqual(final.fontName, last.fontName, "mixed run formatting survives");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancel publication"] as const)
it(`keeps distributed note output atomic on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-note-distribute/footnote-Courier-New-inherited-distribute.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("Previous PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
      fs: {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}},
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
      error => error instanceof Error && (failure === "cancel publication" ? error.name === "AbortError" : error.message.includes("limit")));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
