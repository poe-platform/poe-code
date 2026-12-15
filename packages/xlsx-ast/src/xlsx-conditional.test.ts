import { expect, it } from "vitest";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import type { ImportedValue, Workbook } from "@poe-code/spreadsheet-ast";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { xlsxConditionalRegions } from "./xlsx-conditional.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
const node = (name: string, attributes: Record<string, string> = {}, children: ImportedValue[] = [], text = ""): ImportedValue =>
  ({ name, namespace: "http://schemas.openxmlformats.org/spreadsheetml/2006/main", attributes, children, text });
function workbook(type = "cellIs"): Workbook {
  return { sheets: [{ id: "s", name: "Thresholds", cells: [], unsupportedRecords: [{ source: "xlsx", kind: "conditionalFormatting", disposition: "retained",
    data: node("conditionalFormatting", { sqref: "A1 C3:C1048576" }, [node("cfRule", { type, operator: "greaterThan", priority: "1", dxfId: "0" }, [node("formula", {}, [], "$B1+1")])]) }] }],
    unsupportedRecords: [{ source: "xlsx", kind: "dxfs", disposition: "retained", data: node("dxfs", {}, [node("dxf", {}, [node("font", {}, [node("b"), node("color", { rgb: "FFCC0000" })])])]) }] };
}
it("projects sparse ranges with live expressions, a shared origin and differential font", () => {
  const book = workbook(), before = structuredClone(book);
  let charges = 0;
  const regions = xlsxConditionalRegions(book, book.sheets[0]!, context, () => { charges++; }).map(r => metadataNode(r)!);
  expect(regions.map(r => r.attributes)).toEqual([
    { startRow: "0", endRow: "0", startCol: "0", endCol: "0" },
    { startRow: "2", endRow: "1048575", startCol: "2", endCol: "2" }
  ]);
  for (const region of regions) {
    const condition = region.children[0]!.children[0]!;
    expect(condition.attributes).toMatchObject({ Operator: "4", AnchorRow: "0", AnchorColumn: "0", Priority: "1", StopIfTrue: "0" });
    expect(condition.children[0]!.text).toBe("$B1+1");
    expect(condition.children[1]!.attributes.Fore).toBe("CCCC:0000:0000");
    expect(condition.children[1]!.children[0]!.attributes.Bold).toBe("1");
  }
  expect(charges).toBeGreaterThan(0); expect(charges).toBeLessThan(300);
  expect(book).toEqual(before);
});
it.each(["dataBar", "colorScale", "iconSet", "containsText"])("diagnoses unsupported %s", type => {
  const book = workbook(type);
  expect(() => xlsxConditionalRegions(book, book.sheets[0]!, context, () => {})).toThrow(`type '${type}'`);
});
it("honors the exporter's resource and cancellation checks", () => {
  const book = workbook();
  expect(() => xlsxConditionalRegions(book, book.sheets[0]!, context, () => { throw new Error("budget exhausted"); })).toThrow("budget exhausted");
  const controller = new AbortController(); controller.abort(new Error("cancelled"));
  expect(() => xlsxConditionalRegions(book, book.sheets[0]!, { ...context, signal: controller.signal }, () => controller.signal.throwIfAborted())).toThrow("cancelled");
});
it("maps solid differential foregrounds to the shared background field", () => {
  const book = workbook();
  const filled: Workbook = { ...book, unsupportedRecords: [{ source: "xlsx", kind: "dxfs", disposition: "retained", data: node("dxfs", {}, [
    node("dxf", {}, [node("fill", {}, [node("patternFill", { patternType: "solid" }, [node("fgColor", { rgb: "FF00CC00" }), node("bgColor", { rgb: "FFFF0000" })])])])]) }] };
  const region = metadataNode(xlsxConditionalRegions(filled, filled.sheets[0]!, context, () => {})[0])!;
  expect(region.children[0]!.children[0]!.children[1]!.attributes).toEqual({ Shade: "1", Back: "0000:CCCC:0000", PatternColor: "FFFF:0000:0000" });
});
