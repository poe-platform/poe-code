import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/pptx-line-spacing/${name}`, import.meta.url)));
const run = (text: string, size = 18) => `<a:r><a:rPr sz="${size * 100}"><a:latin typeface="Arial"/></a:rPr><a:t>${text}</a:t></a:r>`;
const paragraph = (content: string, spacing?: number) => `<a:p><a:pPr>${spacing === undefined ? "" : `<a:lnSpc><a:spcPts val="${spacing * 100}"/></a:lnSpc>`}</a:pPr>${content}</a:p>`;
function deck(paragraphs: string, width = 288, anchor = "t") {
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="${width * 12700}" cy="2743200"/></a:xfrm></p:spPr><p:txBody><a:bodyPr lIns="0" tIns="0" rIns="0" bIns="0" wrap="square" anchor="${anchor}"/>${paragraphs}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let stderr = "";
    const args = ["--headless", "--convert-to", "pdf", "/input.pptx"];
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}
function near(actual: number, expected: number, tolerance = 0.001) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} should be ${expected}`);
}
for (const route of ["command", "file"] as const) for (const spacing of [18, 36])
  it(`matches supplied ${spacing}pt line boxes and first baseline (${route})`, async () => {
    const glyphs = await convert(await fixture(`pptx-lines-${spacing}.pptx`), route);
    // Actual LibreOffice WASM 24.8.8 output from @matbee/libreoffice-converter 2.7.2.
    const reference = PdfDocument.load(await fixture(`wasm-${spacing}.pdf`)).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "First lineSecond line");
    assert.ok(glyphs.every(g => g.fontSize === 18));
    const baselines = [...new Set(glyphs.map(g => g.baselineY))];
    const expected = [...new Set(reference.map(g => g.baselineY))];
    assert.equal(baselines.length, 2);
    baselines.forEach((y, index) => near(y, expected[index]!, 0.05));
    near(baselines[0]! - baselines[1]!, spacing);
  });
for (const spacing of [18, 36]) it(`applies ${spacing}pt boxes to wrapped lines`, async () => {
  const glyphs = await convert(deck(paragraph(run("First Second Third"), spacing), 60));
  assert.equal(glyphs.map(g => g.unicode).join(""), "FirstSecondThird");
  const baselines = [...new Set(glyphs.map(g => g.baselineY))];
  assert.equal(baselines.length, 3);
  baselines.forEach((y, index) => near(y, 540 - 72 - (index + 1) * spacing + 3.6));
});
it("positions independent paragraphs using their own fixed boxes, then restores natural spacing", async () => {
  const glyphs = await convert(deck(paragraph(run("A") + "<a:br/>" + run("B"), 18)
    + paragraph(run("C") + "<a:br/>" + run("D"), 36)
    + paragraph(run("E") + "<a:br/>" + run("F"))));
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEF");
  [453.6, 435.6, 399.6, 363.6, 342, 317.7].forEach((y, index) => near(glyphs[index]!.baselineY, y));
});
it("keeps fixed box heights when font sizes change between lines", async () => {
  const glyphs = await convert(deck(paragraph(run("A", 12) + "<a:br/>" + run("B", 24), 36)));
  assert.equal(glyphs.map(g => g.unicode).join(""), "AB");
  near(glyphs[0]!.baselineY, 434.4);
  near(glyphs[1]!.baselineY, 400.8);
});
for (const spacing of [0, 12.5]) it(`preserves explicit ${spacing}pt spacing across blank lines`, async () => {
  const glyphs = await convert(deck(paragraph(run("A") + "<a:br/><a:br/>" + run("B"), spacing)));
  assert.equal(glyphs.map(g => g.unicode).join(""), "AB");
  near(glyphs[0]!.baselineY, 468 - spacing + 3.6);
  near(glyphs[0]!.baselineY - glyphs[1]!.baselineY, spacing * 2);
});
it("preserves existing natural spacing for independent paragraphs", async () => {
  const glyphs = await convert(deck(paragraph(run("A", 24) + "<a:br/>" + run("B", 24))
    + paragraph(run("C", 12) + "<a:br/>" + run("D", 12))));
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCD");
  [444, 411.6, 375.2, 359].forEach((y, index) => near(glyphs[index]!.baselineY, y));
});
for (const [anchor, first] of [["t", 435.6], ["ctr", 363.6], ["b", 291.6]] as const)
  it(`uses complete fixed line boxes for ${anchor} anchoring`, async () => {
    const glyphs = await convert(deck(paragraph(run("A") + "<a:br/>" + run("B"), 36), 288, anchor));
    assert.equal(glyphs.map(g => g.unicode).join(""), "AB");
    near(glyphs[0]!.baselineY, first);
    near(glyphs[1]!.baselineY, first - 36);
  });
for (const failure of ["budget", "cancel"] as const) it(`keeps fixed-spacing source and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = deck(paragraph(run("First") + "<a:br/>" + run("Second"), 36)), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancel") controller.abort();
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "budget" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally {await fs.destroy();}
});
