import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";

async function convert(body: string, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  const source = new TextEncoder().encode(`<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`);
  await writeFuseFile(fs, "/input.html", source);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
  const stdout = { async write() {} }, stderr = { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } };
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
    await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
  const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}

// Recorded LibreOffice WASM uses an italic face only for the tagged range.
// Cell font sizes are a separate behavior; these checks concern the face alone.
for (const route of ["command", "file"] as const) {
  for (const [target, bold, italic] of [
    ["Target", false, false],
    ["<i>Target</i>", false, true],
    ["<em>Target</em>", false, true],
    ['<span style="font-style:italic">Target</span>', false, true],
    ['<i style="font-style:normal">Target</i>', false, false],
    ['<em style="font-style:normal!important;font-style:italic">Target</em>', false, false],
    ["<b><i>Target</i></b>", true, true]
  ] as const) {
    for (const container of ["body", "cell"] as const) test(`HTML ${container} PDF preserves ${target} (${route})`, async () => {
      const paragraph = `<p style="font-family:Arial;font-size:12pt;margin:0">Before ${target} After</p>`;
      const display = await convert(container === "body" ? paragraph : `<table><tr><td>${paragraph}</td></tr></table>`, route);
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Before Target After");
      assert.ok(display.glyphs.every(glyph => glyph.fontName));
      assert.deepEqual(display.glyphs.map(glyph => [glyph.fontName!.includes("Bold"),
        glyph.fontName!.includes("Oblique") || glyph.fontName!.includes("Italic")]), Array.from("Before Target After", (_, index) =>
        index >= 7 && index < 13 ? [bold, italic] : [false, false]));
    });
  }

  test(`HTML cell italic ranges survive whitespace, resets, cells and rows (${route})`, async () => {
    const display = await convert(`<table><tr><td><p> \tBefore <i> <em>Target</em> </i> After </p></td><td style="font-style:italic">Italic<span style="font-style:normal">Plain<i>Italic</i>Plain</span>Italic</td></tr><tr><td>Regular</td><td> <em>Italic</em> Plain </td></tr></table><p style="font-family:Arial">Body</p>`, route);
    const runs = [["Before ", false], ["Target ", true], ["After", false], ["Italic", true], ["Plain", false],
      ["Italic", true], ["Plain", false], ["Italic", true], ["Regular", false], ["Italic", true], [" PlainBody", false]] as const;
    assert.deepEqual(display.glyphs.map(glyph => [glyph.unicode, glyph.fontName?.includes("Oblique")]),
      runs.flatMap(([text, italic]) => Array.from(text, character => [character, italic])));
  });

  test(`HTML cell keeps adjacent bold, italic and combined faces distinct (${route})`, async () => {
    const display = await convert('<table><tr><td><b>Bold<i>Both</i>Bold</b><i>Italic<b>Both</b>Italic</i>Plain</td></tr></table>', route);
    const runs = [["Bold", "Helvetica-Bold"], ["Both", "Helvetica-BoldOblique"], ["Bold", "Helvetica-Bold"],
      ["Italic", "Helvetica-Oblique"], ["Both", "Helvetica-BoldOblique"], ["Italic", "Helvetica-Oblique"], ["Plain", "Helvetica"]] as const;
    assert.deepEqual(display.glyphs.map(glyph => [glyph.unicode, glyph.fontName]),
      runs.flatMap(([text, face]) => Array.from(text, character => [character, face])));
  });

  test(`HTML image-cell paragraphs retain their own italic ranges (${route})`, async () => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAIAAADmAupWAAAAV0lEQVR4nO3YwQ0AMAjDQNL9d6ZjRDK+BSKLH9npSGn4dWZ7DKYzmM5gOoPpDKYzmM5gOoPpDKbLTOe5tJvK7rkLG0xnMJ3BdAbTGUxnMJ3BdAbTGUz3AQ05BUysAyVDAAAAAElFTkSuQmCC";
    const image = `<img width="80" height="40" src="data:image/png;base64,${png}">`;
    const display = await convert(`<table><tr><td><p>Before <i>Target</i></p>${image}<p><em>Italic</em> After</p></td><td>Plain</td></tr></table>`, route);
    assert.equal(display.images.length, 1);
    const runs = [["Before ", false], ["TargetItalic", true], [" AfterPlain", false]] as const;
    assert.deepEqual(display.glyphs.map(glyph => [glyph.unicode, glyph.fontName?.includes("Oblique")]),
      runs.flatMap(([text, italic]) => Array.from(text, character => [character, italic])));
    const picture = display.images[0]!;
    assert.ok(display.glyphs[0]!.baselineY > picture.matrix[5] + picture.matrix[3]);
    assert.ok(display.glyphs[13]!.baselineY < picture.matrix[5]);
  });
}
