import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

async function convert(body: string, route: "command" | "file" | "async" | "sync") {
  const fs = createMemoryFuseFileSystem();
  const source = new TextEncoder().encode(`<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`);
  try {
    await writeFuseFile(fs, "/input.html", source);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const files = new Map([["/input.html", source]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
    assert.deepEqual(files.get("/input.html"), source);
    const pdf = PdfDocument.load(route === "async" || route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

function assertSameOutline(actual: Awaited<ReturnType<typeof convert>>[number], expected: typeof actual) {
  const segments = actual.outline?.segments ?? [], control = expected.outline?.segments ?? [];
  assert.equal(segments.length, control.length);
  for (const [index, segment] of segments.entries()) {
    assert.deepEqual(Object.keys(segment), Object.keys(control[index]!));
    for (const [key, value] of Object.entries(segment)) {
      const other: unknown = Reflect.get(control[index]!, key);
      if (typeof value !== "number" || typeof other !== "number") assert.equal(value, other);
      else {
        const shift = key.startsWith("x") ? actual.matrix[4] - expected.matrix[4] :
          key.startsWith("y") ? actual.matrix[5] - expected.matrix[5] : 0;
        assert.ok(Math.abs(value - other - shift) < 0.000001, `outline ${index} ${key}`);
      }
    }
  }
}

// Recorded @matbee/libreoffice-converter@2.7.2 WASM: body/cell controls have
// identical relative glyph origins. Compare advances, independent of table placement.
const controls = [
  {family: "Arial", font: "LiberationSans", origins: [0, 11.316, 22.632, 25.296, 27.96, 31.3, 39.964, 47.284, 50.608, 57.95, 61.3, 64.624, 67.948, 74.62, 77.284, 79.948]},
  {family: "Times New Roman", font: "LiberationSerif", origins: [0, 11.316, 22.632, 25.956, 29.28, 32.3, 40.292, 46.292, 49.616, 56.3, 59.3, 63.296, 66.62, 72.62, 75.944, 79.268]},
  {family: "Courier New", font: "LiberationMono", origins: [0, 7.2, 14.4, 21.6, 28.8, 36, 43.2, 50.4, 57.6, 64.8, 72, 79.2, 86.4, 93.6, 100.8, 108]},
];

{
  for (const {family, font, origins} of controls) for (const container of ["body", "cell"]) {
    test(`HTML ${container} preserves ${family} faces and recorded glyph advances (command)`, async () => {
      const paragraph = `<p style="font-family:'${family}';font-size:12pt;margin:0">WWii <b>Bold</b> <i>Italic</i></p>`;
      const glyphs = await convert(container === "body" ? paragraph : `<table><tr><td>${paragraph}</td></tr></table>`, "command");
      assert.deepEqual(glyphs.map(glyph => [glyph.unicode, glyph.fontSize, glyph.fontName]),
        Array.from("WWii Bold Italic", (character, index) => [character, 12, font + (index >= 5 && index < 9 ? "-Bold" : index >= 10 ? "-Italic" : "")]));
      for (const [index, glyph] of glyphs.entries()) {
        assert.ok(Math.abs(glyph.matrix[4] - glyphs[0]!.matrix[4] - origins[index]!) < 0.08,
          `${family} glyph ${index} has the recorded relative origin`);
        if (family === "Courier New") assert.ok(Math.abs(glyph.advanceWidth - 7.2) < 0.01, "monospaced glyph advances");
      }
    });
  }

  for (const nested of [false, true]) test(`HTML unstyled ${nested ? "paragraph" : "direct"} cells use serif faces and advances (command)`, async () => {
    const text = "WWii <b>Bold</b> <i>Italic</i><b><i>Both</i></b>";
    const content = nested ? `<p>${text}</p>` : text;
    const glyphs = await convert(`<p>${text}</p><table><tr><td>${content}</td><td>${content}</td></tr></table>`, "command");
    const value = "WWii Bold ItalicBoth", body = glyphs.slice(0, value.length);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), value.repeat(3));
    for (const start of [value.length, value.length * 2]) {
      const cell = glyphs.slice(start, start + value.length);
      for (const [index, glyph] of cell.entries()) {
        assert.equal(glyph.fontSize, 12);
        assert.equal(glyph.fontName, index < 5 || index === 9 ? "Times-Roman" :
          index < 9 ? "Times-Bold" : index < 16 ? "Times-Italic" : "Times-BoldItalic");
        assert.ok(glyph.outline?.segments.length || glyph.unicode === " ", "actual serif glyph outlines are available");
        assertSameOutline(glyph, body[index]!);
        assert.ok(Math.abs(glyph.advanceWidth - body[index]!.advanceWidth) < 0.000001);
        if (index < 16) assert.ok(Math.abs(glyph.matrix[4] - cell[0]!.matrix[4] - controls[1]!.origins[index]!) < 0.08,
          `glyph ${index} retains the recorded WASM serif origin`);
      }
    }
  });

  test(`HTML unstyled cells restore serif after author overrides (command)`, async () => {
    const glyphs = await convert('<table><tr><td>WWii<span style="font-family:Arial">WWii</span>WWii</td><td><p>WWii</p></td></tr></table>', "command");
    const fonts = ["Times-Roman", "LiberationSans", "Times-Roman", "Times-Roman"];
    assert.deepEqual(glyphs.map(glyph => [glyph.unicode, glyph.fontName, glyph.fontSize]),
      fonts.flatMap(font => Array.from("WWii", character => [character, font, 12])));
  });

  for (const route of ["command", "file", "async", "sync"] as const)
  for (const family of ["", "Arial", "Times New Roman"]) for (const size of [8, 12, 24])
    test(`HTML ${family || "default"} cells retain ${size}pt author size and glyph metrics (${route})`, async () => {
      const style = `font-size:${size}pt;${family ? `font-family:${family}` : ""}`;
      const glyphs = await convert(`<p style="${style}">WWii</p><div style="${style}"><table><tr><td>WWii</td><td style="${style}"><p>WWii</p></td></tr></table></div>`, route);
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "WWii".repeat(3));
      for (const [index, glyph] of glyphs.entries()) {
        assert.equal(glyph.fontSize, size);
        assert.equal(glyph.fontName, family === "Arial" ? "LiberationSans" : family ? "LiberationSerif" : "Times-Roman");
        assert.ok(Math.abs(glyph.advanceWidth - glyphs[index % 4]!.advanceWidth) < 0.000001);
        assertSameOutline(glyph, glyphs[index % 4]!);
      }
    });

  test(`HTML cell families inherit, override and restore without leaking (command)`, async () => {
    const glyphs = await convert('<div style="font-family:Courier New;font-size:12pt"><table><tr><td>WWii<span style="font-family:Arial">WWii<span style="font-family:Times New Roman">WWii</span>WWii</span>WWii</td><td style="font-family:Arial"><p style="font-family:Times New Roman">WWii<span style="font-family:Arial"><b><i>WWii</i></b></span>WWii</p><p>WWii</p></td><td>WWii</td></tr></table></div><table><tr><td>WWii</td></tr></table><p>WWii</p>', "command");
    const fonts = ["LiberationMono", "LiberationSans", "LiberationSerif", "LiberationSans", "LiberationMono",
      "LiberationSerif", "LiberationSans-BoldItalic", "LiberationSerif", "LiberationSans", "LiberationMono", "Times-Roman", "Times-Roman"];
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
    [["A ", "Times-Roman"], ["B ", "DejaVu Sans Mono"], ["C ", "Helvetica"], ["D ", "Arial"], ["E", "Times-Roman"]]);
});
