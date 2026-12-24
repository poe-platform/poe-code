import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-list-marker-family-cases.json" with {type: "json"};

// Recorded LibreOffice WASM 2.7.2 with pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Compare families and visible text;
// label size, decorations and whole-page layout are independent properties.
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
function check(output: Uint8Array, sample: typeof cases[number]) {
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  const aliases: Record<string, string> = {"Times-Roman": "LiberationSerif", Courier: "LiberationMono", Helvetica: "LiberationSans"};
  assert.deepEqual(pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim()).map(g => [g.unicode, aliases[g.fontName] ?? g.fontName]),
    sample.runs.flatMap(run => [...run.text].map(text => [text, run.font])));
}

for (const sample of cases) test(`HTML ordered-label font family: ${sample.name}`, () => {
  const input = new TextEncoder().encode(sample.html), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/output/input.pdf")!, sample);
  assert.deepEqual(input, original);
});

test("HTML ordered-label family survives the command filesystem route", async () => {
  const sample = cases.find(sample => sample.name === "reset-mono")!;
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

test("ordered-label family preserves source span boundaries after equal text runs merge", () => {
  const whole = parseHtmlBlocks('<ol><li><span style="font-family:Courier New">AlphaBravo</span></li></ol>')[0]!;
  const split = parseHtmlBlocks('<ol><li><span style="font-family:Courier New">Alpha</span><span style="font-family:Courier New">Bravo</span></li></ol>')[0]!;
  assert.deepEqual(whole.styles!.slice(1), split.styles!.slice(1));
  assert.equal(whole.styles![0]!.fontFamily, "Courier");
  assert.equal(split.styles![0]!.fontFamily, "Times-Roman");
});

test("ordered-label family restores block scopes and preserves inner whole-span precedence", () => {
  const blocks = parseHtmlBlocks('<ol style="font-family:Courier New"><li><span style="font-family:Arial"> ' +
    '<span style="font-family:Times New Roman">Alpha</span> </span><ol style="font-family:Arial"><li>Child</li></ol>Tail</li>' +
    '<li><p style="font-family:Times New Roman">Beta</p></li><li>Gamma</li></ol><ol><li>Next</li></ol>');
  assert.deepEqual(blocks.map(block => block.text), ["1. Alpha", "1. Child", "Tail", "2. Beta", "3. Gamma", "1. Next"]);
  assert.deepEqual(blocks.filter(block => block.styles![0]!.htmlListMarker).map(block => block.styles![0]!.fontFamily),
    ["Times New Roman", "Arial", "Times New Roman", "Courier", "Times-Roman"]);
});

test("ordered-label font attributes leave bullet fonts and color alone", () => {
  for (const tag of ["ol", "ul"]) {
    const [block] = parseHtmlBlocks(`<${tag} style="font-family:Courier New;font-size:24pt;font-weight:bold;font-style:italic;color:red"><li>Alpha</li></${tag}>`);
    const marker = block!.styles![0]!;
    assert.equal(marker.fontFamily, tag === "ol" ? "Courier" : "OpenSymbol");
    assert.equal(marker.size, tag === "ol" ? 24 : undefined);
    assert.equal(marker.bold, tag === "ol");
    assert.equal(marker.italic, tag === "ol");
    assert.equal(marker.color, tag === "ol" ? "ff0000" : undefined);
    assert.equal(block!.styles![1]!.fontFamily, "Courier");
    assert.equal(block!.styles![1]!.size, 24);
    assert.equal(block!.styles![1]!.bold, true);
    assert.equal(block!.styles![1]!.italic, true);
    assert.equal(block!.styles![1]!.color, "ff0000");
  }
});
