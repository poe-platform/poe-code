import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// Recorded LibreOffice WASM 24.8.8.0.0: implicit stories use regular
// LiberationSerif despite an italic body; an explicit story i enables italic.
// The built-in Times faces below preserve the existing serif substitution.
const cases = [
  {name: "implicit", bodyItalic: true, story: "marker", fonts: ["Times-Roman"]},
  {name: "explicit", bodyItalic: true, story: String.raw`\i marker`, fonts: ["Times-Italic"]},
  {name: "explicit off", bodyItalic: true, story: String.raw`\i0 marker`, fonts: ["Times-Roman"]},
  {name: "regular body", bodyItalic: false, story: "marker", fonts: ["Times-Roman"]},
  {name: "italic story with regular body", bodyItalic: false, story: String.raw`\i marker`, fonts: ["Times-Italic"]},
  {name: "nested italic", bodyItalic: true, story: String.raw`ma{\i rk}er`, fonts: ["Times-Roman", "Times-Italic", "Times-Roman"]}
];

// Both renderers cover every case; adapters retain nested header/footer scopes.
for (const mode of ["sync", "async", "command", "file"] as const)
for (const kind of ["header", "footer"] as const)
for (const fixture of cases.filter(fixture => mode === "command" || mode === "sync" || fixture.name.startsWith("nested"))) it(`isolates RTF ${kind} italic from body state (${mode}, ${fixture.name})`, async () => {
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0\fswiss Arial;}}\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440\headery720\footery720\f0\fs24${fixture.bodyItalic ? String.raw`\i` : ""} {${"\\" + kind}\pard ${fixture.story}\par}\pard First page\par\page Second page\par}`);
  const original = input.slice();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"];
  let output: Uint8Array;
  if (mode === "command" || mode === "file") {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.rtf", input);
    const command = createSofficeCommand();
    const result = mode === "file" ? await runSofficeFileCli(args, {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}
    }) : await command.execute({command: command.name, cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    assert.equal(result.exitCode, 0);
    output = await readFuseFile(fs, "/output/input.pdf");
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
  } else {
    const files = new Map([["/input.rtf", input]]);
    const result = await (mode === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    output = files.get("/output/input.pdf")!;
    assert.deepEqual(files.get("/input.rtf"), original);
  }
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 2);
  for (const [page, text] of ["First page", "Second page"].entries()) {
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
    const body = glyphs.filter(g => 792 - g.baselineY >= 72 && 792 - g.baselineY <= 720);
    assert.equal(body.map(g => g.unicode).join(""), text);
    for (const glyph of body) {
      assert.equal(glyph.fontName, fixture.bodyItalic ? "LiberationSans-Italic" : "LiberationSans");
      assert.equal(glyph.fontSize, 12);
      assert.ok(Math.abs(792 - glyph.baselineY - 83.25) < 0.01);
    }
    const story = glyphs.filter(g => kind === "header" ? 792 - g.baselineY < 72 : 792 - g.baselineY > 720);
    assert.equal(story.map(g => g.unicode).join(""), "marker");
    for (const glyph of story) {
      assert.equal(glyph.fontSize, 12);
      assert.ok(Math.abs(792 - glyph.baselineY - (kind === "header" ? 47.2 : 753.4)) < 0.01);
    }
    const fonts = story.map(g => g.fontName).filter((font, index, all) => index === 0 || font !== all[index - 1]);
    assert.deepEqual(fonts, fixture.fonts);
  }
});
