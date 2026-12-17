import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
function workbook(showValue: boolean, variant = "3Arrows", threshold = "num"): Uint8Array {
  const count = Number(variant[0]) || 3;
  const rule = (column: string, gte: number) => `<conditionalFormatting sqref="${column}1:${column}4"><cfRule type="iconSet" priority="1"><iconSet iconSet="${variant}" showValue="${Number(showValue)}"><cfvo type="percent" val="0"/>${Array.from({ length: count - 1 }, (_, i) => `<cfvo type="${threshold}" val="${threshold === "formula" ? `$${column}$${i === count - 2 ? 1 : 4}` : i * 3 / (count - 2)}" gte="${i === count - 2 ? gte : 1}"/>`).join("")}</iconSet></cfRule></conditionalFormatting>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({ ...xlsxMetadata("Sheet1"),
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><sheetData>${[3, 4, -1, 0].map((value, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${value}</v></c><c r="B${i + 1}"><v>${value}</v></c></row>`).join("")}</sheetData>${rule("A", 0)}${rule("B", 1)}</worksheet>`
  }).map(([name, value]) => [name, new TextEncoder().encode(value)])));
}

for (const showValue of [true, false]) it(`prints strict/inclusive three-arrow bands on all async routes (showValue=${showValue})`, async () => {
  const input = workbook(showValue);
  let reference: Uint8Array | undefined;
  for (const route of ["map", "retained", "command"]) {
    const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", input);
    const args = ["--convert-to", 'pdf:calc_pdf_Export:{"PageRange":{"type":"string","value":"1"}}', "/input.xlsx"];
    let stderr = "";
    const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
    const result = route === "map" ? await runSofficeCli(args, files)
      : route === "retained" ? await runSofficeFileCli(args, { filesystem:fs, ...io })
      : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "map" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    const pdf = PdfDocument.load(output), display = pdf.getPage(0).evaluateDisplayList();
    const arrows = display.paths.filter(path => path.fillColor);
    assert.equal(arrows.length, 8);
    assert.deepEqual(arrows.map(path => { const c = path.fillColor!; return c.g > c.r ? "up" : c.g > 0.5 ? "right" : "down"; }),
      ["right", "up", "up", "up", "down", "down", "right", "right"]);
    assert.equal(pdf.extractText().trim().length > 0, showValue);
    if (showValue) assert.deepEqual(display.glyphs.map(glyph => glyph.unicode).join(""), "3344-1-100");
    for (let i = 0; i < arrows.length; i++) {
      const points = arrows[i]!.segments.flatMap(segment => "x" in segment ? [{ x: segment.x, y: segment.y }] : []);
      assert.equal(points.length, 7);
      const xs = points.map(point => point.x), ys = points.map(point => point.y);
      assert.ok(Math.max(...xs) - Math.min(...xs) <= 12.01);
      assert.ok(Math.max(...ys) - Math.min(...ys) <= 12.01);
      if (showValue) {
        const glyph = display.glyphs.filter(glyph => glyph.baselineY >= Math.min(...ys) - 3 && glyph.baselineY <= Math.max(...ys) + 3)
          .find(glyph => glyph.bbox[0] > Math.max(...xs));
        assert.ok(glyph, "numeric text remains beside the arrow");
      }
    }
    if (reference) assert.deepEqual(output, reference);
    reference = output;
    assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), input);
  }
  const files = new Map([["/input.xlsx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "xlsx", "--outdir", "/roundtrip", "/input.xlsx"], files)).exitCode, 0);
  assert.equal((await runSofficeCli(["--convert-to", "pdf", "--outdir", "/roundtrip", "/roundtrip/input.xlsx"], files)).exitCode, 0);
  const roundtrip = PdfDocument.load(files.get("/roundtrip/input.pdf")!);
  assert.equal(roundtrip.extractText(), PdfDocument.load(reference!).extractText());
  assert.deepEqual(roundtrip.getPage(0).evaluateDisplayList().paths.map(path => path.fillColor),
    PdfDocument.load(reference!).getPage(0).evaluateDisplayList().paths.map(path => path.fillColor));
  assert.equal((await runSofficeCli(["--convert-to", "csv", "/input.xlsx"], files)).exitCode, 0);
  assert.equal(new TextDecoder().decode(files.get("/input.csv")), "3,3\n4,4\n-1,-1\n0,0\n");
});

for (const [variant, threshold] of [["Unknown", "num"], ["3Arrows", "invalid"]]) it(`refuses unsupported icon set ${variant}/${threshold} without replacing output`, async () => {
  const sentinel = new TextEncoder().encode("keep");
  const files = new Map([["/input.xlsx", workbook(true, variant, threshold)], ["/input.pdf", sentinel]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], files);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /Unsupported XLSX icon set/u);
  assert.deepEqual(files.get("/input.pdf"), sentinel);
});

it("selects reversed icons from cached numbers, ignores text, and checks flags before empty populations", async () => {
  const { xlsxIconSets } = await import("./xlsx-icon-sets.js");
  const node = (name: string, attributes: Record<string, string> = {}, children: import("@poe-code/spreadsheet-engine/codecs/xlsx-write-support").MetadataNode[] = []) => ({ name, namespace: ns, attributes, children, text: "" });
  const set = node("iconSet", { iconSet: "3Arrows", reverse: "true", showValue: "false" }, [0, 0, 3].map(val => node("cfvo", { type: "num", val: String(val) })));
  const rule = node("cfRule", { type: "iconSet" }, [set]);
  const cells: import("@poe-code/spreadsheet-engine").Cell[] = [
    { row: 0, column: 0, value: { kind: "blank" }, cachedResult: { kind: "number", value: 4 }, formula: "=2+2" },
    { row: 1, column: 0, value: { kind: "string", value: "4" } }
  ];
  assert.deepEqual([...(await xlsxIconSets(rule, cells, () => {}, async value => Number(value))).values()], [{ direction: "down", showValue: false }]);
  set.attributes.reverse = "invalid";
  await assert.rejects(xlsxIconSets(rule, [], () => {}, async value => Number(value)), /Unsupported XLSX icon set/u);
  set.attributes.reverse = "false";
  const reason = new Error("cancelled");
  await assert.rejects(xlsxIconSets(rule, cells, () => { throw reason; }, async value => Number(value)), error => error === reason);
});

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0),
// sc/qa/unit/data/xlsx/tdf162948.xlsx, unmodified Excel16 source.
it("prints all eight icons in the original Excel workbook", async () => {
  const input = await readFile(new URL("./fixtures/icon-set-numeric.xlsx", import.meta.url));
  const files = new Map([["/input.xlsx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "pdf", "/input.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  const arrows = pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor);
  assert.equal(arrows.length, 8);
  assert.equal(arrows.filter(path => path.fillColor!.g > path.fillColor!.r).length, 1);
  assert.deepEqual(files.get("/input.xlsx"), input);
});

for (const threshold of ["percent", "percentile", "formula"]) it(`prints three-arrow ${threshold} thresholds`, async () => {
  const files = new Map([["/input.xlsx", workbook(true, "3Arrows", threshold)]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const display = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(display.paths.filter(path => path.fillColor).length, 8);
});

it("resolves the standard icon families and reverse ordering", async () => {
  const { xlsxIconSets } = await import("./xlsx-icon-sets.js");
  const node = (name: string, attributes: Record<string, string> = {}, children: import("@poe-code/spreadsheet-engine/codecs/xlsx-write-support").MetadataNode[] = []) => ({ name, namespace: ns, attributes, children, text: "" });
  const cells: import("@poe-code/spreadsheet-engine").Cell[] = [0, 25, 50, 75, 100].map((value, row) => ({ row, column: 0, value: { kind: "number", value } }));
  for (const name of ["3ArrowsGray", "4Arrows", "4ArrowsGray", "5Arrows", "5ArrowsGray", "3Flags", "3TrafficLights1", "3TrafficLights2", "3Signs", "3Symbols", "3Symbols2", "4RedToBlack", "4Rating", "4TrafficLights", "5Rating", "5Quarters", "3Stars", "3Triangles", "5Boxes"]) {
    const count = Number(name[0]);
    const set = node("iconSet", { iconSet: name, showValue: "0" }, Array.from({ length: count }, (_, i) => node("cfvo", { type: "percent", val: String(i * 100 / count) })));
    const rule = node("cfRule", { type: "iconSet" }, [set]);
    const icons = [...(await xlsxIconSets(rule, cells, () => {}, async value => Number(value))).values()];
    assert.equal(icons.length, cells.length, name);
    assert.ok(icons.every(icon => !icon.showValue && icon.paths?.length), name);
    assert.notDeepEqual(icons[0], icons.at(-1), name);
    set.attributes.reverse = "1";
    const reversed = [...(await xlsxIconSets(rule, cells, () => {}, async value => Number(value))).values()];
    assert.deepEqual(reversed[0], icons.at(-1), name);
  }
});

for (const [name, count] of [["4Arrows", 8], ["5Arrows", 8], ["3Flags", 16], ["3TrafficLights1", 8], ["5Rating", 32]] as const)
  it(`paints ${name} on the PDF command path`, async () => {
    const files = new Map([["/input.xlsx", workbook(true, name)]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor).length, count);
    assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "3344-1-100");
  });

it("supports custom icon replacements including an empty band", async () => {
  const { xlsxIconSets } = await import("./xlsx-icon-sets.js");
  const node = (name: string, attributes: Record<string, string> = {}, children: import("@poe-code/spreadsheet-engine/codecs/xlsx-write-support").MetadataNode[] = []) => ({ name, namespace: ns, attributes, children, text: "" });
  const rule = node("cfRule", {}, [node("iconSet", { iconSet: "3Arrows", custom: "1" }, [
    ...[0, 1, 2].map(val => node("cfvo", { type: "num", val: String(val) })),
    node("cfIcon", { iconSet: "NoIcons", iconId: "0" }), node("cfIcon", { iconSet: "3Flags", iconId: "1" }), node("cfIcon", { iconSet: "3Arrows", iconId: "2" })
  ])]);
  const cells: import("@poe-code/spreadsheet-engine").Cell[] = [0, 1, 2].map((value, row) => ({ row, column: 0, value: { kind: "number", value } }));
  const icons = [...(await xlsxIconSets(rule, cells, () => {}, async value => Number(value))).values()];
  assert.deepEqual(icons[0], { paths: [], showValue: true });
  assert.equal(icons[1]!.paths!.length, 2);
  assert.deepEqual(icons[2], { direction: "up", showValue: true });
});
