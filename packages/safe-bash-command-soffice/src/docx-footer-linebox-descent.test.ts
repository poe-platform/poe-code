import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-footer-linebox-descent/metrics.json" with {type: "json"};

const sources = new Map(await Promise.all(["footer", "header"].map(async story =>
  [story, new Uint8Array(await readFile(new URL(`./fixtures/docx-footer-linebox-descent/${story}.docx`, import.meta.url)))] as const)));
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.0001, `${actual} != ${expected}`);

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Six footer controls differ
// from independently rounded raw descent by one twip in either direction;
// the other 24 controls (including three headers) already match.
for (const route of ["sync", "command", "async", "file"] as const)
for (const sample of measurements)
if (route === "sync" || route === "command" || sample.family === "Arial" && [13, 24].includes(sample.size))
it(`anchors the rounded story line box: ${sample.story} ${sample.family} ${sample.size}pt (${route})`, async () => {
  const entries = readZipArchiveEntries(sources.get(sample.story)!);
  const tag = sample.story === "footer" ? "ftr" : "hdr";
  entries.set(`word/parity-${sample.story}.xml`, new TextEncoder().encode(
    `<w:${tag} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:spacing w:before="0" w:line="240" w:lineRule="auto" w:after="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="${sample.family}" w:hAnsi="${sample.family}"/><w:sz w:val="${sample.size * 2}"/></w:rPr><w:t>A</w:t></w:r></w:p></w:${tag}>`));
  const input = createStoredZipArchive(Object.fromEntries(entries)), original = input.slice();
  const files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, ...io})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    const story = glyphs.filter(g => sample.story === "header" ? g.baselineY > 722 : g.baselineY < 92);
    assert.equal(story.length, 1);
    const glyph = story[0]!;
    assert.equal(glyph.unicode, "A");
    assert.equal(glyph.fontName, sample.font);
    assert.equal(glyph.fontSize, sample.size);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    near(glyph.matrix[4], 90.1);
    near(792 - glyph.baselineY, sample.baseline);
    const body = glyphs.filter(g => !story.includes(g));
    assert.equal(body.map(g => g.unicode).join(""), "BODY marker");
    for (const g of body) {
      near(792 - g.baselineY, 83.25);
      assert.equal(g.fontName, "LiberationSans"); assert.equal(g.fontSize, 12);
      assert.deepEqual(g.color, {r: 0, g: 0, b: 0});
    }
  } finally { await fs.destroy(); }
});
