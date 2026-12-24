import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

// Compact size observations from LibreOffice WASM 2.7.2 with pinned fonts,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Whole-item attributes
// affect markers; partial and adjacent equal attributes remain character scopes.
const cases: {name: string; list?: string; item?: string; text?: string; runs: [string, number][]}[] = [
  {name: "default", runs: [["Before•Alpha•Beta•GammaAfter", 12]]},
  {name: "list 8pt", list: "font-size:8pt", runs: [["Before", 12], ["•Alpha•Beta•Gamma", 8], ["After", 12]]},
  {name: "list 24pt", list: "font-size:24pt", runs: [["Before", 12], ["•Alpha•Beta•Gamma", 24], ["After", 12]]},
  {name: "item 24pt", item: "font-size:24pt", runs: [["Before", 12], ["•Alpha", 24], ["•Beta•GammaAfter", 12]]},
  {name: "whole span", text: '<span style="font-size:24pt">Alpha</span>',
    runs: [["Before", 12], ["•Alpha", 24], ["•Beta•GammaAfter", 12]]},
  {name: "partial span", text: '<span style="font-size:24pt">Alpha</span> Bravo',
    runs: [["Before•", 12], ["Alpha", 24], ["Bravo•Beta•GammaAfter", 12]]},
  {name: "split spans", text: '<span style="font-size:24pt">Alpha</span><span style="font-size:24pt">Bravo</span>',
    runs: [["Before•", 12], ["AlphaBravo", 24], ["•Beta•GammaAfter", 12]]},
  {name: "whole span reset", list: "font-size:24pt", text: '<span style="font-size:12pt">Alpha Bravo</span>',
    runs: [["Before•AlphaBravo", 12], ["•Beta•Gamma", 24], ["After", 12]]},
  ...["font-weight:bold", "font-style:italic", "font-family:Courier New"].map(list => ({
    name: list, list, runs: [["Before•Alpha•Beta•GammaAfter", 12]] as [string, number][]
  }))
];
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
function input(sample: typeof cases[number]) {
  return new TextEncoder().encode('<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><p>Before</p>' +
    `<ul style="${sample.list ?? ""}"><li style="${sample.item ?? ""}">${sample.text ?? "Alpha"}</li>` +
    '<li>Beta</li><li>Gamma</li></ul><p>After</p></body></html>');
}
function check(output: Uint8Array, sample: typeof cases[number]) {
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.filter(g => g.unicode.trim()).map(g => [g.unicode, g.fontSize]),
    sample.runs.flatMap(([text, size]) => [...text].map(character => [character, size])));
  for (const bullet of glyphs.filter(g => g.unicode === "•")) {
    assert.equal(bullet.fontName, "OpenSymbol");
    assert.equal(bullet.matrix[1], 0);
    assert.equal(bullet.matrix[2], 0);
    assert.ok(bullet.outline?.segments.length);
  }
}

for (const sample of cases) test(`HTML bullet font size: ${sample.name}`, () => {
  const source = input(sample), original = source.slice(), files = new Map([["/input.html", source]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/output/input.pdf")!, sample);
  assert.deepEqual(source, original);
});

test("HTML bullet size survives the command filesystem route", async () => {
  const sample = cases.find(sample => sample.name === "whole span reset")!, source = input(sample);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", source);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    check(await readFuseFile(fs, "/output/input.pdf"), sample);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(e => new TextDecoder().decode(e.name)), ["input.pdf"]);
  } finally {await fs.destroy();}
});

test("bullet size follows source scopes without merging adjacent attributes or changing font traits", () => {
  const whole = parseHtmlBlocks('<ul><li><span style="font-size:24pt">AlphaBravo</span></li></ul>')[0]!;
  const split = parseHtmlBlocks('<ul><li><span style="font-size:24pt">Alpha</span><span style="font-size:24pt">Bravo</span></li></ul>')[0]!;
  assert.deepEqual(whole.styles!.slice(1), split.styles!.slice(1));
  assert.equal(whole.styles![0]!.size, 24);
  assert.equal(split.styles![0]!.size, 12);
  const blocks = parseHtmlBlocks('<ul style="font-size:24pt;font-family:Courier New;font-weight:bold;font-style:italic"><li>' +
    '<span style="font-size:8pt"> <span style="font-size:12pt">Alpha</span> </span>' +
    '<ul style="font-size:8pt"><li>Child</li></ul>Tail</li><li>Beta</li></ul><ul><li>Next</li></ul>');
  assert.deepEqual(blocks.map(block => block.text), ["• Alpha", "• Child", "Tail", "• Beta", "• Next"]);
  const markers = blocks.flatMap(block => block.styles!.filter(style => style.htmlListMarker));
  assert.deepEqual(markers.map(style => style.size), [12, 8, 24, 12]);
  assert.ok(markers.every(style => style.fontFamily === "OpenSymbol" && !style.bold && !style.italic));
});

test("bullet measurement uses its painted size and retains the minimum hanging gap", () => {
  for (const size of [8, 12, 24]) {
    const files = new Map([["/input.html", new TextEncoder().encode(`<ul style="font-size:${size}pt"><li>Alpha</li></ul>`)]]);
    assert.equal(runSofficeCliSync(args, files).exitCode, 0);
    const glyphs = PdfDocument.load(files.get("/output/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
    const bullet = glyphs[0]!, text = glyphs.find(g => g.unicode === "A")!;
    assert.equal(bullet.fontSize, size);
    // OpenSymbol's bullet advance is 729/2048 em; its separator is half an em.
    const advance = Math.max(283 / 20, (729 / 2048 + 0.5) * size);
    assert.ok(Math.abs(text.matrix[4] - bullet.matrix[4] - advance) < 0.01);
  }
});
