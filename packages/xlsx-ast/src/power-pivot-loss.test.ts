import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readXlsx } from "./xlsx.js";

it.each([false, true])("rejects a model-only workbook before exposing empty sheets (source mode %s)", async sourceMode => {
  const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  const input = new Uint8Array(await readFile(new URL("./fixtures/power-pivot-model.xlsx", import.meta.url)));
  await expect(sourceMode ? readXlsx(input, context, true) : readXlsx(input, context)).rejects.toMatchObject({
    code: "unsupported-feature", message: expect.stringContaining("Power Pivot data model")
  });
});
