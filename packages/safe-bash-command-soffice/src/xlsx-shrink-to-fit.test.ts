import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// Apache POI, Apache-2.0, test-data/spreadsheet/ShrinkToFit.xlsx at
// 52401ba0d834014c098a60873f24022ee401df3f.
for (const route of ["buffered", "retained"]) it(`fits Calc text using column width and font metrics (${route})`, async () => {
  const original = await readFile(new URL("./fixtures/ShrinkToFit.xlsx", import.meta.url));
  assert.equal(createHash("sha256").update(original).digest("hex"), "a07b41551780d0a40755f74ea85bf21a327330e8e922504365283678e2d0038e");
  const sizes: number[] = [];
  for (const control of ["original", "disabled", "wide", "medium", "narrow-glyphs", "wide-glyphs"]) {
    const entries = readZipArchiveEntries(original);
    const change = (path: string, before: string, after: string) => {
      const source = new TextDecoder().decode(entries.get(path)!);
      assert.ok(source.includes(before));
      entries.set(path, new TextEncoder().encode(source.replace(before, after)));
    };
    if (control === "disabled") change("xl/styles.xml", 'shrinkToFit="true"', 'shrinkToFit="false"');
    if (control === "wide" || control === "medium") change("xl/worksheets/sheet1.xml", "<sheetData>", `<cols><col min="1" max="1" width="${control === "wide" ? 60 : 16}" customWidth="1"/></cols><sheetData>`);
    const text = control === "narrow-glyphs" ? "i".repeat(20) : control === "wide-glyphs" ? "W".repeat(20) : "This text is too long for the cell and must be scaled.";
    if (control.endsWith("glyphs")) change("xl/sharedStrings.xml", "This text is too long for the cell and must be scaled.", text);
    const input = control === "original" ? original : createStoredZipArchive(Object.fromEntries(entries));
    const args = ["--headless", "--convert-to", "pdf", "/input.xlsx"];
    let output: Uint8Array;
    if (route === "retained") {
      const filesystem = new MemoryFileSystem();
      await filesystem.writeFile("/input.xlsx", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      assert.equal(result.exitCode, 0, stderr);
      output = await filesystem.readFile("/input.pdf");
    } else {
      const files = new Map<string, Uint8Array>([["/input.xlsx", input]]);
      const result = await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("/input.pdf")!;
    }
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    assert.ok(pdf.extractText().includes(text));
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const size = glyphs[0]!.fontSize;
    sizes.push(size);
    const width = Math.max(...glyphs.map(glyph => glyph.bbox[2])) - Math.min(...glyphs.map(glyph => glyph.bbox[0]));
    if (control === "original") {
      assert.ok(size < 3, `font size ${size} must shrink`);
      assert.ok(width < 48, `text width ${width} must fit A1`);
    } else if (control === "medium") {
      assert.ok(size > sizes[0]! && size < 11, "wider columns need less shrinking");
    } else if (control.endsWith("glyphs")) {
      assert.ok(width < 48, "different glyph advances still fit the column");
      if (control === "wide-glyphs") assert.ok(size < sizes[4]!, "wide glyphs require more shrinking than equally many narrow glyphs");
    } else assert.equal(size, 11, `${control} keeps normal font size`);
  }
});
