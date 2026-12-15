import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, pdftkCommands, qpdfCommands } from "../src/index.js";

for (const flatten of [false, true]) {
  test(`published pdftk keeps native comb dividers and baselines through Shell (flatten=${flatten})`, async () => {
    const input = readFileSync(new URL("../../pdf-ast/src/fixtures/comb-dividers/input.pdf", import.meta.url));
    const values = readFileSync(new URL("../../pdf-ast/src/fixtures/form-vertical/minimal.xfdf", import.meta.url));
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(pdftkCommands());
    try {
      await writeFuseFile(fs, "/input.pdf", input);
      await writeFuseFile(fs, "/values.xfdf", values);
      const result = await shell.exec(`pdftk /input.pdf fill_form /values.xfdf output /filled.pdf${flatten ? " flatten" : ""}`);
      assert.equal(result.exitCode, 0, result.stderr);
      const document = PdfDocument.load(await readFuseFile(fs, "/filled.pdf"));
      const display = document.getPage(0).evaluateDisplayList();
      const dividers = display.paths.flatMap(path => {
        if (!path.strokeColor || path.segments.length > 4) return [];
        return path.segments.flatMap((segment, index) => {
          const end = path.segments[index + 1];
          return segment.kind === "move" && end?.kind === "line" ? [{
            from: [segment.x, segment.y], to: [end.x, end.y],
            width: path.strokeWidth, color: path.strokeColor,
          }] : [];
        });
      });
      // Recorded PDFtk-java 3.3.3 paths and MuPDF text positions in page coordinates.
      assert.deepEqual(dividers, [
        { from: [50, 100.5], to: [50, 129.5], width: 1, color: { r: 0, g: 0, b: 0 } },
        { from: [80, 100.5], to: [80, 129.5], width: 1, color: { r: 0, g: 0, b: 0 } },
      ]);
      for (const [text, baseline] of [["123", 111.41], ["Springfield", 51.41]] as const) {
        const glyphs = display.glyphs.filter(glyph => text.includes(glyph.unicode));
        assert.equal(glyphs.map(glyph => glyph.unicode).join(""), text);
        for (const glyph of glyphs) assert.ok(Math.abs(glyph.baselineY - baseline) <= 0.01);
      }
      assert.equal(document.getFormFields().length, flatten ? 0 : 2);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), new Uint8Array(input));
      assert.deepEqual(await readFuseFile(fs, "/values.xfdf"), new Uint8Array(values));
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}

test("published qpdf preserves compressed content in an unchanged full JSON round trip through Shell", async () => {
  const fixture = JSON.parse(readFileSync(new URL("../../safe-bash-command-qpdf/src/fixtures/json-encoded-streams.json", import.meta.url), "utf8"));
  const input = Buffer.from(fixture.input, "base64");
  const original = PdfDocument.load(input);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(qpdfCommands());
  try {
    await writeFuseFile(fs, "/input.pdf", input);
    for (const command of [
      "qpdf /input.pdf --json --json-stream-data=inline --decode-level=none > /input.json",
      "qpdf /input.pdf --update-from-json=/input.json /output.pdf",
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    const output = PdfDocument.load(await readFuseFile(fs, "/output.pdf"));
    assert.equal(output.getPageCount(), original.getPageCount());
    assert.equal(output.extractText(), original.extractText());
    for (let page = 0; page < original.getPageCount(); page++) {
      assert.deepEqual(output.renderPageToPng(page), original.renderPageToPng(page));
    }
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), new Uint8Array(input));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
