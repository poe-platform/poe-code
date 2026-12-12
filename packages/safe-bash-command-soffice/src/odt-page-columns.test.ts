import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";

for (const route of ["command", "file"] as const) for (const columns of [1, 2]) {
  it(`flows the authored ${columns}-column ODT in reading order (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-page-columns-${columns}.odt`, import.meta.url)));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, columns === 1 ? 2 : 1);
    let text = "", secondColumn = false;
    for (let index = 0; index < pdf.pageCount; index++) {
      const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
      assert.equal(page.width, 360); assert.equal(page.height, 216);
      text += glyphs.map(g => g.unicode).join("");
      for (let offset = 0; offset < glyphs.length; offset += "Column line 01".length) {
        const glyph = glyphs[offset]!;
        if (glyph.matrix[4] > 100) {
          secondColumn = true;
          assert.ok(Math.abs(glyph.matrix[4] - 189.1) < 0.2);
        } else assert.equal(glyph.matrix[4], 36);
      }
      assert.ok(glyphs.every(g => g.fontSize === 12));
    }
    assert.equal(secondColumn, columns === 2);
    assert.equal(text, Array.from({length: 18}, (_, i) => `Column line ${String(i + 1).padStart(2, "0")}`).join(""));
  });
}
