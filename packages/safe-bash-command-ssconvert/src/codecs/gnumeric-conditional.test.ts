import { expect, it } from "vitest";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "../contracts.js";
import type { ImportedValue, Workbook } from "../workbook.js";
import { defaultSsconvertLimits } from "../engine.js";
import { readGnumeric, writeGnumeric } from "./gnumeric.js";
import { readXlsx, createXlsxWriter } from "./xlsx.js";
import { metadataNode } from "./xlsx-write-support.js";
import { parseA1 } from "../workbook.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
const node = (name: string, attributes: Record<string, string> = {}, children: ImportedValue[] = [], text = ""): ImportedValue =>
  ({ name, namespace: "http://schemas.openxmlformats.org/spreadsheetml/2006/main", attributes, children, text });
function workbook(type = "expression", range = "A2:A4"): Workbook {
  return { sheets: [{ id: "s", name: "Thresholds", cells: [{ row: 2, column: 0, value: { kind: "number", value: 4 }, format: "0.00" }],
    unsupportedRecords: [{ source: "xlsx", kind: "conditionalFormatting", disposition: "retained", data:
      node("conditionalFormatting", { sqref: range }, [
        node("cfRule", { type, priority: "7", stopIfTrue: "0", dxfId: "0" }, [node("formula", {}, [], "$B2>10")]),
        node("cfRule", { type: "cellIs", operator: "lessThan", priority: "3", stopIfTrue: "1", dxfId: "1" }, [node("formula", {}, [], "0")])]) }] }],
    unsupportedRecords: [{ source: "xlsx", kind: "dxfs", disposition: "retained", data: node("dxfs", { count: "2" }, [
      node("dxf", {}, [node("font", {}, [node("b"), node("color", { rgb: "FF0000FF" })])]),
      node("dxf", {}, [node("fill", {}, [node("patternFill", { patternType: "solid" }, [node("fgColor", { rgb: "FFFF0000" })])])])]) }] };
}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function regions(bytes: Uint8Array) {
  const sheet = parseXml(new TextDecoder().decode(bytes)).children.find(n => n.localName === "Sheets")!.children[0]!;
  return sheet.children.find(n => n.localName === "Styles")!.children;
}

it("projects both rules, differential styles and relative formulas across existing formatting", async () => {
  const book = workbook(), before = structuredClone(book);
  const bytes = await writeGnumeric(book, [], context);
  for (const region of regions(bytes)) {
    const style = region.children[0]!, conditions = style.children.filter(n => n.localName === "Condition");
    expect(conditions).toHaveLength(2);
    expect(conditions.map(n => attr(n, "Priority"))).toEqual(["3", "7"]);
    expect(attr(conditions[1]!, "StopIfTrue")).toBe("0");
    expect(conditions[1]!.children[0]!.text).toBe(`$B${Number(attr(region, "startRow")) + 1}>10`);
    const font = conditions[1]!.children.find(n => n.localName === "Style")!;
    expect(attr(font, "Fore")).toBe("0000:0000:FFFF");
    expect(attr(font.children[0]!, "Bold")).toBe("1");
    const fill = conditions[0]!.children.find(n => n.localName === "Style")!;
    expect(attr(fill, "PatternColor")).toBe("FFFF:0000:0000");
    expect(attr(fill, "Shade")).toBe("1");
  }
  expect(book).toEqual(before);
  const reopened = await readGnumeric(bytes, context);
  expect(reopened.sheets[0]!.cells[0]!.format).toBe("0.00");
  expect(regions(await writeGnumeric(reopened, [], context)).flatMap(r => r.children[0]!.children.filter(n => n.localName === "Condition")))
    .toEqual(regions(bytes).flatMap(r => r.children[0]!.children.filter(n => n.localName === "Condition")));
});

it.each(["dataBar", "colorScale", "iconSet", "containsText"])("diagnoses unsupported %s rules", async type => {
  await expect(writeGnumeric(workbook(type), [], context)).rejects.toThrow(`Unsupported XLSX conditional formatting in 'Thresholds': type '${type}'`);
});

it("rebases a discontiguous range from the first range's origin", async () => {
  const book = workbook("expression", "A2:A4 C6:C8");
  const bytes = await writeGnumeric({ ...book, sheets: book.sheets.map(s => ({ ...s, cells: [] })) }, [], context);
  const second = regions(bytes).find(r => attr(r, "startCol") === "2")!;
  expect(second.children[0]!.children.find(n => attr(n, "Priority") === "7")!.children[0]!.text).toBe("$B6>10");
});

