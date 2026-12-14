import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createStoredZipArchive, createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import measurements from "./fixtures/docx-header-font-baseline.json" with {type: "json"};

// Baselines recorded from actual LibreOffice WASM 24.8.8 / converter 2.7.2
// (wrapper b72a3d5, self-reported core d1c9e0e4). X uses recorded font advances
// anchored to the left margin; include the verified 0.1pt story-origin correction.
const source = new Uint8Array(await readFile(new URL("./fixtures/docx-header-font-baseline.docx", import.meta.url)));
const near = (actual: number, expected: number, tolerance = 0.011) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
function input(family: string, size: number, secondSize?: number, edge = 36) {
  const entries = readZipArchiveEntries(source);
  const run = (size: number, text: string) => `<w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/></w:rPr>${text}</w:r>`;
  entries.set("word/header-script.xml", new TextEncoder().encode(`<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>${run(size, "<w:t>HH HH</w:t>")}${secondSize === undefined ? "" : run(secondSize, "<w:br/><w:t>Second</w:t>")}</w:p></w:hdr>`));
  if (edge !== 36) entries.set("word/document.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("word/document.xml")).replace('w:header="720"', `w:header="${edge * 20}"`)));
  return createStoredZipArchive(Object.fromEntries(entries));
}

async function convert(input: Uint8Array, route: string) {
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
    assert.equal(pdf.getPage(0).width, 612);
    assert.equal(pdf.getPage(0).height, 792);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

for (const route of ["command", "sync", "bytes"]) for (const expected of measurements)
it(`anchors the DOCX ${expected.family} ${expected.size}pt header (${route})`, async () => {
  const glyphs = await convert(input(expected.family, expected.size), route);
  const header = glyphs.filter(g => g.baselineY > 720), body = glyphs.filter(g => g.baselineY <= 720);
  assert.equal(header.map(g => g.unicode).join(""), "HH HH");
  assert.equal(body.map(g => g.unicode).join(""), "Before X AfterSecond body paragraph.");
  near(792 - body[0]!.baselineY, 83.25);
  near(792 - body.at(-1)!.baselineY, 109.1);
  for (const [index, glyph] of header.entries()) {
    near(792 - glyph.baselineY, expected.baseline);
    near(glyph.matrix[4], expected.x[index]! + 0.1, 0.05);
    assert.equal(glyph.fontSize, expected.size);
    assert.equal(glyph.fontName, expected.font);
  }
});

for (const route of ["command", "sync"]) for (const first of [8, 24])
it(`anchors only the first of two differently sized DOCX header lines (${first}pt, ${route})`, async () => {
  const baseline = measurements.find(m => m.family === "Arial" && m.size === first)!.baseline;
  for (const edge of [18, 36]) {
    const glyphs = await convert(input("Arial", first, first === 8 ? 24 : 8, edge), route);
    const bodyTop = glyphs.find(g => g.unicode === "B")!.baselineY;
    const header = glyphs.filter(g => g.baselineY > bodyTop);
    assert.equal(header.map(g => g.unicode).join(""), "HH HHSecond");
    near(792 - header[0]!.baselineY, baseline + edge - 36);
    assert.ok(header[5]!.baselineY < header[0]!.baselineY);
  }
});
