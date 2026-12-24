import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-bullet-color-cases.json" with {type: "json"};

// Recorded LibreOffice WASM 2.7.2 with pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Compare painted text and marker
// colors; whole-page geometry and authored bullet types are independent.
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
function check(output: Uint8Array, sample: typeof cases[number]) {
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.filter(g => g.unicode.trim()).map(g =>
    [g.unicode, [g.color.r, g.color.g, g.color.b].map(channel => Math.round(channel * 255))]),
  sample.runs.flatMap(run => [...run.text].map(text => [text, run.color])));
  for (const bullet of glyphs.filter(g => g.unicode === "•")) {
    assert.equal(bullet.fontName, "OpenSymbol");
    assert.equal(bullet.matrix[1], 0);
    assert.equal(bullet.matrix[2], 0);
  }
}

for (const sample of cases) test(`HTML bullet text color: ${sample.name}`, () => {
  const input = new TextEncoder().encode(sample.html), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/output/input.pdf")!, sample);
  assert.deepEqual(input, original);
});

test("bullet color retains whole-item scope after equal text runs merge", () => {
  const whole = parseHtmlBlocks('<ul><li><span style="color:#cc0000">AlphaBravo</span></li></ul>')[0]!;
  const split = parseHtmlBlocks('<ul><li><span style="color:#cc0000">Alpha</span><span style="color:#cc0000">Bravo</span></li></ul>')[0]!;
  assert.deepEqual(whole.styles!.slice(1), split.styles!.slice(1));
  assert.equal(whole.styles![0]!.color, "cc0000");
  assert.equal(split.styles![0]!.color, undefined);
});

test("bullet color restores nested and sibling scopes without inheriting font traits", () => {
  const blocks = parseHtmlBlocks('<ul style="color:#cc0000;font-size:24pt;font-family:Courier New;font-weight:bold;font-style:italic"><li>' +
    '<span style="color:black"> <span style="color:#cc0000;font-size:12pt">Alpha</span> </span>' +
    '<ul style="color:black"><li>Child</li></ul>Tail</li><li><p style="color:black">Beta</p></li>' +
    '<li>Gamma</li></ul><ul><li>Next</li></ul>');
  assert.deepEqual(blocks.map(block => block.text), ["• Alpha", "• Child", "Tail", "• Beta", "• Gamma", "• Next"]);
  const markers = blocks.flatMap(block => block.styles!.filter(style => style.htmlListMarker));
  assert.deepEqual(markers.map(style => style.color), ["cc0000", "000000", "000000", "cc0000", undefined]);
  assert.deepEqual(markers.map(style => style.size), [12, 24, 24, 24, 12]);
  assert.ok(markers.every(style => style.fontFamily === "OpenSymbol" && !style.bold && !style.italic));
});

test("HTML bullet color survives the command filesystem route", async () => {
  const sample = cases.find(sample => sample.name === "reset-red")!;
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
