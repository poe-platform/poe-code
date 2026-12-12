import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import measurements from "./fixtures/docx-table-subscript/metrics.json" with {type: "json"};

async function convert(input: Uint8Array, route: "command" | "file" | "sync" | "bytes") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Actual LibreOffice WASM 24.8.8 PDFs, @matbee/libreoffice-converter 2.7.2.
// Relative baselines and advances isolate script behavior from page placement.
for (const route of ["command", "file", "sync", "bytes"] as const) for (const expected of measurements)
it(`preserves DOCX table subscript ${expected.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-subscript/${expected.name}.docx`, import.meta.url)));
  const display = await convert(input, route), {glyphs} = display;
  const control = await convert(new Uint8Array(await readFile(new URL("./fixtures/docx-table-subscript/reset.docx", import.meta.url))), route);
  assert.deepEqual(display.paths, control.paths, "script preserves table geometry");
  assert.equal(glyphs.find(g => g.unicode === "S")!.baselineY, control.glyphs.find(g => g.unicode === "S")!.baselineY, "following paragraph stays anchored");
  assert.equal(glyphs.map(g => g.unicode).join(""), expected.text);
  const baseline = glyphs[0]!.baselineY, target = glyphs.find(g => g.unicode === "X")!, after = glyphs.find(g => g.unicode === "A")!;
  for (const glyph of glyphs) {
    const script = glyph.unicode === "X" || glyph.unicode === "Y";
    assert.equal(glyph.fontSize, script ? expected.size : 12);
    if (script) {
      assert.equal(glyph.fontName, expected.font === "LiberationSans-BoldItali" ? "LiberationSans-BoldItalic" : expected.font);
      assert.ok(Math.abs(glyph.baselineY - baseline - expected.rise) < 0.01, `script baseline ${glyph.baselineY - baseline}`);
    }
  }
  assert.equal(after.baselineY, baseline, "ordinary text returns to the surrounding baseline");
  assert.ok(Math.abs(after.matrix[4]! - target.matrix[4]! - expected.afterAdvance) < 0.12, "advance uses the painted script size");
});

for (const route of ["command", "sync"] as const) it(`measures table wrapping using subscript paint size (${route})`, async () => {
  const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcMar><w:left w:w="0"/><w:right w:w="0"/></w:tcMar></w:tcPr><w:p>' +
    run("Before ") + run("XXXXXX", '<w:vertAlign w:val="subscript"/>') + run(" After") + '</w:p></w:tc></w:tr></w:tbl></w:body></w:document>')});
  const {glyphs} = await convert(input, route);
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before XXXXXX After");
  const baseline = glyphs[0]!.baselineY;
  for (const glyph of glyphs) assert.equal(glyph.baselineY, baseline - (glyph.unicode === "X" ? 1 : 0), "reduced scripts fit on one line");
});
