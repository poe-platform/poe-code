import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { read } from "@e965/xlsx";
import { readXlsx, createXlsxWriter } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Original saved Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/LOOKUP_AND_REFERENCE/INDIRECT.xlsx, errors!E4/E5.
it.each(["indirect-invalid-r1c1.xlsx", "indirect-excel.xlsx"])("saves typed INDIRECT errors and controls through XLSX recalculation: %s", async file => {
  const input = await readFile(new URL(`./fixtures/${file}`, import.meta.url));
  const original = read(input);
  const context: CapabilityContext = { own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
  const book = recalculateWorkbook(await readXlsx(input, context), context, true);
  const saved = read(await createXlsxWriter("2008")(book, [], context));
  if (file === "indirect-invalid-r1c1.xlsx") {
    const sheet = saved.Sheets[saved.SheetNames[0]!]!;
    for (const [index, value] of [23, 23, 11, 22, 22].entries()) {
      expect(sheet[`G${index + 1}`]).toMatchObject({ t: index < 2 ? "e" : "n", v: value });
      expect(sheet[`G${index + 1}`]!.f).toBe(['INDIRECT("R0C1",FALSE)', 'SUM(INDIRECT("R1C1:R2",FALSE))', 'INDIRECT("R1C1",FALSE)', 'INDIRECT("R2C2",FALSE)', 'INDIRECT("B2",TRUE)'][index]);
    }
  } else {
    for (const address of ["E3", "E4", "E5", "E6", "E7", "E8", "L4", "L5", "L6", "L7", "L8", "L9"]) {
      const { t, v } = original.Sheets.errors![address]!;
      expect(saved.Sheets.errors![address], address).toMatchObject({ t, v });
    }
  }
});
