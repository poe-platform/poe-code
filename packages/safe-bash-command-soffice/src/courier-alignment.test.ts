import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import measurements from "./fixtures/courier-alignment/metrics.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. The 21/22 and 64-character
// boundaries distinguish physical layout widths from 600/1000 PDF advances.
for (const sample of measurements) for (const route of ["command", "sync"] as const)
it(`aligns Courier with physical layout widths: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/courier-alignment/${sample.name}.docx`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.docx", input]]), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), {glyphs, images, paths} = page.evaluateDisplayList();
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(images.length, 0); assert.equal(paths.length, 0);
    assert.equal(glyphs.length, sample.spans.reduce((sum, span) => sum + span.text.length, 0));
    for (const span of sample.spans) {
      const line = glyphs.filter(glyph => Math.abs(792 - glyph.baselineY - span.y) < 0.001);
      assert.equal(line.map(glyph => glyph.unicode).join(""), span.text);
      for (const [index, glyph] of line.entries()) {
        assert.equal(glyph.fontName, span.font); assert.equal(glyph.fontSize, span.size);
        assert.deepEqual(Object.values(glyph.color).map(channel => Math.round(channel * 255)),
          [span.color >> 16, span.color >> 8 & 255, span.color & 255]);
        assert.ok(Math.abs(glyph.matrix[4] - (span.x + index * 7.2)) < 0.001,
          `${sample.name} glyph ${index}: x=${glyph.matrix[4]}, expected ${span.x + index * 7.2}`);
        assert.ok(Math.abs(glyph.advanceWidth - 7.2) < 0.00001, "PDF advances stay unchanged");
      }
    }
  } finally {await fs.destroy();}
});
