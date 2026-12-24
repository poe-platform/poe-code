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
import recorded from "./fixtures/docx-sync-kerned-double/wasm.json" with {type: "json"};

function convert(input: Uint8Array) {
  const original = createHash("sha256").update(input).digest("hex"), files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(createHash("sha256").update(files.get("/input.docx")!).digest("hex"), original);
  assert.deepEqual([...files.keys()].sort(), ["/input.docx", "/input.pdf"]);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0);
}

// Actual Matbee 2.7.2 / LibreOffice WASM 24.8.8.0.0 geometry; glyph and
// kerning-off command hashes protect distinct glyph gaps. Glyph records include
// the completed 14pt-to-10pt Body origin; preceding glyphs and strokes are unchanged.
for (const sample of recorded) it(`completes synchronous isolated double ${sample.id}`, async () => {
  const input = gunzipSync(readFileSync(new URL(`./fixtures/docx-sync-kerned-double/${sample.id}.docx.gz`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSha256);
  const page = convert(input);
  assert.deepEqual([page.width, page.height], [288, 792]);
  const display = page.evaluateDisplayList();
  assert.equal(createHash("sha256").update(JSON.stringify(display.glyphs)).digest("hex"), sample.syncGlyphSha256, "all glyph records unchanged");
  const paths = display.paths.map(({segments, strokeColor, strokeWidth, strokeMatrix}) => ({segments, strokeColor, strokeWidth, strokeMatrix}));
  const geometry = (value: unknown) => JSON.parse(JSON.stringify(value, (_key, item: unknown) => typeof item === "number" ? Math.round(item * 1e9) / 1e9 : item));
  assert.deepEqual(geometry(paths), geometry(sample.paths), "two complete recorded strokes, with no underline on Body");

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
    const bytes = await readFuseFile(fs, "/input.pdf");
    if (sample.id.includes("-off-")) assert.deepEqual(PdfDocument.load(bytes).getPages().map(page => createHash("sha256").update(JSON.stringify({width: page.width, height: page.height, display: page.evaluateDisplayList()})).digest("hex")), sample.commandPaintSha256, "kerning-off command paint unchanged");
    const commandPaths = PdfDocument.load(bytes).getPage(0).evaluateDisplayList().paths
      .map(({segments, strokeColor, strokeWidth, strokeMatrix}) => ({segments, strokeColor, strokeWidth, strokeMatrix}));
    assert.deepEqual(geometry(commandPaths), geometry(sample.paths), "command strokes match recorded WASM too");
    assert.equal(Buffer.compare(await readFuseFile(fs, "/input.docx"), input), 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const family of ["Arial", "Courier New"]) for (const layout of ["start", "end", "island", "split"])
it(`keeps ${family} double selection boundaries and equivalent runs (${layout})`, () => {
  const portions: [string, boolean][] = layout === "start" ? [["A", false], ["VTo", true]]
    : layout === "end" ? [["A", true], ["VTo", false]] : layout === "island" ? [["T", false], ["o", true], [" AV", false]]
    : [["A", true], ["V", true], ["T", true], ["o", true]];
  const render = (decoration: string, selected = portions) => convert(createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${selected.map(([text, underline]) => `<w:r><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="28"/><w:kern w:val="2"/><w:u w:val="${underline ? decoration : 'none'}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("")}<w:r><w:rPr><w:u w:val="none"/></w:rPr><w:t>Body</w:t></w:r></w:p></w:body></w:document>`)
  })).evaluateDisplayList();
  const single = render("single"), double = render("double");
  assert.deepEqual(double.glyphs, single.glyphs);
  assert.equal(single.paths.length, 1);
  assert.equal(double.paths.length, 2);
  for (const path of double.paths) {
    assert.deepEqual(path.strokeMatrix, single.paths[0]!.strokeMatrix, "same completed selection origin and baseline");
    assert.deepEqual(path.segments.map(segment => "x" in segment ? segment.x : undefined), single.paths[0]!.segments.map(segment => "x" in segment ? segment.x : undefined), "same shaped selection extent, including outgoing pair only");
  }
  if (layout === "split") assert.deepEqual(double, render("double", [["AVTo", true]]));
});

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`keeps double underline command output atomic on ${failure}`, async t => {
  const input = gunzipSync(readFileSync(new URL("./fixtures/docx-sync-kerned-double/Arial-on-pair-double.docx.gz", import.meta.url)));
  const previous = new TextEncoder().encode("saved PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel double underline paint");
  let painted = false;
  if (failure === "cancel") {
    const append = RetainedPdf.prototype.append;
    t.mock.method(RetainedPdf.prototype, "append", async function (this: RetainedPdf, value: string | Uint8Array) {
      await append.call(this, value);
      if (typeof value === "string" && value.includes(" l\nS\n")) {painted = true; controller.abort(reason);}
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
