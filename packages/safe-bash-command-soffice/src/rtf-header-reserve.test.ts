import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand } from "./index.js";
import cases from "./rtf-header-reserve-cases.json" with { type: "json" };

for (const runs of [String.raw`\f1\fs72 Tall\f0\fs24 small`, String.raw`\f0\fs24 small\f1\fs72 Tall`]) cases.push({
  name: `mixed final header runs ${runs}`,
  input: String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}{\f1 Times New Roman;}}\paperw12240\paperh15840\margt1440\margb1440\headery720{\header\pard\f0\fs48 FIRST\line ${runs}\par}\pard\f0\fs24 Body\par Next\par}`,
  // Adjacent descent/ascent give 38.7pt pitch; final descent is 7.75.
  baselines: [58.5, 97.2, 116.25, 130.05]
});

// Recorded LibreOffice WASM 24.8.8.0.0 baselines, measured from the page top.
// Wrap controls append Next using the recorded 13.8pt Arial 12 paragraph pitch.
for (const fixture of cases) it(`reserves occupied RTF header height: ${fixture.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode(fixture.input.slice(0, -1) + String.raw`\page Body\par Next\par}`);
  await writeFuseFile(fs, "/input.rtf", input);
  const command = createSofficeCommand();
  const result = await command.execute({command: command.name, cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"]),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: {async write() {}}, stderr: {async write() {}}
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  assert.equal(pdf.pageCount, 2);
  for (let page = 0; page < 2; page++) {
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
    const baselines = [...new Set(glyphs.map(g => 792 - g.baselineY))].sort((a, b) => a - b);
    assert.equal(baselines.length, fixture.baselines.length);
    for (const [index, expected] of fixture.baselines.entries())
      assert.ok(Math.abs(baselines[index]! - expected) <= 0.051, `${page}:${index}: ${baselines[index]} != ${expected}`);
  }
});

it("fails atomically when an RTF header leaves no body area", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\headery720{\header\fs72 ${"Header\\line ".repeat(17)}Last\par}\pard Body\par}`);
  const previous = new TextEncoder().encode("existing output");
  await writeFuseFile(fs, "/input.rtf", input);
  await writeFuseFile(fs, "/input.pdf", previous);
  const command = createSofficeCommand();
  const result = await command.execute({command: command.name, cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.rtf"]),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: {async write() {}}, stderr: {async write() {}}
  });
  assert.notEqual(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});
