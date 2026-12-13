import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// Recorded LibreOffice WASM 24.8.8.0.0: an underlined body does not
// underline an implicit header/footer; a story's explicit ul does.
// Compare decoration presence, leaving small stroke-metric differences out.
const cases = [
  {name: "implicit", bodyUnderline: true, story: "marker", underlined: []},
  {name: "explicit", bodyUnderline: true, story: String.raw`\ul marker`, underlined: [0, 1, 2, 3, 4, 5]},
  {name: "explicit off", bodyUnderline: true, story: String.raw`\ul0 marker`, underlined: []},
  {name: "ulnone", bodyUnderline: true, story: String.raw`\ulnone marker`, underlined: []},
  {name: "plain body", bodyUnderline: false, story: "marker", underlined: []},
  {name: "underlined story with plain body", bodyUnderline: false, story: String.raw`\ul marker`, underlined: [0, 1, 2, 3, 4, 5]},
  {name: "nested underline", bodyUnderline: true, story: String.raw`ma{\ul rk}er`, underlined: [2, 3]}
];

// Both renderers cover every case; adapters retain nested header/footer scopes.
for (const mode of ["sync", "async", "command", "file"] as const)
for (const kind of ["header", "footer"] as const)
for (const fixture of cases.filter(fixture => mode === "command" || mode === "sync" || fixture.name.startsWith("nested"))) it(`isolates RTF ${kind} underline from body state (${mode}, ${fixture.name})`, async () => {
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0\fswiss Arial;}}\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440\headery720\footery720\f0\fs24${fixture.bodyUnderline ? String.raw`\ul` : ""} {${"\\" + kind}\pard ${fixture.story}\par}\pard First page\par\page Second page\par}`);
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
    const display = pdf.getPage(page).evaluateDisplayList();
    const body = display.glyphs.filter(g => 792 - g.baselineY >= 72 && 792 - g.baselineY <= 720);
    const story = display.glyphs.filter(g => kind === "header" ? 792 - g.baselineY < 72 : 792 - g.baselineY > 720);
    assert.equal(body.map(g => g.unicode).join(""), text);
    assert.equal(story.map(g => g.unicode).join(""), "marker");
    for (const group of [body, story]) for (const [index, glyph] of group.entries()) {
      assert.equal(glyph.fontSize, 12);
      assert.equal(glyph.fontName, group === body ? "LiberationSans" : "Times-Roman");
      assert.ok(Math.abs(792 - glyph.baselineY - (group === body ? 83.25 : kind === "header" ? 47.2 : 753.4)) < 0.01);
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const underlines = display.paths.filter(path => {
        const points = path.segments.filter(s => s.kind === "move" || s.kind === "line");
        return path.strokeColor && points.length === 2 && points[0]!.x <= middle && points[1]!.x >= middle
          && points[0]!.y < glyph.baselineY && points[0]!.y > glyph.baselineY - glyph.fontSize / 2;
      });
      assert.equal(underlines.length, Number(group === body ? fixture.bodyUnderline : fixture.underlined.includes(index)), `${group === body ? "body" : kind} glyph ${index} on page ${page + 1}`);
    }
  }
});
