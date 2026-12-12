import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

// Recorded LibreOffice WASM 24.8.8 controls: first baseline 39.55pt,
// line-height:normal retains an ancestor's spacing. Preserve our 56.7pt left margin.
const lines = "Alpha<br>Beta<br>Gamma";
for (const [name, body, pitch, firstBaseline] of [
  ["direct", `<p style="line-height:2">${lines}</p>`, 27.6, 39.55],
  ["inherited", `<div style="line-height:2"><p>${lines}</p></div>`, 27.6, 39.55],
  ["default", `<p>${lines}</p>`, 15.85, 39.55],
  ["normal under ancestor", `<div style="line-height:2"><p style="line-height:normal">${lines}</p></div>`, 27.6, 39.55],
  ["child override", `<div style="line-height:2"><p style="line-height:1">${lines}</p></div>`, 13.8, 39.55],
  ["nested", `<div style="line-height:2"><section><p>${lines}</p></section></div>`, 27.6, 39.55],
  ["absolute direct", `<p style="line-height:30pt">${lines}</p>`, 30, 55.75],
  ["absolute ancestor", `<div style="line-height:30pt"><p>${lines}</p></div>`, 30, 55.75],
  ["absolute child override", `<div style="line-height:30pt"><p style="line-height:20pt">${lines}</p></div>`, 20, 45.75],
] as const) for (const route of ["command", "file"] as const) {
  test(`HTML line-height ${name} preserves PDF geometry and source (${route})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = new TextEncoder().encode(`<!DOCTYPE html><html><body>${body}</body></html>`);
    try {
      await writeFuseFile(fs, "/input.html", input);
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
      let diagnostic = "";
      const stdout = { async write() {} }, stderr = { async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); } };
      const result = route === "file" ? await runSofficeFileCli(args, { filesystem: fs, stdout, stderr }) :
        await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "AlphaBetaGamma");
      const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
      assert.equal(baselines.length, 3);
      for (const [index, baseline] of baselines.entries()) {
        assert.ok(Math.abs(page.height - baseline - (firstBaseline + index * pitch)) < 0.01, String(baselines));
        assert.ok(Math.abs(glyphs.find(glyph => glyph.baselineY === baseline)!.matrix[4] - 56.7) < 0.01);
      }
    } finally { await fs.destroy(); }
  });
}

test("HTML line-height is scoped to paragraphs, independently of margins and text runs", () => {
  const blocks = parseHtmlBlocks('<body style="line-height:2"><div style="line-height:30pt;margin:90pt"><section><p style="margin:2pt 4pt 6pt 8pt">A<span style="font-size:24pt;line-height:3">B</span></p><p style="line-height:1">C</p><p>D</p></section></div><p>E</p></body>');
  assert.deepEqual(blocks.map(block => block.lineSpacing), [
    { line: 600, rule: "atLeast" }, { line: 240, rule: "auto" },
    { line: 600, rule: "atLeast" }, { line: 480, rule: "auto" }
  ]);
  assert.deepEqual(blocks.map(block => [block.spaceBefore, block.spaceAfter]), [[2, 6], [0, 14.15], [0, 14.15], [0, 14.15]]);
  assert.equal(blocks[0]!.styles![1]!.size, 24);
  for (const block of blocks) for (const run of block.styles ?? []) assert.equal("lineSpacing" in run, false);
  assert.deepEqual(parseHtmlBlocks('<div style="line-height:2"><p>A</p></div><p>B</p>').map(block => block.lineSpacing),
    [{ line: 480, rule: "auto" }, { line: 276, rule: "auto" }]);
});

test("HTML line-height retains valid declarations, minimum lengths and precedence", () => {
  for (const style of ["line-height:normal", "line-height:invalid", "line-height:-1", "line-height:1 2", "line-height:999999999999pt"]) {
    assert.deepEqual(parseHtmlBlocks(`<div style="line-height:2"><p style="${style}">A</p></div>`)[0]!.lineSpacing,
      { line: 480, rule: "auto" }, style);
  }
  for (const style of ["line-height:200%", "line-height:2!important;line-height:1", "line-height:2;line-height:normal"]) {
    assert.deepEqual(parseHtmlBlocks(`<p style="${style}">A</p>`)[0]!.lineSpacing, { line: 480, rule: "auto" }, style);
  }
  assert.deepEqual(parseHtmlBlocks('<p style="line-height:normal">A</p>')[0]!.lineSpacing, { line: 276, rule: "auto" });
  assert.deepEqual(parseHtmlBlocks('<div style="line-height:24px"><p>A</p></div>')[0]!.lineSpacing, { line: 360, rule: "atLeast" });
});
