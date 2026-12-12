import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {parseHtmlBlocks} from "./html.js";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";

// Recorded LibreOffice WASM 24.8.8.0.0 via @matbee/libreoffice-converter 2.7.2,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Only caption content/order is compared.
const cases: {name: string; html: string; lines: string[]}[] = JSON.parse(
  readFileSync(new URL("./fixtures/html-table-captions.json", import.meta.url), "utf8"));

for (const expected of cases) for (const route of ["command", "file"] as const)
test(`HTML table caption ${expected.name} (${route})`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(expected.html);
  try {
    await writeFuseFile(fs, "/input.html", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const text = glyphs.map(glyph => glyph.unicode).join("");
    assert.equal(text, expected.lines.join("").replaceAll("A1 B1", "A1B1"));
    const lines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
    assert.deepEqual(lines.map(y => glyphs.filter(glyph => glyph.baselineY === y).map(glyph => glyph.unicode).join("")),
      expected.lines.map(line => line.replaceAll("A1 B1", "A1B1")));
    assert.ok(lines.every((y, index) => index === 0 || lines[index - 1]! > y));
    if (expected.name.endsWith("-inline")) {
      const start = text.indexOf("Summary");
      assert.ok(glyphs.slice(start, start + 7).every(glyph => glyph.fontName === "Times-Bold"));
      assert.ok(glyphs.slice(start - 8, start).every(glyph => glyph.fontName === "Times-Roman"));
    }
    const blocks = parseHtmlBlocks(expected.html), tables = blocks.filter(block => block.kind === "table");
    assert.equal(tables.length, 1);
    assert.deepEqual(tables[0]!.rows, expected.name.includes("selector") ? [["CELL"]] : [["A1", "B1"]]);
    assert.equal(blocks.map(block => block.text ?? block.rows!.flat().join("")).join(""), text);
  } finally {await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancel"] as const)
test(`HTML caption preserves source and previous PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new TextEncoder().encode(cases.find(item => item.name.endsWith("-bottom"))!.html);
  const previous = new TextEncoder().encode("previous PDF"), reason = new Error("cancel caption PDF");
  try {
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.html"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
