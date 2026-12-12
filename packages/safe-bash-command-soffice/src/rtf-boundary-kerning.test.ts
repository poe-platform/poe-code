import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand } from "./index.js";

async function convert(source: string) {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(source);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.rtf"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8 (converter 2.7.2), relative origins at 18pt.
const fixtures: {name: string; input: string; origins: number[]}[] = JSON.parse(readFileSync(new URL("./fixtures/rtf-boundary-kerning.json", import.meta.url), "utf8"));
for (const fixture of fixtures) it(`preserves contextual advances: ${fixture.name}`, async () => {
  const glyphs = (await convert(fixture.input)).filter(g => g.fontSize === 18);
  assert.equal(glyphs.map(g => g.unicode).join(""), "H A");
  for (const [i, glyph] of glyphs.entries()) {
    const actual = glyph.matrix[4] - glyphs[0]!.matrix[4];
    assert.ok(Math.abs(actual - fixture.origins[i]!) < 0.04, `glyph ${i}: ${actual} vs ${fixture.origins[i]}`);
    assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b], [0, 0, Number(i === 2 && fixture.name.endsWith("-color"))]);
  }
});

function document(content: string, story: string, width = 468) {
  const paragraph = String.raw`\pard\f0\fs36 ${content}\par`;
  return String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}{\f1 Times New Roman;}}{\colortbl;\red0\green0\blue255;}\paperw${(width + 144) * 20}\paperh15840\margl1440\margr1440\margt1440\margb1440\headery720\footery720 ${story === "body" ? paragraph : `{\\${story} ${paragraph}}\\pard\\fs24 Body\\par`}}`;
}

for (const story of ["body", "header", "footer"]) {
  for (const alignment of ["ql", "qc", "qr"]) it(`${story} aligns color scopes using the same advances`, async () => {
    const plain = await convert(document(`\\${alignment} H A`, story));
    const colored = await convert(document(`\\${alignment} H {\\cf1 A}`, story));
    assert.equal(plain.length, colored.length);
    plain.forEach((g, i) => assert.ok(Math.abs(g.matrix[4] - colored[i]!.matrix[4]) < 0.01));
  });
  for (const [name, content, width] of [
    ["explicit break", String.raw`T\line {\cf1 a}`, 468],
    ["forced wrap", String.raw`T{\cf1 a}`, 18],
    ["word wrap", String.raw`H {\cf1 A}`, 24]
  ] as const) it(`${story} clears context at ${name}`, async () => {
    const glyphs = (await convert(document(content, story, width))).filter(g => g.fontSize === 18 && g.unicode !== " ");
    assert.equal(glyphs.length, 2);
    assert.notEqual(glyphs[0]!.baselineY, glyphs[1]!.baselineY);
    for (const g of glyphs) assert.ok(Math.abs(g.matrix[4] - 72) < 0.01);
  });
  it(`${story} uses boundary kerning when deciding whether text fits`, async () => {
    const glyphs = (await convert(document(String.raw`T{\cf1 a}`, story, 19.5))).filter(g => g.fontSize === 18);
    assert.equal(glyphs.length, 2);
    assert.equal(glyphs[0]!.baselineY, glyphs[1]!.baselineY);
    assert.ok(Math.abs(glyphs[1]!.matrix[4] - glyphs[0]!.matrix[4] - 9) < 0.04);
  });
  for (const control of [String.raw`\f1`, String.raw`\fs48`, String.raw`\b`, String.raw`\i`]) it(`${story} excludes incompatible metrics (${control})`, async () => {
    const glyphs = (await convert(document(`T{${control}\\cf1 a}`, story))).filter(g => g.unicode === "T" || g.unicode === "a");
    assert.equal(glyphs.length, 2);
    assert.ok(Math.abs(glyphs[1]!.matrix[4] - glyphs[0]!.matrix[4] - 10.98) < 0.04);
  });
}
