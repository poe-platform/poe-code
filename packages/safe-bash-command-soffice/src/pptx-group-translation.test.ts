import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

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

for (const [axis, x, y] of [["x", 108, 0], ["y", 0, 36]] as const) it(`scales the attached child position on the ${axis} axis without scaling glyphs`, async () => {
  const base = await convert(new Uint8Array(await readFile(new URL("./fixtures/pptx-group-offset-base.pptx", import.meta.url))));
  const moved = await convert(new Uint8Array(await readFile(new URL(`./fixtures/pptx-group-offset-${axis}.pptx`, import.meta.url))));
  assert.ok(base.length > 0);
  shifted(base, moved, x, y);
});

function scaledDeck(sx: number, sy: number, childExtent = '<a:chExt cx="5080000" cy="5080000"/>', anchored = false) {
  const shape = (label: string) => `<p:sp><p:spPr><a:xfrm><a:off x="1270000" y="1270000"/><a:ext cx="3048000" cy="1016000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr wrap="none" anchor="${anchored ? 'b' : 't'}"/><a:p><a:pPr algn="${anchored ? 'r' : 'l'}"/><a:r><a:rPr sz="1800"/><a:t>${label}</a:t></a:r></a:p></p:txBody></p:sp>`;
  const group = (body: string, x: number, y: number, offX = 30, offY = 40) => `<p:grpSp><p:grpSpPr><a:xfrm><a:off x="${offX * 12700}" y="${offY * 12700}"/><a:ext cx="${5080000 * x}" cy="${5080000 * y}"/><a:chOff x="381000" y="508000"/>${childExtent}</a:xfrm></p:grpSpPr>${body}</p:grpSp>`;
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode('<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>'
      + group(shape("DIRECT") + group(shape("NESTED"), 0.5, 3, 50, 60) + shape("AFTER"), sx, sy)
      + shape("SIBLING") + '</p:spTree></p:cSld></p:sld>')
  });
}
for (const anchored of [false, true]) it(`composes nested group scales and restores siblings, with frame anchoring ${anchored}`, async () => {
  const base = await convert(scaledDeck(1, 1, undefined, anchored));
  const moved = await convert(scaledDeck(2, 0.5, undefined, anchored));
  assert.equal(base.map(g => g.unicode).join(""), "DIRECTNESTEDAFTERSIBLING");
  let at = 0;
  for (const [text, x, y] of [["DIRECT", 70 + (anchored ? 240 : 0), -30 - (anchored ? 40 : 0)], ["NESTED", 55 + (anchored ? 120 : 0), -100 - (anchored ? 120 : 0)], ["AFTER", 70 + (anchored ? 240 : 0), -30 - (anchored ? 40 : 0)], ["SIBLING", 0, 0]] as const) {
    shifted(base.slice(at, at + text.length), moved.slice(at, at + text.length), x, y);
    at += text.length;
  }
});
// LibreOffice shape.cxx / Transform2DContext treats missing or zero chExt as unit scale.
for (const childExtent of ['', '<a:chExt cx="0" cy="0"/>']) it(`uses unit scale for ${childExtent ? 'zero' : 'missing'} child extents`, async () => {
  shifted(await convert(scaledDeck(1, 1, childExtent)), await convert(scaledDeck(2, 3, childExtent)), 0, 0);
});
for (const zeroAxis of ['x', 'y']) it(`keeps zero ${zeroAxis} child extent independent of the other axis`, async () => {
  const childExtent = `<a:chExt cx="${zeroAxis === 'x' ? 0 : 5080000}" cy="${zeroAxis === 'y' ? 0 : 5080000}"/>`;
  const base = await convert(scaledDeck(1, 1, childExtent));
  const moved = await convert(scaledDeck(2, 3, childExtent));
  let at = 0;
  for (const [text, x, y] of [["DIRECT", 70, 120], ["NESTED", 55, 400], ["AFTER", 70, 120], ["SIBLING", 0, 0]] as const) {
    shifted(base.slice(at, at + text.length), moved.slice(at, at + text.length), zeroAxis === 'x' ? 0 : x, zeroAxis === 'y' ? 0 : y);
    at += text.length;
  }
});

it("reflects the attached group's child frames while keeping upright text", async () => {
  const base = await convert(new Uint8Array(await readFile(new URL("./fixtures/pptx-group-pair-base.pptx", import.meta.url))));
  const flipped = await convert(new Uint8Array(await readFile(new URL("./fixtures/pptx-group-pair-flip-horizontal.pptx", import.meta.url))));
  assert.equal(base.map(g => g.unicode).join(""), "LEFTRIGHT");
  shifted(base.slice(0, 4), flipped.slice(0, 4), 260, 0);
  shifted(base.slice(4), flipped.slice(4), -172, 0);
  // LibreOffice WASM 24.8.8 positions, allowing its sub-point font rounding.
  for (const [glyph, x] of [[flipped[0]!, 359.858], [flipped[4]!, 137.877]] as const) {
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.2);
    assert.ok(Math.abs(glyph.matrix[5] - (540 - 225.978)) < 0.1);
    assert.equal(glyph.fontSize, 18);
    assert.deepEqual(glyph.matrix.slice(0, 4), [1, 0, 0, 1]);
  }
});

