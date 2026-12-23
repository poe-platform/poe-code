import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import {odtPdfBlocks} from "./odt-blocks.js";
import cases from "./html-class-italic-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2, pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Direct PDF and ODT reread have
// identical glyph postures; each class/inline reference pair also has identical
// 72/144dpi pixels. This does not assert whole-page own/reference pixel parity.
// Explanatory LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// svxcss1.cxx ParseCSS1_font_style; htmlcss1.cxx ParseStyleOptions/GetTextFormatColl.
const encode = (text: string) => new TextEncoder().encode(text);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function characters(runs: {text: string; italic: boolean}[]) {
  return runs.flatMap(run => [...run.text].map(text => ({text, italic: run.italic})));
}
function check(output: Uint8Array, format: "pdf" | "odt", sample: typeof cases[number]) {
  if (format === "pdf") {
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.getPageCount(), 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => ({text: g.unicode, italic: g.fontName.includes("Italic")})), characters(sample.runs));
  } else {
    const parts = readZipArchiveEntries(output);
    const blocks = odtPdfBlocks(parts.get("content.xml")!, parts);
    assert.deepEqual(blocks.flatMap(block => [...block.text!].map((text, offset) => ({
      text, italic: block.styles?.find(style => style.start <= offset && offset < style.end)?.italic ?? false
    }))), characters(sample.runs));
  }
}

// Exercise each renderer once per recorded case; wrappers share the same importer.
for (const sample of cases) for (const format of ["pdf", "odt", "docx"] as const) test(`HTML class posture: ${sample.name} -> ${format}`, async () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const args = ["--headless", "--convert-to", format, "/input.html"];
  const result = format === "odt" ? await runSofficeCli(args, files) : runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get(`/input.${format}`)!;
  if (format !== "docx") check(output, format, sample);
  const control = new Map([["/input.html", encode(sample.inlineHtml)]]);
  assert.equal((format === "odt" ? await runSofficeCli(args, control) : runSofficeCliSync(args, control)).exitCode, 0);
  // Same writer, independent inline input: includes layout and unrelated properties.
  assert.deepEqual(output, control.get(`/input.${format}`));
  assert.deepEqual(input, original);
});

for (const route of ["command", "file", "async"] as const) test(`HTML class posture through ${route}`, async () => {
  const sample = cases.find(c => c.name === "nested-reset")!, input = encode(sample.html), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.html", input]]);
  const format = route === "file" ? "odt" : "pdf", args = ["--convert-to", format, "/input.html"];
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    check(route === "async" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`), format, sample);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
  } finally {await fs.destroy();}
});

test("class posture retains colors, tag inheritance, inline precedence and declaration order", () => {
  const blocks = parseHtmlBlocks('<style>.heavy {color:red;font-style:italic} p.heavy {font-style:normal} ' +
    '.reset {font-style:normal} .last {font-style:italic!important;font-style:normal;font-style:invalid} ' +
    '.valid {font-style:normal;font-style:ITALIC;font-style:invalid}</style>' +
    '<p class="heavy">Normal <i>Italic</i></p><p><i class="reset">Normal</i></p>' +
    '<p class="last">Normal</p><p class="valid" style="font-style:normal">Normal</p><p class="valid">Italic</p>');
  assert.deepEqual(blocks.map(block => block.styles?.map(style => [block.text!.slice(style.start, style.end), style.italic, style.color])), [
    [["Normal ", false, "ff0000"], ["Italic", true, "ff0000"]], [["Normal", false, undefined]],
    [["Normal", false, undefined]], [["Normal", false, undefined]], [["Italic", true, undefined]]
  ]);
});

test("class posture keeps existing selector and property boundaries", () => {
  for (const rule of ['#heavy', 'body', '.heavy span', 'span.heavy', '.heavy.other', '.heavy:hover']) {
    const blocks = parseHtmlBlocks(`<style>${rule} {font-style:italic}</style><p id="heavy" class="heavy"><span class="heavy">Plain</span></p>`);
    assert.equal(blocks[0]!.styles![0]!.italic, false, rule);
  }
  const blocks = parseHtmlBlocks('<link rel="stylesheet" href="https://example.com/style.css">' +
    '<style>@import "https://example.com/style.css"; @media all {.heavy {font-style:italic}} ' +
    '.heavy {font-weight:700;font-style:oblique 10deg;font-size:99pt}</style><p class="heavy">Plain</p>');
  assert.deepEqual(blocks[0]!.styles!.map(style => [style.bold, style.italic, style.size]), [[false, false, 12]]);
});
