import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const encode = (text: string) => new TextEncoder().encode(text);
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

async function convert(input: Uint8Array, route: string, saved?: Uint8Array) {
  const args = ["--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"];
  if (route === "buffered") {
    const files = new Map([["/input.xlsx", input], ...(saved ? [["/out/input.pdf", saved] as const] : [])]);
    const result = await runSofficeCli(args, files);
    assert.deepEqual(files.get("/input.xlsx"), input);
    return { ...result, output: files.get("/out/input.pdf") };
  }
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", input);
  await mkdirFusePath(fs, "/out");
  if (saved) await writeFuseFile(fs, "/out/input.pdf", saved);
  let stderr = "";
  const result = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.equal(Buffer.compare(await readFuseFile(fs, "/input.xlsx"), input), 0);
  return { ...result, stderr, output: await readFuseFile(fs, "/out/input.pdf") };
}

function rows(pdf: PdfDocument, page: number, header = false): string[][] {
  const lines = new Map<number, ReturnType<ReturnType<PdfDocument["getPage"]>["evaluateDisplayList"]>["glyphs"][number][]>();
  for (const glyph of pdf.getPage(page).evaluateDisplayList().glyphs) {
    const line = lines.get(glyph.baselineY) ?? []; line.push(glyph); lines.set(glyph.baselineY, line);
  }
  return [...lines].sort((a, b) => b[0] - a[0]).slice(header ? 1 : 0).map(([, glyphs]) => {
    const cells: string[] = []; let right = -Infinity;
    for (const glyph of glyphs.sort((a, b) => a.bbox[0] - b.bbox[0])) {
      if (glyph.bbox[0] - right > 20) cells.push("");
      cells[cells.length - 1] += glyph.unicode; right = glyph.bbox[2];
    }
    return cells;
  });
}

// LibreOffice core sc/qa/unit/data/xlsx/new_cond_format_test.xlsx, MPL-2.0,
// revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573, SHA256
// 2f53e5cbdc0d2326fbf1185c688fe06a27802a5a5fca54e16abc6049db52816e.
it("prints all XLSX statistical rules and retains expressions, with formula-control and command parity", async () => {
  const original = await readFile(new URL("./fixtures/new_cond_format_test.xlsx", import.meta.url));
  let reference: Uint8Array | undefined;
  for (const control of ["original", "B2:B22", "J2:J22"]) {
    const entries = readZipArchiveEntries(original);
    if (control !== "original") {
      const sheet = parseXml(new TextDecoder().decode(entries.get("xl/worksheets/sheet1.xml")!));
      const group = sheet.children.find(node => node.localName === "conditionalFormatting" && node.attributes.some(a => a.name === "sqref" && a.value === control))!;
      const rule = group.children[0]!;
      function serialize(node: XmlElement): string {
        const attributes = node === rule ? node.attributes.filter(a => a.name !== "rank").map(a => a.name === "type" ? { ...a, value: "expression" } : a) : node.attributes;
        const content = node === rule ? `<formula>${escape(control === "B2:B22" ? "B2>=16" : "J2>AVERAGE($J$2:$J$22)")}</formula>`
          : node.content.map(child => child.kind === "element" ? serialize(child) : escape(child.text)).join("");
        return `<${node.name}${attributes.map(a => ` ${a.name}="${escape(a.value)}"`).join("")}>${content}</${node.name}>`;
      }
      entries.set("xl/worksheets/sheet1.xml", encode(serialize(sheet)));
    }
    const input = control === "original" ? original : createStoredZipArchive(Object.fromEntries(entries));
    for (const route of ["buffered", "command"]) {
      const result = await convert(input, route);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const pdf = PdfDocument.load(result.output!);
      assert.equal(pdf.pageCount, 3);
      const values = [1, 2, 3, 4, 5, 6, 7, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 1, 2, 3];
      const equalValues = [2, 3, 4, 5, 6, 7, 11, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 2, 2, 3];
      const shown = (n: number, selected: boolean) => selected ? n.toFixed(2) : String(n);
      // Native LibreOffice selections, including tied rank cutoffs and floored percentages.
      assert.deepEqual(rows(pdf, 0, true), values.map(n => [shown(n, n >= 16), shown(n, n <= 3), shown(n, n >= 19), shown(n, n <= 2)]));
      assert.deepEqual(rows(pdf, 1, true), values.map((n, i) => [shown(n, n >= 10), shown(n, n <= 7), shown(equalValues[i]!, equalValues[i]! >= 10), shown(equalValues[i]!, equalValues[i]! <= 10)]));
      assert.deepEqual(rows(pdf, 2), [["2.00", "2"], ["1", "1.000"], ["4.00", "3"]]);
      if (reference) assert.deepEqual(result.output, reference);
      reference = result.output;
    }
  }
});

