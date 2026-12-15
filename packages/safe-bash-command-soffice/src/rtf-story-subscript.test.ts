import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const prefix = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}{\f1 Times New Roman;}{\f2 Courier New;}}\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440\headery720\footery720\f0\fs24 `;
const modes = ["command", "file", "sync", "async"] as const;
async function convert(source: string, mode: typeof modes[number]) {
  const input = new TextEncoder().encode(source), original = input.slice();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"];
  let output: Uint8Array;
  if (mode === "command" || mode === "file") {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.rtf", input);
    const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
      });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    output = await readFuseFile(fs, "/output/input.pdf");
  } else {
    const files = new Map([["/input.rtf", input]]);
    const result = await (mode === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    output = files.get("/output/input.pdf")!;
  }
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}

// Recorded LibreOffice WASM 24.8 controls: original size, subscript size, baseline drop.
// Both renderers keep every decoration/size; adapters sample the same story checks.
for (const mode of modes)
for (const [size, subSize, drop] of [[12, 7, 1], [24, 13.9, 2.2]] as const)
for (const decoration of ["", "ul", "uldb", "strike", "striked"].filter(decoration => mode === "command" || mode === "sync" || decoration === (mode === "file" ? "ul" : "striked") && size === (mode === "file" ? 24 : 12)))
it(`preserves subscript and ${decoration || "plain"} at ${size}pt across stories (${mode})`, async t => {
  const content = String.raw`\f0\fs${size * 2} A{\sub${decoration ? "\\" + decoration : ""} B{\nosupersub C}D}E\sub F\nosupersub G`;
  const body = await convert(prefix + content + "}", mode);
  for (const kind of ["body", "header", "footer"] as const) await t.test(kind, async () => {
    const page = kind === "body" ? body : await convert(prefix + `{\\${kind} ${content}\\par}\\pard Body}`, mode);
    const glyphs = page.glyphs.filter(g => kind === "body" || (kind === "header" ? g.baselineY > 720 : g.baselineY < 72));
    assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFG");
    for (const [i, glyph] of glyphs.entries()) {
      const sub = [1, 3, 5].includes(i);
      assert.ok(Math.abs(glyph.fontSize - (sub ? subSize : size)) < 0.001, `${glyph.unicode}: size ${glyph.fontSize}`);
      assert.ok(Math.abs(glyph.baselineY - glyphs[0]!.baselineY + (sub ? drop : 0)) < 0.001, `${glyph.unicode}: baseline ${glyph.baselineY}`);
    }
    for (const [index, glyph] of glyphs.entries()) {
      assert.ok(Math.abs(glyph.advanceWidth - body.glyphs[index]!.advanceWidth) < 0.000001, "body and story glyph paint advances match");
    }
    // Compare each story's decoration geometry to the same body control,
    // normalized to each decorated glyph: body origins use a twip grid.
    const geometry = (display: typeof page, selected: typeof page.glyphs) => display.paths.map((path, index) => ({
      width: path.strokeWidth, color: path.strokeColor,
      points: path.segments.map(point => {
        assert.ok(point.kind === "move" || point.kind === "line");
        return [Math.round((point.x - selected[1 + Math.floor(index / (decoration === "uldb" || decoration === "striked" ? 2 : 1))]!.matrix[4]) * 1000), Math.round((point.y - selected[0]!.baselineY) * 1000)];
      })
    }));
    assert.deepEqual(geometry(page, glyphs), geometry(body, body.glyphs));
    assert.equal(page.paths.length, decoration ? (decoration === "uldb" || decoration === "striked" ? 6 : 3) : 0);
  });
});

for (const mode of modes)
for (const kind of (["header", "footer"] as const).filter(kind => mode === "command" || mode === "sync" || kind === (mode === "file" ? "header" : "footer")))
it(`retains subscript font, color, bold and italic in ${kind} (${mode})`, async () => {
  const source = prefix + String.raw`{\colortbl;\red255\green0\blue0;}` + String.raw`{${"\\" + kind}\f2\fs36 A{\sub\b\i\cf1 B}C{\sub\fs48 D}E\par}Body}`;
  const page = await convert(source, mode);
  const glyphs = page.glyphs.filter(g => kind === "header" ? g.baselineY > 720 : g.baselineY < 72);
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDE");
  assert.equal(glyphs[1]!.fontName, "LiberationMono-BoldItalic");
  assert.equal(glyphs[1]!.fontSize, 10.4);
  assert.deepEqual(glyphs[1]!.color, {r: 1, g: 0, b: 0});
  assert.equal(glyphs[3]!.fontSize, 13.9);
  assert.ok(glyphs[1]!.baselineY < glyphs[0]!.baselineY);
  assert.ok(glyphs[3]!.baselineY < glyphs[0]!.baselineY);
  for (const i of [0, 2, 4]) {
    assert.equal(glyphs[i]!.fontSize, 18);
    assert.equal(glyphs[i]!.baselineY, glyphs[0]!.baselineY);
    assert.equal(glyphs[i]!.fontName, "LiberationMono");
  }
});

for (const mode of modes)
for (const kind of (["header", "footer"] as const).filter(kind => mode === "command" || mode === "sync" || kind === (mode === "file" ? "header" : "footer")))
it(`keeps equal-size normal and subscript runs distinct in ${kind} (${mode})`, async () => {
  const source = prefix + `{\\${kind}\\f0\\fs24 A{\\sub B}\\fs14 C\\par}Body}`;
  const page = await convert(source, mode);
  const glyphs = page.glyphs.filter(g => kind === "header" ? g.baselineY > 720 : g.baselineY < 72);
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABC");
  assert.equal(glyphs[1]!.fontSize, 7);
  assert.equal(glyphs[2]!.fontSize, 7);
  assert.equal(glyphs[0]!.baselineY, glyphs[2]!.baselineY);
  assert.ok(Math.abs(glyphs[0]!.baselineY - glyphs[1]!.baselineY - 1) < 0.001);
});
