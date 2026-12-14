import { expect, it } from "vitest";
import type { Cell } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { inferTextColumns } from "./text-values.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const cell = (value: string, row: number): Cell => ({ row, column: 0, value: { kind: "string", value } });

it.each([
  ["5 March 2024", 45356, "d-mmm-yyyy"],
  ["5 mAr 2024", 45356, "d-mmm-yyyy"],
  ["2024-03", 45352, "yyyy/m"],
  ["12/2024", 45627, "m/yyyy"],
  ["March 5 2024", 45356, "mmm/dd/yyyy"],
  ["5-Mar-2024", 45356, "d-mmm-yyyy"]
] as const)("infers a standalone %s date with its native format", async (text, value, format) => {
  for (const dateSystem of ["1900", "1904"] as const) {
    const result = await inferTextColumns([cell(text, 0)], { sheets: [], dateSystem }, context, 1);
    expect(result[0]).toMatchObject({ value: { kind: "number", value: value - (dateSystem === "1904" ? 1462 : 0) }, format });
  }
});

it("preserves invalid dates and apostrophe-escaped date strings", async () => {
  const values = ["31 February 2024", "29 February 2023", "2024-00", "2024-13", "00/2024", "13/2024",
    "2024/", "/2024", "2024-03junk", "5 March 2024 extra", "'5 March 2024", "'2024-03", "'12/2024"];
  const result = await inferTextColumns(values.map(cell), { sheets: [] }, context, values.length);
  expect(result.map(c => c.value)).toEqual(values.map(value => ({ kind: "string", value: value.startsWith("'") ? value.slice(1) : value })));
});

it("keeps column-wide day-first formats when individual dates also fit month-first order", async () => {
  const values = ["date", "01/01/2024", "03/04/2024", "13/04/2024"];
  const result = await inferTextColumns(values.map(cell), { sheets: [] }, context, values.length);
  expect(result.slice(1)).toMatchObject([45292, 45385, 45395].map(value => ({
    value: { kind: "number", value }, format: "d-mmm-yyyy"
  })));
});
