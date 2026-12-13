import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const routes = ["command", "file", "sync", "bytes"] as const;
async function convert(input: Uint8Array, route: typeof routes[number]) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    const buffered = route === "sync" || route === "bytes";
    const pdf = PdfDocument.load(buffered ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.getPage(0).width, 612);
    assert.equal(pdf.getPage(0).height, 792);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), buffered ? ["input.docx"] : ["input.docx", "input.pdf"]);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.011, `${actual} != ${expected}`);

// Recorded LibreOffice WASM 24.8.8 (converter 2.7.2) anchors these at
// 234.1pt; our existing page origin is 0.1pt to the left of the reference.
const cases = [
  ["next-unit", "123kg", "k"], ["next-currency", "123€", "€"],
  ["next-space-unit", "123 kg", " "], ["next-prefix", "EUR123kg", "k"],
  ["next-negative", "-123kg", "k"], ["controls-split-suffix", "123kg", "k"],
  ["controls-split-digits", "123kg", "k"], ["next-dot", "123.45", "."],
  ["next-integer", "123", "end"], ["next-comma", "123,45", "end"],
  ["next-group-dot", "12,345.67", "."], ["next-apostrophe-dot", "12'345.67", "."],
  ["controls-left", "123kg", "left"], ["controls-right", "123kg", "end"],
  ["controls-center", "123kg", "center"], ["controls-letters", "kg", "end"],
  ["controls-empty", "", "empty"]
] as const;
for (const route of routes) for (const [name, text, anchor] of cases) {
  it(`aligns supplied decimal token ${name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-decimal-token/decimal-token-${name}.docx`, import.meta.url)));
    const glyphs = await convert(input, route);
    assert.equal(glyphs.map(g => g.unicode).join(""), "Before" + text);
    // Appearance recorded from the supplied pre-fix PDFs; only X may change.
    for (const glyph of glyphs) {
      assert.equal(glyph.fontName, "LiberationSans");
      assert.equal(glyph.fontSize, 12);
      assert.equal(glyph.baselineY, 708.75);
    }
    if (anchor === "empty") return;
    const span = glyphs.slice(6), left = span[0]!.matrix[4];
    const end = span.at(-1)!.matrix[4] + span.at(-1)!.advanceWidth;
    const x = anchor === "left" ? left : anchor === "end" ? end : anchor === "center" ? (left + end) / 2 : span.find(g => g.unicode === anchor)!.matrix[4];
    assert.ok(Math.abs(x - 234) < 0.05, `${name}: ${x} != 234`);
  });
}
for (const route of routes) it(`resets decimal numeric tracking at tabs, breaks and paragraphs across styles (${route})`, async () => {
  const tabs = '<w:pPr><w:tabs><w:tab w:val="decimal" w:pos="2880"/><w:tab w:val="decimal" w:pos="5760"/></w:tabs></w:pPr>';
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
    <w:p>${tabs}<w:r><w:tab/><w:t>12</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>3kg</w:t></w:r><w:r><w:tab/><w:t>EUR45€</w:t><w:br/><w:tab/><w:t>kg</w:t></w:r></w:p>
    <w:p>${tabs}<w:r><w:tab/><w:t>lb</w:t></w:r></w:p>
    </w:body></w:document>`)});
  const glyphs = await convert(input, route);
  assert.equal(glyphs.map(g => g.unicode).join(""), "123kgEUR45€kglb");
  near(glyphs[3]!.matrix[4], 198);
  near(glyphs[10]!.matrix[4], 342);
  for (const index of [13, 15]) near(glyphs[index - 1]!.matrix[4] + glyphs[index - 1]!.advanceWidth, 198);
  assert.equal(glyphs[2]!.fontName, "Helvetica-Bold");
  assert.equal(glyphs[3]!.fontName, "Helvetica-Bold");
});
