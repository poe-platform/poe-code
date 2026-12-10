import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";

function workbook(height: string, count = 1, width = 17, size = 12, text: string | number = "Approximate Number Format Tests", style = 0, shared = false, merged = false, vertical = "top", defaultHeight = 13): Uint8Array {
  const entries = {
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    "_rels/.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Flags" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="${size}"/><name val="Arial"/></font></fonts><cellXfs count="3"><xf fontId="0"><alignment ${vertical ? `vertical="${vertical}"` : ""}${style < 0 ? "" : ' wrapText="1"'}/></xf><xf fontId="0"><alignment vertical="top"/></xf><xf fontId="0"><alignment vertical="top" wrapText="0"/></xf></cellXfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="${defaultHeight}" defaultColWidth="${width}"/><sheetData>${Array.from({length: count}, (_, i) =>
      `<row r="${2 * i + 1}" ${height}><c ${style < 0 ? "" : `s="${style}"`} t="${typeof text === "number" ? "n" : shared ? "s" : "inlineStr"}">${typeof text === "number" ? `<v>${text}</v>` : shared ? "<v>0</v>" : `<is><t>${text}</t></is>`}</c></row><row r="${2 * i + 2}"><c s="1" t="inlineStr"><is><t>Next</t></is></c></row>`).join("")}</sheetData>${merged ? '<mergeCells><mergeCell ref="A1:B1"/></mergeCells>' : ""}</worksheet>`
  };
  if (shared) {
    Object.assign(entries, { "xl/sharedStrings.xml": `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>${text}</t></si></sst>` });
    entries["xl/_rels/workbook.xml.rels"] = entries["xl/_rels/workbook.xml.rels"].replace("</Relationships>", '<Relationship Id="strings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>');
  }
  return createStoredZipArchive(Object.fromEntries(Object.entries(entries).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}

async function convert(input: Uint8Array, retained: boolean) {
  const args = ["--headless", "--convert-to", "pdf", "/input.xlsx"];
  if (retained) {
    const filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/input.xlsx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs:filesystem,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(filesystem, "/input.xlsx"), input);
    return PdfDocument.load(await readFuseFile(filesystem, "/input.pdf"));
  }
  const files = new Map([["/input.xlsx", input]]);
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.xlsx"), input);
  return PdfDocument.load(files.get("/input.pdf")!);
}

for (const retained of [false, true]) for (const height of ["", 'ht="26"', 'ht="26" customHeight="1"']) {
  it(`lays out wrapped XLSX rows before painting (retained=${retained}, ${height || "default"})`, async () => {
    const pdf = await convert(workbook(height), retained);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const next = glyphs.findIndex((glyph, index) => glyph.unicode === "N" && glyphs.slice(index, index + 4).map(g => g.unicode).join("") === "Next");
    assert.ok(next > 0);
    const text = glyphs.slice(0, next);
    const fixed = height.includes("customHeight");
    const distance = text[0]!.baselineY - glyphs[next]!.baselineY;
    if (fixed) {
      assert.ok(Math.abs(distance - 26) < 0.01, `fixed row changed: ${distance}`);
      assert.ok(text.some(glyph => glyph.clipRect), "fixed row must retain clipping");
    } else {
      assert.ok(distance > 39, `automatic row is only ${distance} points tall`);
      assert.ok(text.every(glyph => !glyph.clipRect || glyph.bbox[1] >= glyph.clipRect[1] && glyph.bbox[3] <= glyph.clipRect[3]), "wrapped text must fit inside its clip");
      assert.ok(Math.min(...text.map(glyph => glyph.bbox[1])) > glyphs[next]!.bbox[3], "next row must not overlap wrapped text");
    }
  });
}

it("paginates using expanded automatic row heights", async () => {
  // Fourteen wrapped rows overflow Calc's default printable height; fixed rows fit.
  const automatic = await convert(workbook('ht="26"', 14), false);
  const fixed = await convert(workbook('ht="26" customHeight="1"', 14), false);
  assert.equal(automatic.pageCount, 2);
  assert.equal(fixed.pageCount, 1);
});

it("measures the selected font and column width for wrapped and unwrapped rows", async () => {
  const distances: number[] = [];
  for (const [width, size] of [[17, 12], [40, 12], [17, 20]]) {
    const pdf = await convert(workbook("", 2, width, size), false);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const starts = glyphs.filter(glyph => glyph.unicode === "A");
    const next = glyphs.find((glyph, index) => glyph.unicode === "N" && glyphs[index + 1]?.unicode === "e")!;
    assert.equal(starts.length, 2);
    distances.push(starts[0]!.baselineY - next.baselineY);
    assert.ok(Math.abs(next.baselineY - starts[1]!.baselineY - (size === 20 ? 24 : 15)) < 0.01, "unwrapped row must fit one line in the selected font");
  }
  assert.ok(distances[0]! > distances[1]!, "wider columns should need fewer wrapped lines");
  assert.ok(distances[2]! > distances[0]!, "larger fonts should need taller rows");
});

for (const retained of [false, true]) for (const height of ["", 'ht="26"', 'ht="15" customHeight="1"']) {
  it(`fits explicit unwrapped XLSX lines (retained=${retained}, ${height || "default"})`, async () => {
    const pdf = await convert(workbook(height, 1, 17, 12, "Line 1_x000D_\nLine 2_x000D_\nLine 3_x000D_\nLine 4", -1), retained);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const text = glyphs.filter(glyph => glyph.unicode === "L");
    const next = glyphs.find(glyph => glyph.unicode === "N")!;
    assert.equal(text.length, 4);
    const distance = text[0]!.baselineY - next.baselineY;
    if (height.includes("customHeight")) {
      assert.ok(Math.abs(distance - 15) < 0.01, `fixed row changed: ${distance}`);
    } else {
      assert.ok(distance > 52, `automatic row is only ${distance} points tall`);
      assert.ok(text.every(glyph => !glyph.clipRect || glyph.bbox[1] >= glyph.clipRect[1] && glyph.bbox[3] <= glyph.clipRect[3]));
      assert.ok(text[3]!.bbox[1] > next.bbox[3], "next row must not overlap explicit lines");
    }
  });
}

it("does not soft-wrap long unwrapped lines when fitting explicit breaks", async () => {
  const heights: number[] = [];
  for (const text of ["Short\nShort", "A very long line that exceeds the column width\nAnother very long line that exceeds the column width", "A very long single line that exceeds the column width"]) {
    const pdf = await convert(workbook("", 1, 17, 12, text, -1), false);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const next = glyphs.find(glyph => glyph.unicode === "N")!;
    heights.push(glyphs[0]!.baselineY - next.baselineY);
  }
  assert.ok(heights[0]! > 26);
  assert.equal(heights[0], heights[1]);
  assert.ok(Math.abs(heights[2]! - 15) < 0.01, "single unwrapped line fits without soft wrapping");
});

for (const retained of [false, true]) for (const shared of [false, true]) {
  it(`honors explicit XLSX wrap-off without losing cell data (retained=${retained}, shared=${shared})`, async () => {
    for (const separator of ["\r\n", "_x000A_", "_x000D_\n"]) for (const style of [1, 2]) {
      const input = workbook("", 1, 40, 12, `Line1${separator}Line2${separator}Line3`, style, shared);
      const pdf = await convert(input, retained);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const lines = glyphs.filter(glyph => glyph.unicode === "L");
      assert.equal(lines.length, 3);
      assert.equal(new Set(lines.map(glyph => glyph.baselineY)).size, 1);
      assert.ok(Math.abs(lines[0]!.baselineY - glyphs.find(glyph => glyph.unicode === "N")!.baselineY - 15) < 0.01);
      const files = new Map([["/input.xlsx", input]]);
      const csv = await runSofficeCli(["--convert-to", "csv", "/input.xlsx"], files);
      assert.equal(csv.exitCode, 0, csv.stderr);
      assert.ok(new TextDecoder().decode(files.get("/input.csv")).includes('"Line1\nLine2\nLine3"'));
    }
  });
  it(`expands wrapped automatic rows but preserves merged geometry (retained=${retained}, shared=${shared})`, async () => {
    for (const merged of [false, true]) {
      const pdf = await convert(workbook("", 1, 40, 12, "Line1_x000A_Line2_x000A_Line3", 0, shared, merged), retained);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const lines = glyphs.filter(glyph => glyph.unicode === "L");
      assert.equal(new Set(lines.map(glyph => glyph.baselineY)).size, 3);
      const distance = lines[0]!.baselineY - glyphs.find(glyph => glyph.unicode === "N")!.baselineY;
      assert.ok(merged ? Math.abs(distance - 13) < 0.01 : distance > 39);
    }
  });
  for (const merged of [false, true]) for (const style of [0, 1]) {
    it(`keeps fixed and merged XLSX geometry (retained=${retained}, shared=${shared}, merged=${merged}, style=${style})`, async () => {
      const pdf = await convert(workbook('ht="45" customHeight="1"', 1, 40, 12, "Line1_x000A_Line2_x000A_Line3", style, shared, merged), retained);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const lines = glyphs.filter(glyph => glyph.unicode === "L");
      assert.equal(new Set(lines.map(glyph => glyph.baselineY)).size, style === 0 ? 3 : 1);
      assert.ok(Math.abs(lines[0]!.baselineY - glyphs.find(glyph => glyph.unicode === "N")!.baselineY - 45) < 0.01);
    });
  }
}

for (const retained of [false, true]) for (const vertical of ["top", "center", "bottom", "", "justify", "distributed"]) {
  it(`clips fixed-height multiline XLSX at its vertical alignment (retained=${retained}, ${vertical || "default"})`, async () => {
    for (const height of [15, 45]) {
      const pdf = await convert(workbook(`ht="${height}" customHeight="1"`, 1, 40, 11,
        "Line1_x000D_\nLine2_x000D_\nLine3", 0, true, false, vertical), retained);
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const next = glyphs.findIndex(glyph => glyph.unicode === "N");
      const text = glyphs.slice(0, next);
      const visible = text.filter(glyph => !glyph.clipRect ||
        (glyph.bbox[1] + glyph.bbox[3]) / 2 < glyph.clipRect[3] && (glyph.bbox[1] + glyph.bbox[3]) / 2 > glyph.clipRect[1]);
      const expected = vertical === "top" || vertical === "justify" || vertical === "distributed" ? "Line1" : vertical === "center" ? "Line2" : "Line3";
      assert.equal(visible.map(glyph => glyph.unicode).join(""), height === 15 ? expected : "Line1Line2Line3");
      if (height === 15) {
        const clip = text[0]!.clipRect!;
        assert.equal(clip[3] - clip[1], 15, "fixed row must not expand");
      }
    }
  });
}

for (const retained of [false, true]) for (const size of [10, 24]) for (const value of ["Wi1", 1]) {
  for (const height of ['ht="12.75" customHeight="false"', 'ht="12.75" customHeight="1"', 'ht="40" customHeight="1"']) {
    it(`fits single-line XLSX text only in automatic rows (${retained}, ${size}pt, ${height}, ${typeof value})`, async () => {
      const pdf = await convert(workbook(height, 1, 20, size, value, -1, false, false, "top", 12.75), retained);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const text = glyphs.slice(0, String(value).length);
      assert.equal(text.map(glyph => glyph.unicode).join(""), String(value));
      const distance = text[0]!.baselineY - glyphs.find(glyph => glyph.unicode === "N")!.baselineY;
      const automatic = height.includes("false");
      if (automatic && size === 24) assert.ok(distance > 24, `automatic row is only ${distance}pt`);
      else assert.ok(Math.abs(distance - (height.includes('ht="40"') ? 40 : 12.75)) < 0.01);
      const clipped = text.some(glyph => glyph.clipRect &&
        (glyph.bbox[1] < glyph.clipRect[1] - 0.01 || glyph.bbox[3] > glyph.clipRect[3] + 0.01));
      assert.equal(clipped, size === 24 && !automatic && !height.includes('ht="40"'));
    });
  }
}

for (const value of ["Wi1", 1]) it(`paginates enlarged single-line XLSX rows using their computed height (${typeof value})`, async () => {
  const automatic = await convert(workbook('ht="12.75" customHeight="false"', 17, 20, 24, value, -1), false);
  const fixed = await convert(workbook('ht="12.75" customHeight="1"', 17, 20, 24, value, -1), false);
  assert.equal(automatic.pageCount, 2);
  assert.equal(fixed.pageCount, 1);
});

it("does not soft-wrap numeric cells when fitting automatic rows", async () => {
  const pdf = await convert(workbook('ht="12.75" customHeight="false"', 1, 4, 10, 123456789, 0, false, false, "top", 12.75), false);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const next = glyphs.find(glyph => glyph.unicode === "N")!;
  assert.ok(Math.abs(glyphs[0]!.baselineY - next.baselineY - 12.75) < 0.01,
    "numeric display must stay on one line even with wrap enabled");
});
