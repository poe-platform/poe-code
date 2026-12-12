import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";

// Recorded @matbee/libreoffice-converter@2.7.2 (LibreOfficeDev 24.8.8.0.0).
// A 40x20 red PNG, with authored display dimensions independent of its pixels.
const png = "iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAIAAABwJOjsAAAAJElEQVR4nO3NMQEAAAgDILV/5xljDxRgMx1XesVisVgsFosLHjCnASdq4S4eAAAAAElFTkSuQmCC";
const image = (width: number, height = 40) => `<img src="data:image/png;base64,${png}" width="${width}" height="${height}">`;
const style = 'style="font-family:Arial;font-size:12pt"';
const near = (actual: number, expected: number, tolerance = 0.051) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
async function convert(body: string, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  const source = new TextEncoder().encode(`<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`);
  try {
    await writeFuseFile(fs, "/input.html", source);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

for (const route of ["command", "file"] as const) {
  for (const [width, height, padding, origin, neighbor] of [
    [40, 40, 'cellpadding="0"', 56.7, 88.3],
    [120, 40, 'cellpadding="0"', 56.7, 148.3],
    [120, 60, '', 58.1, 152.5]
  ] as const) test(`HTML image-only natural column: ${width}px, ${padding || "default padding"} (${route})`, async () => {
    const display = await convert(`<table border="0" ${padding}><tr><td ${style}>${image(width, height)}</td><td ${style}>Z</td></tr></table>`, route);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Z");
    assert.equal(display.paths.length, 0);
    assert.equal(display.images.length, 1);
    const picture = display.images[0]!;
    assert.deepEqual([picture.width, picture.height], [40, 20]);
    assert.deepEqual(picture.decodedRgba, Uint8Array.from({length: 40 * 20 * 4}, (_, index) => index % 4 === 0 || index % 4 === 3 ? 255 : 0));
    assert.deepEqual(picture.matrix.slice(0, 4), [width * 0.75, 0, 0, height * 0.75]);
    near(picture.matrix[4], origin);
    // Writer rounds glyph origins to tenths; compare relative column offsets.
    near(display.glyphs[0]!.matrix[4] - picture.matrix[4], neighbor - origin, 0.11);
  });

  test(`HTML image constraints retain padding and borders without empty-text allowance (${route})`, async () => {
    for (const width of [1, 40]) for (const border of ['border="0"', 'border="1"', '']) {
      const display = await convert(`<table ${border} cellpadding="8" ${style}><tr><td>${image(width)}</td><td>Z</td></tr></table>`, route);
      near(display.glyphs[0]!.matrix[4] - display.images[0]!.matrix[4], width * 0.75 + 12 + 1.5 + (border === 'border="0"' ? 0 : 0.75));
    }
  });

  test(`HTML mixed cells reserve inline image width across rows (${route})`, async () => {
    const text = "AAAAAAAAAAAA";
    for (const first of [text, `${image(40)}${text}`, `${text}${image(40)}`]) {
      const display = await convert(`<table border="0" ${style}><tr><td>${first}</td><td>Z</td></tr><tr><td>${image(40)}</td><td>Z</td></tr></table>`, route);
      const neighbors = display.glyphs.filter(glyph => glyph.unicode === "Z");
      const origin = first === text ? display.glyphs[0]!.matrix[4] : Math.min(display.glyphs[0]!.matrix[4], display.images[0]!.matrix[4]);
      near(neighbors[0]!.matrix[4] - origin, 101.35 + (first === text ? 0 : 30));
      near(neighbors[0]!.matrix[4], neighbors[1]!.matrix[4]);
    }
  });

  test(`HTML image columns preserve explicit table widths (${route})`, async () => {
    for (const width of [300, 600]) {
      const display = await convert(`<table border="1" width="${width}" ${style}><tr><td>${image(40)}</td><td>Z</td></tr></table>`, route);
      const xs = display.paths.flatMap(path => path.segments.flatMap(segment => "x" in segment ? [segment.x] : []));
      near(Math.max(...xs) - Math.min(...xs), width * 0.75 + 0.75);
      const picture = display.images[0]!, neighbor = display.glyphs[0]!;
      assert.deepEqual(picture.matrix.slice(0, 4), [30, 0, 0, 30]);
      assert.ok(picture.matrix[4] + 30 < neighbor.matrix[4]);
      assert.ok(neighbor.bbox[2] < Math.max(...xs) - 0.375);
    }
  });
}
