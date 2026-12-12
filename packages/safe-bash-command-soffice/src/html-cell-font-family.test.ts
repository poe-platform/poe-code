import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

async function convert(body: string, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  const source = new TextEncoder().encode(`<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`);
  try {
    await writeFuseFile(fs, "/input.html", source);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter@2.7.2 WASM: body/cell controls have
// identical relative glyph origins. Compare advances, independent of table placement.
const controls = [
  {family: "Arial", font: "LiberationSans", origins: [0, 11.316, 22.632, 25.296, 27.96, 31.3, 39.964, 47.284, 50.608, 57.95, 61.3, 64.624, 67.948, 74.62, 77.284, 79.948]},
  {family: "Times New Roman", font: "LiberationSerif", origins: [0, 11.316, 22.632, 25.956, 29.28, 32.3, 40.292, 46.292, 49.616, 56.3, 59.3, 63.296, 66.62, 72.62, 75.944, 79.268]},
  {family: "Courier New", font: "LiberationMono", origins: [0, 7.2, 14.4, 21.6, 28.8, 36, 43.2, 50.4, 57.6, 64.8, 72, 79.2, 86.4, 93.6, 100.8, 108]},
];

for (const route of ["command", "file"] as const) {
  for (const {family, font, origins} of controls) for (const container of ["body", "cell"]) {
    test(`HTML ${container} preserves ${family} faces and recorded glyph advances (${route})`, async () => {
      const paragraph = `<p style="font-family:'${family}';font-size:12pt;margin:0">WWii <b>Bold</b> <i>Italic</i></p>`;
      const glyphs = await convert(container === "body" ? paragraph : `<table><tr><td>${paragraph}</td></tr></table>`, route);
      assert.deepEqual(glyphs.map(glyph => [glyph.unicode, glyph.fontSize, glyph.fontName]),
        Array.from("WWii Bold Italic", (character, index) => [character, 12, font + (index >= 5 && index < 9 ? "-Bold" : index >= 10 ? "-Italic" : "")]));
      for (const [index, glyph] of glyphs.entries()) {
        assert.ok(Math.abs(glyph.matrix[4] - glyphs[0]!.matrix[4] - origins[index]!) < 0.08,
          `${family} glyph ${index} has the recorded relative origin`);
        if (family === "Courier New") assert.ok(Math.abs(glyph.advanceWidth - 7.2) < 0.01, "monospaced glyph advances");
      }
    });
  }

  test(`HTML cell families inherit, override and restore without leaking (${route})`, async () => {
    const glyphs = await convert('<div style="font-family:Courier New;font-size:12pt"><table><tr><td>WWii<span style="font-family:Arial">WWii<span style="font-family:Times New Roman">WWii</span>WWii</span>WWii</td><td style="font-family:Arial"><p style="font-family:Times New Roman">WWii<span style="font-family:Arial"><b><i>WWii</i></b></span>WWii</p><p>WWii</p></td><td>WWii</td></tr></table></div><table><tr><td>WWii</td></tr></table><p>WWii</p>', route);
    const fonts = ["LiberationMono", "LiberationSans", "LiberationSerif", "LiberationSans", "LiberationMono",
      "LiberationSerif", "LiberationSans-BoldItalic", "LiberationSerif", "LiberationSans", "LiberationMono", "Helvetica", "Times-Roman"];
    assert.deepEqual(glyphs.map(glyph => [glyph.unicode, glyph.fontName]),
      fonts.flatMap(font => Array.from("WWii", character => [character, font])));
    for (const [index, font] of fonts.entries()) {
      const run = glyphs.slice(index * 4, index * 4 + 4);
      if (font === "LiberationMono") assert.ok(run.every(glyph => Math.abs(glyph.advanceWidth - 7.2) < 0.01));
      else assert.ok(run[0]!.advanceWidth > run[2]!.advanceWidth * 2, "proportional families retain their metrics");
    }
  });
}

test("HTML cell family-only spans retain whitespace and generic/fallback selections", () => {
  const [table] = parseHtmlBlocks('<table><tr><td style="font-family:serif"> A <span style="font-family:monospace"> B </span><span style="font-family:sans-serif"> C </span><span style="font-family:Missing, Arial!important;font-family:serif"> D </span> E </td></tr></table>');
  const text = table!.rows![0]![0]!;
  assert.deepEqual(table!.cellStyles![0]![0]!.map(run => [text.slice(run.start, run.end), run.fontFamily]),
    [["A ", "Times-Roman"], ["B ", "Courier"], ["C ", "Helvetica"], ["D ", "Arial"], ["E", "Times-Roman"]]);
});
