import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const original = new Uint8Array(readFileSync(new URL("./fixtures/chart-line.pptx", import.meta.url)));
for (const variant of ["reference", "multiple-gap"] as const) it(`renders PPTX lines with category order and gaps: ${variant}`, async () => {
  const entries = readZipArchiveEntries(original);
  if (variant === "multiple-gap") {
    const series = (name: string, values: [number, number][]) => `<c:ser><c:tx><c:v>${name}</c:v></c:tx><c:cat><c:strLit>${["A", "B", "C", "D", "E"].map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("")}</c:strLit></c:cat><c:val><c:numLit>${values.map(([i, v]) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("")}</c:numLit></c:val></c:ser>`;
    entries.set("ppt/charts/chart1.xml", new TextEncoder().encode(`<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:lineChart><c:grouping val="standard"/>${series("FIRST", [[4, 20], [3, 10], [1, 20], [0, 10]])}${series("SECOND", [[0, 20], [1, 10], [2, 20], [3, 10], [4, 20]])}</c:lineChart></c:plotArea><c:legend/><c:dispBlanksAs val="gap"/></c:chart></c:chartSpace>`));
  }
  const input = variant === "reference" ? original : createStoredZipArchive(Object.fromEntries(entries));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/deck.pptx", input);
    let stderr = "";
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/deck.pptx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/deck.pdf")), text = pdf.extractText();
    for (const label of variant === "reference" ? ["A", "B", "10", "20", "SERIES"] : ["A", "B", "C", "D", "E", "FIRST", "SECOND"]) assert.ok(text.includes(label), `${label}: ${text}`);
    const paths = pdf.getPage(0).evaluateDisplayList().paths;
    const blue = paths.filter(path => path.strokeColor && path.strokeColor.b > path.strokeColor.r + 0.1);
    assert.equal(blue.length, variant === "reference" ? 2 : 3, "line segments plus requested legend sample");
    const segments = blue.map(path => path.segments.filter(s => s.kind === "move" || s.kind === "line"));
    // One legend sample plus one segment in the reference; two separated runs in the gap case.
    const lines = segments.filter(points => points.length === 2 && Math.abs(points[0]!.y - points[1]!.y) > 1);
    assert.equal(lines.length, variant === "reference" ? 1 : 2);
    for (const points of lines) {
      assert.ok(points[0]!.x < points[1]!.x, "cached indices determine category order");
      assert.ok(points[0]!.y < points[1]!.y, "10 to 20 rises on the page");
    }
    if (variant === "multiple-gap") {
      assert.ok(lines[0]![1]!.x < lines[1]![0]!.x, "missing C must not be bridged");
      const orange = paths.filter(path => path.strokeColor && path.strokeColor.r > path.strokeColor.b + 0.1);
      assert.equal(orange.length, 5, "four connected segments and a legend sample");
      const other = orange[0]!.segments.filter(s => s.kind === "move" || s.kind === "line");
      assert.equal(other[0]!.y, lines[0]![1]!.y, "both series map 20 to the same height");
      assert.equal(other[1]!.y, lines[0]![0]!.y, "both series map 10 to the same height");
      assert.equal(other[0]!.x, lines[0]![0]!.x, "series share category centers");
    }
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
  } finally { await fs.destroy(); }
});
