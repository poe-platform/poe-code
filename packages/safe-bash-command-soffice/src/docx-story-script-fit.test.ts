import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-story-script-fit/metrics.json" with {type: "json"};

async function convert(name: string, route: "command" | "file" | "async" | "sync") {
  const input = await readFile(new URL(`./fixtures/docx-story-script-fit/${name}.docx`, import.meta.url));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const files = new Map([["/input.docx", new Uint8Array(input)]]);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})
      : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual((route === "sync" || route === "async") ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), new Uint8Array(input));
    const pdf = PdfDocument.load((route === "sync" || route === "async") ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8 via @matbee/libreoffice-converter 2.7.2.
// Both widths and directly authored 7pt controls distinguish layout from paint size.
// Command covers all references; sync keeps measured widths and async keeps both story adapters.
for (const route of ["command", "async", "sync"] as const)
for (const sample of measurements.filter(sample => route === "command" || {
  async: ["context-script-fit-header-subscript-168p8", "context-script-fit-footer-superscript-175p5"],
  sync: ["context-script-fit-header-superscript-168p8", "context-script-fit-header-superscript-175p5",
    "context-script-fit-footer-subscript-168p8", "context-script-fit-footer-subscript-175p5",
    "context-script-fit-header-direct7-168p8", "context-script-fit-footer-direct7-175p5"]
}[route].includes(sample.name)))
it(`matches automatic story script wrapping and origins: ${sample.name} (${route})`, async () => {
  const page = await convert(sample.name, route);
  const glyphs = page.glyphs.filter(g => g.color.r > 0.7 && g.color.g === 0 && g.unicode !== " ");
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.script.map(g => g.text).join(""));
  const lines = new Map<number, number>();
  const expectedLines = new Map<number, number>();
  for (const g of glyphs) lines.set(Math.round(792 - g.baselineY), (lines.get(Math.round(792 - g.baselineY)) ?? 0) + 1);
  for (const g of sample.script) expectedLines.set(Math.round(g.y), (expectedLines.get(Math.round(g.y)) ?? 0) + 1);
  assert.deepEqual([...lines], [...expectedLines], "script glyph counts on each baseline");
  for (const [i, actual] of glyphs.entries()) {
    const expected = sample.script[i]!;
    assert.equal(actual.fontSize, expected.size);
    assert.ok(Math.abs(792 - actual.baselineY - expected.y) < 0.06, `baseline ${i}`);
    assert.ok(Math.abs(actual.matrix[4] - expected.x) < 0.18, `origin ${i}: ${actual.matrix[4]} vs ${expected.x}`);
  }
  const body = page.glyphs.filter(g => 792 - g.baselineY > 70 && 792 - g.baselineY < 200);
  assert.deepEqual(body.map(g => ({text: g.unicode, y: Math.round((792 - g.baselineY) * 10000) / 10000})), sample.body);
});

for (const story of ["header", "footer"])
for (const route of ["command", "sync"] as const)
it(`keeps integer-twip advances through a long Courier 11pt ${story} (${route})`, async () => {
  const page = await convert(`${story}-courier11-long`, route);
  const glyphs = page.glyphs.filter(g => g.color.r > 0.7 && g.color.g === 0 && g.unicode === "H");
  assert.equal(glyphs.length, 120);
  assert.equal(new Set(glyphs.map(g => g.baselineY)).size, 1);
  for (const [i, glyph] of glyphs.entries()) {
    assert.equal(glyph.fontSize, 6.4);
    // Courier's 600-unit advances at 127 twips (6.35pt), before 6.4pt painting.
    const offset = (Math.floor(i / 2) * 3 + i % 2) * 3.81;
    assert.ok(Math.abs(glyph.matrix[4] - glyphs[0]!.matrix[4] - offset) < 0.002);
  }
});
