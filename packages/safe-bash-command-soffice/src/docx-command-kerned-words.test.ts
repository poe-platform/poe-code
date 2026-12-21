import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {gunzipSync} from "node:zlib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import recorded from "./fixtures/docx-sync-kerned-words/wasm.json" with {type: "json"};
import glyphs from "./fixtures/docx-command-kerned-words.json" with {type: "json"};

async function convert(input: Uint8Array) {
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => {assert.ok(args[3] <= 16384, "bounded reads"); return read(...args);};
    fs.write = async (...args) => {assert.ok(args[3].length <= 16384, "bounded writes"); return write(...args);};
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    fs.read = read; fs.write = write;
    assert.deepEqual(input, original);
    assert.equal(Buffer.compare(await readFuseFile(fs, "/input.docx"), original), 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const bytes = await readFuseFile(fs, "/input.pdf"), pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, 1);
    return {page: pdf.getPage(0), bytes};
  } finally {await fs.destroy();}
}

// Actual Matbee 2.7.2 / LibreOffice WASM 24.8.8.0.0 geometry. Command glyph
// hashes come from archived pre-change PDFs, independently of reference strokes.
// Existing following-Body glyph offsets remain outside this paint correction.
for (const sample of recorded) it(`paints recorded command word underline ${sample.id}`, async () => {
  const input = gunzipSync(readFileSync(new URL(`./fixtures/docx-sync-kerned-words/${sample.id}.docx.gz`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSha256);
  const {page, bytes} = await convert(input);
  if (sample.id.includes("-off-")) assert.equal(createHash("sha256").update(bytes).digest("hex"), sample.commandSha256, "kerning-off PDF bytes unchanged");
  assert.deepEqual([page.width, page.height], [288, 792]);
  const display = page.evaluateDisplayList();
  assert.equal(createHash("sha256").update(JSON.stringify(display.glyphs)).digest("hex"), glyphs.find(item => item.id === sample.id)!.commandGlyphSha256, "all glyph records unchanged");
  const paths = display.paths.map(({segments, strokeColor, strokeWidth, strokeMatrix}) => ({segments, strokeColor, strokeWidth, strokeMatrix}));
  const geometry = (value: unknown) => JSON.parse(JSON.stringify(value, (_key, item: unknown) => typeof item === "number" ? Math.round(item * 1e9) / 1e9 : item));
  assert.deepEqual(geometry(paths), geometry(sample.paths), "one recorded stroke per word, with no paint on spaces or Body");
});

for (const family of ["Arial", "Courier New"]) for (const kerning of ["off", "on", "default"])
for (const layout of kerning === "off" ? ["start", "end", "island"] : ["start", "end", "island", "split", "spaces"])
it(`keeps command word selection pair ownership and equivalent runs (${family}, ${kerning}, ${layout})`, async () => {
  const portions: [string, boolean][] = layout === "start" ? [["A", false], ["VTo", true]]
    : layout === "end" ? [["A", true], ["VTo", false]] : layout === "island" ? [["T", false], ["o", true], [" AV", false]]
    : [...(layout === "spaces" ? " AV  To " : "AVTo")].map(c => [c, true]);
  const render = async (decoration: string, selected = portions) => (await convert(createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${selected.map(([text, underline]) => `<w:r><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="28"/>${kerning === "default" ? "" : `<w:kern w:val="${kerning === "on" ? 2 : 0}"/>`}<w:u w:val="${underline ? decoration : 'none'}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("")}<w:r><w:rPr><w:u w:val="none"/></w:rPr><w:t>Body</w:t></w:r></w:p></w:body></w:document>`)
  }))).page.evaluateDisplayList();
  const single = await render("single"), words = await render("words");
  assert.deepEqual(words.glyphs, single.glyphs, "all glyphs including following Body are preserved");
  assert.equal(words.paths.length, layout === "spaces" ? 2 : 1);
  if (layout !== "spaces") assert.deepEqual(words.paths, single.paths, "same shaped selection extent, including outgoing pair only");
  if (layout === "split" || layout === "spaces") assert.deepEqual(words, await render("words", [[portions.map(([text]) => text).join(""), true]]));
});
