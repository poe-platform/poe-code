import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(Buffer.compare(await readFuseFile(fs, "/input.docx"), input), 0);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    const files = new Map([["/input.docx", input]]);
    const sync = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(sync.exitCode, 0, sync.stderr);
    const buffered = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(buffered.pageCount, pdf.pageCount);
    for (let index = 0; index < pdf.pageCount; index++) {
      const positions = (document: PdfDocument) => document.getPage(index).evaluateDisplayList().glyphs.map(g => [g.unicode, Math.round(g.baselineY * 1000)]);
      assert.deepEqual(positions(buffered), positions(pdf));
    }
    return Array.from({length: pdf.pageCount}, (_, index) => {
      const page = pdf.getPage(index);
      return {height: page.height, glyphs: page.evaluateDisplayList().glyphs};
    });
  } finally { await fs.destroy(); }
}

// LibreOffice WASM 24.8.8, @matbee/libreoffice-converter 2.7.2.
// Supplied fixtures retain the original document XML and active Normal style;
// unrelated package parts and unused styles are removed for fast conversion.
for (const [name, first, advance] of [
  ["arial8", 79.5, 9.2], ["arial12", 83.25, 13.8],
  ["arial24", 94.55, 27.6], ["times12", 83.2, 13.8]
] as const) it(`places ${name} paragraphs at the resolved font ascent`, async () => {
  const pages = await convert(readFileSync(new URL(`./fixtures/font-ascent/baseline-${name}.docx`, import.meta.url)));
  assert.equal(pages.length, 1);
  const {height, glyphs} = pages[0]!;
  assert.equal(glyphs.map(g => g.unicode).join(""), "First lineSecond line");
  const baselines = [...new Set(glyphs.map(g => height - g.baselineY))];
  assert.equal(baselines.length, 2);
  assert.ok(Math.abs(baselines[0]! - first) < 0.051, `first baseline ${baselines[0]}, expected ${first}`);
  assert.ok(Math.abs(baselines[1]! - baselines[0]! - advance) < 0.002);
});

const run = (text: string, size: number, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="${size * 2}"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
const paragraph = (runs: string, properties = "") => `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/>${properties}</w:pPr>${runs}</w:p>`;
const document = (body: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`)});

it("uses the largest run ascent and resets it between lines, paragraphs and pages", async () => {
  const mixed = run("a", 8) + run("B", 24) + run("c", 12);
  const body = paragraph(mixed + '<w:r><w:br/></w:r>' + run("d", 8))
    + paragraph(run("e", 12)) + paragraph(run("f", 8), "<w:pageBreakBefore/>")
    + paragraph(mixed);
  const pages = await convert(document(body));
  assert.equal(pages.length, 2);
  assert.deepEqual(pages.map(page => page.glyphs.map(g => g.unicode).join("")), ["aBcde", "faBc"]);
  for (const [index, expected] of [[0, [94.55, 94.55, 94.55, 107.1, 120.05]], [1, [79.5, 103.75, 103.75, 103.75]]] as const) {
    pages[index]!.glyphs.forEach((glyph, offset) => assert.ok(Math.abs(pages[index]!.height - glyph.baselineY - expected[offset]!) < 0.051,
      `${glyph.unicode}: ${pages[index]!.height - glyph.baselineY}, expected ${expected[offset]}`));
  }
});

for (const [rule, line, expected] of [["exact", 600, 96], ["atLeast", 600, 100.3], ["atLeast", 100, 79.5]] as const)
it(`keeps ${rule} ${line} line-box positioning with 8pt text`, async () => {
  const body = `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${line}" w:lineRule="${rule}"/></w:pPr>${run("a", 8)}<w:r><w:br/></w:r>${run("b", 8)}</w:p>`;
  const pages = await convert(document(body));
  const {height, glyphs} = pages[0]!;
  assert.equal(glyphs.map(g => g.unicode).join(""), "ab");
  assert.ok(Math.abs(height - glyphs[0]!.baselineY - expected) < 0.051);
  assert.ok(Math.abs(glyphs[0]!.baselineY - glyphs[1]!.baselineY - (line === 100 ? 9.2 : 30)) < 0.002);
});

it("keeps the small-font origin on automatically continued pages", async () => {
  const pages = await convert(document(paragraph(run("a", 8)).repeat(80)));
  assert.equal(pages.length, 2);
  assert.equal(pages.flatMap(page => page.glyphs).length, 80);
  for (const {height, glyphs} of pages) glyphs.forEach((glyph, index) =>
    assert.ok(Math.abs(height - glyph.baselineY - 79.5 - index * 9.2) < 0.002));
});

it("resolves each run's font family before choosing the common baseline", async () => {
  const courier = '<w:r><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="24"/><w:b/><w:i/></w:rPr><w:t>m</w:t></w:r>';
  const pages = await convert(document(paragraph(courier) + paragraph(courier + run("s", 12)) + paragraph(courier)));
  const {height, glyphs} = pages[0]!;
  assert.deepEqual(glyphs.map(g => g.unicode), ["m", "m", "s", "m"]);
  // Liberation Mono: 10pt ascent + leading, 13.6pt advance at 12pt;
  // Liberation Sans: 11.25pt ascent + leading, 13.8pt advance at 12pt.
  // The mixed line combines Sans ascent with Mono descent: 14.85pt total.
  [82, 96.85, 96.85, 110.45].forEach((top, index) =>
    assert.ok(Math.abs(height - glyphs[index]!.baselineY - top) < 0.002));
});
