import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import samples from "./fixtures/html-join-border.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with Liberation Mono.
// Direct HTML and reference ODT rereads matched at 72/144 DPI.
for (const sample of samples) test(`HTML joined paragraph borders match Writer: ${sample.name}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(sample.html);
  try {
    await writeFuseFile(fs, "/input.html", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, sample.pages.length);
    for (const [pageIndex, reference] of sample.pages.entries()) {
      const page = pdf.getPage(pageIndex), {glyphs, paths, images} = page.evaluateDisplayList();
      assert.deepEqual(images, []);
      assert.equal(paths.length, reference.borders.length);
      const actual = paths.map(path => {
        const [a, b] = path.segments;
        assert.ok(a?.kind === "move" && b?.kind === "line");
        return {rect: [Math.min(a.x, b.x), page.height - Math.max(a.y, b.y), Math.max(a.x, b.x), page.height - Math.min(a.y, b.y)],
          width: path.strokeWidth, color: [path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b]};
      }).sort((a, b) => a.rect[0]! - b.rect[0]! || a.rect[1]! - b.rect[1]!);
      const expected = [...reference.borders].sort((a, b) => a.rect[0]! - b.rect[0]! || a.rect[1]! - b.rect[1]!);
      for (const [index, border] of actual.entries()) {
        assert.equal(border.width, expected[index]!.width);
        assert.deepEqual(border.color, expected[index]!.color);
        for (const [coordinate, value] of border.rect.entries())
          assert.ok(Math.abs(value - expected[index]!.rect[coordinate]!) < 0.051, `border ${index}: ${border.rect} vs ${expected[index]!.rect}`);
      }
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), reference.lines.map(line => line.text).join(""));
      let offset = 0;
      for (const line of reference.lines) {
        const glyph = glyphs[offset]!;
        assert.ok(Math.abs(glyph.matrix[4] - line.x) < 0.001, `${line.text} x`);
        assert.ok(Math.abs(page.height - glyph.baselineY - line.y) < 0.001, `${line.text} baseline`);
        offset += line.text.length;
      }
    }
  } finally {await fs.destroy();}
});

for (const style of ["solid", "dotted", "dashed", "double"]) test(`HTML ${style} border groups close and restart when adjacent paragraphs flow onto another page`, () => {
  const paragraph = `<p style="font-family:Courier New;font-size:12pt;line-height:14pt;margin-top:0pt;margin-bottom:0pt;border:2pt ${style} #cc0000">Alpha</p>`;
  const files = new Map([["/input.html", new TextEncoder().encode(paragraph.repeat(54))]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 2);
  for (let i = 0; i < pdf.pageCount; i++) {
    const {paths, glyphs} = pdf.getPage(i).evaluateDisplayList();
    const horizontal = paths.filter(path => {
      const [a, b] = path.segments;
      return a?.kind === "move" && b?.kind === "line" && a.y === b.y;
    });
    const strokes = style === "double" ? 2 : 1;
    assert.equal(horizontal.length, 2 * strokes);
    assert.equal(paths.length, (2 + glyphs.length / 5 * 2) * strokes);
    const first = horizontal[0]!.segments[0]!, last = horizontal.at(-1)!.segments[0]!;
    assert.ok(first.kind === "move" && last.kind === "move");
    assert.ok(first.y > glyphs[0]!.baselineY);
    assert.ok(last.y < glyphs.at(-1)!.baselineY);
    for (const side of ["left", "right"]) {
      const ends = paths.flatMap(path => {
        const [a, b] = path.segments;
        return a?.kind === "move" && b?.kind === "line" && a.x === b.x && (side === "left" ? a.x < 100 : a.x > 500) ? [Math.min(a.y, b.y)] : [];
      });
      assert.ok(Math.min(...ends) <= last.y, `${side} side reaches the closing border`);
    }
  }
});

for (const failure of ["output", "cancel"] as const) test(`HTML joined borders preserve files and release handles on ${failure}`, async () => {
  const input = new TextEncoder().encode(samples.find(sample => sample.name === "same-three")!.html);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("previous PDF");
  const handles = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.html", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.html"], {
      filesystem, signal: controller.signal, limits: failure === "output" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {if (failure === "cancel") controller.abort();}}, stderr: {async write() {}}
    }), failure === "cancel" ? {name: "AbortError"} : {name: "RangeError"});
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.pdf"]);
  } finally {await fs.destroy();}
});
