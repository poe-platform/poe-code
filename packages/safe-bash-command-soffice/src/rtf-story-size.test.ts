import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";

// Recorded LibreOffice WASM 24.8.8.0.0: implicit stories start at 12pt,
// even after a body fs48. Explicit story fs48 remains 24pt. Baselines below
// are measured from the top of a 792pt page, on both repeated pages.
const cases = [
  {name: "implicit after 24pt body", bodySize: 24, control: "", size: 12, header: 47.2, footer: 753.4},
  {name: "explicit 24pt", bodySize: 24, control: String.raw`\fs48`, size: 24, header: 58.4, footer: 750.8},
  {name: "default 12pt", bodySize: 12, control: "", size: 12, header: 47.2, footer: 753.4}
];

for (const mode of ["command", "file"] as const)
for (const kind of ["header", "footer"] as const)
for (const font of ["", String.raw`\f0`, String.raw`\f1`])
for (const fixture of cases) it(`isolates RTF ${kind} size (${mode}, ${fixture.name}, ${font || "implicit font"})`, async () => {
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0\fswiss Arial;}{\f1\froman Times New Roman;}}\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440\headery720\footery720\f0\fs${fixture.bodySize * 2} {${"\\" + kind}\pard${font}${fixture.control} ${kind.toUpperCase()} marker\par}\pard First page\par\page Second page\par}`);
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.rtf", input);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"];
  const command = createSofficeCommand();
  const result = mode === "file" ? await runSofficeFileCli(args, {
    filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}
  }) : await command.execute({command: command.name, cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
  const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  assert.equal(pdf.pageCount, 2);
  for (const [page, expected] of ["First page", "Second page"].entries()) {
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
    const story = glyphs.filter(g => kind === "header" ? 792 - g.baselineY < 72 : 792 - g.baselineY > 720);
    assert.equal(story.map(g => g.unicode).join(""), `${kind.toUpperCase()} marker`);
    for (const glyph of story) {
      assert.equal(glyph.fontSize, fixture.size);
      assert.equal(glyph.fontName, font === String.raw`\f0` ? "LiberationSans" : font ? "LiberationSerif" : "Times-Roman");
      if (!font) assert.ok(Math.abs(792 - glyph.baselineY - fixture[kind]) <= 0.051);
    }
    const body = glyphs.filter(g => 792 - g.baselineY >= 72 && 792 - g.baselineY <= 720);
    assert.equal(body.map(g => g.unicode).join(""), expected);
    for (const glyph of body) {
      assert.equal(glyph.fontSize, fixture.bodySize);
      assert.equal(glyph.fontName, "LiberationSans");
      assert.ok(Math.abs(792 - glyph.baselineY - (fixture.bodySize === 24 ? 94.55 : 83.25)) < 0.01);
    }
  }
});
