import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

async function convert(html: string, route: "command" | "file" | "async" | "sync" = "command") {
  const input = new TextEncoder().encode(html), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.html", input]]);
  try {
    await writeFuseFile(fs, "/input.html", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
      route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
        await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
    assert.deepEqual(files.get("/input.html"), original);
    const pdf = PdfDocument.load(route === "command" || route === "file" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: explicit Arial 12pt black
// h1..h6 use LiberationSans for normal and LiberationSans-Bold by default.
// The command delegates to the file SDK; keep one direct-file wiring check.
for (const route of ["command", "file", "async", "sync"] as const)
for (const level of route === "file" ? [1] : [1, 2, 3, 4, 5, 6])
it(`HTML h${level} honors normal weight and nested bold (${route})`, async () => {
  for (const weight of ["", "font-weight:normal;"]) {
    const glyphs = await convert(`<html><head><meta charset="utf-8"></head><body style=""><p>Before</p><h${level} style="font-family:Arial;font-size:12pt;color:#000000;${weight}">Heading</h${level}><p>After</p></body></html>`, route);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "BeforeHeadingAfter");
    const advances = weight ? [722.17, 556.15, 556.15, 556.15, 222.17, 556.15, 556.15] : [722.17, 556.15, 556.15, 610.84, 277.83, 610.84, 610.84];
    for (const [index, glyph] of glyphs.slice(6, 13).entries()) {
      assert.equal(glyph.fontName, weight ? "LiberationSans" : "LiberationSans-Bold");
      assert.equal(glyph.fontSize, 12);
      assert.ok(glyph.color.r === 0 && glyph.color.g === 0 && glyph.color.b === 0);
      assert.ok(glyph.outline?.segments.length);
      assert.ok(Math.abs(glyph.advanceWidth / 12 * 1000 - advances[index]!) < 0.6);
    }
    assert.ok([...glyphs.slice(0, 6), ...glyphs.slice(13)].every(glyph => glyph.fontName === "Times-Roman" && glyph.fontSize === 12));
  }
  const glyphs = await convert(`<h${level} style="font-family:Arial;font-size:12pt;color:#000000;font-weight:normal">A<b>B<span style="font-weight:normal">C</span>D</b>E<strong>F</strong>G<span style="font-weight:bold">H</span>I</h${level}><h${level} style="font-family:Arial;font-size:12pt;color:#000000">J<span style="font-weight:normal">K</span>L</h${level}>`, route);
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABCDEFGHIJKL");
  assert.deepEqual(glyphs.map(glyph => glyph.fontName), [false, true, false, true, false, true, false, true, false, true, false, true].map(bold => bold ? "LiberationSans-Bold" : "LiberationSans"));
});

for (const level of [1, 2, 3, 4, 5, 6])
it(`HTML h${level} uses regular metrics for wrapping, alignment and line height`, async () => {
  // A 44.95pt first line fits two regular "mm" words, but only one bold word.
  const text = "mm mm mm end";
  const style = "font-family:Arial;font-size:12pt;color:#000000;font-weight:normal;text-align:center;text-indent:482pt";
  const heading = await convert(`<h${level} style="${style}">${text}</h${level}>`);
  const paragraph = await convert(`<p style="${style};line-height:100%">${text}</p>`);
  const lines = (glyphs: typeof heading) => [...new Set(glyphs.map(glyph => glyph.baselineY))].map(y => glyphs.filter(glyph => glyph.baselineY === y).map(glyph => glyph.unicode).join(""));
  assert.ok(lines(paragraph).length > 1);
  assert.deepEqual(lines(heading), lines(paragraph));
  assert.deepEqual(heading.map(glyph => [glyph.unicode, glyph.matrix[4], Number((glyph.baselineY - heading[0]!.baselineY).toFixed(3))]),
    paragraph.map(glyph => [glyph.unicode, glyph.matrix[4], Number((glyph.baselineY - paragraph[0]!.baselineY).toFixed(3))]));
});
