import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

// Apache POI (Apache-2.0), test-data/spreadsheet/HeaderFooterComplexFormats.xlsx
// at 52401ba0d834014c098a60873f24022ee401df3f; SHA256
// 70828c7e2e8b0068410009e7ab5054e475d1195ad6c6f4303e03732ab8f7ca9c.
for (const variant of ["original", "no-underline", "no-color", "plain", "escaped"]) {
  it(`renders XLSX header colors and underline through both APIs (${variant})`, async () => {
    let input: Uint8Array = await readFile(new URL("./fixtures/HeaderFooterComplexFormats.xlsx", import.meta.url));
    const entries = readZipArchiveEntries(input);
    if (variant !== "original") {
      let sheet = new TextDecoder().decode(entries.get("xl/worksheets/sheet1.xml"));
      if (variant === "no-underline" || variant === "plain") sheet = sheet.replaceAll("&amp;U", "");
      if (variant === "no-color" || variant === "plain") for (const code of ["FF0000", "01+000", "03+000", "00B050"]) sheet = sheet.replaceAll(`&amp;K${code}`, "");
      if (variant === "escaped") sheet = sheet.replaceAll("&amp;U", "&amp;&amp;U").replaceAll("&amp;K", "&amp;&amp;K");
      entries.set("xl/worksheets/sheet1.xml", new TextEncoder().encode(sheet));
      input = createStoredZipArchive(Object.fromEntries(entries));
    }
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"];
    const files = new Map([["/input.xlsx", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/input.xlsx", input);
    let stderr = "";
    const retained = await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
    assert.equal(retained.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = files.get("/out/input.pdf")!;
    assert.deepEqual(await readFuseFile(filesystem, "/out/input.pdf"), output);
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const display = pdf.getPage(0).evaluateDisplayList();
    const text = display.glyphs.map(g => g.unicode).join("");
    if (variant === "escaped") {
      assert.ok(text.includes("&U&KFF0000RedUnderlined&U&K01+000"));
      return;
    }
    assert.equal(text, "Header Bold RedUnderlined BolditalicsFooter ArialBlue TahomaBoldGreen");
    const color = (word: string) => display.glyphs.slice(text.indexOf(word), text.indexOf(word) + word.length).map(g => g.color);
    const colored = variant !== "no-color" && variant !== "plain";
    assert.ok(color("RedUnderlined").every(c => c.r === (colored ? 1 : 0) && c.g === 0 && c.b === 0));
    assert.ok(color("ArialBlue").every(c => Math.abs(c.r - (colored ? 31 / 255 : 0)) < 0.001 && Math.abs(c.g - (colored ? 73 / 255 : 0)) < 0.001 && Math.abs(c.b - (colored ? 125 / 255 : 0)) < 0.001));
    assert.ok(color("TahomaBoldGreen").every(c => c.r === 0 && Math.abs(c.g - (colored ? 176 / 255 : 0)) < 0.001 && Math.abs(c.b - (colored ? 80 / 255 : 0)) < 0.001));
    assert.ok(color("Bolditalics").every(c => c.r === 0 && c.g === 0 && c.b === 0));
    assert.equal(display.paths.length, variant === "no-underline" || variant === "plain" ? 0 : 1);
    if (display.paths.length) assert.deepEqual(display.paths[0]!.strokeColor, { r: colored ? 1 : 0, g: 0, b: 0 });
    assert.ok(display.glyphs.slice(text.indexOf("Bolditalics"), text.indexOf("Bolditalics") + 11).every(g => g.fontName?.includes("BoldItalic")));
  });
}
