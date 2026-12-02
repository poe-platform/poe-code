import { expect, it } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { renderCellText } from "@poe-code/spreadsheet-engine/formatting";
import { createOdfWriter, readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };

for (const profile of ["strict", "extended"] as const) it.each([
  { format: '[$-40E]yyyy". "mmmm" "d"."', value: 45356, display: "2024. március 5." },
  { format: '[$-409]yyyy". "mmmm" "d"."', value: 45356, display: "2024. March 5." },
  { format: "m/d/yy", value: 45352, display: "3/1/24" },
  { format: "d-mmm-yy", value: 45352, display: "1-Mar-24" },
  { format: "ddd d mmm", value: 45352, display: "Fri 1 Mar" },
  { format: "dddd, mmmm d, yyyy", value: 45352, display: "Friday, March 1, 2024" },
  { format: "mm/dd/yyyy", value: 45352, display: "03/01/2024" },
  { format: "hh:mm:ss", value: 3723 / 86400, display: "01:02:03" },
  { format: "h:m:s", value: 3723 / 86400, display: "1:2:3" },
  { format: "m/d/yy hh:mm:ss", value: 45352 + 3723 / 86400, display: "3/1/24 01:02:03" }
])(`${profile} preserves date/time field widths in $format`, async ({ format, value, display }) => {
  const book: Workbook = { sheets: [{ id: "s", name: "Dates", cells: [
    { row: 0, column: 0, format, value: { kind: "number", value } }
  ] }] };
  const bytes = await createOdfWriter(profile)(book, [], context);
  const reopened = await readOdf(bytes, context);
  const cell = reopened.sheets[0]!.cells[0]!;
  expect(cell.value).toMatchObject({ kind: "number", value });
  expect(await renderCellText(cell, reopened, context, "preserve")).toBe(display);
});
