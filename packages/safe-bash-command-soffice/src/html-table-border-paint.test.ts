import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync } from "./index.js";

async function convert(body: string, route: "command" | "sync") {
  const source = new TextEncoder().encode(`<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
  const files = new Map([["/input.html", source.slice()]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", source);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
    assert.deepEqual(route === "sync" ? files.get("/input.html") : await readFuseFile(fs, "/input.html"), source);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter@2.7.2 / LibreOfficeDev 24.8.8 controls:
// border=1: .75pt single or .25pt + .25pt gap + .25pt;
// border=4: 3pt single or 1pt + 1pt gap + 1pt.
// Vertical column dividers use the outer style; shared horizontal rules are .1pt.
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.001, `${a} != ${b}`);
for (const route of ["command", "sync"] as const) {
  for (const border of [0, 1, 4]) for (const spacing of [0, 2]) for (const padding of [0, 4]) for (const rows of [1, 2]) {
    test(`HTML border paint b${border}/space${spacing}/pad${padding}/rows${rows} (${route})`, async () => {
      const display = await convert(`<table border="${border}" width="200" cellpadding="${padding}" cellspacing="${spacing}" style="font-family:Arial;font-size:12pt"><tr><td>A</td><td>B</td></tr>${rows === 2 ? "<tr><td>C</td><td>D</td></tr>" : ""}</table><p style="font-family:Arial;font-size:12pt">After</p>`, route);
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), rows === 2 ? "ABCDAfter" : "ABAfter");
      const paths = display.paths.filter(path => path.strokeColor);
      if (!border) {assert.equal(paths.length, 0); return;}
      const lines = paths.map(path => {
        assert.deepEqual([path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b].map(value => Math.round(value * 255)), [128, 128, 128]);
        assert.equal(path.fillColor, undefined);
        const [start, end] = path.segments.slice(-2);
        assert.equal(start?.kind, "move"); assert.equal(end?.kind, "line");
        if (start?.kind !== "move" || end?.kind !== "line") throw new Error("Expected border line");
        return {x1: Math.min(start.x, end.x), y1: Math.min(start.y, end.y), x2: Math.max(start.x, end.x), y2: Math.max(start.y, end.y), width: path.strokeWidth};
      });
      const horizontal = lines.filter(line => line.y1 === line.y2), vertical = lines.filter(line => line.x1 === line.x2);
      assert.equal(horizontal.length + vertical.length, lines.length);
      const stroke = border * (spacing ? 0.25 : 0.75);
      assert.ok(vertical.every(line => line.width === stroke));
      assert.equal(horizontal.filter(line => line.width === 0.1).length, rows - 1);
      assert.ok(horizontal.every(line => line.width === stroke || rows === 2 && line.width === 0.1));
      const xs = [...new Set(vertical.map(line => line.x1))].sort((a, b) => a - b);
      assert.equal(xs.length, spacing ? 6 : 3);
      const ys = [...new Set(horizontal.filter(line => line.width === stroke).map(line => line.y1))].sort((a, b) => a - b);
      assert.equal(ys.length, spacing ? 4 : 2);
      if (spacing) {
        near(ys[1]! - ys[0]!, 2 * stroke); near(ys[3]! - ys[2]!, 2 * stroke);
        for (let column = 0; column < 3; column++) near(xs[column * 2 + 1]! - xs[column * 2]!, 2 * stroke);
        // Inner top/bottom bands meet their column sides without crossing the double gap.
        for (const y of [ys[1]!, ys[2]!]) {
          const bands = horizontal.filter(line => line.y1 === y);
          assert.equal(bands.length, 2);
          near(bands[0]!.x1, xs[1]! - stroke / 2); near(bands[0]!.x2, xs[2]! + stroke / 2);
          near(bands[1]!.x1, xs[3]! - stroke / 2); near(bands[1]!.x2, xs[4]! + stroke / 2);
        }
      }
      // Row segmentation must not leave cracks in any vertical band.
      for (const x of xs) {
        const pieces = vertical.filter(line => line.x1 === x).sort((a, b) => a.y1 - b.y1);
        for (let i = 1; i < pieces.length; i++) near(pieces[i - 1]!.y2, pieces[i]!.y1);
      }
      // Outer corners meet with full stroke coverage, including butt-cap ends.
      const left = vertical.filter(line => line.x1 === xs[0]), right = vertical.filter(line => line.x1 === xs.at(-1));
      for (const y of [ys[0]!, ys.at(-1)!]) {
        const bands = horizontal.filter(line => line.y1 === y);
        near(Math.min(...bands.map(line => line.x1)), xs[0]! - stroke / 2);
        near(Math.max(...bands.map(line => line.x2)), xs.at(-1)! + stroke / 2);
      }
      for (const side of [left, right]) {
        near(Math.min(...side.map(line => line.y1)), ys[0]! - stroke / 2);
        near(Math.max(...side.map(line => line.y2)), ys.at(-1)! + stroke / 2);
      }
    });
  }
  test(`HTML authored border color and three-column junctions (${route})`, async () => {
    let geometry: unknown;
    for (const color of ["#123456", "red"]) {
      const display = await convert(`<table border="4" bordercolor="${color}" cellpadding="4" cellspacing="2"><tr><td>A</td><td>B</td><td>C</td></tr><tr><td>D</td><td>E</td><td>F</td></tr></table><p>After</p>`, route);
      const current = display.glyphs.map(glyph => [glyph.unicode, glyph.matrix]);
      if (geometry) assert.deepEqual(current, geometry); else geometry = current;
      const paths = display.paths.filter(path => path.strokeColor);
      assert.ok(paths.length > 0);
      for (const path of paths) assert.deepEqual([path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b].map(value => Math.round(value * 255)), color === "red" ? [255, 0, 0] : [18, 52, 86]);
    }
  });
}
