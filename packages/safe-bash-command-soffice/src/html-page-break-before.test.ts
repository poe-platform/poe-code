import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-page-break-before-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with pinned reference fonts.
// Default PDF page ownership only, not editable page styles or facing-page geometry.
for (const reference of cases) test(`HTML before-break matches recorded WASM pages: ${reference.name}`, () => {
  const input = new TextEncoder().encode(reference.html), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text))), reference.pages);
  assert.deepEqual(input, original);
});

for (const side of ["left", "right"]) test(`HTML ${side} before-break respects resets and retains paragraph/run styling`, async () => {
  const body = (style: string) => '<p>Before</p>' +
    `<p id="target" style="margin-left:12pt;${style}"><b>Bold</b> <i>italic</i></p><p>After</p>`;
  const plain = parseHtmlBlocks(body(""));
  for (const style of [
    `page-break-before:${side}`,
    `page-break-before:${side}!important;page-break-before:auto`,
    `page-break-before:auto;page-break-before:${side}`,
  ]) {
    const blocks = parseHtmlBlocks(body(style));
    assert.deepEqual(blocks.map(block => block.kind), ["paragraph", "pageBreakBefore", "paragraph", "paragraph"]);
    assert.deepEqual(blocks.filter(block => block.kind !== "pageBreakBefore"), plain);
  }
  for (const style of [
    `page-break-before:${side};page-break-before:auto`,
    `page-break-before:auto!important;page-break-before:${side}`,
  ]) {
    assert.deepEqual(parseHtmlBlocks(body(style)), plain);
    const pdf = await convert(new TextEncoder().encode(body(style)), "sync");
    assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text))), [["Before", "Bold italic", "After"]]);
  }
});

test("soffice command honors left and right paragraph before-breaks", async () => {
  for (const reference of cases.filter(value => value.name === "before-1-left" || value.name === "before-1-right")) {
    const pdf = await convert(new TextEncoder().encode(reference.html), "command");
    assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text))), reference.pages);
  }
});

async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.html", input]]);
  try {
    await writeFuseFile(fs, "/input.html", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.html"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
      route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
        await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.equal(Buffer.compare(await readFuseFile(fs, "/input.html"), input), 0);
    assert.deepEqual(files.get("/input.html"), input);
    if (route === "command" || route === "file") {
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.pdf"]);
    }
    return PdfDocument.load(route === "command" || route === "file" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
  } finally {await fs.destroy();}
}

for (const route of ["command", "async", "sync"] as const) {
  test(`HTML page-break-before matches recorded Writer pages and top margins (${route})`, async () => {
    const pdf = await convert(await readFile(new URL("./fixtures/html-page-break-before/input.html", import.meta.url)), route);
    // Recorded LibreOffice WASM 24.8.8, @matbee/libreoffice-converter 2.7.2.
    const reference = PdfDocument.load(await readFile(new URL("./fixtures/html-page-break-before/reference.pdf", import.meta.url)));
    assert.equal(pdf.pageCount, 2);
    assert.equal(pdf.pageCount, reference.pageCount);
    for (let index = 0; index < pdf.pageCount; index++) {
      const page = pdf.getPage(index), expected = reference.getPage(index);
      assert.equal(page.extractText().trim(), expected.extractText().trim());
      assert.equal(page.width, expected.width);
      assert.equal(page.height, expected.height);
      const glyph = page.evaluateDisplayList().glyphs[0]!, control = expected.evaluateDisplayList().glyphs[0]!;
      assert.ok(Math.abs(glyph.baselineY - control.baselineY) < 0.1);
      assert.ok(Math.abs(glyph.matrix[4] - control.matrix[4]) < 0.2);
    }
  });

  test(`HTML breaks skip an empty first page and reset for consecutive paragraphs (${route})`, async () => {
    const pdf = await convert(new TextEncoder().encode('<body style="font-family:Arial;font-size:12pt">' +
      '<p style="page-break-before:always">First</p><p>Same page</p>' +
      '<p style="page-break-before:always">Second<span> inline</span><br>Next line</p>' +
      '<p style="page-break-before:always;page-break-before:auto">Reset</p><p>Ordinary</p>' +
      '<p style="page-break-before:always">Third</p><p style="page-break-before:always">Fourth</p></body>'), route);
    assert.equal(pdf.pageCount, 4);
    assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text))),
      [["First", "Same page"], ["Second inline", "Next line", "Reset", "Ordinary"], ["Third"], ["Fourth"]]);
    for (let index = 0; index < pdf.pageCount; index++) {
      const page = pdf.getPage(index), glyph = page.evaluateDisplayList().glyphs[0]!;
      assert.ok(Math.abs(page.height - glyph.baselineY - 39.6) < 0.1);
    }
  });
}

test("HTML paragraph page breaks respect CSS precedence without inheriting or applying inline breaks", () => {
  for (const style of [
    "page-break-before:always!important;page-break-before:auto",
    "page-break-before:auto;page-break-before:always",
    "PAGE-BREAK-BEFORE:/* comment */ALWAYS",
    "page-break-before:always;page-break-before:invalid",
    "page-break-before:auto!important;page-break-before:always!important",
  ]) {
    assert.deepEqual(parseHtmlBlocks(`<p>Before</p><p style="${style}">After</p>`).map(block => block.kind),
      ["paragraph", "pageBreakBefore", "paragraph"], style);
  }
  for (const style of [
    "page-break-before:always;page-break-before:auto",
    "page-break-before:auto!important;page-break-before:always",
    "page-break-before:always auto", "page-break-before:invalid", "page-break-before:1",
  ]) assert.deepEqual(parseHtmlBlocks(`<p style="${style}">Plain</p>`).map(block => block.kind), ["paragraph"], style);
  const blocks = parseHtmlBlocks('<p style="page-break-before:always">First<span style="page-break-before:always"> inline</span></p><p>Second</p>');
  assert.deepEqual(blocks.map(block => block.kind), ["pageBreakBefore", "paragraph", "paragraph"]);
  assert.deepEqual(blocks.filter(block => block.text).map(block => block.text), ["First inline", "Second"]);
});
