import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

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
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}
function deck(shift: number, rotation: number) {
  const shape = (label: string) => `<p:sp><p:spPr><a:xfrm rot="${rotation}"><a:off x="1270000" y="1270000"/><a:ext cx="3048000" cy="1016000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1800"/><a:t>${label}</a:t></a:r></a:p></p:txBody></p:sp>`;
  const group = (body: string, x: number, y: number, hidden = false) => `<p:grpSp><p:nvGrpSpPr><p:cNvPr hidden="${Number(hidden)}"/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="${(x + 30) * 12700}" y="${(y + 40) * 12700}"/><a:ext cx="5080000" cy="5080000"/><a:chOff x="381000" y="508000"/><a:chExt cx="5080000" cy="5080000"/></a:xfrm></p:grpSpPr>${body}</p:grpSp>`;
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode('<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>'
      + group(shape("DIRECT") + group(shape("NESTED"), -shift / 2, shift / 4) + shape("AFTER"), shift, shift)
      + group(group(shape("HIDDEN"), shift, shift), shift, shift, true) + shape("SIBLING")
      + '</p:spTree></p:cSld></p:sld>')
  });
}
function shifted(base: Awaited<ReturnType<typeof convert>>, moved: typeof base, x: number, y: number) {
  assert.equal(moved.length, base.length);
  for (let i = 0; i < base.length; i++) {
    const a = base[i]!, b = moved[i]!;
    assert.ok(Math.abs(b.matrix[4] - a.matrix[4] - x) < 0.001);
    assert.ok(Math.abs(b.matrix[5] - a.matrix[5] + y) < 0.001);
    assert.equal(b.unicode, a.unicode);
    assert.equal(b.fontName, a.fontName);
    assert.equal(b.fontSize, a.fontSize);
    assert.deepEqual(b.color, a.color);
    assert.ok(Math.abs(b.advanceWidth - a.advanceWidth) < 0.001);
    for (let axis = 0; axis < 4; axis++)
      assert.ok(Math.abs(b.bbox[axis]! - a.bbox[axis]! - (axis % 2 ? -y : x)) < 0.001);
    assert.deepEqual(b.matrix.slice(0, 4), a.matrix.slice(0, 4));
  }
}
for (const rotation of [0, 5400000]) it(`accumulates group translations locally with child rotation ${rotation}`, async () => {
  const base = await convert(deck(0, rotation)), moved = await convert(deck(144, rotation));
  assert.equal(base.map(g => g.unicode).join(""), "DIRECTNESTEDAFTERSIBLING");
  let at = 0;
  for (const [text, x, y] of [["DIRECT", 144, 144], ["NESTED", 72, 180], ["AFTER", 144, 144], ["SIBLING", 0, 0]] as const) {
    shifted(base.slice(at, at + text.length), moved.slice(at, at + text.length), x, y);
    at += text.length;
  }
});
it("moves the attached parent group's child text exactly 144 points on both axes", async () => {
  const base = await convert(new Uint8Array(await readFile(new URL("./fixtures/pptx-group-unshifted.pptx", import.meta.url))));
  const moved = await convert(new Uint8Array(await readFile(new URL("./fixtures/pptx-group-shifted.pptx", import.meta.url))));
  assert.ok(base.length > 0);
  shifted(base, moved, 144, 144);
});
