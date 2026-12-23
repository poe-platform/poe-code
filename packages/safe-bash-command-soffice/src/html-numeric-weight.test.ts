import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import {odtPdfBlocks} from "./odt-blocks.js";
import cases from "./html-numeric-weight-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 with pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Numeric/keyword pairs have identical
// glyph maps and 72/144dpi pixels in both direct PDF and ODT rereads.
// These expectations do not claim whole-page own/reference pixel parity.
// Explanatory LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// svxcss1.cxx ParseCSS1_font_weight chooses bold above 400, normal otherwise.
const encode = (text: string) => new TextEncoder().encode(text);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function check(output: Uint8Array, format: "pdf" | "odt", sample: typeof cases[number]) {
  const expected = sample.runs.flatMap(run => [...run.text].map(text => ({text, bold: run.bold})));
  if (format === "pdf") {
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.getPageCount(), 1);
    assert.deepEqual(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => ({text: g.unicode, bold: g.fontName.includes("Bold")})), expected);
  } else {
    const parts = readZipArchiveEntries(output), blocks = odtPdfBlocks(parts.get("content.xml")!, parts);
    assert.deepEqual(blocks.flatMap(block => [...block.text!].map((text, offset) => ({
      text, bold: block.styles?.find(style => style.start <= offset && offset < style.end)?.bold ?? false
    }))), expected);
  }
}

for (const sample of cases) for (const format of ["pdf", "odt"] as const) test(`HTML numeric weight: ${sample.name} -> ${format}`, async () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const args = ["--headless", "--convert-to", format, "/input.html"];
  const result = format === "odt" ? await runSofficeCli(args, files) : runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get(`/input.${format}`)!;
  check(output, format, sample);
  const control = new Map([["/input.html", encode(sample.keywordHtml)]]);
  assert.equal((format === "odt" ? await runSofficeCli(args, control) : runSofficeCliSync(args, control)).exitCode, 0);
  assert.deepEqual(output, control.get(`/input.${format}`));
  assert.deepEqual(input, original);
});

for (const route of ["command", "file", "async"] as const) test(`HTML numeric weight through ${route}`, async () => {
  const sample = cases.find(c => c.name === "700-reset-400")!, input = encode(sample.html), original = input.slice();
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

test("numeric weight preserves other properties, normal resets and declaration precedence", () => {
  const [block] = parseHtmlBlocks('<p><i style="color:red;font-weight:700!important;font-weight:400">A' +
    '<span style="font-weight:400;font-weight:invalid">B</span>C</i>' +
    '<b style="font-weight:400">D</b><span style="font-weight:400;font-weight:700;font-style:700">E</span></p>');
  assert.deepEqual(block!.styles!.map(style => [block!.text!.slice(style.start, style.end), style.bold, style.italic, style.color]), [
    ["A", true, true, "ff0000"], ["B", false, true, "ff0000"], ["C", true, true, "ff0000"],
    ["D", false, false, undefined], ["E", true, false, undefined]
  ]);
});

test("unsupported numeric weight declarations leave inherited styles intact", () => {
  for (const weight of ["-1", "65536", "1e999", "700px", "700 400", "calc(700)"]) {
    const [block] = parseHtmlBlocks(`<p><b>A<span style="font-weight:${weight}">B</span>C</b></p>`);
    assert.equal(block!.text, "ABC");
    assert.ok(block!.styles!.every(style => style.bold), weight);
  }
});
