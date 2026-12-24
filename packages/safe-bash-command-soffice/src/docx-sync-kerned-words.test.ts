import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {gunzipSync} from "node:zlib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import {RetainedPdf} from "./retained-pdf-storage.js";
import recorded from "./fixtures/docx-sync-kerned-words/wasm.json" with {type: "json"};

function convert(input: Uint8Array) {
  const original = createHash("sha256").update(input).digest("hex"), files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(createHash("sha256").update(files.get("/input.docx")!).digest("hex"), original);
  assert.deepEqual([...files.keys()].sort(), ["/input.docx", "/input.pdf"]);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  return {page: pdf.getPage(0), bytes: files.get("/input.pdf")!};
}

// Actual Matbee 2.7.2 / LibreOffice WASM 24.8.8.0.0 geometry; glyph and
// command paint controls protect distinct glyph gaps. The recorded size-boundary
// revision completes the 14pt-to-10pt Body origin, as in the double-underline suite.
for (const sample of recorded) it(`completes synchronous isolated word underline ${sample.id}`, async () => {
  const input = gunzipSync(readFileSync(new URL(`./fixtures/docx-sync-kerned-words/${sample.id}.docx.gz`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSha256);
  const {page, bytes} = convert(input);
  if (sample.syncSha256) assert.deepEqual(PdfDocument.load(bytes).getPages().map(page => createHash("sha256").update(JSON.stringify({width: page.width, height: page.height, display: page.evaluateDisplayList()})).digest("hex")), sample.syncPaintSha256, "kerning-off page paint unchanged");
  assert.deepEqual([page.width, page.height], [288, 792]);
  const display = page.evaluateDisplayList();
  assert.equal(createHash("sha256").update(JSON.stringify(display.glyphs)).digest("hex"), sample.sizeBoundaryGlyphSha256, "all glyph records retain the completed font-size boundary");
  const paths = display.paths.map(({segments, strokeColor, strokeWidth, strokeMatrix}) => ({segments, strokeColor, strokeWidth, strokeMatrix}));
  const geometry = (value: unknown) => JSON.parse(JSON.stringify(value, (_key, item: unknown) => typeof item === "number" ? Math.round(item * 1e9) / 1e9 : item));
  assert.deepEqual(geometry(paths), geometry(sample.paths), "one recorded stroke per word, with no paint on spaces or Body");

  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => {assert.ok(args[3] <= 16384, "bounded reads"); return read(...args);};
    fs.write = async (...args) => {assert.ok(args[3].length <= 16384, "bounded writes"); return write(...args);};
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    assert.equal(result.exitCode, 0);
    fs.read = read; fs.write = write;
    // Enabled/default command word paint has its own recorded geometry regression.
    if (sample.id.includes("-off-")) assert.deepEqual(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPages().map(page => createHash("sha256").update(JSON.stringify({width: page.width, height: page.height, display: page.evaluateDisplayList()})).digest("hex")), sample.commandPaintSha256, "off command paint unchanged");
    assert.equal(Buffer.compare(await readFuseFile(fs, "/input.docx"), input), 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const family of ["Arial", "Courier New"]) for (const layout of ["start", "end", "island", "split", "spaces"])
it(`keeps ${family} word selection pair ownership and equivalent runs (${layout})`, () => {
  const portions: [string, boolean][] = layout === "start" ? [["A", false], ["VTo", true]]
    : layout === "end" ? [["A", true], ["VTo", false]] : layout === "island" ? [["T", false], ["o", true], [" AV", false]]
    : [...(layout === "spaces" ? " AV  To " : "AVTo")].map(c => [c, true]);
  const render = (decoration: string, selected = portions) => convert(createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${selected.map(([text, underline]) => `<w:r><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="28"/><w:kern w:val="2"/><w:u w:val="${underline ? decoration : 'none'}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("")}<w:r><w:rPr><w:u w:val="none"/></w:rPr><w:t>Body</w:t></w:r></w:p></w:body></w:document>`)
  })).page.evaluateDisplayList();
  const single = render("single"), words = render("words");
  assert.deepEqual(words.glyphs, single.glyphs, "all glyphs including following Body are preserved");
  assert.equal(words.paths.length, layout === "spaces" ? 2 : 1);
  if (layout !== "spaces") assert.deepEqual(words.paths, single.paths, "same shaped selection extent, including outgoing pair only");
  if (layout === "split" || layout === "spaces") assert.deepEqual(words, render("words", [[portions.map(([text]) => text).join(""), true]]));
});

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`keeps word underline command output atomic on ${failure}`, async t => {
  const input = gunzipSync(readFileSync(new URL("./fixtures/docx-sync-kerned-words/Arial-on-pair-words.docx.gz", import.meta.url)));
  const previous = new TextEncoder().encode("saved PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel word underline paint");
  let painted = false;
  if (failure === "cancel") {
    const append = RetainedPdf.prototype.append;
    t.mock.method(RetainedPdf.prototype, "append", async function (this: RetainedPdf, value: string | Uint8Array) {
      await append.call(this, value);
      if (typeof value === "string" && (value.includes(" l S\n") || value.includes(" l\nS\n"))) {painted = true; controller.abort(reason);}
    });
  }
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    if (failure === "cancel") assert.equal(painted, true);
    assert.equal(Buffer.compare(await readFuseFile(fs, "/input.docx"), input), 0);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
