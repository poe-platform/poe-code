import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync} from "./index.js";
import fixtures from "./fixtures/html-justify-origins.json" with {type: "json"};

// Recorded LibreOffice WASM 24.8.8.0 PDFs; core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
// Keep the left controls: their font advances and 0.1pt margin difference are
// independent of justification. The remaining allowance is one Writer twip.
for (const route of ["command", "async", "sync"] as const) for (const fixture of fixtures) test(`HTML PDF preserves WASM glyph origins (${route}): ${fixture.name}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(fixture.html);
  await writeFuseFile(fs, "/input.html", input);
  const files = new Map([["/input.html", input]]), args = ["--convert-to", "pdf", "/input.html"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
    await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
  assert.equal(result.exitCode, 0);
  assert.deepEqual(route === "command" ? await readFuseFile(fs, "/input.html") : files.get("/input.html"), input);
  const pdf = PdfDocument.load(route === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const lines = new Map<number, (typeof glyphs)[number][]>();
  for (const glyph of glyphs) {
    if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
    lines.get(glyph.baselineY)!.push(glyph);
  }
  assert.equal(lines.size, fixture.lines.length);
  for (const [index, line] of [...lines.values()].entries()) {
    const reference = fixture.lines[index]!;
    assert.equal(line.map(g => g.unicode).join(""), reference.text);
    for (const [i, glyph] of line.entries()) {
      assert.equal(glyph.fontSize, reference.size);
      assert.ok(Math.abs(pdf.getPage(0).height - glyph.baselineY - reference.y) < 0.02);
      assert.ok(Math.abs(glyph.bbox[0] - reference.x[i]!) < 0.35,
        `${fixture.name} line ${index + 1}, glyph ${i}: ${glyph.bbox[0]} vs ${reference.x[i]}`);
    }
  }
});
