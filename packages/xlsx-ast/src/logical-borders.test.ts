import type { Workbook } from "@poe-code/spreadsheet-ast";
import { expect, it } from "vitest";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { gnode } from "./xlsx-metadata.js";
import { readXlsxStyles } from "./xlsx-styles.js";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 4, operations: 10000 } };
const logical = '<start style="medium"><color rgb="FFFF0000"/></start><end style="thin"><color rgb="FF0000FF"/></end>';

for (const ns of ["http://schemas.openxmlformats.org/spreadsheetml/2006/main", "http://purl.oclc.org/ooxml/spreadsheetml/main"]) {
  for (const order of [0, 1, 2]) it(`imports logical borders with reading order ${order} in ${ns}`, async () => {
    const { cells: styles } = await readXlsxStyles(parseXml(`<styleSheet xmlns="${ns}"><borders><border>${logical}</border></borders><cellXfs><xf borderId="0"><alignment readingOrder="${order}"/></xf></cellXfs></styleSheet>`), undefined, context);
    const edges = metadataNode(styles[0]!.style.gnumeric)!.children.find(n => n.name === "StyleBorder")!.children;
    expect(edges).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: order === 2 ? "Right" : "Left", attributes: { Style: "2", Color: "FFFF:0:0" } }),
      expect.objectContaining({ name: order === 2 ? "Left" : "Right", attributes: { Style: "1", Color: "0:0:FFFF" } })
    ]));
  });
}

it("uses logical edges when present, including explicit none, and keeps physical fallback edges physical", async () => {
  const { cells: styles } = await readXlsxStyles(parseXml(`<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><borders><border>
    <left style="thick"/><right style="double"/><start style="none"/><top style="dashed"/><bottom style="dotted"/>
    </border></borders><cellXfs><xf borderId="0"><alignment readingOrder="2"/></xf></cellXfs></styleSheet>`), undefined, context);
  const edges = metadataNode(styles[0]!.style.gnumeric)!.children.find(n => n.name === "StyleBorder")!.children;
  expect(edges.map(n => [n.name, n.attributes.Style])).toEqual([["Top", "3"], ["Bottom", "4"], ["Left", "5"]]);
});

it("resolves inherited logical borders using the child reading order", async () => {
  const { cells: styles } = await readXlsxStyles(parseXml(`<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><borders><border>${logical}</border></borders>
    <cellStyleXfs><xf borderId="0"><alignment readingOrder="2"/></xf></cellStyleXfs>
    <cellXfs><xf xfId="0"/><xf xfId="0"><alignment readingOrder="1"/></xf></cellXfs></styleSheet>`), undefined, context);
  for (const [index, side] of [[0, "Right"], [1, "Left"]] as const) {
    const edges = metadataNode(styles[index]!.style.gnumeric)!.children.find(n => n.name === "StyleBorder")!.children;
    expect(edges.find(n => n.name === side)!.attributes.Style).toBe("2");
  }
});

for (const edition of ["2006", "2008"] as const) it(`retains colored asymmetric borders through repeated ${edition} round trips`, async () => {
  const border = gnode("StyleBorder", {}, [gnode("Left", { Style: 2, Color: "FFFF:0:0" }), gnode("Right", { Style: 1, Color: "0:0:FFFF" })]);
  const input = { sheets: [{ id: "data", name: "Data", cells: [{ row: 0, column: 0, value: { kind: "number" as const, value: 42 }, style: { gnumeric: gnode("Style", {}, [border]) } }] }] };
  let book: Workbook = input;
  for (let pass = 0; pass < 2; pass++) {
    const imported = await readXlsx(await createXlsxWriter(edition)(book, [], context), context);
    expect(metadataNode(imported.sheets[0]!.cells[0]!.style?.gnumeric)!.children.find(n => n.name === "StyleBorder")).toEqual(metadataNode(border));
    book = imported;
  }
});
