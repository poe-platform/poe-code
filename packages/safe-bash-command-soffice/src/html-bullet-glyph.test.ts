import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument, dictGet, resolvePageFonts} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import recorded from "./html-bullet-glyph-cases.json" with {type: "json"};

// Recorded LibreOffice WASM 2.7.2 with pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Compare the actual glyph and hmtx;
// bullet size, color, authored type and whole-page geometry are separate properties.
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
function check(output: Uint8Array, sample: typeof recorded.cases[number]) {
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join("").split(" ").join(""), sample.text.split(" ").join(""));
  const bullets = glyphs.filter(g => g.unicode === "•");
  assert.equal(bullets.length, 3);
  const resources = pdf.cos.resolve(dictGet(page.pageDict, "Resources"));
  const fonts = resolvePageFonts(pdf.cos, resources?.kind === "dict" ? resources : undefined);
  for (const bullet of bullets) {
    assert.equal(bullet.fontName, "OpenSymbol");
    assert.equal(bullet.matrix[1], 0);
    assert.equal(bullet.matrix[2], 0);
    const font = [...fonts.values()].find(font => font.baseFont === bullet.fontName)!;
    assert.ok(font.embeddedTrueType);
    const gid = font.cidToGid?.[bullet.charCode] ?? bullet.charCode;
    assert.equal(font.embeddedTrueType.unitsPerEm, recorded.unitsPerEm);
    assert.equal(font.embeddedTrueType.getAdvanceWidthUnits(gid), recorded.advance);
    assert.deepEqual(font.embeddedTrueType.getGlyphOutlineByGid(gid), recorded.outline);
    assert.ok(Math.abs(bullet.advanceWidth / bullet.fontSize - recorded.advance / recorded.unitsPerEm) < 0.001);
  }
}

for (const sample of recorded.cases) test(`HTML default bullet glyph: ${sample.name}`, () => {
  const input = new TextEncoder().encode(sample.html), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/output/input.pdf")!, sample);
  assert.deepEqual(input, original);
});

test("HTML default bullet glyph survives the command filesystem route", async () => {
  const sample = recorded.cases.find(sample => sample.name === "mono")!;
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

test("HTML bullet font stays scoped to nested list labels", () => {
  const input = new TextEncoder().encode('<p>Before •</p><ul style="font-weight:bold;font-style:italic"><li>Alpha' +
    '<ul style="font-family:Courier New"><li>Child</li></ul>Tail</li><li>Beta</li></ul><p>After •</p><ol><li>Numeric</li></ol>');
  const files = new Map([["/input.html", input]]), result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/output/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join("").split(" ").join(""), "Before••Alpha•ChildTail•BetaAfter•1.Numeric");
  assert.deepEqual(glyphs.filter(g => g.unicode === "•").map(g => g.fontName),
    ["Times-Roman", "OpenSymbol", "OpenSymbol", "OpenSymbol", "Times-Roman"]);
  assert.ok(glyphs.filter(g => "1.".includes(g.unicode)).every(g => g.fontName === "Times-Roman"));
});

for (const failure of ["input limit", "output limit", "cancellation"] as const) test(`HTML bullet font preserves output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(recorded.cases[0]!.html);
  const previous = new TextEncoder().encode("saved PDF"), controller = new AbortController(), reason = new Error("cancel bullet PDF");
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
