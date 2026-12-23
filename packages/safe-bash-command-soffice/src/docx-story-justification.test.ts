import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import samples from "./fixtures/docx-story-justification/wasm.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Original DOCX fixtures and
// visible glyph origins; final lines and the intervening Reset stay short.
for (const route of ["sync", "command"] as const)
for (const sample of samples)
it(`preserves ${sample.story} ${sample.font} ${sample.alignment} paragraph alignment (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-justification/${sample.file}`, import.meta.url)));
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs.filter(glyph => glyph.unicode.trim() && Math.round((glyph.color?.b ?? 0) * 255) === 163);
    const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))].sort((a, b) => b - a);
    assert.equal(baselines.length, sample.lines.length);
    for (const [index, y] of baselines.entries()) {
      const line = glyphs.filter(glyph => glyph.baselineY === y), expected = sample.lines[index]!;
      assert.equal(line.map(glyph => glyph.unicode).join(""), expected.text);
      assert.ok(Math.abs(page.height - y - expected.y) < 0.001, `line ${index}: baseline`);
      for (const [column, glyph] of line.entries()) {
        assert.equal(glyph.fontName, expected.font);
        assert.equal(glyph.fontSize, 12);
        // Recorded proportional justification and Courier right alignment have
        // independent rounding residuals; other controls retain exact origins.
        const tolerance = sample.font === "Courier New" ? sample.alignment === "right" ? 0.051 : 0.001
          : sample.alignment.endsWith("both") ? 0.15 : 0.001;
        assert.ok(Math.abs(glyph.matrix[4] - expected.x[column]!) < tolerance,
          `line ${index}, glyph ${column}: x=${glyph.matrix[4]}, expected ${expected.x[column]}`);
      }
    }
    if (route === "command") {
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "output"]);
      assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
    }
  } finally {await fs.destroy();}
});
