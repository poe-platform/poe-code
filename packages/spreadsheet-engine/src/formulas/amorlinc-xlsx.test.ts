import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it("recalculates Excel AMORLINC with optional basis while preserving native arity", async () => {
  // Modern omitted/default pairs independently evaluated by LibreOffice 24.2.7.2.
  const cases = [
    ["AMORLINC(A1,DATE(2024,1,1),DATE(2024,12,31),300,1,0.15)", 360],
    ["AMORLINC(A1,DATE(2024,1,1),DATE(2024,12,31),300,1,0.15,0)", 360],
    ["AMORLINC(A1,DATE(2024,1,1),DATE(2024,12,31),300,0,0.15)", 360],
    ["AMORLINC(A1,DATE(2024,1,1),DATE(2024,12,31),300,0,0.15,0)", 360],
    ["AMORLINC(A1,DATE(2024,1,1),DATE(2024,12,31),300,1,0.15,3)", 360],
    ["AMORLINC(A1,DATE(2024,1,1),DATE(2024,12,31),300,1)", "#N/A"],
    ["_xlfngnumeric.AMORLINC(A1,DATE(2024,1,1),DATE(2024,12,31),300,1,0.15)", "#N/A"],
    ["_xlfngnumeric.AMORLINC(A1,DATE(2024,1,1),DATE(2024,12,31),300,1,0.15,0)", 360]
  ] as const;
  const sheet = utils.aoa_to_sheet([[2400, "cost", true]]);
  for (const [row, [f]] of cases.entries()) {
    sheet[`D${row + 1}`] = { t: "n", f };
    sheet[`E${row + 1}`] = { t: "n", f: `_xlfn.IFNA(D${row + 1},-1)` };
  }
  sheet["!ref"] = `A1:E${cases.length}`;
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Depreciation");
  const book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const saved = read(output, { xlfn: true }).Sheets.Depreciation!;
  for (const address of ["A1", "B1", "C1"]) {
    expect(saved[address]).toMatchObject({ t: sheet[address]!.t, v: sheet[address]!.v });
  }
  for (const [row, [f, expected]] of cases.entries()) {
    expect(saved[`D${row + 1}`], f).toMatchObject(typeof expected === "number"
      ? { f, t: "n", v: expected } : { f, t: "e", w: expected });
    expect(saved[`E${row + 1}`]).toMatchObject({ f: `IFNA(D${row + 1},-1)`, t: "n", v: typeof expected === "number" ? expected : -1 });
  }
});
