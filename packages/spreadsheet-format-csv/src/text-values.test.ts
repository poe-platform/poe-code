import { expect, it } from "vitest";
import type { Cell, Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { createTextColumnInference, inferTextColumns } from "./text-values.js";

const book: Workbook = { sheets: [] };
const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const cell = (row: number, value: string, column = 0): Cell => ({ row, column, value: { kind: "string", value } });

it.each([["-$3", -3], ["-$1,250.75", -1250.75], ["+$3", 3], ["($3)", -3]])("imports signed dollars %s", async (text, value) => {
  expect((await inferTextColumns([cell(0, text)], book, context, 1))[0]?.value)
    .toEqual({ kind: "number", value });
});

it.each(["-$-3", "-$+3", "(-$3)", "-$oops", "'-$3"])("preserves invalid or escaped signed dollars %s", async text => {
  expect((await inferTextColumns([cell(0, text)], book, context, 1))[0]?.value)
    .toEqual({ kind: "string", value: text.startsWith("'") ? text.slice(1) : text });
});

it.each([
  ["€5", 5, "[$€-2]0"], ["5 €", 5, "[$€-2]0"],
  ["£3", 3, "£0"], ["3 £", 3, "£0"],
  ["¥500", 500, "¥0"], ["500 ¥", 500, "¥0"],
  ["$5", 5, "$#,##0_);[Red]($#,##0)"]
])("imports %s as a number with its currency format", async (text, value, format) => {
  const result = await inferTextColumns([cell(0, text), cell(1, "mixed")], book, context, 2);
  expect(result[0]).toMatchObject({ value: { kind: "number", value }, format });
});

it.each(["€oops", "£", "¥500x", "€£5", "'€5", "=€5"])("preserves nonnumeric currency text %s", async text => {
  expect((await inferTextColumns([cell(0, text)], book, context, 1))[0]?.value)
    .toEqual({ kind: "string", value: text.startsWith("'") ? text.slice(1) : text });
});

it("infers generated observations without requiring retained cells or values", async () => {
  const inference = createTextColumnInference(book, context, 10001);
  await inference.observe(cell(0, "Header"));
  for (let row = 1; row <= 10000; row++) await inference.observe(cell(row, row % 2 ? "1.25" : "2.50"));
  expect(await inference.apply(cell(0, "Header"))).toMatchObject({ value: { kind: "string", value: "Header" }, format: "0.00" });
  expect(await inference.apply(cell(8000, "2.50"))).toMatchObject({ value: { kind: "number", value: 2.5 }, format: "0.00" });
  await expect(inference.observe(cell(10001, "bad"))).rejects.toThrow("finished");
});

it("lets late column evidence change earlier numeric and date interpretation", async () => {
  const inference = createTextColumnInference(book, context, 4);
  for (const c of [cell(0, "Dates"), cell(1, "01/02/2020"), cell(2, "13/02/2020"),
    cell(0, "Numbers", 1), cell(1, "1,25", 1), cell(2, "2,50", 1)]) await inference.observe(c);
  expect(await inference.apply(cell(1, "01/02/2020"))).toMatchObject({ value: { kind: "number", value: 43862 }, format: "d-mmm-yyyy" });
  expect(await inference.apply(cell(1, "1,25", 1))).toMatchObject({ value: { kind: "number", value: 1.25 }, format: "0.00" });
});

it("preserves headers, quoted fields, formulas, and mixed general values", async () => {
  const formula: Cell = { ...cell(3, "=A1"), formula: "A1" };
  const cells = [cell(0, "Title"), cell(1, "'3"), cell(2, "TRUE"), formula, cell(4, "")];
  const result = await inferTextColumns(cells, book, context, 5);
  expect(result.map(c => c.value)).toEqual([
    { kind: "string", value: "Title" }, { kind: "string", value: "3" },
    { kind: "boolean", value: true }, { kind: "string", value: "=A1" },
    { kind: "blank" }
  ]);
  expect(result[3]).toBe(formula);
});

it("checks cancellation during both observation and replay", async () => {
  const controller = new AbortController(), reason = new Error("stop");
  const inference = createTextColumnInference(book, { ...context, signal: controller.signal }, 2);
  await inference.observe(cell(1, "1.0")); controller.abort(reason);
  await expect(inference.observe(cell(2, "2.0"))).rejects.toBe(reason);
  await expect(inference.apply(cell(1, "1.0"))).rejects.toBe(reason);
});

it.each(["C", "en_US.UTF-8"])("keeps numeric day-first dates as text in mixed %s columns", async locale => {
  const values = ["value", "29/2/2024", "29.02.2024", "29-02-2024", "3/4/2024", "INV-7",
    "2024-02-29", "29-Feb-2024", "February 29, 2024"];
  const result = await inferTextColumns(values.map((value, row) => cell(row, value)), book,
    { ...context, environment: { ...context.environment, locale } }, values.length);
  expect(result.map(c => c.value)).toEqual([
    { kind: "string", value: "value" },
    { kind: "string", value: "29/2/2024" },
    { kind: "string", value: "29.02.2024" },
    { kind: "string", value: "29-02-2024" },
    { kind: "number", value: 45355 },
    { kind: "string", value: "INV-7" },
    { kind: "number", value: 45351 },
    { kind: "number", value: 45351 },
    { kind: "number", value: 45351 }
  ]);
  for (const row of [1, 2, 3]) {
    expect(result[row]!.format).toBeUndefined();
    expect(result[row]!.inferredValueFormat).toBeUndefined();
  }
});

it("still guesses a day-first format when the entire column supports it", async () => {
  const values = ["value", "29/2/2024", "29.02.2024", "3/4/2024"];
  const result = await inferTextColumns(values.map((value, row) => cell(row, value)), book, context, values.length);
  expect(result.slice(1)).toMatchObject([45351, 45351, 45385].map(value => ({
    value: { kind: "number", value }, format: "d-mmm-yyyy"
  })));
});

it("still accepts day-first dates in mixed German-locale columns", async () => {
  const values = ["value", "29/2/2024", "29.02.2024", "INV-7"];
  const result = await inferTextColumns(values.map((value, row) => cell(row, value)), book,
    { ...context, environment: { ...context.environment, locale: "de_DE.UTF-8" } }, values.length);
  expect(result.slice(1, 3)).toMatchObject([1, 2].map(() => ({ value: { kind: "number", value: 45351 } })));
});
