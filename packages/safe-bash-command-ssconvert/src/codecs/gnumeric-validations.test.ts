import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import type { ImportedValue, Workbook } from "../workbook.js";
import { parseXml } from "@poe-code/safe-fs/xml";
import { readGnumeric, writeGnumeric } from "./gnumeric.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
const namespace = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
function workbook(attributes: Record<string, string> = {}, formulas = ['"North,South"']): Workbook {
  return { sheets: [{ id: "s", name: "Input", cells: [{ row: 1, column: 0, value: { kind: "string", value: "North" }, format: "@" }],
    unsupportedRecords: [{ kind: "dataValidations", source: "xl/worksheets/sheet1.xml", disposition: "retained", data: {
      name: "dataValidations", namespace, attributes: {}, children: [{ name: "dataValidation", namespace,
        attributes: { type: "list", sqref: "A2:A20", ...attributes }, children: formulas.map((text, i) => ({ name: `formula${i + 1}`, namespace, text, attributes: {}, children: [] })) }]
    } }] }] };
}

it("projects list choices without replacing existing cell formatting", async () => {
  const output = await writeGnumeric(workbook({ showInputMessage: "0", showErrorMessage: "0" }), [], context);
  const xml = new TextDecoder().decode(output);
  expect(xml).toContain("gnm:Validation");
  expect(xml).toContain("urn:poe-code:ssconvert:validation:1");
  const root = parseXml(xml);
  const sheet = root.children.find(n => n.localName === "Sheets")!.children[0]!;
  const regions = sheet.children.find(n => n.localName === "Styles")!.children;
  for (const region of regions) {
    const validation = region.children[0]!.children.find(n => n.localName === "Validation");
    expect(validation?.children[0]?.text).toBe('{"North";"South"}');
    expect(validation?.attributes.find(a => a.localName === "ShowErrorMessage")?.value).toBe("0");
  }
  const reopened = await readGnumeric(output, context);
  expect(reopened.sheets[0]!.cells[0]!.format).toBe("@");
});

it.each([
  [{ type: "whole", operator: "between" }, ["1", "100"], "AS_INT"],
  [{ type: "list" }, ["$D$1:$D$4"], "IN_LIST"]
] as const)("projects whole-number and absolute range formulas", async (attributes, formulas, type) => {
  const xml = new TextDecoder().decode(await writeGnumeric(workbook(attributes, [...formulas]), [], context));
  expect(xml).toContain(`Type="GNM_VALIDATION_TYPE_${type}"`);
  for (const formula of formulas) expect(xml).toContain(`>${formula}</gnm:Expression`);
});

it.each([
  [{ type: "custom" }, ["1"], "type 'custom'"],
  [{ imeMode: "hiragana" }, ['"A,B"'], "IME mode 'hiragana'"],
  [{ showErrorMessage: "maybe" }, ['"A,B"'], "boolean 'maybe'"],
  [{ sqref: "A0" }, ['"A,B"'], "range 'A0'"],
  [{ type: "whole" }, ["1"], "missing formula"],
  [{}, ["A1:A4"], "relative formula reference"]
])("rejects unsupported validations with a specific diagnostic", async (attributes, formulas, detail) => {
  await expect(writeGnumeric(workbook(attributes as Record<string, string>, formulas as string[]), [], context))
    .rejects.toThrow(`Unsupported XLSX data validation in 'Input': ${detail}`);
});

it("rejects extended validation instead of dropping it", async () => {
  const data: ImportedValue = { name: "extLst", namespace, children: [{ name: "ext", children: [{ name: "dataValidations" }] }] };
  const book: Workbook = { sheets: [{ id: "s", name: "Input", cells: [], unsupportedRecords: [{ source: "xl/worksheets/sheet1.xml", kind: "extLst", disposition: "retained", data }] }] };
  await expect(writeGnumeric(book, [], context)).rejects.toThrow("Unsupported XLSX data validation in 'Input': extended validation");
});
