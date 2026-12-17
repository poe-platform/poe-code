import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readXlsx } from "./xlsx.js";

it.each([false, true])("reads worksheet data from a model-only workbook (source mode %s)", async sourceMode => {
  const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  const input = new Uint8Array(await readFile(new URL("./fixtures/power-pivot-model.xlsx", import.meta.url)));
  const book = await (sourceMode ? readXlsx(input, context, true) : readXlsx(input, context));
  expect(("metadata" in book ? book.metadata : book).sheets).toHaveLength(1);
});
