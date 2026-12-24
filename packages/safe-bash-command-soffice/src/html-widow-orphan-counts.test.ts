import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-widow-orphan-cases.json" with {type: "json"};

function inputHtml(fillerLines: number, style: string, wrapped = false) {
  const common = "font-family:Liberation Serif;font-size:12pt;line-height:12pt;margin-top:0pt;margin-bottom:1pt;widows:1;orphans:1;";
  const target = wrapped ? Array.from({length: 12}, (_, i) => `W${String(i + 1).padStart(2, "0")}`).join(" ") : "T1<br>T2<br>T3<br>T4";
  return '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' +
    `<p style="${common}">${Array.from({length: fillerLines}, (_, i) => `F${String(i + 1).padStart(2, "0")}`).join("<br>")}</p>` +
    `<p style="${common}${style}">${target}</p><p style="${common}">After</p></body></html>`;
}

function convert(html: string) {
  const input = new TextEncoder().encode(html), original = input.slice(), files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  return PdfDocument.load(files.get("/input.pdf")!);
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with pinned reference fonts.
// Compare page ownership and text; PDF extraction drops trailing wrap spaces.
for (const reference of cases) test(`HTML widow/orphan counts match recorded WASM pages: ${reference.name}`, () => {
  const html = inputHtml(reference.fillerLines, reference.style, reference.wrapped);
  assert.equal(createHash("sha256").update(html).digest("hex"), reference.inputSHA256);
  const pdf = convert(html);
  assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text.trimEnd())).join("\n")),
    reference.pages.map(page => page.split("\n").map(line => line.trimEnd()).join("\n")));
});

test("HTML widows retain independent counts and resets without changing paragraph or run formatting", () => {
  const body = (style: string) => '<p>Before</p>' +
    `<p style="margin-left:12pt;margin-bottom:1pt;${style}"><b>Bold</b> <i>italic</i><br>Next</p><p>After</p>`;
  const plain = parseHtmlBlocks(body(""));
  for (const [style, widows] of [
    ["widows:0", 0], ["widows:1", 1], ["widows:3", 3],
    ["widows:3;widows:1", 1], ["WIDOWS:/* comment */4", 4],
    ["widows:2;widows:invalid", 2], ["widows:255", 255], ["widows:999999999", 255],
  ] as const) {
    assert.deepEqual(parseHtmlBlocks(body(style)), plain.map((block, index) => index === 1 ? {...block, widows} : block), style);
  }
  for (const style of ["widows:invalid", "widows:2pt", "widows:-1", "widows:2 3"])
    assert.deepEqual(parseHtmlBlocks(body(style)), plain, style);
});

test("HTML widows measure mixed-size ending lines before choosing the page break", () => {
  const html = inputHtml(50, "widows:3").replace("T2<br>", '<span style="font-size:24pt">T2</span><br>');
  const pdf = convert(html);
  assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text)).filter(line => line.startsWith("T"))),
    [["T1"], ["T2", "T3", "T4"]]);
  const glyphs = pdf.getPage(1).evaluateDisplayList().glyphs;
  assert.equal(glyphs[0]!.fontSize, 24);
  assert.equal(glyphs.at(-1)!.fontSize, 12);
});

test("HTML widows relax a group taller than a page and retain all text", () => {
  const html = `<p style="font-size:12pt;line-height:12pt;margin:0pt;widows:255">${Array.from({length: 120}, (_, i) => `L${i}`).join("<br>")}</p>`;
  const pdf = convert(html);
  assert.equal(pdf.pageCount, 3);
  assert.deepEqual(pdf.extractPages().flatMap(page => page.blocks.flatMap(block => block.lines.map(line => line.text))), Array.from({length: 120}, (_, i) => `L${i}`));
});

test("soffice command honors independent HTML orphans without temporary files", async () => {
  const input = new TextEncoder().encode(inputHtml(51, "orphans:3"));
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
    assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text)).filter(line => line.startsWith("T"))),
      [[], ["T1", "T2", "T3", "T4"]]);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.pdf"]);
  } finally {await fs.destroy();}
});

test("HTML orphans retain independent counts and resets without changing paragraph or run formatting", () => {
  const body = (style: string) => '<p>Before</p>' +
    `<p style="margin-left:12pt;margin-bottom:1pt;widows:1;${style}"><b>Bold</b> <i>italic</i><br>Next</p><p>After</p>`;
  const plain = parseHtmlBlocks(body(""));
  for (const [style, orphans] of [
    ["orphans:0", 0], ["orphans:1", 1], ["orphans:3", 3],
    ["orphans:3;orphans:1", 1], ["ORPHANS:/* comment */4", 4],
    ["orphans:2;orphans:invalid", 2], ["orphans:255", 255], ["orphans:999999999", 255],
  ] as const) {
    assert.deepEqual(parseHtmlBlocks(body(style)), plain.map((block, index) => index === 1 ? {...block, orphans} : block), style);
  }
  for (const style of ["orphans:invalid", "orphans:2pt", "orphans:-1", "orphans:2 3", "orphans:1.5"])
    assert.deepEqual(parseHtmlBlocks(body(style)), plain, style);
});

test("HTML orphans measure mixed-size beginning lines before choosing the page break", () => {
  const html = inputHtml(51, "orphans:2").replace("T2<br>", '<span style="font-size:24pt">T2</span><br>');
  const pdf = convert(html);
  assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text)).filter(line => line.startsWith("T"))),
    [[], ["T1", "T2", "T3", "T4"]]);
  assert.equal(pdf.getPage(1).evaluateDisplayList().glyphs.find(glyph => glyph.fontSize === 24)?.fontSize, 24);
});

test("HTML orphan and widow groups that overlap move together", () => {
  const pdf = convert(inputHtml(50, "orphans:3;widows:2"));
  assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text)).filter(line => line.startsWith("T"))),
    [[], ["T1", "T2", "T3", "T4"]]);
});

test("HTML orphan and widow groups may split at their shared boundary", () => {
  const pdf = convert(inputHtml(50, "orphans:2;widows:2"));
  assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text)).filter(line => line.startsWith("T"))),
    [["T1", "T2"], ["T3", "T4"]]);
});

test("HTML orphans relax a group taller than a page and retain all text", () => {
  const html = `<p style="font-size:12pt;line-height:12pt;margin:0pt;orphans:255">${Array.from({length: 120}, (_, i) => `L${i}`).join("<br>")}</p>`;
  const pdf = convert(html);
  assert.equal(pdf.pageCount, 3);
  assert.deepEqual(pdf.extractPages().flatMap(page => page.blocks.flatMap(block => block.lines.map(line => line.text))), Array.from({length: 120}, (_, i) => `L${i}`));
});
