import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import controls from "./fixtures/html-table-border-space.json" with {type: "json"};

async function convert(html: string, route: "command" | "sync") {
  const source = new TextEncoder().encode(html), files = new Map([["/input.html", source]]);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", source);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(route === "sync" ? files.get("/input.html") : await readFuseFile(fs, "/input.html"), source);
    return PdfDocument.load(route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
  } finally {await fs.destroy();}
}
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.051, `${actual} != ${expected}`);
const style = 'style="font-family:Arial;font-size:12pt"';

// Recorded LibreOfficeDev 24.8.8.0.0 WASM, @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Baselines are from its PDFs;
// x origins retain the original controls plus the visible-border text distance.
for (const route of ["command", "sync"] as const) {
  for (const {border, spacing, padding, rows, baselines, origins} of controls) {
    test(`HTML border ${border}, spacing ${spacing}, padding ${padding}, rows ${rows} reserves vertical space (${route})`, async () => {
      const html = `<!doctype html><html><head><meta charset="utf-8"></head><body><table border="${border}" width="200" cellpadding="${padding}" cellspacing="${spacing}" ${style}><tr><td>A</td><td>B</td></tr>${rows === 2 ? "<tr><td>C</td><td>D</td></tr>" : ""}</table><p ${style}>After</p></body></html>`;
      const pdf = await convert(html, route);
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), (rows === 2 ? "ABCD" : "AB") + "After");
      assert.ok(glyphs.every(glyph => glyph.fontSize === 12 && glyph.fontName === "LiberationSans"));
      for (let index = 0; index < baselines.length; index++) {
        near(page.height - glyphs[index]!.baselineY, baselines[index]!);
        // Preserve the first-cell and body origins. Relative column positions
        // have separate matching-font WASM controls in html-border-allocation.
        if (index % 2 === 0) near(glyphs[index]!.matrix[4], origins[index]! + (index >= rows * 2 ? 0.1 : border > 0 && padding === 0 ? 1.4 : 0));
      }
    });
  }

  for (const spacing of [0, 2]) test(`HTML interior rows reserve a single or double hairline (${spacing}, ${route})`, async () => {
    const pdf = await convert(`<table border="4" cellpadding="0" cellspacing="${spacing}" ${style}>${"<tr><td>A</td></tr>".repeat(3)}</table><p ${style}>After</p>`, route);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    const pitch = spacing ? 16.75 : 16.65;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "AAAAfter");
    for (let row = 0; row < 3; row++) near(page.height - glyphs[row]!.baselineY, 43.95 + row * pitch);
    near(page.height - glyphs[3]!.baselineY, 62.2 + 2 * pitch);
  });

  for (const border of [0, 1, 4]) test(`HTML border ${border} occupied height paginates rows and following body (${route})`, async () => {
    const pdf = await convert(`<table border="${border}" cellpadding="0" cellspacing="0" ${style}>${"<tr><td>A</td></tr>".repeat(44)}</table><p ${style}>After</p>`, route);
    const first = pdf.getPage(0).evaluateDisplayList();
    assert.equal(pdf.pageCount, border ? 2 : 1);
    assert.equal(first.glyphs.map(glyph => glyph.unicode).join(""), "A".repeat(border === 4 ? 43 : 44) + (border ? "" : "After"));
    if (border) {
      assert.equal(pdf.getPage(1).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), (border === 4 ? "A" : "") + "After");
      for (let index = 0; index < pdf.pageCount; index++) {
        const paths = pdf.getPage(index).evaluateDisplayList().paths;
        assert.equal(paths.length > 0, index === 0 || border === 4, "only pages containing table rows paint borders");
        for (const path of paths) for (const segment of path.segments) {
          if (segment.kind === "rect" || segment.kind === "move" || segment.kind === "line")
            assert.ok(segment.y >= 28.35, "the whole row fits above the page margin");
        }
      }
    }
  });
}
