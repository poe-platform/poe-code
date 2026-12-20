import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync} from "./index.js";
import recorded from "./fixtures/docx-comment-portions.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
async function document(size: number, anchor: "range" | "point" | "start" | "none", split = false, bookmark = false, wrapping = false, family = "Arial") {
  const parts = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-note-comment.docx", import.meta.url))));
  const run = (text: string) => (split ? [...text] : [text]).map(value => `<w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/></w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`).join("");
  parts.set("word/document.xml", encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${run(wrapping ? "Before ".repeat(20) : "Before ")}${anchor === "range" || anchor === "start" ? '<w:commentRangeStart w:id="1"/>' : ""}${bookmark ? '<w:bookmarkStart w:id="2" w:name="target"/>' : ""}${run("MARKER")}${bookmark ? '<w:bookmarkEnd w:id="2"/>' : ""}${anchor === "range" ? '<w:commentRangeEnd w:id="1"/>' : ""}${anchor === "range" || anchor === "point" ? '<w:r><w:commentReference w:id="1"/></w:r>' : ""}${run(" after.")}</w:p><w:p>${run("Second body paragraph.")}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="720" w:footer="720"/><w:cols w:space="720"/><w:docGrid w:linePitch="360"/></w:sectPr></w:body></w:document>`));
  return createStoredZipArchive(Object.fromEntries(parts));
}

function inspect(output: Uint8Array, sample: typeof recorded[number]) {
  const pdf = PdfDocument.load(output), page = pdf.getPage(0), display = page.evaluateDisplayList({hideAnnotations: true});
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual([page.width, page.height], [612, 792]);
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "Before MARKER after.Second body paragraph.");
  assert.equal(display.paths.length, 0); assert.equal(display.images.length, 0);
  for (const [index, glyph] of display.glyphs.entries()) {
    assert.equal(glyph.fontName, sample.font); assert.equal(glyph.fontSize, sample.size);
    assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.0001, `glyph ${index} x=${glyph.matrix[4]}, expected ${sample.x[index]}`);
    assert.ok(Math.abs(page.height - glyph.baselineY - sample.y[index]!) < 0.0001, `glyph ${index} baseline`);
  }
}

// Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 Emscripten, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. 24 actual WASM PDFs: paired
// comment-present/removed Arial, Times New Roman and Courier New 8/12/18/24pt inputs, all visible glyph origins.
// SwPostItsPortion (txtfld.cxx, porexp.cxx) has zero print width but completes
// an authored text portion. Range starts and equivalent XML runs do not.
for (const route of ["sync", "async"] as const) for (const sample of recorded)
for (const filter of sample.comment ? ["pdf", 'pdf:writer_pdf_Export:{"ExportNotes":false}'] : ["pdf"])
it(`paints recorded DOCX comment portions in ${sample.family} at ${sample.size}pt (${route}, comment=${sample.comment}, ${filter})`, async () => {
  const source = await document(sample.size, sample.comment ? "range" : "none", false, false, false, sample.family), original = source.slice();
  const files = new Map([["/input.docx", source]]);
  const args = ["--convert-to", filter, "/input.docx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/input.pdf")!, sample);
  assert.deepEqual(files.get("/input.docx"), original);
});

for (const route of ["sync", "async"] as const)
for (const [family, size] of [["Arial", 12], ["Courier New", 24]] as const)
for (const [anchor, split, bookmark] of (family === "Arial"
  ? [["point", false, false], ["start", false, false], ["range", true, false], ["range", false, true], ["none", true, true]] as const
  : [["point", false, false], ["start", false, false], ["range", true, false], ["none", true, false]] as const))
it(`preserves DOCX ${family} ${anchor} anchor control (${route}, split=${split}, bookmark=${bookmark})`, async () => {
  const source = await document(size, anchor, split, bookmark, false, family), files = new Map([["/input.docx", source]]);
  const args = ["--convert-to", "pdf", "/input.docx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/input.pdf")!, recorded.find(r => r.family === family && r.size === size && r.comment === (anchor === "range" || anchor === "point"))!);
});

it("command paints the recorded comment suffix and cleans retained storage", async () => {
  const source = await document(24, "range", false, false, false, "Courier New"), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    inspect(await readFuseFile(fs, "/input.pdf"), recorded.find(r => r.family === "Courier New" && r.size === 24 && r.comment)!);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const route of ["sync", "async"] as const)
for (const [family, size] of [["Arial", 12], ["Courier New", 24]] as const)
it(`keeps wrapped ${family} comment portions on their existing lines (${route})`, async () => {
  const traces = [];
  for (const anchor of ["none", "range", "point"] as const) {
    const source = await document(size, anchor, false, true, true, family), files = new Map([["/input.docx", source]]);
    for (const filter of ["pdf", 'pdf:writer_pdf_Export:{"ExportNotes":false}']) {
      const args = ["--convert-to", filter, "/input.docx"];
      const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      const pdf = PdfDocument.load(files.get("/input.pdf")!);
      assert.equal(pdf.pageCount, 1);
      traces.push(pdf.getPage(0).evaluateDisplayList({hideAnnotations: true}).glyphs);
      assert.deepEqual(files.get("/input.docx"), source);
    }
  }
  assert.ok(new Set(traces[0]!.map(g => g.baselineY)).size > 2, "body really wraps");
  for (let i = 0; i < traces.length; i += 2) assert.deepEqual(traces[i], traces[i + 1], "ExportNotes does not alter body paint");
  assert.deepEqual(traces[2], traces[4], "range endpoints and point comments use the same portion boundary");
  for (const glyphs of traces.slice(2)) {
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.baselineY]), traces[0]!.map(g => [g.unicode, g.fontName, g.fontSize, g.baselineY]));
    assert.deepEqual(glyphs.slice(0, 20 * "Before ".length + "MARKER".length), traces[0]!.slice(0, 20 * "Before ".length + "MARKER".length));
    assert.deepEqual(glyphs.slice(-"Second body paragraph.".length), traces[0]!.slice(-"Second body paragraph.".length));
  }
});