function workbook(values: readonly string[], rules: string, ranges = "A1:A20"): Uint8Array {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    ...xlsxMetadata("Sheet1"),
    "xl/styles.xml": `<styleSheet xmlns="${ns}"><cellXfs><xf numFmtId="0"/></cellXfs><dxfs><dxf><numFmt numFmtId="164" formatCode="0.00"/></dxf><dxf><fill><patternFill patternType="solid"><fgColor rgb="FFFF0000"/></patternFill></fill></dxf><dxf><numFmt numFmtId="165" formatCode="0.000"/></dxf></dxfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><sheetData>${values.map((value, i) => `<row r="${i + 1}"><c r="A${i + 1}" ${value.startsWith("t=") ? value : `><v>${value}</v>`}</c></row>`).join("")}</sheetData><conditionalFormatting sqref="${ranges}">${rules}</conditionalFormatting></worksheet>`
  }).map(([name, text]) => [name, encode(text)])));
}

for (const [attributes, expected] of [
  ['type="top10" rank="2"', ["1", "8.00", "8.00", "9.00"]],
  ['type="top10" rank="50" percent="true" bottom="true"', ["1.00", "8.00", "8.00", "9"]],
  ['type="aboveAverage"', ["1", "8.00", "8.00", "9.00"]],
  ['type="aboveAverage" aboveAverage="false"', ["1.00", "8", "8", "9"]],
  ['type="top10" rank="1" percent="1"', ["1", "8", "8", "9"]]
] as const) it(`recalculates numeric populations over overlapping/disjoint ranges: ${attributes}`, async () => {
  for (const changed of [false, true]) {
    const input = workbook([changed ? "20" : "1", "8", "8", "9", "999", 't="inlineStr"><is><t>100</t></is>', 't="b"><v>1</v>', 't="e"><v>#N/A</v>', ""],
      `<cfRule ${attributes} priority="1" dxfId="0"/>`, "A1:A2 A2:A4 A6:A9");
    const result = await convert(input, "buffered");
    assert.equal(result.exitCode, 0, result.stderr);
    const text = rows(PdfDocument.load(result.output!), 0).flat();
    const after = attributes.includes('percent="1"') ? ["20", "8", "8", "9"]
      : attributes.includes("bottom") || attributes.includes("false") ? ["20", "8.00", "8.00", attributes.includes("false") ? "9.00" : "9"]
      : attributes.includes("top10") ? ["20.00", "8", "8", "9.00"] : ["20.00", "8", "8", "9"];
    assert.deepEqual(text, [...(changed ? after : expected), "999", "100", "TRUE", "#N/A"]);
  }
});

for (const stop of [false, true]) it(`respects statistical rule priority, overlays and stopIfTrue=${stop}`, async () => {
  const input = workbook(["1", "2", "3"], `<cfRule type="expression" priority="3" dxfId="2"><formula>TRUE()</formula></cfRule><cfRule type="top10" rank="1" priority="1" dxfId="1" stopIfTrue="${stop}"/><cfRule type="aboveAverage" equalAverage="1" priority="2" dxfId="0"/>`);
  const result = await convert(input, "buffered");
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(result.output!);
  assert.deepEqual(pdf.extractText().split("\n").map(line => line.trim()).filter(Boolean), ["1.000", "2.00", stop ? "3" : "3.00"]);
  assert.equal(pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor?.r === 1).length, 1);
});

for (const attributes of ['type="aboveAverage" stdDev="1"', 'type="top10" rank="101" percent="1"', 'type="top10" rank="1.5"', 'type="top10"', 'type="aboveAverage" equalAverage="invalid"']) {
  for (const route of ["buffered", "command"]) it(`rejects unsupported statistical variants without replacing output: ${attributes} (${route})`, async () => {
    const saved = encode("existing PDF"), input = workbook(["1", "2"], `<cfRule ${attributes} priority="1" dxfId="0"/>`);
    const result = await convert(input, route, saved);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("conditional formatting"), result.stderr);
    assert.deepEqual(result.output, saved);
  });
}
