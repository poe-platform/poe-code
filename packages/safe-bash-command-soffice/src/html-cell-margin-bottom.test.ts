import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";

const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.06, `${actual} != ${expected}`);
const paragraphs = (bottom: number | undefined) => ["A", "B", "C"].map(text =>
  `<p style="margin-top:0pt;${bottom === undefined ? "" : `margin-bottom:0pt;margin-bottom:${bottom}pt`}">${text}</p>`).join("");

async function convert(body: string, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem(), source = new TextEncoder().encode(`<!doctype html><html><body>${body}</body></html>`);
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

{
  test(`HTML cell bottom margins match recorded WASM paragraph pitches (command)`, async () => {
    // @matbee/libreoffice-converter@2.7.2 / LibreOfficeDev24.8.8.0.0:
    // the supplied A/B/C pair has 13.8pt and 33.8pt baseline pitches.
    let first: number | undefined;
    for (const [bottom, pitch] of [[0, 13.8], [20, 33.8], [undefined, 27.95]] as const) {
      const {glyphs} = await convert(`<table border="0"><tr><td style="font-family:Arial;font-size:12pt">${paragraphs(bottom)}</td></tr></table>`, "command");
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABC");
      first ??= glyphs[0]!.baselineY;
      near(glyphs[0]!.baselineY, first);
      near(glyphs[0]!.baselineY - glyphs[1]!.baselineY, pitch);
      near(glyphs[1]!.baselineY - glyphs[2]!.baselineY, pitch);
    }
  });

  for (const image of [false, true]) test(`HTML terminal cell paragraphs retain resolved bottom spacing, image=${image} (command)`, async () => {
    // Recorded LibreOfficeDev24.8.8.0.0 / @matbee/libreoffice-converter@2.7.2:
    // final baseline to following body text is 27.95pt by default, or 13.8pt + authored margin.
    const png = "iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAIAAABwJOjsAAAAJElEQVR4nO3NMQEAAAgDILV/5xljDxRgMx1XesVisVgsFosLHjCnASdq4S4eAAAAAElFTkSuQmCC";
    const content = image ? `A<img width="40" height="40" src="data:image/png;base64,${png}">B` : "AB";
    let first: number | undefined;
    for (const [style, bottom] of [["margin-bottom:0pt", 0], ["margin-bottom:8pt", 8], ["margin-bottom:20pt", 20], ["", 14.15], ["margin:0", 14.15]] as const) {
      const display = await convert(`<div style="font-family:Arial;font-size:12pt"><table border="0" cellpadding="0"><tr><td><p style="${style}">${content}</p></td></tr></table><p style="margin:0pt">C</p></div>`, "command");
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "ABC");
      const [a, b, c] = display.glyphs;
      first ??= a!.baselineY;
      near(a!.baselineY, first);
      near(a!.baselineY, b!.baselineY);
      near(b!.baselineY - c!.baselineY, 13.8 + bottom);
      assert.equal(display.images.length, image ? 1 : 0);
      if (image) {
        const rendered = display.images[0]!;
        assert.deepEqual([rendered.width, rendered.height], [40, 20]);
        assert.deepEqual(rendered.matrix.slice(0, 4), [30, 0, 0, 30]);
        assert.deepEqual(rendered.decodedRgba, Uint8Array.from({length: 40 * 20 * 4}, (_, index) => index % 4 === 0 || index % 4 === 3 ? 255 : 0));
      }
    }
  });

  test(`HTML terminal paragraph defaults accumulate in each row (command)`, async () => {
    for (const [style, pitch] of [["margin-bottom:0pt", 13.8], ["", 27.95]] as const) {
      const {glyphs} = await convert(`<div style="font-family:Arial;font-size:12pt"><table border="0" cellpadding="0"><tr><td><p style="${style}">A</p></td></tr><tr><td><p style="${style}">B</p></td></tr></table><p style="margin:0pt">C</p></div>`, "command");
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABC");
      near(glyphs[0]!.baselineY - glyphs[1]!.baselineY, pitch);
      near(glyphs[1]!.baselineY - glyphs[2]!.baselineY, pitch);
    }
  });

  test(`HTML row height takes the maximum neighboring paragraph margin (command)`, async () => {
    for (const [neighbor, bottom] of [[0, 14.15], [20, 20]]) {
      const {glyphs} = await convert(`<div style="font-family:Arial;font-size:12pt"><table border="0" cellpadding="0"><tr valign="top"><td><p>A</p></td><td><p style="margin-bottom:${neighbor}pt">B</p></td></tr></table><p style="margin:0pt">C</p></div>`, "command");
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABC");
      near(glyphs[0]!.baselineY, glyphs[1]!.baselineY);
      near(glyphs[0]!.baselineY - glyphs[2]!.baselineY, 13.8 + bottom!);
    }
  });

  test(`HTML adjacent bare-text tables have no default paragraph spacer (command)`, async () => {
    const {glyphs} = await convert('<div style="font-family:Arial;font-size:12pt"><table border="0" cellpadding="0"><tr><td>A</td></tr></table><table border="0" cellpadding="0"><tr><td>B</td></tr></table><p style="margin:0pt">C</p></div>', "command");
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABC");
    near(glyphs[0]!.baselineY - glyphs[1]!.baselineY, 13.8);
    near(glyphs[1]!.baselineY - glyphs[2]!.baselineY, 13.8);
  });

  test(`HTML cell bottom spacing grows rows and stays local to its paragraph (command)`, async () => {
    const displays = [];
    for (const bottom of [0, 20]) {
      displays.push(await convert(`<table border="1" valign="top"><tr><td style="font-family:Arial;font-size:12pt">${paragraphs(bottom)}</td><td><p>X</p><p>Y</p></td></tr><tr><td>D</td></tr></table><p>E</p><p>F</p>`, "command"));
    }
    const [zero, spaced] = displays.map(display => display.glyphs);
    assert.equal(zero!.map(glyph => glyph.unicode).join(""), "ABCXYDEF");
    assert.equal(spaced!.map(glyph => glyph.unicode).join(""), "ABCXYDEF");
    for (const glyphs of [zero!, spaced!]) {
      near(glyphs[3]!.baselineY - glyphs[4]!.baselineY, 27.95);
      near(glyphs[6]!.baselineY - glyphs[7]!.baselineY, 30);
    }
    near(zero![0]!.baselineY, spaced![0]!.baselineY);
    near(zero![3]!.baselineY, spaced![3]!.baselineY);
    // Use the last paragraph alone to isolate trailing spacing from row maxima.
    const trailing = [];
    for (const bottom of [0, 20]) trailing.push(await convert(`<table border="1"><tr><td><p style="margin:0">A<br>B</p><p style="margin:0 0 ${bottom}pt">C</p></td></tr><tr><td>D</td></tr></table><p>E</p>`, "command"));
    const [plain, padded] = trailing.map(display => display.glyphs);
    for (let index = 0; index < 3; index++) near(plain![index]!.baselineY, padded![index]!.baselineY);
    for (let index = 3; index < 5; index++) near(plain![index]!.baselineY - padded![index]!.baselineY, 20);
    // Writer paints the shared row boundary as a hairline, not a cell rectangle.
    const rows = trailing.map(display => {
      const borders = display.paths.filter(path => path.strokeColor);
      const dividers = borders.filter(path => path.strokeWidth === 0.1);
      assert.equal(dividers.length, 1);
      const [start, end] = dividers[0]!.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.y, end.y);
      assert.ok(end.x > start.x);
      const points = borders.flatMap(path => path.segments).filter(segment => segment.kind === "move" || segment.kind === "line");
      const top = Math.max(...points.map(point => point.y));
      assert.ok(top > start.y);
      return {top, height: top - start.y};
    });
    near(rows[0]!.top, rows[1]!.top);
    near(rows[1]!.height - rows[0]!.height, 20);
  });

  test(`HTML cell bottom margins follow declaration order without inheritance (command)`, async () => {
    for (const [style, after] of [["margin:0pt!important;margin-bottom:20pt", 20], ["margin-bottom:0pt!important;margin:20pt", 20], ["margin:0pt;margin-bottom:invalid", 0]] as const) {
      const {glyphs} = await convert(`<table style="margin-bottom:99pt"><tr><td><p style="${style}">A<span style="margin-bottom:99pt">B</span></p><p>C</p><p>D</p></td></tr></table>`, "command");
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABCD");
      near(glyphs[0]!.baselineY - glyphs[2]!.baselineY, 13.8 + after);
      near(glyphs[2]!.baselineY - glyphs[3]!.baselineY, 27.95);
    }
  });
}
