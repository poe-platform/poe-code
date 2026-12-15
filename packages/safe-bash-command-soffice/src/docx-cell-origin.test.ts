import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import measurements from "./fixtures/docx-cell-origin/metrics.json" with {type: "json"};

// Recorded Matbee LibreOffice WASM 2.7.2 origins for LTR controls;
// Cell RTL controls retain their original coordinates; opposite-direction body
// glyphs now apply the independently validated one-pixel run paint adjustment.
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-cell-origin/${name}`, import.meta.url)));
for (const route of ["sync", "file", "async", "command"] as const)
for (const sample of measurements)
if (route === "sync" || route === "file" || sample.name === "cell-origin-isolated-cell-ltr-arial-m5")
it(`paints the DOCX cell paint origin: ${sample.name} (${route})`, async () => {
  const input = await fixture(`${sample.name}.docx`), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    let stderr = "";
    const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, ...streams})
      : await createSofficeCommand().execute({...context, ...streams, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource("")});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), {glyphs} = page.evaluateDisplayList();
    const expected = sample.glyph;
    const x = expected.xy[0]! - (sample.name.includes("body-rtl") ? 0.1 : 0);
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    assert.equal(glyphs.length, 1);
    const glyph = glyphs[0]!;
    assert.equal(glyph.unicode, expected.char);
    assert.equal(glyph.fontName.replaceAll("-", ""), expected.font.replaceAll("-", ""));
    assert.equal(glyph.fontSize, expected.size);
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.0001, `x=${glyph.matrix[4]}, expected ${x}`);
    assert.ok(Math.abs(page.height - glyph.baselineY - expected.xy[1]!) < 0.0001, "baseline stays unchanged");
  } finally { await fs.destroy(); }
});

for (const shaped of [false, true])
for (const route of ["sync", "file"] as const)
it(`keeps cell run advances, wrapping and highlights separate from paint (${shaped}, ${route})`, async () => {
  const run = (text: string, extra = "") => `<w:r><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="24"/><w:highlight w:val="yellow"/>${shaped ? '<w:kern w:val="0"/>' : ""}${extra}</w:rPr><w:t>${text}</w:t></w:r>`;
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblCellMar><w:left w:w="100"/><w:right w:w="100"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="800"/></w:tblGrid><w:tr><w:tc><w:p>${run("AA")}${run("AA", "<w:b/>")}${run("AAAAAAAA")}</w:p></w:tc></w:tr></w:tbl><w:sectPr><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)});
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--convert-to", "pdf", "/input.docx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const page = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0);
    const {glyphs, paths} = page.evaluateDisplayList();
    assert.equal(glyphs.length, 12);
    assert.equal(new Set(glyphs.map(g => g.baselineY)).size, 3);
    for (const [index, glyph] of glyphs.entries()) assert.ok(Math.abs(glyph.matrix[4] - (95.1 + index % 4 * 7.2)) < 0.001, `glyph ${index}: ${glyph.matrix[4]}`);
    assert.ok(paths.some(path => path.segments.some(segment => segment.kind === "rect" && segment.x === 95)), "highlight retains the layout origin");
  } finally { await fs.destroy(); }
});
