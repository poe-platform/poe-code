import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runSofficeFileCli } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

for (const target of ["Target", "<i>Target</i>", "<em>Target</em>", '<span style="font-style:italic">Target</span>', '<i><b>Target</b></i>', '<b><em>Target</em></b>']) {
  test(`HTML PDF preserves inline italic: ${target}`, async () => {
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
    const face = target.includes("<b>") ? "LiberationSans-BoldItalic" : "LiberationSans-Italic";
    assert.deepEqual(glyphs.map(g => g.fontName), Array.from("Before Target after", (_, i) =>
      target !== "Target" && i >= 7 && i < 13 ? face : "LiberationSans"));
    assert.ok(glyphs.every(g => g.fontSize === 12 && g.baselineY === glyphs[0]!.baselineY));
    if (target !== "Target" && !target.includes("<b>")) {
      // Recorded LibreOffice WASM origins: Target=95.5, following space=130.2.
      assert.ok(Math.abs(glyphs[13]!.bbox[0] - glyphs[7]!.bbox[0] - 34.7) < 0.1);
    }
    assert.deepEqual(pdf.extractPages({ mode: "raw" })[0]!.blocks.flatMap(b => b.lines.flatMap(l => l.words.map(w => w.text))), ["Before", "Target", "after"]);
  });
}

test("HTML italic inheritance and normal resets preserve normalized word boundaries", () => {
  const [block] = parseHtmlBlocks('<p> Before <em> Italic <span style="font-style:normal">Normal</span> <b>Both</b> Italic </em> after </p>');
  assert.equal(block!.text, "Before Italic Normal Both Italic after");
  assert.deepEqual(block!.styles!.map(s => [block!.text!.slice(s.start, s.end), s.bold, s.italic]), [
    ["Before ", false, false], ["Italic ", false, true], ["Normal", false, false], [" ", false, true],
    ["Both", true, true], [" Italic ", false, true], ["after", false, false]
  ]);
  for (const markup of ['<i style="font-style:normal">Text</i>', '<em style="font-style:normal!important;font-style:italic">Text</em>']) {
    assert.equal(parseHtmlBlocks(`<p>${markup}</p>`)[0]!.styles![0]!.italic, false);
  }
});
