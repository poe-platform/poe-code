import { readFile } from "node:fs/promises";
import { read, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it("recalculates wildcard binary errors, passing controls and changed dependencies", async () => {
  const input = await readFile(new URL("./fixtures/xlookup-wildcard-binary.xlsx", import.meta.url));
  const workbook = read(input, { sheetStubs: true });
  const sheet = workbook.Sheets[workbook.SheetNames[0]!]!;
  sheet.H1 = { t: "n", v: 0, f: 'IFERROR(G1,"invalid")' };
  sheet.H2 = { t: "n", v: 0, f: "G3*2" };
  sheet["!ref"] = "A1:H6";
  for (const amount of [11, 35]) {
    sheet.B1 = { t: "n", v: amount };
    const bytes = write(workbook, { type: "buffer", bookType: "xlsx", ignoreEC: false });
    const after = read(await createXlsxWriter("2008")(
      recalculateWorkbook(await readXlsx(bytes, context), context, true), [], context
    )).Sheets[workbook.SheetNames[0]!]!;
    for (const address of ["G1", "G2"]) expect(after[address]).toMatchObject({ t: "e", v: 15 });
    for (const address of ["G3", "G4", "G5"]) expect(after[address]).toMatchObject({ t: "n", v: amount });
    expect(after.G6).toMatchObject({ t: "n", v: 22 });
    expect(after.H1).toMatchObject({ t: "s", v: "invalid" });
    expect(after.H2).toMatchObject({ t: "n", v: amount * 2 });
    for (const [address, cell] of Object.entries(sheet)) {
      if (address.startsWith("!")) continue;
      if (cell.f) expect(after[address]!.f).toBe(cell.f);
      else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
    }
  }
});
