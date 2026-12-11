import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import type { AxisMetadata } from "@poe-code/spreadsheet-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };

it.each(["2006", "2008"] as const)("%s preserves automatic and manual Gnumeric column sizes", async edition => {
  const columns: AxisMetadata[] = ["0", "1", undefined].map((hardSize, index) => ({
    index, sizePoints: 48, style: { gnumeric: {
      name: "ColInfo", namespace: "http://www.gnumeric.org/v10.dtd",
      attributes: hardSize === undefined ? [] : [{ name: "HardSize", namespace: "", value: hardSize }], children: []
    } }
  }));
  columns.push({ index: 3, sizePoints: 48 });
  const bytes = await createXlsxWriter(edition)({ sheets: [{ id: "s", name: "S", cells: [], columns }] }, [], context);
  const sheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")!));
  const exported = sheet.children.find(node => node.localName === "cols")!.children;
  expect(exported.map(node => Object.fromEntries(node.attributes.map(attr => [attr.localName, attr.value])))).toEqual([
    { min: "1", max: "1", style: "0", width: "9.142857142857142" },
    { min: "2", max: "2", style: "0", width: "9.142857142857142", customWidth: "1" },
    { min: "3", max: "3", style: "0", width: "9.142857142857142" },
    { min: "4", max: "4", style: "0", width: "9.142857142857142", customWidth: "1" }
  ]);
});

it.each(["2006", "2008"] as const)("%s preserves XLSX size flags and column formatting", async edition => {
  const font = { name: "Style", attributes: {}, children: [
    { name: "Font", attributes: { Unit: "12", Bold: "1" }, text: "Arial", children: [] }
  ] };
  const columns: AxisMetadata[] = [undefined, false, true].map((customWidth, index) => ({
    index, sizePoints: 48, style: { gnumeric: font, ...(customWidth === undefined ? {} : { xlsxCustomWidth: customWidth }) }
  }));
  columns.push({ index: 3, style: { gnumeric: font } });
  const bytes = await createXlsxWriter(edition)({ sheets: [{ id: "s", name: "S", cells: [], columns }] }, [], context);
  const sheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")!));
  const exported = sheet.children.find(node => node.localName === "cols")!.children
    .map(node => Object.fromEntries(node.attributes.map(attr => [attr.localName, attr.value])));
  expect(exported.map(({ min, max, width, customWidth }) => ({ min, max, width, customWidth }))).toEqual([
    { min: "1", max: "1", width: "9.142857142857142", customWidth: "1" },
    { min: "2", max: "2", width: "9.142857142857142", customWidth: undefined },
    { min: "3", max: "3", width: "9.142857142857142", customWidth: "1" },
    { min: "4", max: "4", width: undefined, customWidth: undefined }
  ]);
  expect(exported.every(column => column.style === exported[0]!.style && column.style !== undefined)).toBe(true);
  const reopened = await readXlsx(bytes, context);
  expect(reopened.sheets[0]!.columns?.map(column => metadataNode(column.style?.gnumeric)?.children.find(node => node.name === "Font")))
    .toEqual(Array(4).fill(expect.objectContaining({ text: "Arial", attributes: expect.objectContaining({ Bold: "1" }) })));
  expect(reopened.sheets[0]!.columns?.map(column => column.style?.xlsxCustomWidth)).toEqual([true, false, true, undefined]);
});
