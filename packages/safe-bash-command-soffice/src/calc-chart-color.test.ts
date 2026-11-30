import assert from "node:assert/strict";
import { it } from "node:test";
import type { ImportedValue, Workbook } from "@poe-code/spreadsheet-engine";
import { chartColor } from "./calc-chart-color.js";

const node = (name: string, attributes: Record<string, string> = {}, children: ImportedValue[] = []): ImportedValue => ({ name, namespace: "http://schemas.openxmlformats.org/drawingml/2006/main", attributes, children, text: "" });
const book: Workbook = { sheets: [], unsupportedRecords: [{ source: "xl/theme/theme1.xml", kind: "theme", disposition: "retained", data:
  node("theme", {}, [node("themeElements", {}, [node("clrScheme", {}, [node("accent1", {}, [node("srgbClr", { val: "FF0000" })]), node("dk1", {}, [node("sysClr", { val: "windowText", lastClr: "123456" })])])])]) }] };
for (const [transforms, expected] of [
  [[node("lumMod", { val: "50000" }), node("lumOff", { val: "50000" })], "ff8080"],
  [[node("shade", { val: "50000" })], "bc0000"],
  [[node("tint", { val: "50000" })], "ffbcbc"],
  [[node("satMod", { val: "0" })], "808080"]
] as const) it(`applies ordered DrawingML transforms: ${transforms.map(t => (t as {name: string}).name)}`, () => {
  assert.equal(chartColor(node("solidFill", {}, [node("schemeClr", { val: "accent1" }, [...transforms])]), book, () => {}), expected);
});
it("keeps explicit RGB paints independent of the theme and resolves system theme aliases", () => {
  assert.equal(chartColor(node("solidFill", {}, [node("srgbClr", { val: "00AA00" })]), book, () => {}), "00aa00");
  assert.equal(chartColor(node("solidFill", {}, [node("schemeClr", { val: "tx1" })]), book, () => {}), "123456");
  assert.equal(chartColor(undefined, book, () => {}), undefined);
});
