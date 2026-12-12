import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument, encodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";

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
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) <= 0.051, `${actual} != ${expected}`);

for (const route of ["command", "file"] as const) {
  // Recorded @matbee/libreoffice-converter@2.7.2 WASM (LibreOfficeDev 24.8.8.0.0).
  // Relative baselines exclude independent table origin/padding differences.
  for (const [size, pitch] of [[8, 9.2], [12, 13.8], [24, 27.6]] as const) {
    for (const middle of ["BB", ""]) test(`HTML cell Arial ${size}pt ${middle ? "ordinary" : "blank"} line advances (${route})`, async () => {
      const {glyphs} = await convert(`<table><tr><td style="font-family:Arial;font-size:${size}pt"><p style="margin:0">AA<br>${middle}<br>CC</p></td></tr></table>`, route);
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), `AA${middle}CC`);
      assert.ok(glyphs.every(glyph => glyph.fontSize === size));
      if (middle) near(glyphs[0]!.baselineY - glyphs[2]!.baselineY, pitch);
      near(glyphs[0]!.baselineY - glyphs.at(-1)!.baselineY, pitch * 2);
    });
  }

  test(`HTML cell combines mixed-family ascent/descent and resets after a large span (${route})`, async () => {
    const {glyphs, paths} = await convert('<table border="1"><tr><td style="font-family:Arial;font-size:12pt"><p>A<span style="font-family:Courier New">g</span><br>B<span style="font-size:24pt">g</span><br>C<br>D</p></td></tr><tr><td>Next</td></tr></table>', route);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), 'AgBgCDNext');
    near(glyphs[0]!.baselineY, glyphs[1]!.baselineY);
    near(glyphs[2]!.baselineY, glyphs[3]!.baselineY);
    // Line 1: Arial ascent 11.25 + Courier descent 3.6. Line 2: 24pt Arial.
    near(glyphs[0]!.baselineY - glyphs[2]!.baselineY, 3.6 + 22.55);
    near(glyphs[2]!.baselineY - glyphs[4]!.baselineY, 5.05 + 11.25);
    near(glyphs[4]!.baselineY - glyphs[5]!.baselineY, 13.8);
    const row = paths.flatMap(path => path.segments).find(segment => segment.kind === "rect");
    assert.ok(row?.kind === "rect");
    assert.ok(glyphs[5]!.baselineY - 2.55 >= row.y + 1.4 - 0.001, "final descenders clear the row's bottom padding");
    assert.ok(glyphs[6]!.baselineY < row.y, "following row clears all text");
  });

  for (const largeWord of ["Two", "Three"]) test(`HTML cell measures mixed fonts when ${largeWord} wraps (${route})`, async () => {
    const {glyphs} = await convert(`<table width="144"><tr><td style="font-family:Arial;font-size:12pt"><p><span style="font-family:Courier New">One </span><span style="font-size:${largeWord === "Two" ? 24 : 12}pt">Two</span> <span style="font-size:${largeWord === "Three" ? 24 : 12}pt">Three</span></p></td></tr></table>`, route);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "One TwoThree");
    assert.ok(glyphs.slice(0, 7).every(glyph => glyph.baselineY === glyphs[0]!.baselineY));
    assert.ok(glyphs.slice(7).every(glyph => glyph.baselineY === glyphs[7]!.baselineY));
    near(glyphs[0]!.baselineY - glyphs[7]!.baselineY, largeWord === "Two" ? 5.05 + 11.25 : 3.6 + 22.55);
  });

  for (const [height, pitch] of [["2", 27.6], ["150%", 20.7], ["30pt", 30], ["5pt", 13.8]] as const)
    test(`HTML cell preserves inherited line-height ${height} and paragraph separation (${route})`, async () => {
      const {glyphs} = await convert(`<table style="line-height:${height}"><tr><td style="font-family:Arial;font-size:12pt"><p>A<br><br>B</p><p>C<br>D</p></td></tr></table>`, route);
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABCD");
      near(glyphs[0]!.baselineY - glyphs[1]!.baselineY, pitch * 2);
      near(glyphs[1]!.baselineY - glyphs[2]!.baselineY, pitch + 14.15);
      near(glyphs[2]!.baselineY - glyphs[3]!.baselineY, pitch);
    });

  test(`HTML cell trailing blank lines retain their font around images and following paragraphs (${route})`, async () => {
    const png = Buffer.from(encodePng({width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255)})).toString("base64");
    const body = (breaks: string) => `<table><tr><td style="font-family:Courier New;font-size:24pt"><p>A${breaks}</p><img width="40" height="40" src="data:image/png;base64,${png}"><p>B</p></td><td>C</td></tr><tr><td>D</td></tr></table>`;
    const plain = await convert(body(""), route), blank = await convert(body("<br><br>"), route);
    assert.equal(blank.glyphs.map(glyph => glyph.unicode).join(""), "ABCD");
    near(plain.glyphs[0]!.baselineY, blank.glyphs[0]!.baselineY);
    near(plain.images[0]!.matrix[5] - blank.images[0]!.matrix[5], 27.2 * 2);
    near(plain.glyphs[1]!.baselineY - blank.glyphs[1]!.baselineY, 27.2 * 2);
    near(plain.glyphs[3]!.baselineY - blank.glyphs[3]!.baselineY, 27.2 * 2);
    assert.ok(blank.glyphs[1]!.baselineY < blank.images[0]!.matrix[5]);
  });
}
