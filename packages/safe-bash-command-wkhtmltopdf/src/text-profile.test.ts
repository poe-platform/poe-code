import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, parseTrueTypeFont } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf } from "./command.js";

const font = await readFile(new URL("./fixtures/arabic-font/regular.ttf", import.meta.url));
const arabic = "فاتورة تجريبية";

async function convert(html: string, args: string[] = [], cli = false) {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode(html);
  const original = new TextEncoder().encode("KEEP");
  await writeFuseFile(fs, "/input.html", input);
  await writeFuseFile(fs, "/font.ttf", font);
  await writeFuseFile(fs, "/output.pdf", original);
  const memoryBudget = new PdfMemoryBudget(8 * 1024 * 1024);
  const stderr: string[] = [], stdout: Uint8Array[] = [];
  const context = {
    command: "wkhtmltopdf", env: {}, fs, cwd: "/", signal: new AbortController().signal, memoryBudget,
    args: ["--font-file", "font.ttf", ...args, "input.html", "output.pdf"], stdin: toByteSource(""),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(new TextDecoder().decode(bytes)); } },
  };
  const result = cli ? await createWkhtmltopdfCommand().execute(context) : await runWkhtmltopdf(context);
  const output = await readFuseFile(fs, "/output.pdf");
  assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  assert.deepEqual(await readFuseFile(fs, "/font.ttf"), new Uint8Array(font));
  assert.deepEqual(stdout, []);
  assert.equal(memoryBudget.liveBytes, 0);
  if (result.exitCode) assert.deepEqual(output, original);
  return { result, output, diagnostic: stderr.join("") };
}

test("covered Arabic is rejected instead of publishing unshaped, reversed words", async () => {
  const parsed = parseTrueTypeFont(font);
  for (const char of arabic) assert.notEqual(parsed.getGlyphId(char.codePointAt(0)!), 0, char);
  const { result, diagnostic } = await convert(`<p>${arabic}</p>`);
  assert.deepEqual(result, { kind: "rejected", exitCode: 1, code: "UNSUPPORTED_CAPABILITY" });
  assert.match(diagnostic, /shaping|bidirectional/);
  assert.doesNotMatch(diagnostic, /Supply --font-file/);
});

for (const html of [
  `<p dir="rtl">${arabic}</p>`,
  '<html dir="RTL"><body><p>ASCII</p></body></html>',
  '<p>Before <span dir="auto">ASCII</span> after</p>',
  '<p><bdo dir="rtl">ASCII</bdo></p>', '<p><bdi>ASCII</bdi></p>',
  `<h1>${arabic}</h1>`, `<pre>${arabic}</pre>`, `<blockquote>${arabic}</blockquote>`,
  `<ol><li>${arabic}</li></ol>`, `<table><tr><td>${arabic}</td></tr></table>`,
  `<svg><text>${arabic}</text></svg>`, '<p>AB-0007 ٠٠٧٣١</p>', '<p>بَ</p>', '<p>A &#x64e;</p>',
]) {
  test(`unsupported text layout preserves output: ${html}`, async () => {
    const { result, diagnostic } = await convert(html);
    assert.equal(result.exitCode, 1);
    assert.match(diagnostic, /UNSUPPORTED_CAPABILITY/);
    assert.match(diagnostic, /shaping|bidirectional/);
  });
}

for (const args of [["--header-left", arabic], ["--footer-right", arabic], ["--replace", "body", arabic]]) {
  test(`page furniture and replacements use the same text profile: ${args[0]}`, async () => {
    const { result, diagnostic } = await convert("<p>body</p>", args);
    assert.equal(result.exitCode, 1);
    assert.match(diagnostic, /shaping|bidirectional/);
  });
}

test("command registration also rejects covered complex text", async () => {
  const { result, diagnostic } = await convert(`<p>${arabic}</p>`, [], true);
  assert.equal(result.exitCode, 1);
  assert.match(diagnostic, /shaping|bidirectional/);
});

test("the same supplied font still produces selectable left-to-right ASCII", async () => {
  const { result, output, diagnostic } = await convert('<p dir="ltr">AB-0007 00731</p>');
  assert.equal(result.exitCode, 0, diagnostic);
  assert.equal(PdfDocument.load(output).getPage(0).extractText().trim(), "AB-0007 00731");
});

test("non-rendered Arabic metadata and script content do not require shaping", async () => {
  const { result, output, diagnostic } = await convert(`<title>${arabic}</title><script dir="rtl">${arabic}</script><p>ASCII</p>`);
  assert.equal(result.exitCode, 0, diagnostic);
  assert.equal(PdfDocument.load(output).getPage(0).extractText().trim(), "ASCII");
});


test("covered complex text never publishes partial PDF bytes to stdout", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/font.ttf", font);
  const result = await runWkhtmltopdf({
    fs, cwd: "/", signal: new AbortController().signal,
    args: ["--font-file", "font.ttf", "-", "-"], stdin: toByteSource(`<p>ASCII first</p><p>${arabic}</p>`),
    stdout: { async write() { assert.fail("no partial PDF"); } }, stderr: { async write() {} },
  });
  assert.deepEqual(result, { kind: "rejected", exitCode: 1, code: "UNSUPPORTED_CAPABILITY" });
});
