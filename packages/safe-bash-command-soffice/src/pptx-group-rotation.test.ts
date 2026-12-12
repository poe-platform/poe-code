import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.pptx"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0);
  } finally { await fs.destroy(); }
}
function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 0.001, `${actual} should be ${expected}`);
}
function label(glyphs: readonly PdfPlacedGlyph[], text: string) {
  const offset = glyphs.map(glyph => glyph.unicode).join("").indexOf(text);
  assert.ok(offset >= 0, `missing ${text}`);
  return glyphs.slice(offset, offset + text.length);
}

// Reference origins from LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2).
for (const [fixture, origins, direction] of [
  ["base", [[99.921, 225.978], [309.940, 225.978]], [1, 0]],
  ["rotate90", [[270.028, 91.956], [270.028, 301.918]], [0, -1]]
] as const) it(`matches group ${fixture} text origins and directions from WASM`, async () => {
  const page = await convert(new Uint8Array(await readFile(new URL(`./fixtures/pptx-group-pair-${fixture}.pptx`, import.meta.url))));
  const glyphs = page.evaluateDisplayList().glyphs;
  for (const [i, text] of ["LEFT", "RIGHT"].entries()) {
    const run = label(glyphs, text), origin = origins[i]!;
    assert.ok(Math.abs(run[0]!.matrix[4] - origin[0]) < 0.12);
    assert.ok(Math.abs(page.height - run[0]!.matrix[5] - origin[1]) < 0.12);
    for (const glyph of run) {
      near(glyph.matrix[0], direction[0]); near(glyph.matrix[1], direction[1]); near(glyph.fontSize, 18);
    }
  }
});
function deck(outer: number, inner: number, local = 0) {
  const shape = (text: string, x: number, y: number, angle = 0) => `<p:sp><p:spPr><a:xfrm rot="${angle * 60000}"><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="1270000" cy="762000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1800"/><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
  const group = (angle: number, content: string, y = 100) => `<p:grpSp><p:grpSpPr><a:xfrm rot="${angle * 60000}"><a:off x="1270000" y="${y * 12700}"/><a:ext cx="3810000" cy="2540000"/><a:chOff x="1270000" y="${y * 12700}"/><a:chExt cx="3810000" cy="2540000"/></a:xfrm></p:grpSpPr>${content}</p:grpSp>`;
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode('<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>' + group(outer, group(inner, shape("NESTED", 120, 140, local), 70) + shape("PEER", 270, 220)) + shape("SIBLING", 450, 400) + '</p:spTree></p:cSld></p:sld>')
  });
}
for (const [outer, inner, local] of [[90, 90, 0], [45, -90, 30], [-90, 0, 90]]) it(`composes nested group rotations ${outer}/${inner} and local ${local} without leaking to siblings`, async () => {
  const base = (await convert(deck(0, 0, local))).evaluateDisplayList().glyphs;
  const rotated = (await convert(deck(outer!, inner!, local))).evaluateDisplayList().glyphs;
  for (const [text, angle] of [["NESTED", outer! + inner!], ["PEER", outer!], ["SIBLING", 0]] as const) {
    const before = label(base, text), after = label(rotated, text);
    const cos = Math.cos(angle * Math.PI / 180), sin = Math.sin(angle * Math.PI / 180);
    for (const [i, glyph] of before.entries()) {
      const result = after[i]!;
      let x = glyph.matrix[4], y = glyph.matrix[5];
      const turns = text === "NESTED" ? [[inner!, 370], [outer!, 340]] : [[angle, 340]];
      for (const [turn, cy] of turns) {
        const c = Math.cos(turn! * Math.PI / 180), s = Math.sin(turn! * Math.PI / 180);
        [x, y] = [250 + c * (x - 250) + s * (y - cy!), cy! - s * (x - 250) + c * (y - cy!)];
      }
      near(result.matrix[4], x); near(result.matrix[5], y);
      near(result.matrix[0], cos * glyph.matrix[0] + sin * glyph.matrix[1]);
      near(result.matrix[1], -sin * glyph.matrix[0] + cos * glyph.matrix[1]);
      near(result.fontSize, glyph.fontSize);
    }
  }
});

for (const mode of ["budget", "cancel"] as const) it(`preserves group-rotated source and destination on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), input = deck(90, 45), previous = encode("previous PDF");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (mode === "cancel") controller.abort(new Error("cancel rotated slide"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
      filesystem: fs, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally { await backing.destroy(); }
});
