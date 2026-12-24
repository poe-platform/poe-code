import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import inset from "./fixtures/html-inset-border.json" with {type: "json"};
import outset from "./fixtures/html-outset-border.json" with {type: "json"};
import groove from "./fixtures/html-groove-border.json" with {type: "json"};
import ridge from "./fixtures/html-ridge-border.json" with {type: "json"};

const near = (actual: number, expected: number, tolerance = 0.06) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
for (const sample of [...inset.cases, ...outset.cases, ...groove.cases, ...ridge.cases]) test(`HTML paragraph borders match recorded WASM bands and text: ${sample.name}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(sample.html);
  try {
    await writeFuseFile(fs, "/input.html", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0).evaluateDisplayList();
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(page.images.length, 0);
    assert.equal(page.paths.length, sample.paths.length);
    // Solid controls may traverse a side in the opposite direction.
    for (const expected of sample.paths) {
      assert.ok(page.paths.some(path => {
        const move = path.segments[0], line = path.segments[1];
        if (move?.kind !== "move" || line?.kind !== "line") return false;
        const points = [move.x, page.height - move.y, line.x, page.height - line.y];
        return [expected.points, [...expected.points.slice(2), ...expected.points.slice(0, 2)]]
          .some(expected => points.every((value, axis) => Math.abs(value - expected[axis]!) < 0.06))
          && Math.abs(path.strokeWidth - expected.width) < 0.001
          && path.strokeColor && [path.strokeColor.r, path.strokeColor.g, path.strokeColor.b]
            .every((value, channel) => Math.abs(value - expected.color[channel]!) < 0.001)
          && !path.dashArray?.length && (path.lineCap ?? 0) === 0;
      }), JSON.stringify(expected));
    }
    assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), sample.lines.map(line => line.text).join(""));
    let offset = 0;
    for (const line of sample.lines) {
      for (const [column, glyph] of page.glyphs.slice(offset, offset + line.text.length).entries()) {
        assert.equal(glyph.fontName, "LiberationMono");
        assert.equal(glyph.fontSize, 12);
        near(glyph.matrix[4], line.x + column * 7.2, 0.11);
        near(page.height - glyph.baselineY, line.y, 0.001);
      }
      offset += line.text.length;
    }
  } finally {await fs.destroy();}
});

for (const style of ["inset", "outset", "groove", "ridge"]) test(`HTML ${style} retains authored components and removal in declaration order`, () => {
  const blocks = parseHtmlBlocks(`<p style="padding:4pt;border:2pt ${style} #cc0000;border-left:none;border-bottom:3pt ${style} #0000cc">A<span style="border:none">B</span></p><p>C</p><h1 style="border:2pt ${style} red">Heading</h1>`);
  assert.deepEqual(blocks[0]!.paragraphBox, {borders: {
    top: {width: 2, color: "cc0000", style}, right: {width: 2, color: "cc0000", style},
    bottom: {width: 3, color: "0000cc", style}
  }, padding: {top: 4, right: 4, bottom: 4}});
  for (const block of blocks.slice(1)) assert.equal(block.paragraphBox, undefined);
  const [restored] = parseHtmlBlocks(`<p style="border:2pt ${style} red;border-style:none;border-width:3pt;border-color:blue;border-style:${style}">Text</p>`);
  assert.deepEqual(restored!.paragraphBox, {borders: Object.fromEntries(["top", "right", "bottom", "left"].map(side => [side, {width: 3, color: "0000ff", style}])), padding: {top: 1.4, right: 1.4, bottom: 1.4, left: 1.4}});
});

for (const [style, recorded] of [["inset", inset], ["outset", outset], ["groove", groove], ["ridge", ridge]] as const) test(`HTML ${style} output limits preserve source and destination and release scratch handles`, async () => {
  const fs = createMemoryFuseFileSystem(), handles = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  const input = new TextEncoder().encode(recorded.cases.find(sample => sample.name === `${style}-2-cc0000`)!.html);
  const previous = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.html"], {
      filesystem, stdout: {async write() {}}, stderr: {async write() {}}, limits: {maxOutputBytes: 1}
    }), {name: "RangeError"});
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.equal(handles.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.pdf"]);
  } finally {await fs.destroy();}
});
