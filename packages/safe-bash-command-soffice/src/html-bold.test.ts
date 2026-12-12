import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runSofficeFileCli } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

for (const target of ["Target", "<b>Target</b>", "<strong>Target</strong>", '<span style="font-weight:bold">Target</span>']) {
  test(`HTML PDF preserves inline weight: ${target}`, async () => {
    const source = new TextEncoder().encode(`<p style="font-family:Arial;font-size:12pt;margin:0">Before ${target} after</p>`);
    const filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/input.html", source);
    const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"], {
      filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(filesystem, "/input.html"), source);
    const pdf = PdfDocument.load(await readFuseFile(filesystem, "/output/input.pdf"));
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "Before Target after");
    assert.deepEqual(glyphs.map(g => g.fontName), Array.from("Before Target after", (_, i) =>
      target !== "Target" && i >= 7 && i < 13 ? "LiberationSans-Bold" : "LiberationSans"));
    assert.ok(glyphs.every(g => g.fontSize === 12));
    if (target !== "Target") {
      // Recorded LibreOffice WASM span origins: Target=95.5, following space=132.15.
      assert.ok(Math.abs(glyphs[13]!.bbox[0] - glyphs[7]!.bbox[0] - 36.65) < 0.1);
    }
    assert.deepEqual(pdf.extractPages({ mode: "raw" })[0]!.blocks.flatMap(b => b.lines.flatMap(l => l.words.map(w => w.text))), ["Before", "Target", "after"]);
  });
}

test("HTML bold inheritance, resets and italic combinations retain normalized boundaries", () => {
  const [block] = parseHtmlBlocks('<p> Before <b> Bold <span style="font-weight:normal">Normal</span> <i>Both</i> Bold </b> after </p>');
  assert.equal(block!.text, "Before Bold Normal Both Bold after");
  assert.deepEqual(block!.styles!.map(s => [block!.text!.slice(s.start, s.end), s.bold, s.italic]), [
    ["Before ", false, false], ["Bold ", true, false], ["Normal", false, false], [" ", true, false],
    ["Both", true, true], [" Bold ", true, false], ["after", false, false]
  ]);
  for (const markup of ['<b style="font-weight:normal">Text</b>', '<strong style="font-weight:normal!important;font-weight:bold">Text</strong>']) {
    assert.equal(parseHtmlBlocks(`<p>${markup}</p>`)[0]!.styles![0]!.bold, false);
  }
  for (const markup of ['<i><strong>Text</strong></i>', '<b><span style="font-style:italic">Text</span></b>']) {
    assert.deepEqual(parseHtmlBlocks(`<p>${markup}</p>`)[0]!.styles!.map(s => [s.bold, s.italic]), [[true, true]]);
  }
});
