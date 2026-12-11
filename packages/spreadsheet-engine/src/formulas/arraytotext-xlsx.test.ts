import { readFile } from "node:fs/promises";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("recalculates Excel ARRAYTOTEXT caches and preserves types, constants and live formulas through cache-free reimport", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const reference = read(await readFile(new URL("./fixtures/arraytotext-excel.xlsx", import.meta.url)), { xlfn: true });
  const original = structuredClone(reference.Sheets.Sheet1!);
  const reduced = utils.aoa_to_sheet([[null, null, null, 12, 0.1],
    [null, null, null, 12.56, false], [null, null, null, -34.67, true]]);
  reduced.E1!.z = "0.00%";
  reduced.D4 = { t: "n", f: "1/0" };
  const expected = {
    A1: { t: "s", v: "12, 0.1, 12.56, FALSE, -34.67, TRUE, #DIV/0!, ", f: "_xlfn.ARRAYTOTEXT(D1:E4,0)" },
    A2: { t: "s", v: "{12,0.1;12.56,FALSE;-34.67,TRUE;#DIV/0!,}", f: "_xlfn.ARRAYTOTEXT(D1:E4,1)" },
    A3: { t: "e", v: 15, f: "_xlfn.ARRAYTOTEXT(D1:E4,2)" },
    A4: { t: "e", v: 15, f: "_xlfn.ARRAYTOTEXT(D1:E4,-1)" },
    A5: { t: "b", v: true, f: "ISTEXT(A1)" },
    A6: { t: "n", v: 24, f: "D1*2" }
  } as const;
  Object.assign(reduced, expected);
  reduced["!ref"] = "A1:E6";
  utils.book_append_sheet(reference, reduced, "Reduced");

  let book = reference;
  for (let pass = 0; pass < 2; pass++) {
    for (const sheet of Object.values(book.Sheets)) for (const [address, cell] of Object.entries(sheet)) {
      if (!address.startsWith("!") && cell.f) sheet[address] = { t: "n", f: cell.f };
    }
    const input = new Uint8Array(write(book, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
    const imported = await readXlsx(input, context);
    for (const sheet of imported.sheets) for (const cell of sheet.cells.filter(cell => cell.formula)) {
      expect(cell.value).toEqual({ kind: "blank" });
    }
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(imported, context, true), [], context);
    book = read(bytes, { xlfn: true });
    for (const address of ["A9", "A12"]) {
      expect(book.Sheets.Sheet1![address]).toMatchObject({ t: "s", v: original[address]!.v, f: original[address]!.f });
    }
    for (const [address, value] of Object.entries(expected)) expect(book.Sheets.Reduced![address], address).toMatchObject(value);
    for (const [name, sheet] of Object.entries(read(input, { xlfn: true, sheetStubs: true }).Sheets)) {
      for (const [address, cell] of Object.entries(sheet)) {
        if (address.startsWith("!")) continue;
        if (cell.f) expect(book.Sheets[name]![address]!.f).toBe(cell.f);
        else if (cell.t !== "z") expect(book.Sheets[name]![address]).toMatchObject({ t: cell.t, v: cell.v });
      }
    }
    expect(book.Sheets.Reduced!.D4).toMatchObject({ t: "e", v: 7, f: "1/0" });
  }
});
