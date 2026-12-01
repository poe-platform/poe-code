import { expect, it } from "vitest";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { renderCellText } from "@poe-code/spreadsheet-engine/formatting";
import { createOdfXml } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { createOdfStyles } from "./odf-write-styles.js";
import { createOdfWriter, readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };

for (const profile of ["strict", "extended"] as const) it.each([
  { format: 'General', expected: ["1234.5", "−2.25", "0", "label"] },
  { format: '#,##0.00_);[Red](#,##0.00)', expected: ["1,234.50 ", "(2.25)", "0.00 ", "label"] },
  { format: '0.00;[Red]-0.00', expected: ["1234.50", "-2.25", "0.00", "label"] },
  { format: '0.00;-0.00;"zero"', expected: ["1234.50", "-2.25", "zero", "label"] },
  { format: '_($* #,##0.00_);_($* (#,##0.00);_($* "-"??_);_(@_)', expected: [" $1,234.50 ", " $(2.25)", " $- ", " label "] },
  { format: '0.00;(0.00);;"text: "@', expected: ["1234.50", "(2.25)", "", "text: label"] },
  { format: '0.00;[Red](0.00);"zero;value";@', expected: ["1234.50", "(2.25)", "zero;value", "label"] }
])(`writes multi-section formats in ${profile}: $format`, async ({ format, expected }) => {
  const values = [1234.5, -2.25, 0, "label"];
  const cells = values.map((value, row) => ({ row, column: 0, format,
    value: typeof value === "string" ? { kind: "string" as const, value } : { kind: "number" as const, value } }));
  const bytes = await createOdfWriter(profile)({ sheets: [{ id: "s", name: "Formats", cells }] }, [], context);
  const book = await readOdf(bytes, context);
  expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual(cells.map(cell => cell.value));
  if (format === "General") expect(book.sheets[0]!.cells.map(cell => cell.format ?? "General")).toEqual(values.map(() => "General"));
  expect(await Promise.all(book.sheets[0]!.cells.map(cell => renderCellText(cell, book, context, "preserve")))).toEqual(expected);
});

it("writes real ODF maps and section colors with unique retained style names", async () => {
  const reserved = { name: "number-style", namespace: "urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0",
    attributes: [{ name: "name", namespace: "urn:oasis:names:tc:opendocument:xmlns:style:1.0", value: "Nce0_s0" }] };
  const styles = await createOdfStyles(createOdfXml(context, false), false, { sheets: [],
    unsupportedRecords: [{ source: "Gnumeric_OpenCalc:openoffice", disposition: "retained", kind: "automatic-styles", data: { xml: reserved } }] }, context);
  const cell = { format: '#,##0.00;[Red](#,##0.00);"zero";"text: "@' };
  const first = await styles.register(cell);
  expect(await styles.register(cell)).toEqual(first);
  const xml = styles.styles.join("");
  expect(first.name).toBe("ce1");
  expect(xml).toContain('style:condition="value()&gt;0" style:apply-style-name="Nce1_s0"');
  expect(xml).toContain('style:condition="value()&lt;0" style:apply-style-name="Nce1_s1"');
  expect(xml).toContain('style:condition="value()=0" style:apply-style-name="Nce1_s2"');
  expect(xml).toContain('<style:text-properties fo:color="#ff0000"/>');
  expect(xml).toContain('<number:text>text: </number:text><number:text-content/>');
  expect(xml.split('style:name="Nce1"')).toHaveLength(2);
});
