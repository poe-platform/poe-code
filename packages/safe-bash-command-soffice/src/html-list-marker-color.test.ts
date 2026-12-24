import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-list-marker-color-cases.json" with {type: "json"};

// Recorded LibreOffice WASM 2.7.2 with pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Compare text color and visible text;
// other decorations and whole-page layout are independent properties.
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
function check(output: Uint8Array, sample: typeof cases[number]) {
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual(pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim()).map(g =>
    [g.unicode, [g.color.r, g.color.g, g.color.b].map(channel => Math.round(channel * 255))]),
  sample.runs.flatMap(run => [...run.text].map(text => [text, run.color])));
}

for (const sample of cases) test(`HTML ordered-label text color: ${sample.name}`, () => {
  const input = new TextEncoder().encode(sample.html), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/output/input.pdf")!, sample);
  assert.deepEqual(input, original);
});

test("ordered-label color preserves source scope after equal text runs merge", () => {
  const whole = parseHtmlBlocks('<ol><li><span style="color:#cc0000">AlphaBravo</span></li></ol>')[0]!;
  const split = parseHtmlBlocks('<ol><li><span style="color:#cc0000">Alpha</span><span style="color:#cc0000">Bravo</span></li></ol>')[0]!;
  assert.deepEqual(whole.styles!.slice(1), split.styles!.slice(1));
  assert.equal(whole.styles![0]!.color, "cc0000");
  assert.equal(split.styles![0]!.color, undefined);
});

test("ordered-label color restores block scopes and resolves nested attributes independently", () => {
  const blocks = parseHtmlBlocks('<ol style="color:#cc0000"><li><span style="color:black"> ' +
    '<span style="color:#cc0000;font-size:24pt">Alpha</span> </span><ol style="color:black"><li>Child</li></ol>Tail</li>' +
    '<li><p style="color:black">Beta</p></li><li>Gamma</li></ol><ol><li>Next</li></ol>');
  assert.deepEqual(blocks.map(block => block.text), ["1. Alpha", "1. Child", "Tail", "2. Beta", "3. Gamma", "1. Next"]);
  assert.deepEqual(blocks.filter(block => block.styles![0]!.htmlListMarker).map(block => block.styles![0]!.color),
    ["cc0000", "000000", "000000", "cc0000", undefined]);
  assert.equal(blocks[0]!.styles![0]!.size, 24);
  const [mixed] = parseHtmlBlocks('<ol><li><span style="color:#cc0000"><i>Alpha</i> Bravo</span></li></ol>');
  assert.equal(mixed!.styles![0]!.color, "cc0000");
  assert.equal(mixed!.styles![0]!.italic, false);
});

test("HTML ordered-label text color survives the command filesystem route", async () => {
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
  } finally {await fs.destroy();}
});

test("HTML bullet labels retain their existing color inside colored scopes", () => {
  const blocks = parseHtmlBlocks('<ul style="color:#cc0000"><li>Alpha</li><li><span style="color:#cc0000">Beta</span></li></ul>');
  assert.deepEqual(blocks.map(block => block.text), ["• Alpha", "• Beta"]);
  for (const block of blocks) {
    assert.equal(block.styles![0]!.color, undefined);
    assert.equal(block.styles![1]!.color, "cc0000");
  }
});
