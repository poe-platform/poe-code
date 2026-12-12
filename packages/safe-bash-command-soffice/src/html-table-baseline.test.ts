import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";

async function convert(body: string, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  const source = new TextEncoder().encode(`<!doctype html><html><body>${body}</body></html>`);
  try {
    await writeFuseFile(fs, "/input.html", source);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
    return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  } finally {await fs.destroy();}
}
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.051, `${actual} != ${expected}`);

// Recorded LibreOffice WASM 24.8.8 / @matbee/libreoffice-converter 2.7.2:
// zero-padding cell and margin-zero body baselines below the page top.
for (const route of ["command", "file"] as const) {
  for (const [size, baseline, pitch] of [[8, 35.85, 9.2], [12, 39.6, 13.8], [24, 50.9, 27.6]] as const) {
    test(`HTML ${size}pt cells start at the body origin and retain padding and pitch (${route})`, async () => {
      const style = `style="font-family:Arial;font-size:${size}pt;margin:0"`;
      const body = await convert(`<p ${style}>A</p>`, route);
      const control = body.getPage(0);
      near(control.height - control.evaluateDisplayList().glyphs[0]!.baselineY, baseline);
      for (const [pixels, padding] of [[0, 0], [2, 1.5], [8, 6]] as const) {
        const pdf = await convert(`<table border="0" cellpadding="${pixels}" ${style}><tr><td>A<br>B</td></tr><tr><td>C</td></tr></table>`, route);
        assert.equal(pdf.pageCount, 1);
        const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
        assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABC");
        near(page.height - glyphs[0]!.baselineY, baseline + padding);
        near(glyphs[0]!.baselineY - glyphs[1]!.baselineY, pitch);
        near(glyphs[1]!.baselineY - glyphs[2]!.baselineY, pitch + 2 * padding);
        near(glyphs[0]!.matrix[4] - control.evaluateDisplayList().glyphs[0]!.matrix[4], padding);
      }
    });
  }

  test(`HTML rows fit their full boxes and restart at the content edge on each page (${route})`, async () => {
    const style = 'style="font-family:Arial;font-size:12pt;margin:0"';
    const pdf = await convert(`<table border="1" cellpadding="0" cellspacing="0" ${style}>${"<tr><td>A</td></tr>".repeat(54)}</table>`, route);
    assert.equal(pdf.pageCount, 2);
    for (const [index, count] of [44, 10].entries()) {
      const page = pdf.getPage(index), display = page.evaluateDisplayList();
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "A".repeat(count));
      const points = display.paths.flatMap(path => path.segments.filter(segment => segment.kind === "move" || segment.kind === "line"));
      const dividers = display.paths.filter(path => path.strokeWidth === 0.1).flatMap(path => path.segments.slice(0, 1)).filter(segment => segment.kind === "move").map(segment => segment.y);
      const edges = [Math.max(...points.map(point => point.y)), ...dividers, Math.min(...points.map(point => point.y))];
      const rows = edges.slice(1).map((bottom, index) => ({y: bottom, height: edges[index]! - bottom}));
      assert.equal(rows.length, count);
      near(rows[0]!.y + rows[0]!.height, page.height - 28.35);
      for (let row = 0; row < count; row++) {
        const topBorder = index === 0 && row === 0 ? 0.75 : 0;
        const bottomBorder = index === 1 && row === count - 1 ? 0.75 : 0.05;
        near(rows[row]!.height, 13.8 + 2.8 + topBorder + bottomBorder);
        near(page.height - display.glyphs[row]!.baselineY, (index === 0 ? 41.75 : 41) + row * 16.65);
        assert.ok(rows[row]!.y >= 28.35, "the complete row fits above the page margin");
      }
    }
  });
}
