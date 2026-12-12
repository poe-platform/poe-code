import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";
import cases from "./rtf-story-mixed-lines-cases.json" with {type: "json"};

const routes = ["command", "sync", "async"] as const;
async function convert(input: Uint8Array, route: typeof routes[number]) {
  const args = ["--headless", "--convert-to", "pdf", "/input.rtf"], original = input.slice();
  if (route !== "command") {
    const files = new Map([["/input.rtf", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    return PdfDocument.load(files.get("/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const command = createSofficeCommand();
    const result = await command.execute({command: command.name, cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8.0.0, converter 2.7.2. Coordinates are
// measured from the page top; the body cases are unchanged reference controls.
for (const route of routes) for (const fixture of cases) it(`positions mixed story lines: ${fixture.name} (${route})`, async () => {
    const repeated = fixture.name.includes("header") || fixture.name.includes("footer");
    const input = new TextEncoder().encode(repeated
      ? fixture.input.slice(0, -1) + String.raw`\page Body\par Next\par}` : fixture.input);
    const pdf = await convert(input, route);
    assert.equal(pdf.pageCount, repeated ? 2 : 1);
    for (let page = 0; page < pdf.pageCount; page++) {
      const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
      const text = glyphs.map(g => g.unicode).join("");
      const first = glyphs[text.indexOf("FIRST")]!, second = glyphs[text.indexOf("SECOND")]!;
      const firstReference = fixture.spans.find(s => s.text === "FIRST")!;
      const secondReference = fixture.spans.find(s => s.text === "SECOND")!;
      assert.ok(Math.abs(first.baselineY - second.baselineY - (secondReference.baseline - firstReference.baseline)) < 0.001,
        "baseline pitch matches recorded WASM metrics");
      for (const span of fixture.spans) {
        if (page && span.text !== "FIRST" && span.text !== "SECOND") continue;
        const index = text.indexOf(span.text);
        assert.ok(index >= 0, span.text);
        const glyph = glyphs[index]!;
        assert.equal(glyph.fontSize, span.size);
        assert.ok(Math.abs(792 - glyph.baselineY - span.baseline) <= (!repeated ? 0.001 : fixture.name.includes("footer") ? 0.101 : 0.051),
          `${page}:${span.text}: ${792 - glyph.baselineY} != ${span.baseline}`);
      }
    }
});

for (const route of routes) for (const [spacing, pitches] of [
  [String.raw`\sl480\slmult1`, [50.15, 60.25]],
  [String.raw`\sl-600\slmult0`, [30, 30]],
  [String.raw`\sl600\slmult0`, [36.35, 35.05]],
  ["", [36.35, 18.85]]
] as const) for (const [first, last, pitch] of [[12, 36, pitches[0]], [36, 12, pitches[1]], [12, 12, spacing.includes("sl480") ? 27.6 : spacing ? 30 : 13.8]])
for (const kind of ["header", "footer"])
it(`uses adjacent metrics with ${spacing || "natural"} spacing in ${kind} ${first}/${last} (${route})`, async () => {
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}}\paperw12240\paperh15840\margt1440\margb1440\headery720\footery720{${"\\" + kind}\pard${spacing}\f0\fs${first! * 2} FIRST\line\fs${last! * 2} SECOND\par}\pard\fs24 Body\par}`);
  const glyphs = (await convert(input, route)).getPage(0).evaluateDisplayList().glyphs;
  const text = glyphs.map(g => g.unicode).join("");
  assert.ok(Math.abs(glyphs[text.indexOf("FIRST")]!.baselineY - glyphs[text.indexOf("SECOND")]!.baselineY - pitch!) < 0.001);
});
