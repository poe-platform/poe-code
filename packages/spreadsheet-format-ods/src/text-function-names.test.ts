import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { excelGrammar, gnumericGrammar } from "@poe-code/spreadsheet-engine/formulas/conventions";
import { parseExpression } from "@poe-code/spreadsheet-engine/formulas/parser";
import { serializeExpression } from "@poe-code/spreadsheet-engine/formulas/serialization";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { createOdfWriter, readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const limits = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000,
  maxMembers: 10, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };

async function contentXml(bytes: Uint8Array) {
  const zip = createZipCodec(), archive = await zip.readZipArchive(bytes, limits, context.signal);
  let xml = "";
  for await (const chunk of zip.decodeZipEntry(archive.entries.find(entry => entry.name === "content.xml")!, limits, context.signal))
    xml += new TextDecoder().decode(chunk);
  return xml;
}

// Recorded ASCII/Unicode results agree with Gnumeric 1.12.56 and LibreOffice 24.2.7.2.
const formulas = [
  'LEFT(A2,3)', 'RIGHT(A2,2)', 'MID(A2,2,3)', 'REPLACE(A2,2,2,"XY")',
  'FIND("b",A2)', 'SEARCH("B",A2)', 'SUBSTITUTE(A2,"ab","Q")',
  'LOWER(A2)', 'UPPER(A2)', 'EXACT(A2,"abCabc")', 'CHAR(65)', 'LEN(A2)'
];
const odfFormulas = [
  'LEFT([.A2];3)', 'RIGHT([.A2];2)', 'MID([.A2];2;3)', 'REPLACE([.A2];2;2;&quot;XY&quot;)',
  'FIND(&quot;b&quot;;[.A2])', 'SEARCH(&quot;B&quot;;[.A2])', 'SUBSTITUTE([.A2];&quot;ab&quot;;&quot;Q&quot;)',
  'LOWER([.A2])', 'UPPER([.A2])', 'EXACT([.A2];&quot;abCabc&quot;)', 'CHAR(65)', 'LEN([.A2])'
];

for (const grammar of [excelGrammar, gnumericGrammar]) it.each([
  ["abCabc", ["abC", "bc", "bCa", "aXYabc", 2, 2, "QCQc", "abcabc", "ABCABC", true, "A", 6]],
  ["abC🧪abć", ["abC", "bć", "bC🧪", "aXY🧪abć", 2, 2, "QC🧪Qć", "abc🧪abć", "ABC🧪ABĆ", false, "A", 7]]
] as const)(`exports ${grammar.id} text formulas for %s with standard OpenFormula names`, async (source, expected) => {
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: [
    { row: 1, column: 0, value: { kind: "string", value: source } },
    ...formulas.map((formula, index) => {
      const parsed = parseExpression("=" + formula, { grammar, position: { sheet: "s", row: 1, column: index + 1 } });
      if (!parsed.ok) throw new Error("Invalid fixture formula");
      return { row: 1, column: index + 1, value: { kind: "blank" as const },
        formula: serializeExpression(parsed.document, gnumericGrammar) };
    })
  ] }] };
  if (grammar === excelGrammar) expect(book.sheets[0]!.cells[1]!.formula).toBe("=EXCEL.LEFT(A2,3)");
  const calculated = recalculateWorkbook(book, context, true);
  const values = expected.map(value => ({ kind: typeof value, value }));
  expect(calculated.sheets[0]!.cells.slice(1).map(cell => cell.value)).toEqual(values);
  const before = structuredClone(calculated);
  const bytes = await createOdfWriter("strict")(calculated, [], context);
  const xml = await contentXml(bytes);
  for (const formula of odfFormulas) expect(xml).toContain(`table:formula="of:=${formula}"`);
  expect(xml).not.toContain("ORG.GNUMERIC.EXCEL.");
  expect(calculated).toEqual(before);
  const reopened = await readOdf(bytes, context);
  expect(reopened.sheets[0]!.cells.slice(1).map(cell => cell.cachedResult)).toEqual(values);
  const uncached: Workbook = { ...reopened, sheets: reopened.sheets.map(sheet => ({ ...sheet,
    cells: sheet.cells.map(cell => {
      if (!cell.formula) return cell;
      const { cachedResult: ignored, ...rest } = cell;
      return { ...rest, value: { kind: "blank" as const } };
    })
  })) };
  expect(recalculateWorkbook(uncached, context, true).sheets[0]!.cells.slice(1).map(cell => cell.value)).toEqual(values);
});

it("maps nested calls without changing literals or unrelated extension/custom names", async () => {
  const formulas = [
    '=EXCEL.LOWER(EXCEL.LEFT("EXCEL.LEFT(ORG.GNUMERIC.EXCEL.RIGHT)",10))',
    '=EXCEL.EXACT(1,"1")', '=EXCEL.CUSTOM("EXCEL.LEFT")', '=ODF.CUSTOM("EXCEL.RIGHT")', '=COM.MICROSOFT.CUSTOM(1)', '=EXCEL.LEFTOVER(2)'
  ];
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: formulas.map((formula, column) =>
    ({ row: 0, column, formula, value: { kind: "blank" } })) }] };
  const xml = await contentXml(await createOdfWriter("extended")(book, [], context));
  for (const formula of [
    'LOWER(LEFT(&quot;EXCEL.LEFT(ORG.GNUMERIC.EXCEL.RIGHT)&quot;;10))',
    'EXACT(1;&quot;1&quot;)', 'ORG.GNUMERIC.EXCEL.CUSTOM(&quot;EXCEL.LEFT&quot;)', 'CUSTOM(&quot;EXCEL.RIGHT&quot;)',
    'ORG.GNUMERIC.COM.MICROSOFT.CUSTOM(1)', 'ORG.GNUMERIC.EXCEL.LEFTOVER(2)'
  ]) expect(xml).toContain(`table:formula="of:=${formula}"`);
});
