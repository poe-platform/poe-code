import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

it("recalculates Excel negative binomial formulas and saves typed results without changing inputs", async () => {
  const context: CapabilityContext = {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 1, operations: 10000 }
  };
  const rows = [
    [5, 0, 0.5, true], [-2, 10, 0.3, true], [2, 10, 1, true],
    [2, 10, 0.5, true], [2, 10, 0, false], [2.99, 10.99, 0.5, false],
    ["2", "10", "0.5", true], [0, true, 0.5, false]
  ];
  const sheet = utils.aoa_to_sheet(rows);
  for (let row = 1; row <= rows.length; row++) {
    sheet[`E${row}`] = { t: "n", f: `_xlfn.NEGBINOM.DIST(A${row},B${row},C${row},D${row})` };
  }
  sheet.F1 = { t: "n", f: "IFERROR(E1,99)" };
  sheet.F2 = { t: "n", f: "E2+1" };
  sheet["!ref"] = "A1:F8";
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Checks");
  const input = write(source, { type: "buffer", bookType: "xlsx" });
  const imported = await readXlsx(input, context);
  for (const cell of imported.sheets[0]!.cells.filter(cell => cell.formula)) expect(cell.value).toEqual({ kind: "blank" });
  const calculated = recalculateWorkbook(imported, context, true);
  const saved = read(await createXlsxWriter("2008")(calculated, [], context)).Sheets.Checks!;
  const before = read(input).Sheets.Checks!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!")) continue;
    if (cell.f) expect(saved[address]!.f, address).toBe(cell.f);
    else expect(saved[address], address).toMatchObject({ t: cell.t, v: cell.v });
  }
  for (const row of [1, 2, 3, 5]) expect(saved[`E${row}`]).toMatchObject({ t: "e", v: 36 }); // #NUM!
  for (const [row, value] of [[4, 0.019287109375], [6, 0.013427734375], [7, 0.019287109375], [8, 0.5]] as const) {
    expect(saved[`E${row}`]).toMatchObject({ t: "n", v: expect.closeTo(value, 13) });
  }
  expect(saved.F1).toMatchObject({ t: "n", v: 99 });
  expect(saved.F2).toMatchObject({ t: "e", v: 36 });
});
