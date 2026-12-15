import { expect, it } from "vitest";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { createOdfWriter, readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };

function workbook(operator: number, validationOperator: string, bounds: readonly string[], type = "AS_INT"): Workbook {
  const expressions = bounds.map((text, index) => ({ name: `Expression${index}`, text }));
  return { sheets: [{ id: "s", name: "Data", cells: [{ row: 1, column: 1, value: { kind: "number", value: 5 } }],
    unsupportedRecords: [{ source: "Gnumeric_XmlIO:sax", kind: "Styles", disposition: "retained", data: {
      name: "Styles", children: [{ name: "StyleRegion", attributes: { startRow: "1", endRow: "2", startCol: "1", endCol: "1" },
        children: [{ name: "Style", children: [
          { name: "Validation", attributes: { Type: `GNM_VALIDATION_TYPE_${type}`, Operator: `GNM_VALIDATION_OP_${validationOperator}` }, children: expressions },
          { name: "Condition", attributes: { Operator: String(operator) }, children: [...expressions,
            { name: "Style", attributes: { Fore: "FFFF:0000:0000" }, children: [{ name: "Font", attributes: { Bold: "1" } }] }] }
        ] }] }]
    } }] }] };
}

function descendants(node: XmlElement): XmlElement[] {
  return [node, ...node.children.flatMap(descendants)];
}
function attribute(node: XmlElement, name: string) {
  return node.attributes.find(attribute => attribute.name === name)?.value;
}

// ODF condition arguments use commas; embedded OpenFormula calls use semicolons.
// Numeric and nested bounds match the LibreOffice 24.2.7.2 reopening controls.
it.each([
  [0, "BETWEEN", ["1", "10"], "cell-content-is-between(1,10)", "AS_INT"],
  [1, "NOT_BETWEEN", ["3", "7"], "cell-content-is-not-between(3,7)", "AS_INT"],
  [0, "BETWEEN", ["SUM(1,2)", "MAX(7,8)"], "cell-content-is-between(SUM(1;2),MAX(7;8))", "AS_INT"],
  [1, "NOT_BETWEEN", ["SUM(1,2)", "MAX(7,8)"], "cell-content-is-not-between(SUM(1;2),MAX(7;8))", "AS_INT"],
  [0, "BETWEEN", ["A2", "$C$3"], "cell-content-is-between([.A2],[.$C$3])", "AS_INT"],
  [0, "BETWEEN", ["1", "10"], "cell-content-is-between(1,10)", "TEXT_LENGTH"],
  [1, "NOT_BETWEEN", ["1", "10"], "cell-content-is-not-between(1,10)", "TEXT_LENGTH"]
] as const)("exports %s/%s bounds %j for %s (%s)", async (operator, validationOperator, bounds, condition, type) => {
  const book = workbook(operator, validationOperator, bounds, type), before = structuredClone(book);
  const bytes = await createOdfWriter("strict")(book, [], context);
  const nodes = descendants(parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("content.xml"))));
  const map = nodes.find(node => node.name === "style:map")!;
  const validation = nodes.find(node => node.name === "table:content-validation")!;
  expect(attribute(map, "style:condition")).toBe("of:" + condition);
  expect(attribute(validation, "table:condition")).toBe(type === "TEXT_LENGTH"
    ? "of:" + condition.replace("cell-content", "cell-content-text-length")
    : "of:cell-content-is-whole-number() and " + condition);
  expect(attribute(map, "style:base-cell-address")).toBe("'Data'.B2");
  expect(attribute(validation, "table:base-cell-address")).toBe("'Data'.B2");
  const styles = descendants(parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("styles.xml"))));
  const target = styles.find(node => node.name === "style:style" && attribute(node, "style:name") === attribute(map, "style:apply-style-name"))!;
  const font = target.children.find(node => node.name === "style:text-properties")!;
  expect(attribute(font, "fo:color")).toBe("#ff0000");
  expect(attribute(font, "fo:font-weight")).toBe("bold");
  expect(nodes.filter(node => node.name === "table:table-cell" && attribute(node, "table:content-validation-name") === attribute(validation, "table:name"))).toHaveLength(2);
  expect((await readOdf(bytes, context)).sheets[0]!.cells.find(cell => cell.row === 1 && cell.column === 1)?.value).toEqual({ kind: "number", value: 5 });
  expect(book).toEqual(before);
});

it.each([
  [2, "EQUAL", "AS_INT", "of:cell-content()=SUM(1;2)", "of:cell-content-is-whole-number() and cell-content() = SUM(1;2)"],
  [4, "GT", "AS_INT", "of:cell-content()>SUM(1;2)", "of:cell-content-is-whole-number() and cell-content() > SUM(1;2)"],
  [8, "NONE", "CUSTOM", "of:is-true-formula(SUM(1;2))", "of:is-true-formula(SUM(1;2))"],
  [8, "NONE", "IN_LIST", "of:is-true-formula(SUM(1;2))", "of:cell-content-is-in-list(SUM(1;2))"]
] as const)("preserves comparison and single-argument conditions %s/%s/%s", async (operator, validationOperator, type, condition, validation) => {
  const bytes = await createOdfWriter("extended")(workbook(operator, validationOperator, ["SUM(1,2)"], type), [], context);
  const nodes = descendants(parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("content.xml"))));
  expect(attribute(nodes.find(node => node.name === "style:map")!, "style:condition")).toBe(condition);
  expect(attribute(nodes.find(node => node.name === "table:content-validation")!, "table:condition")).toBe(validation);
});
