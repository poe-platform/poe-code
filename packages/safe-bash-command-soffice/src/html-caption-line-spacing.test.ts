import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {parseHtmlBlocks} from "./html.js";
import {createSofficeCommand} from "./index.js";

// Advances recorded from LibreOffice WASM 24.8.8.0.0, converter 2.7.2,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Preserve our existing first baseline.
const cases: {name: string; html: string; firstBaseline: number; size: number; advances: number[]}[] = JSON.parse(
  readFileSync(new URL("./fixtures/html-caption-line-spacing.json", import.meta.url), "utf8"));

for (const expected of cases) test(`HTML caption line spacing ${expected.name}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(expected.html);
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.html"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    const text = glyphs.map(g => g.unicode).join("");
    const caption = glyphs.slice(text.indexOf("FIRST"), text.indexOf("THIRD") + 5);
    assert.ok(caption.every(g => Math.abs(g.fontSize - expected.size) < 0.01));
    assert.ok(Math.abs(page.height - caption[0]!.baselineY - expected.firstBaseline) < 0.06);
    const lines = [...new Set(caption.map(g => g.baselineY))];
    assert.equal(lines.length, expected.advances.length);
    for (const [index, y] of lines.entries()) assert.ok(Math.abs(lines[0]! - y - expected.advances[index]!) < 0.06,
      `advance ${lines[0]! - y}, expected ${expected.advances[index]}`);
    if (!expected.name.includes("paragraph")) {
      const block = parseHtmlBlocks(expected.html).find(block => block.text?.startsWith("FIRST"))!;
      assert.equal(block.spaceAfter, undefined, "bare captions do not acquire paragraph lower margins");
    }
  } finally {await fs.destroy();}
});

test("caption CSS spacing and table cell defaults remain independent", () => {
  const blocks = parseHtmlBlocks('<table><caption style="font-size:24pt;font-family:Arial;line-height:150%">FIRST<br>THIRD</caption><tr><td>A<br>B</td></tr></table>');
  assert.deepEqual(blocks[0]!.lineSpacing, {line: 360, rule: "auto"});
  assert.equal(blocks[0]!.styles![0]!.size, 24);
  assert.equal(blocks[0]!.styles![0]!.fontFamily, "Arial");
  assert.deepEqual(blocks[1]!.cellParagraphs![0]![0]![0]!.lineSpacing, {line: 240, rule: "auto"});
});