function reflectedDeck(outer: string, inner: string, alignment: string) {
  const shape = (label: string) => `<p:sp><p:spPr><a:xfrm><a:off x="1270000" y="1270000"/><a:ext cx="1524000" cy="1016000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr wrap="none" lIns="63500" rIns="190500" anchor="b"/><a:p><a:pPr algn="${alignment}"/><a:r><a:rPr sz="1800"/><a:t>${label}</a:t></a:r></a:p></p:txBody></p:sp>`;
  const group = (body: string, flip: string, x: number, y: number, childX: number, childY: number, width: number) => `<p:grpSp><p:grpSpPr><a:xfrm ${flip}><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="${width * 12700}" cy="2540000"/><a:chOff x="${childX * 12700}" y="${childY * 12700}"/><a:chExt cx="${width * 12700}" cy="2540000"/></a:xfrm></p:grpSpPr>${body}</p:grpSp>`;
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation xmlns:p="p"><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode('<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>'
      + group(shape("DIRECT") + group(shape("NESTED"), inner, 80, 90, 20, 30, 200) + shape("AFTER"), outer, 50, 60, 30, 40, 400)
      + shape("SIBLING") + '</p:spTree></p:cSld></p:sld>')
  });
}
for (const alignment of ["l", "ctr", "r"]) for (const [outer, inner, direct, nested] of [
  ['flipH="0"', 'flipH="false"', 0, 0],
  ['flipH="1"', '', 140, 20],
  ['', 'flipH="true"', 0, -80],
  ['flipH=" &#49; "', 'flipH="true"', 140, 100]
] as const) it(`composes horizontal group flips (${outer}, ${inner}) and preserves ${alignment} alignment`, async () => {
  const base = await convert(reflectedDeck("", "", alignment));
  const flipped = await convert(reflectedDeck(outer, inner, alignment));
  assert.equal(base.map(g => g.unicode).join(""), "DIRECTNESTEDAFTERSIBLING");
  let at = 0;
  for (const [label, x] of [["DIRECT", direct], ["NESTED", nested], ["AFTER", direct], ["SIBLING", 0]] as const) {
    shifted(base.slice(at, at + label.length), flipped.slice(at, at + label.length), x, 0);
    at += label.length;
  }
});

for (const type of ["slideLayout", "slideMaster"]) it(`reflects inherited ${type} text frames`, async () => {
  const deck = (flip: string) => {
    const entries = readZipArchiveEntries(reflectedDeck(flip, 'flipH="1"', "l"));
    const shapes = entries.get("ppt/slides/slide1.xml")!;
    entries.set("ppt/slides/slide1.xml", encode('<p:sld xmlns:p="p"><p:cSld><p:spTree/></p:cSld></p:sld>'));
    const rel = (kind: string, target: string) => encode(`<Relationships><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${target}"/></Relationships>`);
    entries.set("ppt/slides/_rels/slide1.xml.rels", rel("slideLayout", "../layout.xml"));
    entries.set("ppt/layout.xml", type === "slideLayout" ? shapes : encode('<p:sldLayout xmlns:p="p"/>'));
    if (type === "slideMaster") {
      entries.set("ppt/_rels/layout.xml.rels", rel("slideMaster", "master.xml"));
      entries.set("ppt/master.xml", shapes);
    }
    return createStoredZipArchive(Object.fromEntries(entries));
  };
  const base = await convert(deck("")), flipped = await convert(deck('flipH="1"'));
  assert.equal(base.map(g => g.unicode).join(""), "DIRECTNESTEDAFTERSIBLING");
  let at = 0;
  for (const [label, x] of [["DIRECT", 140], ["NESTED", 180], ["AFTER", 140], ["SIBLING", 0]] as const) {
    shifted(base.slice(at, at + label.length), flipped.slice(at, at + label.length), x, 0);
    at += label.length;
  }
});

for (const mode of ["invalid", "budget", "cancel"]) it(`keeps group reflection output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("existing PDF");
  const input = reflectedDeck(mode === "invalid" ? 'flipH="yes"' : 'flipH="1"', 'flipH="1"', "r");
  const filesystem = {...fs, async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
    if (mode === "cancel") controller.abort(new Error("cancel reflected group"));
    return fs.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const pending = runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
      filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (mode === "invalid") assert.equal((await pending).exitCode, 1);
    else await assert.rejects(pending);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally { await fs.destroy(); }
});
