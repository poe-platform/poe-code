import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/rtf-body-origin/reference.json" with {type: "json"};

// Recorded Matbee 2.7.2 / LibreOffice WASM 24.8.8. The PDF device adds
// one 720dpi pixel to LTR glyph paint, independently of margins and indents.
for (const route of ["command", "sync", "file", "async"] as const)
for (const expected of route === "command" || route === "sync" ? reference : reference.slice(0, 1))
it(`preserves recorded RTF body glyph origins (${expected.id}, ${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/rtf-body-origin/${expected.id}.rtf`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]), original = input.slice();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}})
      : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual((route === "sync" || route === "async") ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
    const pdf = PdfDocument.load((route === "sync" || route === "async") ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    assert.equal(display.glyphs.length, expected.glyphs.length);
    for (const [index, glyph] of display.glyphs.entries()) {
      const [text, font, size, color, position] = expected.glyphs[index]!;
      assert.equal(glyph.unicode, text); assert.equal(glyph.fontName, font); assert.equal(glyph.fontSize, size);
      assert.deepEqual([glyph.color?.r, glyph.color?.g, glyph.color?.b], color);
      assert.ok(Array.isArray(position));
      assert.ok(Math.abs(glyph.matrix[4] - position[0]!) < 0.0001, `glyph ${index} X: ${glyph.matrix[4]} vs ${position[0]}`);
      assert.ok(Math.abs(glyph.matrix[5] - (792 - position[1]!)) < 0.0001, `glyph ${index} baseline`);
    }
  } finally {await fs.destroy();}
});
