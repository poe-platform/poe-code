import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice sc/qa/unit/data/xlsx/cond_format_theme_color3.xlsx,
// revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573. Controls remove
// the unrelated color scale, x14 extensions, or all conditional rules.
for (const name of ["data-bars", "data-bars-only", "data-bars-classic", "data-bars-none"]) {
  it(`prints ${name} with values, base fills and byte/file parity`, async () => {
    const fixture = name === "data-bars" ? "cond_format_theme_color3" : name === "data-bars-none" ? "color-scale-no-rules" : name;
    const input = await readFile(new URL(`./fixtures/${fixture}.xlsx`, import.meta.url));
    const files = new Map([["/input.xlsx", input]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = files.get("/input.pdf")!;
    const pdf = PdfDocument.load(output);
    const displays = Array.from({ length: pdf.pageCount }, (_, i) => pdf.getPage(i).evaluateDisplayList());
    assert.equal(displays.flatMap(display => display.glyphs).filter(glyph => "123".includes(glyph.unicode ?? " ")).length, 15);
    const fills = displays.flatMap(display => display.paths).filter(path => path.fillColor);
    const yellow = fills.filter(path => path.fillColor!.r === 1 && path.fillColor!.g === 1 && path.fillColor!.b === 0);
    assert.equal(yellow.length, 3);
    const xs = yellow[0]!.segments.flatMap(segment => "x" in segment ? [segment.x] : []);
    const available = Math.max(...xs) - Math.min(...xs) - 0.6;
    if (name === "data-bars" || name === "data-bars-only") {
      for (const color of [[59, 56, 56], [173, 185, 202], [89, 89, 89], [217, 217, 217]]) {
        const bars = fills.filter(path => JSON.stringify([path.fillColor!.r, path.fillColor!.g, path.fillColor!.b].map(x => Math.round(x * 255))) === JSON.stringify(color));
        assert.equal(bars.length, 3);
        const widths = bars.map(path => { const xs = path.segments.flatMap(segment => "x" in segment ? [segment.x] : []); return Math.max(...xs) - Math.min(...xs); });
        for (let i = 0; i < 3; i++) assert.ok(Math.abs(widths[i]! / available - (i + 1) / 3) < 0.001, `native bar width: ${widths[i]}`);
      }
    } else if (name === "data-bars-none") {
      assert.equal(fills.length, 3);
      assert.equal(displays.flatMap(display => display.images).length, 0);
    } else {
      const gradients = displays.flatMap(display => display.images);
      assert.equal(gradients.length, 12);
      for (let i = 0; i < gradients.length; i++) {
        const gradient = gradients[i]!;
        assert.ok(Math.abs(gradient.matrix[0] / available - [0.1, 0.5, 0.9][Math.floor(i / 4)]!) < 0.001);
        const pixels = gradient.decodedRgba!;
        assert.ok(pixels[0]! < pixels[(gradient.width - 1) * 4]!, "gradient fades toward white");
      }
    }
    const filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/input.xlsx", input);
    const fileResult = await runSofficeFileCli(["--convert-to", "pdf", "/input.xlsx"], { filesystem:filesystem, stdout: { async write() {} }, stderr: { async write() {} } });
    assert.equal(fileResult.exitCode, 0);
    assert.deepEqual(await readFuseFile(filesystem, "/input.pdf"), output);
    const csv = await runSofficeCli(["--convert-to", "csv", "/input.xlsx"], files);
    assert.equal(csv.exitCode, 0, csv.stderr);
    assert.equal(new TextDecoder().decode(files.get("/input.csv")!), ",,,,,,,,,\n,,,,,,,,,\n,1,,1,,1,,1,,1\n,2,,2,,2,,2,,2\n,3,,3,,3,,3,,3\n");
    assert.deepEqual(files.get("/input.xlsx"), input);
  });
}
