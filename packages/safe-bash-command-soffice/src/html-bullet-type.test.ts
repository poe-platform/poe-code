import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument, dictGet, resolvePageFonts} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import recorded from "./html-bullet-type-cases.json" with {type: "json"};

// Recorded LibreOffice WASM 2.7.2 with pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Compare actual OpenSymbol outlines
// and advances, including the explicit disc's larger shape; not page geometry.
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
function check(output: Uint8Array, sample: typeof recorded.cases[number]) {
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join("").split(" ").join(""), sample.text);
  const resources = pdf.cos.resolve(dictGet(page.pageDict, "Resources"));
  const fonts = resolvePageFonts(pdf.cos, resources?.kind === "dict" ? resources : undefined);
  const bullets = glyphs.filter(g => Object.hasOwn(recorded.markers, g.unicode));
  assert.equal(bullets.length, sample.name === "nested-circle-square" ? 5 : 3);
  for (const bullet of bullets) {
    const expected = recorded.markers[bullet.unicode as keyof typeof recorded.markers];
    assert.equal(bullet.fontName, "OpenSymbol");
    assert.equal(bullet.matrix[1], 0);
    assert.equal(bullet.matrix[2], 0);
    const font = [...fonts.values()].find(font => font.baseFont === bullet.fontName)!;
    assert.ok(font.embeddedTrueType);
    const gid = font.cidToGid?.[bullet.charCode] ?? bullet.charCode;
    assert.equal(font.embeddedTrueType.unitsPerEm, expected.unitsPerEm);
    assert.equal(font.embeddedTrueType.getAdvanceWidthUnits(gid), expected.advance);
    assert.deepEqual(font.embeddedTrueType.getGlyphOutlineByGid(gid), expected.outline);
    assert.ok(Math.abs(bullet.advanceWidth / bullet.fontSize - expected.advance / expected.unitsPerEm) < 0.001);
  }
}

for (const sample of recorded.cases) test(`HTML bullet type: ${sample.name}`, () => {
  const input = new TextEncoder().encode(sample.html), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/output/input.pdf")!, sample);
  assert.deepEqual(input, original);
});

test("HTML bullet types restore default, parent and ordered scopes while retaining marker styles", () => {
  const blocks = parseHtmlBlocks('<ul type="CiRcLe" style="color:#cc0000;font-size:24pt;font-weight:bold;font-style:italic;font-family:Courier New"><li>' +
    '<span style="color:black;font-size:12pt">Alpha</span><ul><li>Default</li></ul><ul type="invalid"><li>Invalid</li></ul>' +
    '<ol type="A"><li>Ordered</li></ol>Tail</li><li type="square">Beta</li></ul><ul><li>Next</li></ul>');
  assert.deepEqual(blocks.map(block => block.text), ["\ue009 Alpha", "• Default", "• Invalid", "A. Ordered", "Tail", "\ue009 Beta", "• Next"]);
  const markers = blocks.flatMap(block => block.styles!.filter(style => style.htmlListMarker));
  assert.deepEqual(markers.map(style => style.size), [12, 24, 24, 24, 24, 12]);
  assert.deepEqual(markers.map(style => style.color), ["000000", "cc0000", "cc0000", "cc0000", "cc0000", undefined]);
  assert.ok(markers.filter((_, index) => index !== 3).every(style => style.fontFamily === "OpenSymbol" && !style.bold && !style.italic));
  assert.equal(markers[3]!.fontFamily, "Courier");
});

test("HTML nested bullet types survive the command filesystem route", async () => {
  const sample = recorded.cases.find(sample => sample.name === "nested-circle-square")!;
  const input = new TextEncoder().encode(sample.html), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    check(await readFuseFile(fs, "/output/input.pdf"), sample);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(e => new TextDecoder().decode(e.name)), ["input.pdf"]);
  } finally {await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancellation"] as const) test(`HTML typed bullets preserve output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(recorded.cases.find(sample => sample.name === "square")!.html);
  const previous = new TextEncoder().encode("saved PDF"), controller = new AbortController(), reason = new Error("cancel typed bullets");
  try {
    await writeFuseFile(fs, "/input.html", input);
    await mkdirFusePath(fs, "/output");
    await writeFuseFile(fs, "/output/input.pdf", previous);
    if (failure === "cancellation") controller.abort(reason);
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/output/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(e => new TextDecoder().decode(e.name)), ["input.pdf"]);
  } finally {await fs.destroy();}
});
