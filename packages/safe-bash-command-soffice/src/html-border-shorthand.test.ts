import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import samples from "./fixtures/html-border-shorthand.json" with {type: "json"};
import widthSamples from "./fixtures/html-border-width.json" with {type: "json"};
import colorSamples from "./fixtures/html-border-color.json" with {type: "json"};
import styleSamples from "./fixtures/html-border-style.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with Liberation Mono.
// Original/longhand and ODT reread rasters matched at 72/144 DPI.
// Widths are painted values, not rounded ODT storage values (e.g. 0.51pt).
for (const [property, cases] of [["border", samples], ["border-width", widthSamples], ["border-color", colorSamples]] as const)
for (const sample of cases) test(`HTML ${property} shorthand matches Writer: ${sample.name}`, () => {
  const block = parseHtmlBlocks(sample.html)[1]!;
  assert.deepEqual([block.paragraphBox?.borders.top, block.paragraphBox?.borders.right,
    block.bottomBorder && {width: block.bottomBorder.width, color: block.bottomBorder.color},
    block.paragraphBox?.borders.left].map(border => border ?? null), sample.borders);
  const displays = [sample.html, sample.canonical].map(html => {
    const input = new TextEncoder().encode(html), original = input.slice(), files = new Map([["/input.html", input]]);
    const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(input, original);
    assert.deepEqual([...files.keys()], ["/input.html", "/output/input.pdf"]);
    const pdf = PdfDocument.load(files.get("/output/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.deepEqual([page.width, page.height], [612, 792]);
    return page.evaluateDisplayList();
  });
  assert.deepEqual(displays[0], displays[1]);
  const {glyphs, paths, images} = displays[0]!;
  assert.deepEqual(images, []);
  assert.equal(paths.length, sample.borders.filter(Boolean).length);
  assert.deepEqual(paths.map(path => [path.strokeWidth,
    ...[path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b].map(channel => Math.round(channel * 255))]),
  [0, 2, 1, 3].map(side => sample.borders[side]).filter(border => border != null).map(border => [border.width,
    ...[0, 2, 4].map(offset => parseInt(border.color.slice(offset, offset + 2), 16))]));
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), sample.lines.map(line => line.text).join(""));
  let offset = 0;
  for (const line of sample.lines) {
    for (const [column, glyph] of glyphs.slice(offset, offset + line.text.length).entries()) {
      assert.deepEqual([glyph.fontName, glyph.fontSize, glyph.color], ["LiberationMono", 12, {r: 0, g: 0, b: 0}]);
      assert.ok(Math.abs(glyph.matrix[4] - line.x - column * 7.2) < 0.001);
      assert.ok(Math.abs(792 - glyph.baselineY - line.y) < 0.001);
    }
    offset += line.text.length;
  }
});

test("HTML border shorthand preserves paragraph scope, padding and inline declaration order", () => {
  const blocks = parseHtmlBlocks('<p style="padding:4pt;BORDER: /* box */ #c00 SOLID 2PT !important;border-left:none;border:solid rgb(0,0,204);border-bottom:none">A<span style="border:none">B</span></p><p>C</p><h1 style="border:2pt solid red">Heading</h1><p><span style="border:2pt solid red">D</span></p>');
  const border = {width: 0.5, color: "0000cc"};
  assert.deepEqual(blocks[0]!.paragraphBox, {borders: {top: border, right: border, left: border}, padding: {top: 4, right: 4, left: 4}});
  assert.equal(blocks[0]!.bottomBorder, undefined);
  for (const block of blocks.slice(1)) {
    assert.equal(block.paragraphBox, undefined);
    assert.equal(block.bottomBorder, undefined);
  }
});

for (const sample of [samples.find(sample => sample.name === "full")!, widthSamples.find(sample => sample.name === "one")!, colorSamples.find(sample => sample.name === "mixed-zero")!, styleSamples.find(sample => sample.name === "restore")!])
for (const failure of [false, true]) test(`HTML border shorthand command preserves source and cleans output (${sample.name}, limit=${failure})`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(sample.html);
  const previous = new TextEncoder().encode("previous PDF"), handles = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  const args = ["--headless", "--convert-to", "pdf", "/input.html"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
  try {
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    if (failure) {
      await assert.rejects(runSofficeFileCli(args, {filesystem, stdout, stderr, limits: {maxOutputBytes: 1}}), {name: "RangeError"});
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    } else {
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: filesystem,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
      assert.equal(result.exitCode, 0, diagnostic);
      const {glyphs, paths} = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "BeforeBoxed paragraphAfter");
      assert.equal(paths.length, 4);
      assert.deepEqual(paths.map(path => path.strokeWidth), [0, 2, 1, 3].map(side => sample.borders[side]!.width));
      assert.deepEqual(paths.map(path => [path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b].map(channel => Math.round(channel * 255))),
        [0, 2, 1, 3].map(side => [0, 2, 4].map(offset => parseInt(sample.borders[side]!.color.slice(offset, offset + 2), 16))));
    }
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.pdf"]);
  } finally {await fs.destroy();}
});
