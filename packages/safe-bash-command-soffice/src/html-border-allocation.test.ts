import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import controls from "./fixtures/html-border-allocation.json" with {type: "json"};

// Actual LibreOffice WASM @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0.
// Positions are recorded from its PDFs. No reference runtime is needed in tests.
const near = (actual: number, expected: number, label: string) =>
  assert.ok(Math.abs(actual - expected) < 0.101, `${label}: ${actual} != ${expected}`);

for (const route of ["command", "file", "sync"] as const) for (const control of controls) {
  test(`HTML bordered column allocation ${control.name} (${route})`, async () => {
    const source = new TextEncoder().encode(control.html), files = new Map([["/input.html", source.slice()]]);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.html", source);
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
      const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "file"
        ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(route === "sync" ? files.get("/input.html") : await readFuseFile(fs, "/input.html"), source);
      const pdf = PdfDocument.load(route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), display = page.evaluateDisplayList();
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), control.text);
      near(display.glyphs[0]!.matrix[4], control.positions[0]![0]!, "first-cell origin");
      for (const [index, glyph] of display.glyphs.entries()) {
        assert.equal(glyph.fontSize, 12);
        assert.equal(glyph.fontName, "LiberationSans");
        assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b], [0, 0, 0]);
        near(glyph.matrix[4] - display.glyphs[0]!.matrix[4], control.positions[index]![0]! - control.positions[0]![0]!, `glyph ${index} relative x`);
        near(page.height - glyph.baselineY, control.positions[index]![1]!, `glyph ${index} baseline`);
      }
      const table = parseHtmlBlocks(control.html).find(block => block.kind === "table")!;
      if (table.columnWidths) near(table.columnWidths.reduce((sum, width) => sum + width, 0), 180, "authored width");
      const paths = display.paths.filter(path => path.strokeColor);
      assert.equal(paths.length > 0, !!table.htmlBorder);
      if (table.htmlBorder) {
        const stroke = table.htmlBorder.width / (table.htmlCellSpacing ? 3 : 1);
        for (const path of paths) {
          assert.ok(path.strokeWidth === 0.1 || path.strokeWidth === stroke);
          assert.deepEqual([path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b].map(value => Math.round(value * 255)), [128, 128, 128]);
        }
      }
    } finally {await fs.destroy();}
  });
}
