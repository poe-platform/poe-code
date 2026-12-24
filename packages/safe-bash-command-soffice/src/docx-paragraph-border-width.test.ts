import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import recorded from "./fixtures/docx-paragraph-border-width/reference.json" with {type: "json"};

// Exact recorded raw operands retain Writer's six five-decimal residuals.
// The recorded default output hash preserves the historical 0.5pt result;
// omitted PDF size now follows the actual 0.75pt reference instead.
for (const sample of recorded.cases) for (const route of ["command", "sync"] as const) {
  const numeric = sample.id.startsWith("width");
  it((numeric ? "matches the recorded explicit paragraph border width" : sample.id === "default" ? "matches the recorded default paragraph border width" : "preserves the existing paragraph border control") + ": " + sample.id + " (" + route + ")", async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/docx-paragraph-border-width/" + sample.input, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    const original = input.slice(), files = new Map([[sample.sourcePath, input]]), fs = createMemoryFuseFileSystem();
    const args = ["--headless", "--convert-to", sample.format, "--outdir", "/output", sample.sourcePath];
    let stdout = "", stderr = "";
    try {
      await mkdirFusePath(fs, "/input");
      await writeFuseFile(fs, sample.sourcePath, input);
      const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
      const before = sample.before.find(record => record.route === route)!;
      assert.deepEqual(result, before.result, stderr);
      assert.equal(route === "sync" && "stdout" in result ? result.stdout : stdout, before.stdout);
      assert.equal(route === "sync" && "stderr" in result ? result.stderr : stderr, before.stderr);
      assert.deepEqual(route === "sync" ? files.get(sample.sourcePath) : await readFuseFile(fs, sample.sourcePath), original);
      const outputPath = "/output/" + sample.id + ".pdf";
      const output = route === "sync" ? files.get(outputPath)! : await readFuseFile(fs, outputPath);
      const pdf = PdfDocument.load(output), page = pdf.getPage(0), display = page.evaluateDisplayList(), previous = before.pages[0]!;
      assert.equal(pdf.pageCount, before.pages.length);
      assert.deepEqual([page.width, page.height], sample.reference.size);
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), sample.reference.text);
      assert.equal(display.paths.length, previous.paths.length);
      if (numeric || sample.id === "default") {
        assert.equal(display.paths[0]!.strokeWidth, sample.reference.strokeWidth, "recorded paragraph stroke width");
        assert.deepEqual(display.paths[0]!.segments, [
          {kind: "move", x: sample.reference.left, y: sample.reference.y},
          {kind: "line", x: sample.reference.right, y: sample.reference.y}
        ]);
      }
      if (sample.preserve && sample.id !== "default" && route === "command") {
        assert.equal(createHash("sha256").update(output).digest("hex"), before.outputSHA256);
        return;
      }
      assert.deepEqual(display.annotations.map(annotation => ({uri: annotation.uri ?? null, rect: annotation.rect})), previous.annotations);
      assert.equal(display.images.length, previous.imageCount);
      for (const [index, path] of display.paths.entries()) {
        const old = previous.paths[index]!;
        assert.equal(path.strokeAlpha ?? null, old.strokeAlpha);
        assert.ok(path.strokeColor && old.strokeColor);
        for (const channel of ["r", "g", "b"] as const) assert.ok(Math.abs(path.strokeColor[channel] - old.strokeColor[channel]) < 0.0000005,
          "stroke color retains the recorded six-decimal PDF precision");
      }
      assert.equal(display.glyphs.length, previous.glyphs.length);
      for (const [index, glyph] of display.glyphs.entries()) {
        const actual = {unicode: glyph.unicode, charCode: glyph.charCode, fontName: glyph.fontName,
          fontSize: glyph.fontSize, color: glyph.color, matrix: glyph.matrix, advanceWidth: glyph.advanceWidth};
        const old = previous.glyphs[index]!;
        if (index < before.followingGlyphStart || sample.preserve && sample.id !== "default") assert.deepEqual(actual, old);
        else {
          const {matrix, ...properties} = actual, {matrix: oldMatrix, ...oldProperties} = old;
          assert.deepEqual(properties, oldProperties);
          assert.deepEqual(matrix.slice(0, 5), oldMatrix.slice(0, 5));
          // Native PDF extraction rounds both operands before page-top subtraction.
          // This qualifies the following baseline, not raw full-glyph parity.
          assert.equal(Math.fround(Math.fround(page.height) - Math.fround(matrix[5]!)), sample.reference.followingOriginY);
        }
      }
    } finally {await fs.destroy();}
  });
}
