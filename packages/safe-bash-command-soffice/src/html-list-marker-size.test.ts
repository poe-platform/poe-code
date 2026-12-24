import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-list-marker-size-cases.json" with {type: "json"};

// Recorded LibreOffice WASM 2.7.2 with pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Compare every visible glyph's size
// and counter text; unrelated label decorations and page geometry stay separate.
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
function check(output: Uint8Array, sample: typeof cases[number]) {
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual(pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim()).map(g => [g.unicode, g.fontSize]),
    sample.runs.flatMap(run => [...run.text].map(text => [text, run.size])));
}

for (const sample of cases) test(`HTML ordered-label font size: ${sample.name}`, () => {
  const input = new TextEncoder().encode(sample.html), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/output/input.pdf")!, sample);
  assert.deepEqual(input, original);
});

test("HTML ordered-label size survives the command filesystem route", async () => {
  const sample = cases.find(sample => sample.name === "reset-size24")!;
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

test("ordered-label size preserves source scope after equal text runs merge", () => {
  const whole = parseHtmlBlocks('<ol><li><span style="font-size:24pt">AlphaBravo</span></li></ol>')[0]!;
  const split = parseHtmlBlocks('<ol><li><span style="font-size:24pt">Alpha</span><span style="font-size:24pt">Bravo</span></li></ol>')[0]!;
  assert.deepEqual(whole.styles!.slice(1), split.styles!.slice(1));
  assert.equal(whole.styles![0]!.size, 24);
  assert.equal(split.styles![0]!.size, 12);
});

test("ordered-label size restores block scopes and resolves family and size independently", () => {
  const blocks = parseHtmlBlocks('<ol style="font-size:24pt"><li><span style="font-size:8pt"> ' +
    '<span style="font-family:Courier New;font-size:12pt">Alpha</span> </span><ol style="font-size:8pt"><li>Child</li></ol>Tail</li>' +
    '<li><p style="font-size:12pt">Beta</p></li><li>Gamma</li></ol><ol><li>Next</li></ol>');
  assert.deepEqual(blocks.map(block => block.text), ["1. Alpha", "1. Child", "Tail", "2. Beta", "3. Gamma", "1. Next"]);
  assert.deepEqual(blocks.filter(block => block.styles![0]!.htmlListMarker).map(block => block.styles![0]!.size), [12, 8, 12, 24, 12]);
  assert.equal(blocks[0]!.styles![0]!.fontFamily, "Courier");
  const [mixed] = parseHtmlBlocks('<ol><li><span style="font-size:24pt"><span style="font-family:Courier New">Alpha</span> Bravo</span></li></ol>');
  assert.equal(mixed!.styles![0]!.size, 24);
  assert.equal(mixed!.styles![0]!.fontFamily, "Times-Roman");
});

test("ordered-label measurement uses its painted size without changing the hanging indent", () => {
  for (const size of [8, 12, 24]) for (const start of [1, 123]) {
    const files = new Map([["/input.html", new TextEncoder().encode(`<ol start="${start}" style="font-size:${size}pt"><li>Alpha</li></ol>`)]]);
    assert.equal(runSofficeCliSync(args, files).exitCode, 0);
    const glyphs = PdfDocument.load(files.get("/output/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
    const text = glyphs.map(g => g.unicode).join("");
    assert.equal(text, `${start}. Alpha`);
    // Times digits occupy half an em and the period a quarter em. Labels that
    // fit use the existing 283-twip gap; wide labels consume their actual width.
    const advance = Math.max(14.15, (String(start).length * 0.5 + 0.25) * size);
    assert.ok(Math.abs(glyphs[text.indexOf("Alpha")]!.matrix[4] - glyphs[0]!.matrix[4] - advance) < 0.01);
  }
});
