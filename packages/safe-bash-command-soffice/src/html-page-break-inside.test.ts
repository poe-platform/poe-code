import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-page-break-inside-cases.json" with {type: "json"};

function inputHtml(fillerLines: number, style: string) {
  const common = "font-family:Liberation Serif;font-size:12pt;line-height:12pt;margin-top:0pt;margin-bottom:1pt;widows:1;orphans:1";
  return '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' +
    `<p style="${common}">${Array.from({length: fillerLines}, (_, i) => `F${String(i + 1).padStart(2, "0")}`).join("<br>")}</p>` +
    `<p style="${common}${style}">T1<br>T2<br>T3<br>T4</p><p style="${common}">After</p></body></html>`;
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with pinned reference fonts.
// Page ownership only: nonzero lower margins isolate keep-lines from spacing differences.
for (const reference of cases) test(`HTML inside-break matches recorded WASM pages: ${reference.name}`, () => {
  const input = new TextEncoder().encode(inputHtml(reference.fillerLines, reference.style)), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text)).join("\n")), reference.pages);
  assert.deepEqual(input, original);
});

test("HTML inside-break preserves paragraph/run properties and CSS priority", () => {
  const body = (style: string) => '<p>Before</p>' +
    `<p id="target" style="margin-left:12pt;margin-bottom:1pt;${style}"><b>Bold</b> <i>italic</i><br>Next</p><p>After</p>`;
  const plain = parseHtmlBlocks(body(""));
  for (const style of [
    "page-break-inside:avoid",
    "page-break-inside:avoid!important;page-break-inside:auto",
    "page-break-inside:auto;page-break-inside:avoid",
    "PAGE-BREAK-INSIDE:/* comment */AVOID",
    "page-break-inside:avoid;page-break-inside:invalid!important",
    "page-break-inside:auto!important;page-break-inside:avoid!important",
    "page-break-inside:invalid!important;page-break-inside:avoid",
    "page-break-inside:avoid;page-break-inside:always",
  ]) {
    const expected = plain.map((block, index) => index === 1 ? {...block, keepLines: true} : block);
    assert.deepEqual(parseHtmlBlocks(body(style)), expected, style);
  }
  for (const style of [
    "page-break-inside:auto",
    "page-break-inside:avoid;page-break-inside:auto",
    "page-break-inside:auto!important;page-break-inside:avoid",
    "page-break-inside:avoid!important;page-break-inside:auto!important",
  ]) {
    const expected = plain.map((block, index) => index === 1 ? {...block, keepLines: false} : block);
    assert.deepEqual(parseHtmlBlocks(body(style)), expected, style);
  }
  for (const style of ["page-break-inside:avoid auto", "page-break-inside:invalid", "page-break-inside:1", "page-break-inside:always", "page-break-inside:left", "page-break-inside:right"])
    assert.deepEqual(parseHtmlBlocks(body(style)), plain, style);
  assert.deepEqual(parseHtmlBlocks('<body style="page-break-inside:avoid"><p>Before<span style="page-break-inside:avoid"> inline</span></p><p>After</p></body>'),
    parseHtmlBlocks("<p>Before inline</p><p>After</p>"));
});

test("HTML inside-break composes with forced breaks", () => {
  const blocks = parseHtmlBlocks('<p style="page-break-after:always">Before</p>' +
    '<p style="page-break-inside:avoid;page-break-before:right">Target</p><p>After</p>');
  assert.deepEqual(blocks.map(block => block.kind), ["paragraph", "pageBreakBefore", "paragraph", "paragraph"]);
  assert.equal(blocks[2]!.keepLines, true);
  assert.equal(blocks[3]!.keepLines, undefined);
});

test("soffice command keeps an HTML paragraph together and preserves the input without temporary files", async () => {
  const reference = cases.find(value => value.name === "inside-f51-avoid")!;
  const input = new TextEncoder().encode(inputHtml(reference.fillerLines, reference.style));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.html"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text)).join("\n")), reference.pages);
    assert.equal(Buffer.compare(await readFuseFile(fs, "/input.html"), input), 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.pdf"]);
  } finally {await fs.destroy();}
});
