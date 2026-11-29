import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { renderCellText } from "@poe-code/spreadsheet-engine/formatting";
import { createOdfWriter, readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const limits = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000,
  maxMembers: 10, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };

for (const profile of ["strict", "extended"] as const) it.each([
  { format: "0.00E+00", element: "scientific-number", attributes: ['number:decimal-places="2"', 'number:min-exponent-digits="2"', 'number:forced-exponent-sign="true"'] },
  { format: "0.0E-000", element: "scientific-number", attributes: ['number:decimal-places="1"', 'number:min-exponent-digits="3"', 'number:forced-exponent-sign="false"'] },
  { format: "# ?/?", element: "fraction", attributes: ['number:min-integer-digits="0"', 'number:min-numerator-digits="1"', 'number:min-denominator-digits="1"'] },
  { format: "# ??/??", element: "fraction", attributes: ['number:min-numerator-digits="2"', 'number:min-denominator-digits="2"'] },
  { format: "?/?", element: "fraction", attributes: ['number:min-numerator-digits="1"'] },
  { format: "# ?/8", element: "fraction", attributes: ['number:denominator-value="8"'] }
])(`${profile} exports $format with numeric values and reusable number styles`, async ({ format, element, attributes }) => {
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: [1234.5, -2.25, 0, 0.125, 2].map((value, column) =>
    ({ row: 0, column, format, value: { kind: "number", value } })) }] };
  const bytes = await createOdfWriter(profile)(book, [], context);
  const zip = createZipCodec(), archive = await zip.readZipArchive(bytes, limits, context.signal);
  const content = archive.entries.find(entry => entry.name === "content.xml")!;
  let xml = "";
  for await (const chunk of zip.decodeZipEntry(content, limits, context.signal)) xml += new TextDecoder().decode(chunk);
  expect(xml).toContain(`<number:${element} `);
  for (const attribute of attributes) expect(xml).toContain(attribute);
  const reopened = await readOdf(bytes, context);
  const cells = reopened.sheets[0]!.cells;
  expect(cells.map(cell => cell.value)).toEqual(book.sheets[0]!.cells.map(cell => cell.value));
  expect(cells.map(cell => cell.format)).toEqual(cells.map(() => format));
  expect(await Promise.all(cells.map(cell => renderCellText(cell, reopened, context, "preserve"))))
    .toEqual(await Promise.all(book.sheets[0]!.cells.map(cell => renderCellText(cell, book, context, "preserve"))));
});
