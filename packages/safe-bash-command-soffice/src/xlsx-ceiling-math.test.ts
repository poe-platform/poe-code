import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

// Inputs and expected results from LibreOffice core (MPL-2.0):
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573/sc/qa/unit/data/ods/opencl/math/Ceil.ods
// Native XLSX export spells these formulas _xlfn.CEILING.MATH; the last four use mode 0.
const rows = [
  [2.5, 1, 3],
  [-2.5, -2, -2],
  [1.5, 0.1, 1.5],
  [0.234, 0.01, 0.24],
  [-8855, -7037, -7037],
  [11797, 21916, 21916],
  [8365, 32103, 32103],
  [32285, 20479, 40958],
  [10450, 21762, 21762],
  [30612, 32646, 32646],
  [5853, 896, 6272],
  [28100, 7281, 29124],
  [1142, 5292, 5292],
  [281, 3522, 3522],
  [20537, 15454, 30908],
  [15921, 25951, 25951],
  [-8945, -162, -8910],
  [26285, 28276, 28276],
  [2997, 22695, 22695],
  [-14656, -2657, -13285]
];

for (const shared of [false, true]) for (const format of ["csv", "pdf", "html", "xlsx"]) it(`recalculates all 20 uncached CEILING.MATH formulas to ${format} (shared=${shared})`, async () => {
  const parts = {
    ...xlsxMetadata("Sheet1"),
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="3" width="20" customWidth="1"/></cols><sheetData>${rows.map(([a, b], i) => {
      const r = i + 2;
      return `<row r="${r}"><c r="A${r}"><v>${a}</v></c><c r="B${r}"><v>${b}</v></c><c r="C${r}">${shared && i === 0 ? '<f t="shared" ref="C2:C17" si="0">_xlfn.CEILING.MATH(A2,B2)</f>' : shared && i < 16 ? '<f t="shared" si="0"/>' : `<f>_xlfn.CEILING.MATH(A${r},B${r}${i >= 16 ? ",0" : ""})</f>`}</c></row>`;
    }).join("")}</sheetData></worksheet>`
  };
  const input = createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
  let reference: Uint8Array | undefined;
  for (const route of ["xlsx", "pdf"].includes(format) ? ["command", "sdk"] : ["command", "sdk", "sync"]) {
    const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", input);
    const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xlsx"];
    let stderr = "";
    const result = route !== "command" ? await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    let output = route !== "command" ? files.get(`/out/input.${format}`)! : await readFuseFile(fs, `/out/input.${format}`);
    if (format === "xlsx") {
      const converted = new Map([["/roundtrip.xlsx", output]]);
      const result = await runSofficeCli(["--convert-to", "csv", "/roundtrip.xlsx"], converted);
      assert.equal(result.exitCode, 0, result.stderr);
      output = converted.get("/roundtrip.csv")!;
    }
    if (format === "csv" || format === "xlsx") {
      const values = new TextDecoder().decode(output).trim().split("\n").filter(row => row.trim() !== ",,").map(row => row.split(",").map(Number));
      assert.deepEqual(values, rows);
    } else if (format === "pdf") {
      const pdf = PdfDocument.load(output);
      const text = Array.from({ length: pdf.pageCount }, (_, i) => pdf.getPage(i).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("")).join("");
      assert.ok(!text.includes("#"), text);
      for (const row of rows) assert.ok(text.includes(String(row[2])), text);
    }
    if (format === "html") {
      const text = new TextDecoder().decode(output);
      assert.ok(!text.includes("#NAME?"), text);
      for (const row of rows) assert.ok(text.includes(String(row[2])), text);
    }
    if (reference && route !== "sync") assert.deepEqual(output, reference);
    reference = output;
  }
});
