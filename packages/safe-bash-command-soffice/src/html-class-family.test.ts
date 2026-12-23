import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-class-family-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 with pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Each class/inline reference pair
// has identical pixels at 72/144 DPI. Compare family selection, not whole-page
// own/reference layout: standard PDF faces retain their existing aliases.
const encode = (text: string) => new TextEncoder().encode(text);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function check(output: Uint8Array, sample: typeof cases[number]) {
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.getPageCount(), 1);
  const aliases: Record<string, string> = {"Times-Roman": "LiberationSerif", Courier: "LiberationMono"};
  assert.deepEqual(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => ({text: g.unicode, font: aliases[g.fontName] ?? g.fontName})),
    sample.runs.flatMap(run => [...run.text].map(text => ({text, font: run.font}))));
}

for (const sample of cases) test(`HTML class family: ${sample.name}`, () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const args = ["--headless", "--convert-to", "pdf", "/input.html"];
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/input.pdf")!;
  check(output, sample);
  const control = new Map([["/input.html", encode(sample.inlineHtml)]]);
  assert.equal(runSofficeCliSync(args, control).exitCode, 0);
  assert.deepEqual(output, control.get("/input.pdf"));
  assert.deepEqual(input, original);
});

for (const route of ["command", "file", "async"] as const) test(`HTML class family through ${route}`, async () => {
  const sample = cases.find(c => c.name === "nested-reset")!, input = encode(sample.html), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.html", input]]);
  const args = ["--convert-to", "pdf", "/input.html"];
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    check(route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"), sample);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
  } finally {await fs.destroy();}
});

test("class families retain valid declarations, fallbacks, colors and inline precedence", () => {
  const blocks = parseHtmlBlocks('<style>.mark {color:red;font-family:Arial} p.mark {font-family:Courier New} ' +
    '.last {font-family:Arial!important;font-family:"Courier New";font-family:12px} ' +
    '.fallback {font-family:Missing, "Times New Roman"} .unknown {font-family:Arial;font-family:Missing}</style>' +
    '<p class="mark">Mono <span style="font-family:Arial">Sans</span></p>' +
    '<p class="last">Mono</p><p class="fallback">Serif</p><p class="unknown">Sans</p>');
  assert.deepEqual(blocks.map(block => block.styles?.map(style => [block.text!.slice(style.start, style.end), style.fontFamily, style.color])), [
    [["Mono ", "Courier", "ff0000"], ["Sans", "Arial", "ff0000"]], [["Mono", "Courier", undefined]],
    [["Serif", "Times New Roman", undefined]], [["Sans", "Arial", undefined]]
  ]);
});

test("class families keep existing selector boundaries", () => {
  for (const rule of ["#mark", "body", ".mark span", "span.mark", ".mark.other", ".mark:hover"]) {
    const blocks = parseHtmlBlocks(`<style>${rule} {font-family:Arial}</style><p id="mark" class="mark"><span class="mark">Plain</span></p>`);
    assert.equal(blocks[0]!.styles![0]!.fontFamily, "Times-Roman", rule);
  }
});

test("shared family parsing preserves inline validity, importance and generic families", () => {
  for (const [style, family] of [
    ['font-family:"Missing", "Courier New"', "Courier"],
    ["font-family:12pt!important;font-family:Arial", "Arial"],
    ["font-family:Missing!important;font-family:Arial", "Times-Roman"],
    ["font-family:serif!important;font-family:Arial", "Times-Roman"],
    ["font-family:sans-serif", "Helvetica"],
    ["font-family:monospace", "DejaVu Sans Mono"],
  ]) {
    const [block] = parseHtmlBlocks(`<p style='${style}'>Text</p>`);
    assert.equal(block!.styles![0]!.fontFamily, family, style);
  }
});
