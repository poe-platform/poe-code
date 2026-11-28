import { expect, it } from "vitest";
import { createZipCodec, type ZipLimits } from "@poe-code/office-package";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 2, operations: 10000 } };
const limits: ZipLimits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
  maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
const ssc = "urn:poe-code:ssconvert:formulas:1";

async function fixture(annotation: string): Promise<Uint8Array> {
  const zip = createZipCodec();
  const parts = {
    "_rels/.rels": `<Relationships xmlns="${pkg}"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${ns}" xmlns:r="${rel}" xmlns:ssc="${ssc}"><sheets><sheet name="Data" sheetId="1" r:id="s"/></sheets><definedNames>
      <definedName name="Quote" ssc:openformula="${annotation}&quot;a&quot;&quot;b&quot;">&quot;a&quot;&quot;b&quot;</definedName>
      </definedNames></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pkg}"><Relationship Id="s" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}" xmlns:ssc="${ssc}"><sheetData><row r="1">
      <c r="A1"><f ssc:openformula="${annotation}2+3">2+3</f><v>999</v></c>
      <c r="B1" t="str"><f t="shared" si="0" ref="B1:C1" ssc:openformula="${annotation}&quot;a&quot;&quot;b&quot;">&quot;a&quot;&quot;b&quot;</f><v>stale</v></c>
      <c r="C1" t="str"><f t="shared" si="0"/><v>stale</v></c>
      <c r="D1"><f t="array" ref="D1:E1" ssc:openformula="${annotation}{2,3}">{2,3}</f><v>999</v></c><c r="E1"><v>999</v></c>
      <c r="F1" t="str"><f ssc:openformula="${annotation}Quote">Quote</f><v>stale</v></c>
      </row></sheetData></worksheet>`
  };
  const entries = [];
  for (const [name, text] of Object.entries(parts)) entries.push(await zip.makeZipEntry(name, new TextEncoder().encode(text),
    { modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression: "store" }, limits, context.signal));
  return zip.writeZipArchive({ entries, comment: new Uint8Array() }, limits, context.signal);
}

it("uses Excel syntax for native cell, shared, array and named formula annotations", async () => {
  const imported = await readXlsx(await fixture("msoxl:="), context);
  expect(imported.sheets[0]!.formulaGroups?.map(group => group.kind)).toEqual(["shared", "array"]);
  for (const book of [imported, await readXlsx(await createXlsxWriter("2008")(imported, [], context), context)]) {
    expect(recalculateWorkbook(book, context, true).sheets[0]!.cells.map(cell => cell.value)).toEqual([
      { kind: "number", value: 5 }, { kind: "string", value: 'a"b' }, { kind: "string", value: 'a"b' },
      { kind: "number", value: 2 }, { kind: "number", value: 3 }, { kind: "string", value: 'a"b' }
    ]);
  }
});

it("still rejects unsupported formula annotation dialects", async () => {
  await expect(readXlsx(await fixture("foreign:="), context)).rejects.toThrow("Invalid ssconvert OpenFormula expression");
});
