import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { runSofficeCli, runSofficeFileCli } from "./index.js";

// Apache POI, Apache-2.0: test-data/spreadsheet/FormatKM.xlsx at
// 52401ba0d834014c098a60873f24022ee401df3f; SHA256
// ab5b08e968898f40477c2599dab9285c4557e6f212f3b942011e6588018244e0.
for (const route of ["buffered", "retained"]) {
  it(`prints real XLSX 11-point cells at 11 PDF points (${route})`, async () => {
    const bytes = await readFile(new URL("./fixtures/FormatKM.xlsx", import.meta.url));
    const args = ["--headless", "--convert-to", "pdf", "/input.xlsx"];
    let output: Uint8Array;
    if (route === "retained") {
      const filesystem = createMemoryFuseFileSystem();
      await writeFuseFile(filesystem, "/input.xlsx", bytes);
      let stderr = "";
      const result = await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write() {} },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
      assert.equal(result.exitCode, 0, stderr);
      output = await readFuseFile(filesystem, "/input.pdf");
      assert.deepEqual(await readFuseFile(filesystem, "/input.xlsx"), new Uint8Array(bytes));
    } else {
      const files = new Map([["/input.xlsx", bytes as Uint8Array]]);
      const result = await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("/input.pdf")!;
      assert.deepEqual(files.get("/input.xlsx"), bytes);
    }
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 2);
    for (let index = 0; index < pdf.pageCount; index++) {
      const glyphs = pdf.getPage(index).evaluateDisplayList().glyphs;
      assert.ok(glyphs.length > 0);
      assert.deepEqual([...new Set(glyphs.map(glyph => glyph.fontSize))], [11]);
      // Adjacent digits in the literal format header use fractional font advances at 11pt.
      // Checking placement also catches a Tf-only fix with shrunken measurements.
      const firstDigit = glyphs.findIndex(glyph => glyph.unicode === "9");
      assert.ok(firstDigit >= 0);
      assert.equal(glyphs[firstDigit + 1]!.unicode, "9");
      assert.ok(Math.abs(glyphs[firstDigit + 1]!.bbox[0] - glyphs[firstDigit]!.bbox[0] - 6.11767578125) < 0.001);
    }
  });
}
