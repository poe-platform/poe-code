import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

for (const route of ["command", "sync"] as const) test(`HTML left margins move every line, narrow wrapping and restore parent margins (${route})`, async () => {
  // LibreOffice WASM 24.8.8: nested block margins add; explicit zero retains the parent's margin.
  const source = new TextEncoder().encode('<p style="margin-left:36pt">Alpha<br>Beta</p><p>After</p>' +
    '<div style="margin-left:36pt">Before<p>Inherited</p><p style="margin-left:18pt">Nested</p>' +
    '<p style="margin-left:0">Zero</p>Restored</div><p>Reset</p>' +
    `<p style="font-family:Arial;margin-left:36pt">${"M".repeat(52)}</p>`);
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.html", source]]);
  await writeFuseFile(fs, "/input.html", source);
  const args = ["--headless", "--convert-to", "pdf", "/input.html"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
  assert.equal(result.exitCode, 0);
  const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.deepEqual(lines.map(line => line.map(g => g.unicode).join("")),
    ["Alpha", "Beta", "After", "Before", "Inherited", "Nested", "Zero", "Restored", "Reset", "M".repeat(49), "M".repeat(3)]);
  for (const [i, offset] of [36, 36, 0, 36, 36, 54, 36, 36, 0, 36, 36].entries()) {
    assert.ok(Math.abs(lines[i]![0]!.matrix[4] - 56.8 - offset) < 0.02, `line ${i}: ${lines[i]![0]!.matrix[4]}`);
  }
  assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
  assert.deepEqual(files.get("/input.html"), source);
});

test("HTML left margins parse physical units, shorthand and declaration priority", () => {
  for (const value of ["36pt", "48px", "0.5in", "1.27cm", "12.7mm", "3pc"]) {
    assert.equal(parseHtmlBlocks(`<p style="margin-left:${value}">A</p>`)[0]!.indent?.left, 36, value);
  }
  for (const style of ["margin:36pt", "margin:0 36pt", "margin:0 36pt 0", "margin:0 0 0 36pt",
    "margin-left:36pt!important;margin:0", "margin:36pt!important;margin-left:0",
    "margin-left:0;margin-left:36pt", "margin-left:36pt;margin-left:invalid"]) {
    assert.equal(parseHtmlBlocks(`<p style="${style}">A</p>`)[0]!.indent?.left, 36, style);
  }
  assert.equal(parseHtmlBlocks('<p style="margin-left:36pt;margin-left:0">A</p>')[0]!.indent?.left, 36);
  assert.equal(parseHtmlBlocks('<p style="margin-left:36pt;margin-left:0pt">A</p>')[0]!.indent?.left, 0);
});
