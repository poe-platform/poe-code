import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-keep-next-cases.json" with {type: "json"};

function inputHtml(fillerLines: number, style: string) {
  const common = "font-family:Liberation Serif;font-size:12pt;line-height:12pt;margin-top:0pt;margin-bottom:1pt;widows:1;orphans:1";
  return '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' +
    `<p style="${common}">${Array.from({length: fillerLines}, (_, i) => `F${String(i + 1).padStart(2, "0")}`).join("<br>")}</p>` +
    `<p style="${common}${style}">Target</p><p style="${common}">N1<br>N2<br>N3</p></body></html>`;
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with pinned reference fonts.
// Page ownership only: nonzero lower margins isolate keep-next from spacing differences.
for (const reference of cases) test(`HTML keep-next matches recorded WASM pages: ${reference.name}`, () => {
  const input = new TextEncoder().encode(inputHtml(reference.fillerLines, reference.style)), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text)).join("\n")), reference.pages);
  assert.deepEqual(input, original);
});

test("HTML keep-next preserves paragraph/run properties and CSS priority", () => {
  const body = (style: string) => '<p>Before</p>' +
    `<p id="target" style="margin-left:12pt;margin-bottom:1pt;${style}"><b>Bold</b> <i>italic</i><br>Next</p><p>After</p>`;
  const plain = parseHtmlBlocks(body(""));
  for (const style of [
    "page-break-after:avoid",
    "page-break-after:avoid!important;page-break-after:auto",
    "page-break-after:auto;page-break-after:avoid",
    "PAGE-BREAK-AFTER:/* comment */AVOID",
    "page-break-after:avoid;page-break-after:invalid!important",
    "page-break-after:auto!important;page-break-after:avoid!important",
    "page-break-after:invalid!important;page-break-after:avoid",
  ]) {
    const expected = plain.map((block, index) => index === 1 ? {...block, keepNext: true} : block);
    assert.deepEqual(parseHtmlBlocks(body(style)), expected, style);
  }
  for (const style of [
    "page-break-after:auto",
    "page-break-after:avoid;page-break-after:auto",
    "page-break-after:auto!important;page-break-after:avoid",
    "page-break-after:avoid!important;page-break-after:auto!important",
    "page-break-after:avoid auto", "page-break-after:invalid", "page-break-after:1",
  ]) assert.deepEqual(parseHtmlBlocks(body(style)), plain, style);
  assert.deepEqual(parseHtmlBlocks('<body style="page-break-after:avoid"><p>Before<span style="page-break-after:avoid"> inline</span></p><p>After</p></body>'),
    parseHtmlBlocks("<p>Before inline</p><p>After</p>"));
});

test("HTML keep-next and forced after-breaks use the same effective declaration", () => {
  const body = (style: string) => `<p style="${style}">Target</p><p>After</p>`;
  const kept = parseHtmlBlocks(body("")).map((block, index) => index === 0 ? {...block, keepNext: true} : block);
  for (const forced of ["always", "left", "right"]) {
    for (const style of [`page-break-after:${forced};page-break-after:avoid`, `page-break-after:avoid!important;page-break-after:${forced}`])
      assert.deepEqual(parseHtmlBlocks(body(style)), kept, style);
    for (const style of [`page-break-after:avoid;page-break-after:${forced}`, `page-break-after:${forced}!important;page-break-after:avoid`])
      assert.deepEqual(parseHtmlBlocks(body(style)), parseHtmlBlocks(body(`page-break-after:${forced}`)), style);
    const blocks = parseHtmlBlocks(body(`page-break-before:${forced};page-break-after:avoid;page-break-inside:avoid`));
    assert.deepEqual(blocks.map(block => block.kind), ["pageBreakBefore", "paragraph", "paragraph"]);
    assert.equal(blocks[1]!.keepNext, true);
    assert.equal(blocks[1]!.keepLines, true);
  }
  assert.deepEqual(parseHtmlBlocks('<p style="page-break-after:avoid">Last</p>').map(block => block.kind), ["paragraph"]);
});

test("soffice command keeps an HTML paragraph with the next and preserves input without temporary files", async () => {
  const reference = cases.find(value => value.name === "after-f52-avoid")!;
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
