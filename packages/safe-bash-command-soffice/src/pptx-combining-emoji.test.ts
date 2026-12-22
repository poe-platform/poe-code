import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const targets = [[2, 3], [4, 5], [4, 5], [6, 7], [7, 1], [1], [1]];
const scenes = ["start", "license", "audit", "fineprint", "revolt", "ending_paid", "ending_free"];
for (const variant of ["original", "control"]) for (const notes of [false, true])
it(`renders all seven slides with combining accents and joined emoji (${variant}, notes=${notes})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/pptx-combining-emoji-${variant}.pptx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/deck.pptx", input);
    let errors = "";
    const filter = notes ? 'pdf:impress_pdf_Export:{"ExportNotesPages":true,"ExportOnlyNotesPages":true}' : "pdf";
    const result = await runSofficeFileCli(["--headless", "--convert-to", filter, "/deck.pptx"], {
      filesystem: fs, signal: new AbortController().signal,
      stdout: {async write() {}}, stderr: {async write(bytes) { errors += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, errors);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/deck.pdf"));
    assert.equal(pdf.pageCount, 7);
    for (let index = 0; index < 7; index++) {
      const page = pdf.getPage(index);
      assert.ok(page.extractText().includes("Zoë — Cafe\u0301 👩🏽‍🍳 — rehearsal copy"), page.extractText());
      assert.deepEqual(page.evaluateDisplayList().annotations.map(link => link.uri), targets[index]!.map(page => `#page${page}`));
      assert.equal(page.extractText().includes(`Scene ID: ${scenes[index]}`), notes);
      const emoji = page.evaluateDisplayList().glyphs.find(glyph => glyph.unicode === "👩🏽‍🍳");
      assert.ok(emoji?.outline?.segments.length, "joined emoji has a drawable outline");
    }
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
  } finally { await fs.destroy(); }
});

for (const input of [new TextEncoder().encode("damaged package"), createStoredZipArchive({
  ...Object.fromEntries(readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/pptx-combining-emoji-original.pptx", import.meta.url))))),
  "ppt/slides/slide1.xml": new TextEncoder().encode('<p:sld xmlns:p="p"><p:cSld>')
})]) it("rejects damaged input without replacing source or an existing PDF", async () => {
  const fs = createMemoryFuseFileSystem(), previous = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/deck.pptx", input);
    await writeFuseFile(fs, "/deck.pdf", previous);
    let errors = "";
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/deck.pptx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {errors += new TextDecoder().decode(bytes);}}
    });
    assert.notEqual(result.exitCode, 0);
    assert.ok(errors);
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/deck.pdf"), previous);
  } finally {await fs.destroy();}
});
