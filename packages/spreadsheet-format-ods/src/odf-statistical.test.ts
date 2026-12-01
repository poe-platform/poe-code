import { expect, it } from "vitest";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/recalculation";
import { parseExpression } from "@poe-code/spreadsheet-engine/formulas/parser";
import { odfGrammar, gnumericGrammar } from "@poe-code/spreadsheet-engine/formulas/conventions";
import { serializeExpression } from "@poe-code/spreadsheet-engine/formulas/serialization";
import { parseXml } from "@poe-code/safe-fs/xml";
import { odfRangeAddresses, odfStatisticalExpression } from "./odf-statistical.js";
import { readOdfStyles } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };

it.each([
  ["top-elements(2)", [true, true, true, false, false, false]],
  ["bottom-elements(2)", [false, true, true, true, false, false]],
  ["top-elements(0)", [false, false, false, false, false, false]],
  ["top-elements(100)", [true, true, true, true, false, false]],
  ["top-percent(25)", [true, false, false, false, false, false]],
  ["bottom-percent(1)", [false, false, false, false, false, false]],
  ["above-average(", [true, false, false, false, false, false]],
  ["above-equal-average(", [true, true, true, false, false, false]],
  ["below-equal-average", [false, true, true, true, false, false]]
] as const)("evaluates %s over a shared disjoint population, ignoring text and blanks", async (rule, expected) => {
  const cells = [9, 8, 8, 7, "999", null].map((value, row) => ({ row, column: row < 2 ? 0 : 2,
    value: value === null ? { kind: "blank" as const } : typeof value === "string" ? { kind: "string" as const, value } : { kind: "number" as const, value } }));
  const formulas = cells.map(cell => {
    const address = `${cell.column === 0 ? "A" : "C"}${cell.row + 1}`;
    const source = odfStatisticalExpression(rule, ["[.$A$1:.$A$2]", "[.$C$3:.$C$6]"], `[.${address}]`)!;
    const parsed = parseExpression("=" + source, { grammar: odfGrammar, position: { sheet: "S", row: cell.row, column: 4 } });
    if (!parsed.ok) throw new Error("invalid statistical formula");
    return { row: cell.row, column: 4, value: { kind: "blank" as const }, formulaDirty: true,
      formula: serializeExpression(parsed.document, gnumericGrammar) };
  });
  const book = await recalculateWorkbook({ sheets: [{ id: "S", name: "S", cells: [...cells, ...formulas] }] }, context);
  expect(book.sheets[0]!.cells.filter(cell => cell.column === 4).map(cell => cell.value)).toEqual(expected.map(value => ({ kind: "boolean", value })));
});

it("rejects unsupported rule arguments and respects quoted range separators and cancellation", () => {
  for (const rule of ["top-elements()", "top-elements(-1)", "top-elements(A1)", "top-percent(101)", "above-average(broken)"])
    expect(odfStatisticalExpression(rule, ["[.$A$1:.$A$2]"], "[.A1]")).toBeUndefined();
  expect(odfRangeAddresses("'A '' B'.A1:'A '' B'.A2 'A '' B'.C1", () => {})).toHaveLength(2);
  expect(odfRangeAddresses("'unterminated.A1", () => {})).toEqual([]);
  expect(() => odfRangeAddresses("A1 A2", () => { throw new Error("budget"); })).toThrow("budget");
});

it("resolves display names without overriding raw names or hiding inheritance cycles", () => {
  const root = (styles: string) => parseXml(`<office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0"><office:styles>
    <number:number-style style:name="N"><number:number number:decimal-places="2"/></number:number-style>${styles}</office:styles></office:document-styles>`);
  const aliased = '<style:style style:name="encoded" style:display-name="plain" style:family="table-cell" style:data-style-name="N"/>';
  const styles = readOdfStyles([root(aliased)], () => {});
  expect(styles.resolve("plain")).toBe(styles.resolve("encoded"));
  expect(styles.resolve("plain")?.format).toBe("0.00");
  const raw = '<style:style style:name="plain" style:family="table-cell"/>';
  expect(readOdfStyles([root(raw + aliased)], () => {}).resolve("plain")?.format).toBeUndefined();
  const cycle = '<style:style style:name="encoded" style:display-name="plain" style:parent-style-name="plain" style:family="table-cell"/>';
  expect(() => readOdfStyles([root(cycle)], () => {}).resolve("plain")).toThrow("cyclic");
});

it.each([
  [[10, "10", null, null], [false, false, false, false]],
  [[10, 10, "10", null], [true, true, false, false]],
  [[10, "10", "10", null], [false, true, true, false]],
  [["Alpha", "ALPHA", "*", "?", "", ""], [true, true, false, false, false, false]],
  [[0, null, null], [false, false, false]],
  [[0, 0, null, "", "0"], [true, true, true, false, false]]
])("evaluates duplicate populations with Calc text and blank semantics: %j", async (values, expected) => {
  const cells = values.map((value, row) => ({ row, column: 0,
    value: value === null ? { kind: "blank" as const } : typeof value === "string" ? { kind: "string" as const, value } : { kind: "number" as const, value } }));
  const formulas = cells.map(cell => {
    const source = odfStatisticalExpression("duplicate", ["[.$A$1:.$A$2]", `[.$A$3:.$A$${values.length}]`], `[.A${cell.row + 1}]`);
    expect(source).toBeDefined();
    const parsed = parseExpression("=" + source, { grammar: odfGrammar, position: { sheet: "S", row: cell.row, column: 1 } });
    if (!parsed.ok) throw new Error("invalid duplicate formula");
    return { row: cell.row, column: 1, value: { kind: "blank" as const }, formulaDirty: true,
      formula: serializeExpression(parsed.document, gnumericGrammar) };
  });
  const book = await recalculateWorkbook({ sheets: [{ id: "S", name: "S", cells: [...cells, ...formulas] }] }, context);
  expect(book.sheets[0]!.cells.filter(cell => cell.column === 1).map(cell => cell.value)).toEqual(expected.map(value => ({ kind: "boolean", value })));
});