it("combines intersecting conditional ranges without extending either rule", async () => {
  const book = workbook(), sheet = book.sheets[0]!;
  const bytes = await writeGnumeric({ ...book, sheets: [{ ...sheet, unsupportedRecords: [...sheet.unsupportedRecords!,
    { source: "xlsx", kind: "conditionalFormatting", disposition: "retained", data: node("conditionalFormatting", { sqref: "A3:B5" }, [
      node("cfRule", { type: "expression", priority: "1", stopIfTrue: "1" }, [node("formula", {}, [], "B3>0")])]) }] }] }, [], context);
  const output = regions(bytes);
  for (let row = 1; row < 6; row++) for (let column = 0; column < 3; column++) {
    const applied = output.filter(r => row >= Number(attr(r, "startRow")) && row <= Number(attr(r, "endRow")) &&
      column >= Number(attr(r, "startCol")) && column <= Number(attr(r, "endCol")));
    expect(applied.length).toBeLessThanOrEqual(1);
    const priorities = applied.flatMap(r => r.children[0]!.children.filter(n => n.localName === "Condition").map(n => attr(n, "Priority")));
    expect(priorities).toEqual([...(row >= 2 && row <= 4 && column <= 1 ? ["1"] : []), ...(row <= 3 && column === 0 ? ["3", "7"] : [])]);
  }
});

it.each([
  [node("dxf", {}, [node("border")]), "dxf element 'border'"],
  [node("dxf", {}, [node("font", {}, [node("color", { theme: "4" })])]), "color attribute 'theme'"],
  [node("dxf", {}, [node("fill", {}, [node("patternFill", { patternType: "darkGrid" })])]), "fill pattern 'darkGrid'"]
])("rejects differential styles it cannot preserve", async (dxf, detail) => {
  const book = workbook();
  await expect(writeGnumeric({ ...book, unsupportedRecords: [{ source: "xlsx", kind: "dxfs", disposition: "retained",
    data: node("dxfs", {}, [dxf as ImportedValue, node("dxf")]) }] }, [], context)).rejects.toThrow(String(detail));
});

it("rejects conditional-format extensions instead of silently discarding them", async () => {
  const book: Workbook = { sheets: [{ id: "s", name: "Thresholds", cells: [], unsupportedRecords: [{ source: "xlsx", kind: "extLst", disposition: "retained",
    data: node("extLst", {}, [node("ext", {}, [node("conditionalFormattings")])]) }] }] };
  await expect(writeGnumeric(book, [], context)).rejects.toThrow("extended rules");
});

it("preserves rule semantics through XLSX, Gnumeric, an unrelated edit and active-sheet selection", async () => {
  const original = workbook();
  const xlsx = await createXlsxWriter("2008")({ ...original, sheets: [...original.sheets, { id: "other", name: "Other", cells: [] }] }, [], context);
  const gnumeric = await readGnumeric(await writeGnumeric(await readXlsx(xlsx, context), [], context), context);
  const edited = { ...gnumeric, activeSheet: gnumeric.sheets[1]!.id, sheets: gnumeric.sheets.map((sheet, index) => index !== 1 ? sheet :
    { ...sheet, cells: [{ row: 2, column: 2, value: { kind: "number" as const, value: 42 } }] }) };
  const saved = await createXlsxWriter("2008")(await readGnumeric(await writeGnumeric(edited, [], context), context), [], context);
  const result = await readXlsx(saved, context);
  expect(result.activeSheet).toBe(result.sheets[1]!.id);
  expect(result.sheets[1]!.cells[0]!.value).toEqual({ kind: "number", value: 42 });
  const rules = result.sheets[0]!.unsupportedRecords?.filter(r => r.kind === "conditionalFormatting").map(r => metadataNode(r.data)!) ?? [];
  const covered: number[] = [];
  for (const rule of rules) {
    const [start, end = start] = rule.attributes.sqref!.split(":");
    const first = parseA1(start!), last = parseA1(end!);
    expect([first.column, last.column]).toEqual([0, 0]);
    for (let row = first.row; row <= last.row; row++) covered.push(row);
    expect(rule.children.map(n => [n.attributes.type, n.attributes.priority, n.attributes.stopIfTrue, n.children[0]!.text]))
      .toEqual([["cellIs", "3", "1", "0"], ["expression", "7", "0", `$B${first.row + 1}>10`]]);
  }
  expect(covered.sort()).toEqual([1, 2, 3]);
  // Exported fragments remain valid input for a subsequent conversion.
  await expect(writeGnumeric(result, [], context)).resolves.toBeInstanceOf(Uint8Array);
});
