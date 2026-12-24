import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import samples from "./fixtures/html-padding-shorthand.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with Liberation Mono.
// Each shorthand and independently authored longhand control had identical
// rasters at 72/144 DPI. Float32 coordinates are rounded to 0.001pt.
for (const sample of samples) test(`HTML padding shorthand matches Writer: ${sample.name}`, () => {
  const block = parseHtmlBlocks(sample.html)[1]!;
  assert.deepEqual([block.paragraphBox?.padding.top, block.paragraphBox?.padding.right,
    block.bottomBorder?.space, block.paragraphBox?.padding.left], sample.padding);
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
  // Full paint geometry is compared with the longhand control above; the
  // shorthand does not change the shared side-border renderer.
  assert.equal(paths.length, 4);
});

test("HTML padding shorthand preserves border presence, paragraph scope and margin independence", () => {
  const blocks = parseHtmlBlocks('<p style="padding:12pt;border-top:2pt solid red;border-bottom:2pt solid red;border-bottom:none;margin:3pt 4pt">A<span style="padding:20pt">B</span></p><p style="padding:12pt">C</p>');
  assert.deepEqual(blocks[0]!.paragraphBox, {borders: {top: {width: 2, color: "ff0000"}}, padding: {top: 12}});
  assert.equal(blocks[0]!.bottomBorder, undefined);
  assert.equal(blocks[0]!.spaceBefore, 3);
  assert.equal(blocks[0]!.spaceAfter, 3);
  assert.deepEqual(blocks[0]!.indent, {left: 4, right: 4, firstLine: 0});
  assert.equal(blocks[1]!.paragraphBox, undefined);
  assert.equal(blocks[1]!.bottomBorder, undefined);
});

for (const failure of [false, true]) test(`HTML padding shorthand command preserves source and cleans output (limit=${failure})`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(samples.find(sample => sample.name === "mixed-three")!.html);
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
      assert.ok(Math.abs(glyphs[6]!.matrix[4] - 61.8) < 0.001);
      assert.equal(glyphs[6]!.baselineY, 792 - 57.75);
      assert.equal(paths.length, 4);
    }
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.pdf"]);
  } finally {await fs.destroy();}
});
