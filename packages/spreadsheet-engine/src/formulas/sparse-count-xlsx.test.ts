import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each(["narrow", "wide"])("recalculates and saves the sparse %s XLSX with bounded calculation work", async size => {
  const input = await readFile(new URL(`./fixtures/sparse-count/count-${size}.xlsx`, import.meta.url));
  const original = Object.values(read(input).Sheets)[0]!;
  let book = await readXlsx(input, context);
  const calculationContext = { ...context, limits: { ...context.limits, cells: 100, workbookWork: 3000 } };
  for (const pass of ["initial", "edited", "repeat"]) {
    if (pass === "edited") book = { ...book, sheets: [{ ...book.sheets[0]!, cells: [...book.sheets[0]!.cells,
      { row: 1048575, column: 0, value: { kind: "number", value: 11 } }
    ] }] };
    const output = await createXlsxWriter("2008")(recalculateWorkbook(book, calculationContext, true), [], context);
    const saved = Object.values(read(output).Sheets)[0]!;
    expect(saved.B1).toMatchObject({ t: "n", v: size === "wide" && pass !== "initial" ? 4 : 3, f: original.B1!.f });
    for (const address of ["A1", "A2", "A3"]) expect(saved[address]).toEqual(original[address]);
    if (pass !== "initial") expect(saved.A1048576).toMatchObject({ t: "n", v: 11 });
    book = await readXlsx(output, context);
  }
});
