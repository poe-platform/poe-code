import { expect, it } from "vitest";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "../contracts.js";
import type { Sheet } from "../workbook.js";
import { writeClipboardGnumeric, writeGnumeric } from "./gnumeric.js";
const context: CapabilityContext = { signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 4, operations: 1000 } };
for (const route of ['workbook', 'clipboard'] as const) {
  const write = async (sheet: Sheet) => route === 'workbook' ? writeGnumeric({ sheets: [sheet] }, [], context) :
    writeClipboardGnumeric({ sheets: [sheet] }, sheet, { sheet: 's', startRow: 0, startColumn: 0, endRow: 2, endColumn: 2 }, context);
  it(`${route} exports manual XLSX column widths without changing source styles or row sizing`, async () => {
    const gnumeric = { name: "Style", namespace: "http://www.gnumeric.org/v10.dtd", text: "",
      attributes: [{ name: "Format", namespace: "", value: "0.00" }], children: [] };
    const axes = [
      { index: 0, sizePoints: 131.25, style: { xlsxWidth: 25, xlsxCustomWidth: true, gnumeric } },
      { index: 1, sizePoints: 131.25, style: { xlsxWidth: 25, xlsxCustomWidth: false, gnumeric } },
      { index: 2, sizePoints: 30, style: { gnumeric: { ...gnumeric, name: "ColInfo",
        attributes: [{ name: "HardSize", namespace: "", value: "1" }] } } }
    ];
    const sheet = { id: 's', name: 'S', cells: [], columns: axes, rows: axes };
    const original = structuredClone(sheet);
    const xml = parseXml(new TextDecoder().decode(await write(sheet)));
    function descendants(node: XmlElement): XmlElement[] { return [node, ...node.children.flatMap(descendants)]; }
    for (const [kind, expected] of [["ColInfo", ["1", undefined, "1"]], ["RowInfo", [undefined, undefined, "1"]]] as const) {
      const records = descendants(xml).filter(node => node.localName === kind);
      expect(records.map(node => node.attributes.find(attr => attr.localName === "HardSize")?.value)).toEqual(expected);
    }
    expect(sheet).toEqual(original);
  });
  for (const field of ['defaultRowHeight', 'defaultColumnWidth'] as const) {
    it.each([0, -1, 'bad', Number.MAX_VALUE])(`${route} refuses unrepresentable ${field}: %s`, async value => {
      await expect(write({ id: 's', name: 'S', cells: [], view: { [field]: value } })).rejects.toMatchObject({ code: 'unsupported-feature' });
    });
  }
  for (const field of ['rows', 'columns'] as const) {
    it.each([0, Number.MAX_VALUE])(`${route} refuses unrepresentable explicit ${field}: %s`, async sizePoints => {
      await expect(write({ id: 's', name: 'S', cells: [], [field]: [{ index: 1, sizePoints }] })).rejects.toMatchObject({ code: 'unsupported-feature' });
    });
  }
}
it('clipboard validates only explicit axes in the copied range', () => {
  const sheet = { id: 's', name: 'S', cells: [], rows: [{ index: 3, sizePoints: 0 }] };
  expect(writeClipboardGnumeric({ sheets: [sheet] }, sheet, { sheet: 's', startRow: 0, startColumn: 0, endRow: 2, endColumn: 2 }, context)).toBeInstanceOf(Uint8Array);
});
