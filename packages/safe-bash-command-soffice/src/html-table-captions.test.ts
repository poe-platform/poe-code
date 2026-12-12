import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {isDeepStrictEqual} from "node:util";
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

for (const side of ["top", "bottom"]) for (const route of ["command", "file"] as const)
test(`HTML ${side} caption defaults to centered and respects authored alignment (${route})`, async () => {
  const displays = [];
  for (const alignment of ["", "left", "center", "right"]) {
    const fs = createMemoryFuseFileSystem();
    const input = new TextEncoder().encode('<!doctype html><html><body><p>BEFORE</p><table border="1">' +
      `<caption align="${side}"${alignment ? ` style="text-align:${alignment}"` : ""}>Caption Text</caption>` +
      '<tr><td>A1</td><td>B1</td></tr></table><p>AFTER</p></body></html>');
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
      displays.push(pdf.getPage(0).evaluateDisplayList());
    } finally {await fs.destroy();}
  }
  const [defaultDisplay, left, center, right] = displays;
  const captions = displays.map(display => {
    const text = display.glyphs.map(glyph => glyph.unicode).join("");
    assert.equal(text, side === "top" ? "BEFORECaption TextA1B1AFTER" : "BEFOREA1B1Caption TextAFTER");
    const start = text.indexOf("Caption Text");
    return display.glyphs.slice(start, start + "Caption Text".length);
  });
  assert.ok(isDeepStrictEqual(defaultDisplay, center), "default uses the exact explicit-center layout");
  // Recorded LibreOffice WASM 24.8.8.0.0 starts both default captions at 288.8pt.
  assert.ok(Math.abs(captions[0]![0]!.bbox[0] - 288.8) < 0.15);
  assert.ok(Math.abs(captions[1]![0]!.bbox[0] - 56.7) < 0.02);
  assert.ok(Math.abs(captions[3]!.at(-1)!.bbox[2] - 583.65) < 0.02);
  for (const display of [defaultDisplay!, center!, right!]) {
    const captionY = captions[0]![0]!.baselineY;
    assert.deepEqual(display.glyphs.filter(glyph => glyph.baselineY !== captionY),
      left!.glyphs.filter(glyph => glyph.baselineY !== captionY), "paragraphs and cells keep their positions and styles");
    assert.deepEqual(display.paths, left!.paths, "table geometry is unchanged");
  }
});

for (const route of ["command", "file"] as const)
test(`HTML adjacent captions preserve inline styling and restore paragraph alignment (${route})`, async () => {
  const html = '<p>Before</p><table border="1"><caption>First <b style="color:red">Bold</b></caption>' +
    '<tr><td>A1</td><td>B1</td></tr></table><table border="1"><caption align="bottom">Second</caption>' +
    '<tr><td>A2</td><td>B2</td></tr></table><p>After</p>';
  const blocks = parseHtmlBlocks(html);
  assert.deepEqual(blocks.map(block => [block.text ?? block.rows!.flat().join(""), block.alignment]),
    [["Before", undefined], ["First Bold", "center"], ["A1B1", undefined], ["A2B2", undefined], ["Second", "center"], ["After", undefined]]);
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(html);
  try {
    await writeFuseFile(fs, "/input.html", input);
    const args = ["--convert-to", "pdf", "/input.html"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const lines = [...new Set(glyphs.map(glyph => glyph.baselineY))].map(y => glyphs.filter(glyph => glyph.baselineY === y));
    assert.deepEqual(lines.map(line => line.map(glyph => glyph.unicode).join("")), ["Before", "First Bold", "A1B1", "A2B2", "Second", "After"]);
    assert.ok(lines.every((line, index) => index === 0 || lines[index - 1]![0]!.baselineY > line[0]!.baselineY));
    for (const index of [1, 4]) {
      const line = lines[index]!;
      assert.ok(Math.abs((line[0]!.bbox[0] + line.at(-1)!.bbox[2]) / 2 - 320.175) < 0.02);
      assert.ok(line.every(glyph => glyph.fontSize === 12));
    }
    for (const index of [0, 5]) assert.ok(Math.abs(lines[index]![0]!.bbox[0] - 56.7) < 0.02);
    for (const glyph of lines[1]!.slice(-4)) {
      assert.equal(glyph.fontName, "Times-Bold");
      assert.deepEqual(glyph.color, {r: 1, g: 0, b: 0});
    }
    assert.ok(lines[1]!.slice(0, -4).every(glyph => glyph.fontName === "Times-Roman"));
  } finally {await fs.destroy();}
});
