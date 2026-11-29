import { expect, it } from "vitest";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { createXlsxXml, metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { gnode } from "./xlsx-metadata.js";
import { createXlsxStyles } from "./xlsx-write-styles.js";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 4, operations: 10000 } };

for (const edition of ["2006", "2008"] as const) it.each([
  ["GENERAL", "general"], ["LEFT", "left"], ["CENTER", "center"], ["RIGHT", "right"],
  ["FILL", "fill"], ["JUSTIFY", "justify"], ["CENTER_ACROSS_SELECTION", "centerContinuous"], ["DISTRIBUTED", "distributed"]
])(`preserves %s horizontal alignment in XLSX ${edition}`, async (internal, horizontal) => {
  const cell = { row: 0, column: 0, value: { kind: "number" as const, value: 4250 },
    style: { gnumeric: gnode("Style", { HAlign: `GNM_HALIGN_${internal}` }) } };
  const xml = createXlsxXml(context);
  const styles = createXlsxStyles(xml.element, edition, "http://schemas.openxmlformats.org/spreadsheetml/2006/main", xml.charge);
  styles.register(cell);
  expect(styles.serialize()).toContain(`horizontal="${horizontal}"`);

  const input = { sheets: [{ id: "payments", name: "Payments", cells: [cell] }] };
  const imported = await readXlsx(await createXlsxWriter(edition)(input, [], context), context);
  const saved = await readXlsx(await createXlsxWriter(edition)(imported, [], context), context);
  expect(saved.sheets[0]!.name).toBe("Payments");
  expect(saved.sheets[0]!.cells[0]!.value).toEqual(cell.value);
  expect(metadataNode(saved.sheets[0]!.cells[0]!.style?.gnumeric)!.attributes.HAlign).toBe(`GNM_HALIGN_${internal}`);
});
