import { expect, it } from "vitest";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { createXlsxWriter } from "./xlsx.js";
import { gnode } from "./xlsx-metadata.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 2, operations: 10000 } };

for (const showInput of ["0", "1"]) for (const showError of ["0", "1"])
it(`exports native list choices and independent message flags (${showInput}, ${showError})`, async () => {
  const messages = { Title: "_x0000_", Message: "North & South" };
  const bytes = await createXlsxWriter("2008")({ sheets: [{ id: "s", name: "Input", cells: [], unsupportedRecords: [{
    source: "Gnumeric_XmlIO:sax", kind: "Styles", disposition: "retained", data: gnode("Styles", {}, [
      gnode("StyleRegion", { startRow: 1, endRow: 19, startCol: 0, endCol: 0 }, [gnode("Style", {}, [
        gnode("Validation", { Type: "GNM_VALIDATION_TYPE_IN_LIST", Operator: "GNM_VALIDATION_OP_NONE", Style: "GNM_VALIDATION_STYLE_NONE",
          ShowInputMessage: showInput, ShowErrorMessage: showError, ErrorStyle: "warning", ...messages }, [
          gnode("Expression0", {}, [], '{"North";"South";"001";"TRUE"}')]),
        gnode("InputMessage", messages)
      ])])
    ])
  }] }] }, [], context);
  const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")!));
  const rules = xml.children.find(n => n.localName === "dataValidations")!.children;
  expect(rules).toHaveLength(1);
  const rule = rules[0]!;
  expect(Object.fromEntries(rule.attributes.map(a => [a.localName, a.value]))).toMatchObject({
    type: "list", sqref: "A2:A20", showInputMessage: showInput, showErrorMessage: showError, errorStyle: "warning",
    errorTitle: "_x005F_x0000_", promptTitle: "_x005F_x0000_", error: messages.Message, prompt: messages.Message
  });
  expect(rule.children.map(n => [n.localName, n.text])).toEqual([["formula1", '"North,South,001,TRUE"']]);
});
