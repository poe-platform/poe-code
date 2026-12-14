import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

// Recorded LibreOffice WASM 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: h1..h6 all use these
// painted glyph advances (units/1000) for "Heading". Normalize away heading size,
// which is independent of the default-family behavior tested here.
const serifWidths = [777, 443, 500, 556, 277, 556, 500];
const sansWidths = [722, 556, 556, 610, 277, 610, 610];

// The command delegates to the file SDK; keep one direct-file wiring check.
for (const route of ["command", "file", "async", "sync"] as const)
for (const level of route === "file" ? [1] : [1, 2, 3, 4, 5, 6])
for (const variant of route === "file" ? ["plain"] as const : ["plain", "inline", "inherited"] as const)
it(`HTML h${level} keeps ${variant} font faces and metrics (${route})`, async () => {
  const input = new TextEncoder().encode(`<html><head><meta charset="utf-8"></head><body style="${variant === "inherited" ? "font-family:Arial" : ""}"><p>Before</p><h${level} style="${variant === "inline" ? "font-family:Arial;font-size:12pt;color:#000000;" : ""}">Heading</h${level}><p>After</p></body></html>`);
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.html", input]]);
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
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "BeforeHeadingAfter");
    const heading = glyphs.slice(6, 13), paragraphs = [...glyphs.slice(0, 6), ...glyphs.slice(13)];
    for (const [index, glyph] of heading.entries()) {
      assert.equal(glyph.fontName, variant === "plain" ? "LiberationSerif-Bold" : "LiberationSans-Bold");
      assert.ok(glyph.outline?.segments.length, "use the bundled face's actual glyph outlines");
      // PDF paint widths use integer division of original hmtx advances.
      assert.ok(Math.abs(glyph.advanceWidth / glyph.fontSize * 1000 - (variant === "plain" ? serifWidths : sansWidths)[index]!) < 0.6,
        `${glyph.unicode} advance matches the recorded face: ${glyph.advanceWidth / glyph.fontSize * 1000}`);
      if (variant === "inline") assert.equal(glyph.fontSize, 12, "retain the explicit size");
    }
    assert.ok(paragraphs.every(glyph => glyph.fontName === (variant === "inherited" ? "LiberationSans" : "Times-Roman") && glyph.fontSize === 12));
    assert.ok(Math.abs(paragraphs[0]!.advanceWidth - (variant === "inherited" ? 7.992 : 8.004)) < 0.01, "ordinary paragraphs retain their selected font metrics");
  } finally {await fs.destroy();}
});
