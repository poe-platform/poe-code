import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// Recorded LibreOffice WASM 24.8.8.0.0: body strike does not carry into
// an implicit header/footer; explicit story strike remains enabled.
// Compare decoration presence, leaving small stroke-metric differences out.
const cases = [
  {name: "implicit", bodyStrike: true, story: "marker", struck: []},
  {name: "explicit", bodyStrike: true, story: String.raw`\strike marker`, struck: [0, 1, 2, 3, 4, 5]},
  {name: "explicit off", bodyStrike: true, story: String.raw`\strike0 marker`, struck: []},
  {name: "plain body", bodyStrike: false, story: "marker", struck: []},
  {name: "struck story with plain body", bodyStrike: false, story: String.raw`\strike marker`, struck: [0, 1, 2, 3, 4, 5]},
  {name: "nested strike", bodyStrike: true, story: String.raw`ma{\strike rk}er`, struck: [2, 3]}
];

// Both renderers cover every case; adapters retain nested header/footer scopes.
for (const mode of ["sync", "async", "command", "file"] as const)
for (const kind of ["header", "footer"] as const)
for (const fixture of cases.filter(fixture => mode === "command" || mode === "sync" || fixture.name.startsWith("nested"))) it(`isolates RTF ${kind} strike from body state (${mode}, ${fixture.name})`, async () => {
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0\fswiss Arial;}}\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440\headery720\footery720\f0\fs24${fixture.bodyStrike ? String.raw`\strike` : ""} {${"\\" + kind}\pard ${fixture.story}\par}\pard First page\par\page Second page\par}`);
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
      const strikes = display.paths.filter(path => {
        const [start, end] = path.segments;
        return path.strokeColor && path.segments.length === 2 && start?.kind === "move" && end?.kind === "line"
          && start.x < middle && end.x > middle && start.y === end.y
          && start.y > glyph.baselineY && start.y < glyph.baselineY + glyph.fontSize / 2;
      });
      assert.equal(strikes.length, Number(group === body ? fixture.bodyStrike : fixture.struck.includes(index)), `${group === body ? "body" : kind} glyph ${index} on page ${page + 1}`);
    }
  }
});
