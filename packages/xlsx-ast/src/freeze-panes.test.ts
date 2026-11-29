import { expect, it } from "vitest";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { gnode } from "./xlsx-metadata.js";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 2, operations: 100000 } };

it.each(["2006", "2008"] as const)("honors edited and removed frozen layouts in XLSX %s", async edition => {
  const write = createXlsxWriter(edition);
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: [], unsupportedRecords: [
    { source: "Gnumeric_XmlIO:sax", kind: "SheetLayout", disposition: "retained", data: gnode("SheetLayout", { TopLeft: "B2" }, [
      gnode("FreezePanes", { FrozenTopLeft: "A1", UnfrozenTopLeft: "B2" })]) }
  ] }] };
  const imported = await readXlsx(await write(book, [], context), context);
  for (const freeze of [true, false]) {
    const edited = { ...imported, sheets: imported.sheets.map(sheet => ({ ...sheet, unsupportedRecords: sheet.unsupportedRecords!.map(record =>
      record.kind === "SheetLayout" ? { ...record, data: gnode("SheetLayout", { TopLeft: "C5" }, freeze ? [
        gnode("FreezePanes", { FrozenTopLeft: "A1", UnfrozenTopLeft: "C5" })] : []) } : record) })) };
    const saved = await readXlsx(await write(edited, [], context), context);
    const view = metadataNode(saved.sheets[0]!.view!.xlsx)!.children[0]!;
    const pane = view.children.find(node => node.name === "pane");
    if (freeze) expect(pane?.attributes).toMatchObject({ xSplit: "2", ySplit: "4", topLeftCell: "C5", state: "frozen" });
    else {
      expect(pane).toBeUndefined();
      expect(view.attributes.topLeftCell).toBe("C5");
    }
  }
});

it.each(["A2", "B1"])("rejects a reversed frozen layout ending at %s", async end => {
  await expect(createXlsxWriter("2008")({ sheets: [{ id: "s", name: "Data", cells: [], unsupportedRecords: [
    { source: "Gnumeric_XmlIO:sax", kind: "SheetLayout", disposition: "retained", data: gnode("SheetLayout", { TopLeft: "B2" }, [
      gnode("FreezePanes", { FrozenTopLeft: "B2", UnfrozenTopLeft: end })]) }
  ] }] }, [], context)).rejects.toThrow("reversed frozen layout");
});
