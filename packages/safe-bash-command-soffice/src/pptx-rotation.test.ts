import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
function deck(rotation = "0", x = 100, y = 160, width = 240, height = 80, body = "<a:bodyPr/>") {
  const shape = (label: string, angle: string, left: number, top: number, w: number, h: number) =>
    `<p:sp><p:spPr><a:xfrm rot="${angle}"><a:off x="${left * 12700}" y="${top * 12700}"/><a:ext cx="${w * 12700}" cy="${h * 12700}"/></a:xfrm></p:spPr><p:txBody>${body}<a:p><a:r><a:rPr sz="1800"/><a:t>${label}</a:t></a:r></a:p></p:txBody></p:sp>`;
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode('<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>'
      + shape("ROTATED marker", rotation, x, y, width, height) + shape("CONTROL marker", "0", 110, 350, 250, 60)
      + '</p:spTree></p:cSld></p:sld>')
  });
}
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

it("renders the attached 90-degree text box vertically at its source location", async () => {
  const page = await convert(new Uint8Array(await readFile(new URL("./fixtures/presentation-rotation.pptx", import.meta.url))));
  assert.equal(page.width, 720); assert.equal(page.height, 540);
  const glyphs = label(page.evaluateDisplayList().glyphs, "SLIDE marker");
  for (const glyph of glyphs) {
    near(glyph.matrix[0], 0); near(glyph.matrix[1], -1);
    assert.ok(glyph.matrix[4] > 216 && glyph.matrix[4] < 288, "text stays within the rotated source box's horizontal bounds");
  }
  assert.ok(glyphs.at(-1)!.matrix[5] < glyphs[0]!.matrix[5]);
  const first = glyphs[0]!, last = glyphs.at(-1)!;
  near((first.matrix[5] + last.matrix[5] - last.advanceWidth) / 2, 432);
});

it("lays out no-wrap auto-fit text about the source box center before rotating", async () => {
  const body = '<a:bodyPr wrap="none"><a:spAutoFit/></a:bodyPr>';
  const page = await convert(deck("0", 100, 160, 240, 80, body));
  const glyphs = label(page.evaluateDisplayList().glyphs, "ROTATED marker"), first = glyphs[0]!, last = glyphs.at(-1)!;
  near((first.matrix[4] + last.matrix[4] + last.advanceWidth) / 2, 220);
  const rotated = label((await convert(deck("5400000", 100, 160, 240, 80, body))).evaluateDisplayList().glyphs, "ROTATED marker");
  for (let i = 0; i < glyphs.length; i++) {
    near(rotated[i]!.matrix[4], 220 + glyphs[i]!.matrix[5] - 340);
    near(rotated[i]!.matrix[5], 340 - glyphs[i]!.matrix[4] + 220);
  }
});

it("wraps in the source width before rotating each line around the same center", async () => {
  const plain = (await convert(deck("0", 100, 160, 120, 80))).evaluateDisplayList().glyphs;
  const rotated = (await convert(deck("5400000", 100, 160, 120, 80))).evaluateDisplayList().glyphs;
  const first = label(plain, "ROTATED"), second = label(plain, "marker");
  assert.ok(first[0]!.matrix[5] > second[0]!.matrix[5], "narrow extent wraps onto a second line");
  near(first[0]!.matrix[4], second[0]!.matrix[4]);
  for (let i = 0; i < first.length + second.length; i++) {
    near(rotated[i]!.matrix[4], 160 + plain[i]!.matrix[5] - 340);
    near(rotated[i]!.matrix[5], 340 - plain[i]!.matrix[4] + 160);
  }
  assert.deepEqual(label(rotated, "CONTROL marker"), label(plain, "CONTROL marker"));
});

for (const [angle, degrees] of [["0", 0], ["5400000", 90], ["-5400000", -90], ["2700000", 45], ["21600000", 360], [" +&#53;400000 ", 90]] as const)
  it(`retains source placement and extents with local clockwise rotation ${degrees}`, async () => {
    const control = (await convert(deck())).evaluateDisplayList().glyphs;
    const original = label(control, "ROTATED marker");
    assert.ok(original[0]!.matrix[4] >= 100 && original[0]!.matrix[4] < 120);
    assert.ok(original[0]!.matrix[5] > 340 && original[0]!.matrix[5] < 380);
    for (const [x, y, width, height] of [[100, 160, 240, 80], [160, 200, 300, 120]]) {
      const base = label((await convert(deck("0", x, y, width, height))).evaluateDisplayList().glyphs, "ROTATED marker");
      const glyphs = (await convert(deck(angle, x, y, width, height))).evaluateDisplayList().glyphs;
      assert.deepEqual(label(glyphs, "CONTROL marker"), label(control, "CONTROL marker"), "neighboring box must not move or rotate");
      const rotated = label(glyphs, "ROTATED marker"), cx = x! + width! / 2, cy = 540 - y! - height! / 2;
      const cos = Math.cos(degrees * Math.PI / 180), sin = Math.sin(degrees * Math.PI / 180);
      for (let i = 0; i < base.length; i++) {
        const a = base[i]!, b = rotated[i]!;
        near(b.matrix[0], cos); near(b.matrix[1], -sin);
        near(b.matrix[4], cx + cos * (a.matrix[4] - cx) + sin * (a.matrix[5] - cy));
        near(b.matrix[5], cy - sin * (a.matrix[4] - cx) + cos * (a.matrix[5] - cy));
        near(b.fontSize, a.fontSize);
      }
    }
  });

it("rejects invalid angles without replacing source or destination", async () => {
  for (const angle of ["NaN", "1.5", "1e3", "2147483648", "-2147483649", "9".repeat(65)]) {
    const fs = createMemoryFuseFileSystem(), input = deck(angle), previous = encode("previous PDF");
    try {
      await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
      let stderr = "";
      const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
        filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
      });
      assert.equal(result.exitCode, 1);
      assert.ok(stderr.includes("Invalid PPTX text box rotation"), stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    } finally { await fs.destroy(); }
  }
});

for (const mode of ["budget", "cancel"] as const) it(`preserves rotated source and destination on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), input = deck("5400000"), previous = encode("previous PDF");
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
