import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand } from "./index.js";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-inline-baseline/${name}`, import.meta.url)));
async function convert(name: string) {
  const input = fixture(`${name}.docx`), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input);
  let stderr = "";
  const result = await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"]),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  const pdf = PdfDocument.load(await readFuseFile(fs, "/doc.pdf"));
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}

// Recorded LibreOffice WASM 2.7.2 controls: zero picture distances and paragraph spacing.
// Inputs omit unused styles; between24 changes Normal from 12pt Arial to 24pt.
for (const name of ["first72", "first36", "between72"]) it(`aligns inline picture bounds and text with WASM (${name})`, async () => {
  const actual = await convert(name);
  const expected = PdfDocument.load(fixture(`${name}-wasm.pdf`)).getPage(0).evaluateDisplayList();
  assert.equal(actual.images.length, 1);
  const image = actual.images[0]!, reference = expected.images[0]!;
  assert.deepEqual(image.matrix.slice(0, 4), reference.matrix.slice(0, 4));
  assert.deepEqual(image.decodedRgba, reference.decodedRgba);
  assert.ok(Math.abs(image.matrix[5]! - reference.matrix[5]!) <= 0.1, `image bottom: ${image.matrix[5]} vs ${reference.matrix[5]}`);
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), expected.glyphs.map(glyph => glyph.unicode).join(""));
  for (let i = 0; i < actual.glyphs.length; i++) assert.ok(Math.abs(actual.glyphs[i]!.baselineY - expected.glyphs[i]!.baselineY) <= 0.1);
  const after = actual.glyphs.find(glyph => glyph.unicode === "A")!;
  assert.ok(image.matrix[5]! > after.baselineY + after.fontSize * 0.75, "picture clears following text ink");
});

it("keeps the picture at the line-box top with a 24pt body font", async () => {
  const display = await convert("between24");
  const before = display.glyphs[0]!, after = display.glyphs.find(glyph => glyph.unicode === "A")!;
  assert.equal(before.fontSize, 24);
  assert.equal(after.fontSize, 24);
  assert.ok(Math.abs(before.baselineY - 697.45) < 0.001);
  assert.ok(Math.abs(after.baselineY - 597.85) < 0.001);
  // 72pt page margin + 27.6pt preceding line; image is 72pt tall.
  assert.ok(Math.abs(display.images[0]!.matrix[5]! - (792 - 72 - 27.6 - 72)) <= 0.1);
});
