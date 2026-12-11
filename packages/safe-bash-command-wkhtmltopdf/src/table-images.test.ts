import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf } from "./index.js";

const pixels = new Uint8Array(32 * 32 * 4);
for (let i = 0; i < pixels.length; i += 4) pixels.set([255, 0, 0, 255], i);
const src = `data:image/png;base64,${Buffer.from(encodePng({ width: 32, height: 32, data: pixels.slice() })).toString("base64")}`;
const image = `<img src="${src}" width="64" height="64">`;

async function render(html: string, cli = false, args: string[] = []) {
  const fs = createMemoryFuseFileSystem();
  const stderr: Uint8Array[] = [];
  const context = {
    command: "wkhtmltopdf", env: {}, fs, cwd: "/", signal: new AbortController().signal,
    args: ["--page-size", "Letter", ...args, "-", "/out.pdf"], stdin: toByteSource(html),
    stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr.push(bytes); } },
  };
  const result = cli ? await createWkhtmltopdfCommand().execute(context) : await runWkhtmltopdf(context);
  assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
  return PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
}

for (const cli of [false, true]) {
  for (const [name, html] of [
    ["body", `Before${image}After`],
    ["div", `<div>Before${image}After</div>`],
    ["cell", `<table><tr><td>Before${image}After</td></tr></table>`],
    ["cell blocks", `<table><tr><td><p>Before</p>${image}<p>After</p></td></tr></table>`],
    ["nested inline wrappers", `<table><tr><td>Before<span><a><span>${image}</span></a></span>After</td></tr></table>`],
  ]) {
    test(`${name} preserves PNG pixels, dimensions and surrounding text (cli=${cli})`, async () => {
      const doc = await render(html!, cli);
      assert.equal(doc.pageCount, 1);
      const page = doc.getPage(0);
      const display = page.evaluateDisplayList();
      assert.equal(display.images.length, 1);
      const png = display.images[0]!;
      assert.equal(png.width, 32);
      assert.equal(png.height, 32);
      assert.deepEqual(png.decodedRgba, pixels);
      assert.deepEqual(png.matrix.slice(0, 4), [64, 0, 0, 64]);
      assert.ok(page.extractText().includes("Before"));
      assert.ok(page.extractText().includes("After"));
      const before = display.glyphs.find(glyph => glyph.unicode === "B")!;
      const after = display.glyphs.find(glyph => glyph.unicode === "A")!;
      assert.ok(before.baselineY > png.matrix[5] + 64);
      assert.ok(after.baselineY < png.matrix[5]);
      const bitmap = page.renderToBitmap({ scale: 1 });
      let redPixels = 0;
      for (let i = 0; i < bitmap.data.length; i += 4) {
        if (bitmap.data[i]! > 240 && bitmap.data[i + 1]! < 10 && bitmap.data[i + 2]! < 10) redPixels++;
      }
      assert.ok(redPixels >= 64 * 64, `expected the visible 64x64 red image, got ${redPixels} pixels`);
    });
  }
}

test("table images stay in their columns and rows, including header colspan and multiple images", async () => {
  const doc = await render(`<table>
    <tr><th colspan="2">Heading${image}</th></tr>
    <tr><td>Left${image}Between${image}End</td><td>Right${image}</td></tr>
    <tr><td>Bottom</td><td>Last</td></tr>
    </table><p>Following</p>`);
  const page = doc.getPage(0);
  const { images, glyphs } = page.evaluateDisplayList();
  assert.equal(images.length, 4);
  const [heading, left, lower, right] = images;
  assert.equal(heading!.matrix[4], left!.matrix[4]);
  assert.equal(left!.matrix[4], lower!.matrix[4]);
  assert.ok(right!.matrix[4] > left!.matrix[4] + 64);
  assert.equal(left!.matrix[5], right!.matrix[5]);
  assert.ok(heading!.matrix[5] > left!.matrix[5] + 64);
  assert.ok(left!.matrix[5] > lower!.matrix[5] + 64);
  assert.ok(glyphs.find(glyph => glyph.unicode === "F")!.baselineY < lower!.matrix[5]);
  for (const text of ["Heading", "Left", "Between", "End", "Right", "Bottom", "Last", "Following"]) {
    assert.equal(page.extractText().split(text).length - 1, 1);
  }
});

test("a table row moves to the next page with all its image and text content", async () => {
  const doc = await render(`<div style="height:650pt">Intro</div><table><tr><td>Before${image}After</td></tr></table>`);
  assert.equal(doc.pageCount, 2);
  assert.equal(doc.getPage(0).evaluateDisplayList().images.length, 0);
  assert.equal(doc.getPage(1).evaluateDisplayList().images.length, 1);
  assert.ok(doc.getPage(1).extractText().includes("Before"));
  assert.ok(doc.getPage(1).extractText().includes("After"));
});

for (const content of [
  `<img src="${src}" width="1000" height="64">`,
  `<img src="${src}" width="64" height="1000">`,
  '<img src="data:image/png;base64,AAAA">',
  '<img src="data:image/jpeg;base64,AAAA">',
  '<svg width="64" height="64"><rect width="64" height="64"/></svg>',
]) {
  test(`unsupported cell image content fails without replacing the destination: ${content.slice(0, 60)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const original = new TextEncoder().encode("Original PDF");
    await writeFuseFile(fs, "/out.pdf", original);
    const result = await runWkhtmltopdf({
      args: ["-", "/out.pdf"], fs, cwd: "/", signal: new AbortController().signal,
      stdin: toByteSource(`<table><tr><td>Before${content}After</td></tr></table>`),
      stdout: { async write() {} }, stderr: { async write() {} },
    });
    assert.equal(result.exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/out.pdf"), original);
  });
}
