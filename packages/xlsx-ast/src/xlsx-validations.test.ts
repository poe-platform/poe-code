import { expect, it } from "vitest";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import type { Sheet } from "@poe-code/spreadsheet-ast";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { xlsxValidationRegions } from "./xlsx-validations.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
function sheet(formula = "SUM($B$1,1)"): Sheet {
  return { id: "s", name: "Data", cells: [], unsupportedRecords: [{ source: "xl/worksheets/sheet1.xml",
    kind: "dataValidations", disposition: "retained", data: { name: "dataValidations", children: [{
      name: "dataValidation", attributes: { type: "whole", operator: "greaterThan", sqref: "A1 C3:C4", allowBlank: "1", showErrorMessage: "1" },
      children: [{ name: "formula1", text: formula }]
    }] } }] };
}
it("shares sparse validation projection without evaluating bounds or changing the source", () => {
  const source = sheet(), before = structuredClone(source); let work = 0;
  const regions = xlsxValidationRegions(source, context, () => { work++; }).map(r => metadataNode(r)!);
  expect(regions.map(r => r.attributes)).toEqual([
    { startRow: "0", endRow: "0", startCol: "0", endCol: "0" },
    { startRow: "2", endRow: "3", startCol: "2", endCol: "2" }
  ]);
  const validation = regions[0]!.children[0]!.children[0]!;
  expect(validation.attributes).toMatchObject({ Type: "GNM_VALIDATION_TYPE_AS_INT", Operator: "GNM_VALIDATION_OP_GT", AllowBlank: "1", Style: "GNM_VALIDATION_STYLE_STOP" });
  expect(validation.children[0]!.text).toBe("SUM($B$1,1)");
  expect(work).toBeGreaterThan(0); expect(source).toEqual(before);
});
it("retains explicit unsupported relative-reference rejection", () => {
  expect(() => xlsxValidationRegions(sheet("B1"), context, () => {})).toThrow("relative formula reference");
});
it("obeys the caller's work admission and cancellation", () => {
  const failure = new Error("budget exhausted");
  expect(() => xlsxValidationRegions(sheet(), context, () => { throw failure; })).toThrow(failure);
  const controller = new AbortController(); controller.abort(new Error("cancelled"));
  expect(() => xlsxValidationRegions(sheet(), { ...context, signal: controller.signal }, () => controller.signal.throwIfAborted())).toThrow("cancelled");
});
