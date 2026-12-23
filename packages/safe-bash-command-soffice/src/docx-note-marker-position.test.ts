import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import styled from "./fixtures/docx-note-prefix/reference.json" with {type: "json"};

// Saved Matbee LibreOffice WASM 2.7.2 controls (LibreOfficeDev 24.8.8.0.0):
// every internal marker position, including an omitted marker or one in paragraph
// two, puts the generated citation before the first note word in physical X order.
const samples = [
  ...styled.map(sample => `docx-note-prefix/${sample.file}`),
  ...["footnote", "endnote"].flatMap(kind => ["start", "middle", "end", "absent", "middle-same-run"]
    .map(position => `docx-note-marker-position/note-marker-neutral-${kind}-${position}.docx`))
];
for (const file of samples) it(`places the generated citation at the note start: ${file}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${file}`, import.meta.url))), original = input.slice();
  const fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const output = await readFuseFile(fs, "/input.pdf"), pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const marker = file.includes("unicode") ? "xii" : file.includes("endnote") ? "i" : "1";
    const words = file.includes("unicode") ? "CaféAprès" : "BeforeAfter";
    const text = glyphs.map(glyph => glyph.unicode).join("");
    const note = glyphs.slice(glyphs.length - marker.length - words.length - "Following".length);
    const first = note.slice(0, marker.length + words.length), following = note.slice(first.length);
    assert.equal([...first].sort((a, b) => a.matrix[4] - b.matrix[4]).map(glyph => glyph.unicode).join(""), `${marker}${words}`);
    assert.ok(Math.min(...first.map(glyph => glyph.baselineY)) > Math.max(...following.map(glyph => glyph.baselineY)), "citation belongs to the first note paragraph");
    assert.equal([...following].sort((a, b) => a.matrix[4] - b.matrix[4]).map(glyph => glyph.unicode).join(""), "Following");
    assert.equal(text.split(" ").join(""), `Bodybefore${marker}Bodyafter${marker}${words}Following`);
    if (file.includes("endnote")) {
      const files = new Map([["/input.docx", input]]);
      assert.equal(runSofficeCliSync(args, files).exitCode, 0);
      const sync = PdfDocument.load(files.get("/input.pdf")!);
      assert.equal(sync.pageCount, 1);
      const syncGlyphs = sync.getPage(0).evaluateDisplayList().glyphs;
      assert.equal(syncGlyphs.map(glyph => glyph.unicode).join("").split(" ").join(""), text.split(" ").join(""));
      const syncFirst = syncGlyphs.slice(syncGlyphs.length - marker.length - words.length - "Following".length, -"Following".length);
      assert.equal(syncFirst.sort((a, b) => a.matrix[4] - b.matrix[4]).map(glyph => glyph.unicode).join(""), `${marker}${words}`);
      assert.deepEqual(files.get("/input.docx"), original);
    }
    assert.deepEqual(input, original);
  } finally {await fs.destroy();}
});
