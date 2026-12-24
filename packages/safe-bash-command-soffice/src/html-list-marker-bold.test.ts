import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-list-marker-bold-cases.json" with {type: "json"};

// Recorded LibreOffice WASM 2.7.2 with pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Compare bold weight and visible text;
// other decorations and whole-page layout are independent properties.
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
function check(output: Uint8Array, sample: typeof cases[number]) {
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  const aliases: Record<string, string> = {"Times-Roman": "LiberationSerif", "Times-Bold": "LiberationSerif-Bold"};
  assert.deepEqual(pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim()).map(g => [g.unicode, aliases[g.fontName] ?? g.fontName]),
    sample.runs.flatMap(run => [...run.text].map(text => [text, run.font])));
}

for (const sample of cases) test(`HTML ordered-label bold weight: ${sample.name}`, () => {
  const input = new TextEncoder().encode(sample.html), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/output/input.pdf")!, sample);
  assert.deepEqual(input, original);
});

test("ordered-label bold preserves source scope after equal text runs merge", () => {
  const whole = parseHtmlBlocks('<ol><li><span style="font-weight:bold">AlphaBravo</span></li></ol>')[0]!;
  const split = parseHtmlBlocks('<ol><li><span style="font-weight:bold">Alpha</span><span style="font-weight:bold">Bravo</span></li></ol>')[0]!;
  assert.deepEqual(whole.styles!.slice(1), split.styles!.slice(1));
  assert.equal(whole.styles![0]!.bold, true);
  assert.equal(split.styles![0]!.bold, false);
});

test("ordered-label bold restores block scopes and resolves nested attributes independently", () => {
  const blocks = parseHtmlBlocks('<ol style="font-weight:bold"><li><span style="font-weight:normal"> ' +
    '<span style="font-weight:bold;font-size:24pt">Alpha</span> </span><ol style="font-weight:normal"><li>Child</li></ol>Tail</li>' +
    '<li><p style="font-weight:normal">Beta</p></li><li>Gamma</li></ol><ol><li>Next</li></ol>');
  assert.deepEqual(blocks.map(block => block.text), ["1. Alpha", "1. Child", "Tail", "2. Beta", "3. Gamma", "1. Next"]);
  assert.deepEqual(blocks.filter(block => block.styles![0]!.htmlListMarker).map(block => block.styles![0]!.bold), [true, false, false, true, false]);
  assert.equal(blocks[0]!.styles![0]!.size, 24);
  const [mixed] = parseHtmlBlocks('<ol><li><b><span style="font-size:24pt">Alpha</span> Bravo</b></li></ol>');
  assert.equal(mixed!.styles![0]!.bold, true);
  assert.equal(mixed!.styles![0]!.size, 12);
});

test("HTML ordered-label bold weight survives the command filesystem route", async () => {
  const sample = cases.find(sample => sample.name === "reset-bold")!;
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
