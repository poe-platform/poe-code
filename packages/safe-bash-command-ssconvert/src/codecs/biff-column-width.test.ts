import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { BiffOutput, words } from "./biff-write-binary.js";
import { readBiffRecords } from "./biff-binary.js";
import { writeBiffStream } from "./biff-write.js";
import { readBiff } from "./biff.js";
const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 4, operations: 1000 } };
function fixture(revision: 7 | 8, name: string, points: number, width: number, defaultWidth?: number): Uint8Array {
  const output = new BiffOutput(context, 8224);
  output.record(0x809, words(revision === 8 ? 0x600 : 0x500, 16, 0, 0));
  for (const [fontName, size] of [["Arial", 10], [name, points]] as const) {
    const font = new Uint8Array(15 + (revision === 8 ? 1 : 0) + fontName.length), view = new DataView(font.buffer);
    view.setUint16(0, size * 20, true); view.setUint16(6, 400, true); font[14] = fontName.length;
    font.set(new TextEncoder().encode(fontName), revision === 8 ? 16 : 15); output.record(0x31, font);
  }
  const xf = new Uint8Array(revision === 8 ? 20 : 16); xf[0] = 1; output.record(0xe0, xf);
  if (defaultWidth !== undefined) output.record(0x55, words(defaultWidth));
  output.record(0x7d, words(1, 2, width, 0, 0x1200, 0)); output.record(10); return output.finish();
}
for (const revision of [7, 8] as const) {
  it.each([
    ["Arial", 12, 2048, 54], ["Arial", 10, 2340, 47.98828125],
    ["Calibri", 11, 2304, 47.25], ["Courier New", 10, 2304, 54],
    ["Times New Roman", 10, 2389, 48.9931640625], ["Georgia", 20, 2275, 119.970703125],
    ["Kartika", 10, 2457, 35.9912109375], ["WST_Engl", 10, 2252, 65.9765625],
    ["Wingdings", 10, 2288, 113.953125], ["Wingdings 2", 10, 2321, 101.9970703125],
    ["Wingdings 3", 10, 2218, 77.9765625], ["Marlett", 10, 2363, 89.9970703125],
    ["cALIbRI", 11, 2304, 47.25], ["Unknown Font", 12, 2048, 48],
    ["Arial", 10, 100, 4], ["Arial", 10, 200, 4.1015625]
  ] as const)(`imports BIFF${revision} %s %spt width %s`, async (font, points, width, expected) => {
    const book = await readBiff(fixture(revision, font, points, width), context);
    expect(book.sheets[0]!.columns).toHaveLength(2);
    for (const column of book.sheets[0]!.columns!) {
      expect(column.sizePoints).toBeCloseTo(expected, 12);
      expect(column).toMatchObject({ hidden: false, outlineLevel: 2, collapsed: true });
    }
  });
  it.each([0])(`uses BIFF${revision} default width for hidden column %s`, async width => {
    const book = await readBiff(fixture(revision, "Arial", 12, width, 10), context);
    expect(book.sheets[0]!.columns?.[0]).toMatchObject({ sizePoints: 71.25, hidden: true });
  });
}

it.each([
  [10, 2339, 47.9677734375], [12, 2048, 54],
  [12, 2341, 61.7255859375]
] as const)("retains native full-precision width for %spt / %s", async (points, width, expected) => {
  const book = await readBiff(fixture(8, "Arial", points, width), context);
  expect(book.sheets[0]!.columns?.[0]?.sizePoints).toBe(expected);
});

for (const revision of [7, 8] as const) {
  it.each([
    ["Arial", 12, 7, 51], ["Calibri", 11, 10, 56.25],
    ["Times New Roman", 10, 9, 51], ["Wingdings", 12, 7, 108.75]
  ] as const)(`preserves BIFF${revision} default widths and Normal font %s`, async (name, points, characters, expected) => {
    const input = await readBiff(fixture(revision, name, points, 2048, characters), context);
    expect(input.sheets[0]!.view?.defaultColumnWidth).toBeCloseTo(expected, 12);
    const output = await writeBiffStream(input, revision, false, context);
    const records = readBiffRecords(output, context);
    expect(records.find(record => record.opcode === 0x55)?.data.u16(0)).toBe(characters);
    expect(records.find(record => record.opcode === 0x31)?.data.u16(0)).toBe(points * 20);
    expect(records.find(record => record.opcode === 0x7d)?.data.u16(4)).toBe(2048);
    const restored = await readBiff(output, context);
    expect(restored.sheets[0]!.view?.defaultColumnWidth).toBe(input.sheets[0]!.view?.defaultColumnWidth);
    expect(restored.sheets[0]!.columns).toEqual(input.sheets[0]!.columns);
  });
  it(`exports BIFF${revision} edited default width with the emitted Normal font`, async () => {
    const input = await readBiff(fixture(revision, "Calibri", 12, 2048, 8), context);
    const edited = { ...input, sheets: input.sheets.map(sheet => ({ ...sheet, view: { ...sheet.view, defaultColumnWidth: 75.75 } })) };
    const warnings: string[] = [];
    const output = await writeBiffStream(edited, revision, false, { ...context, async diagnostic(d) { warnings.push(d.message); } });
    expect(warnings).not.toContain("Unsupported Excel BIFF export metadata: DEFCOLWIDTH");
    expect(readBiffRecords(output, context).find(record => record.opcode === 0x55)?.data.u16(0)).toBe(12);
    expect((await readBiff(output, context)).sheets[0]!.view?.defaultColumnWidth).toBeCloseTo(75.75, 12);
  });
}

it.each([-1, Number.NaN, Number.POSITIVE_INFINITY, 400000])("refuses unrepresentable BIFF default width %s", async width => {
  const book = { sheets: [{ id: "s", name: "S", cells: [], view: { defaultColumnWidth: width } }] };
  await expect(writeBiffStream(book, 8, false, context)).rejects.toThrow("column width");
});
it.each([0, -1, Number.NaN, 4000])("refuses unrepresentable BIFF Normal-font size %s", async points => {
  const book = { sheets: [{ id: "s", name: "S", cells: [] }], view: { defaultStyle: {
    name: "Style", namespace: "http://www.gnumeric.org/v10.dtd", attributes: [], text: "", children: [{
      name: "Font", namespace: "http://www.gnumeric.org/v10.dtd", attributes: [{ name: "Unit", namespace: "", value: String(points) }], text: "Arial", children: []
    }]
  } } };
  await expect(writeBiffStream(book, 8, false, context)).rejects.toThrow("Normal font");
});

// BIFF's stored character count survives export; XLSX measures those characters
// in twips (111 per Calibri 11 digit, 133 per Arial 12 digit), not rounded pixels.
it.each([["Calibri", 11, 44.4, 45.75], ["Arial", 12, 53.2, 57.75]] as const)(
  "preserves %s %spt character widths and default geometry through XLSX", async (name, points, explicit, defaults) => {
    const { createXlsxWriter, readXlsx } = await import("./xlsx.js");
    const book = await readBiff(fixture(8, name, points, 2048, 8), context);
    const output = await createXlsxWriter("2008")(book, [], context);
    const reopened = await readXlsx(output, context);
    expect(reopened.sheets[0]!.columns?.find(column => column.index === 1)?.style?.xlsxWidth).toBe(8);
    expect(reopened.sheets[0]!.columns?.find(column => column.index === 1)?.sizePoints).toBe(explicit);
    expect(reopened.sheets[0]!.view?.defaultColumnWidth).toBeCloseTo(defaults, 12);
  }
);
