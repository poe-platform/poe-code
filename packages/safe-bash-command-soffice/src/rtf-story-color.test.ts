import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// Recorded LibreOffice WASM 24.8.8.0.0: a red body leaves implicit
// headers/footers black; explicit cf1 makes the story red as well.
const cases = [
  {name: "implicit", bodyRed: true, story: "marker", red: []},
  {name: "explicit", bodyRed: true, story: String.raw`\cf1 marker`, red: [0, 1, 2, 3, 4, 5]},
  {name: "automatic", bodyRed: true, story: String.raw`\cf0 marker`, red: []},
  {name: "black body", bodyRed: false, story: "marker", red: []},
  {name: "red story with black body", bodyRed: false, story: String.raw`\cf1 marker`, red: [0, 1, 2, 3, 4, 5]},
  {name: "nested color", bodyRed: true, story: String.raw`ma{\cf1 rk}er`, red: [2, 3]}
];

// Both renderers cover every case; adapters retain nested header/footer scopes.
for (const mode of ["sync", "async", "command", "file"] as const)
for (const kind of ["header", "footer"] as const)
for (const fixture of cases.filter(fixture => mode === "command" || mode === "sync" || fixture.name.startsWith("nested"))) it(`isolates RTF ${kind} color from body state (${mode}, ${fixture.name})`, async () => {
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0\fswiss Arial;}}{\colortbl;\red255\green0\blue0;}\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440\headery720\footery720\f0\fs24${fixture.bodyRed ? String.raw`\cf1` : ""} {${"\\" + kind}\pard ${fixture.story}\par}\pard First page\par\page Second page\par}`);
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
    const story = glyphs.filter(g => kind === "header" ? 792 - g.baselineY < 72 : 792 - g.baselineY > 720);
    assert.equal(body.map(g => g.unicode).join(""), text);
    assert.equal(story.map(g => g.unicode).join(""), "marker");
    for (const group of [body, story]) for (const [index, glyph] of group.entries()) {
      assert.equal(glyph.fontSize, 12);
      assert.equal(glyph.fontName, group === body ? "LiberationSans" : "Times-Roman");
      assert.ok(Math.abs(792 - glyph.baselineY - (group === body ? 83.25 : kind === "header" ? 47.2 : 753.4)) < 0.01);
      assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b],
        [Number(group === body ? fixture.bodyRed : fixture.red.includes(index)), 0, 0],
        `${group === body ? "body" : kind} glyph ${index} on page ${page + 1}`);
    }
  }
});
