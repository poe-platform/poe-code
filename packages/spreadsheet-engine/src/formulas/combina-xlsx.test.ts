import { readFileSync } from "node:fs";
import { read } from "@e965/xlsx";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};
const fixtures = new URL("./fixtures/combina-xlsx/", import.meta.url);

it("retains cache-free original and one-token repair controls with recorded external results", async () => {
  // LibreOffice 24.2.7.2, recorded 2026-12-15. These are not Excel execution results.
  // Gnumeric also emitted the failing bare spelling, so it is not a positive oracle.
  for (const name of ["original", "bare", "repaired"]) {
    const bytes = readFileSync(new URL(`${name}.xlsx`, fixtures));
    const book = await readXlsx(bytes, context);
    const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
    expect(formulas).toHaveLength(2);
    for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
    const input = read(bytes, { xlfn: true, sheetStubs: true }).Sheets.Generated!;
    expect(input.C1).toMatchObject({ f: `${name === "bare" ? "" : "_xlfn."}COMBINA(A1,B1)` });
    expect(input.D1).toMatchObject({ f: "COMBIN(A1,B1)" });
    const output = read(readFileSync(new URL(`${name}-libreoffice.xlsx`, fixtures)), { xlfn: true }).Sheets.Generated!;
    expect(output.C1).toMatchObject(name === "bare"
      ? { t: "e", v: 29 }
      : { f: "_xlfn.COMBINA(A1,B1)", t: "n", v: 6 });
    expect(output.D1).toMatchObject({ f: "COMBIN(A1,B1)", t: "n", v: 3 });
  }
  const bare = readZipArchiveEntries(readFileSync(new URL("bare.xlsx", fixtures)));
  const repaired = readZipArchiveEntries(readFileSync(new URL("repaired.xlsx", fixtures)));
  expect([...repaired.keys()]).toEqual([...bare.keys()]);
  for (const [name, bytes] of bare) {
    if (name === "xl/worksheets/sheet1.xml") {
      expect(new TextDecoder().decode(repaired.get(name))).toBe(
        new TextDecoder().decode(bytes).replace(">COMBINA(", ">_xlfn.COMBINA(")
      );
    } else expect(repaired.get(name), name).toEqual(bytes);
  }
});

it.each(["imported", "authored"])("exports %s COMBINA with the external-consumer name and unchanged COMBIN", async origin => {
  let book: Workbook = origin === "imported"
    ? await readXlsx(readFileSync(new URL("original.xlsx", fixtures)), context)
    : { sheets: [{ id: "s", name: "Generated", cells: [
      { row: 0, column: 0, value: { kind: "number", value: 3 } },
      { row: 0, column: 1, value: { kind: "number", value: 2 } },
      { row: 0, column: 2, formula: "=COMBINA(A1,B1)", value: { kind: "blank" } },
      { row: 0, column: 3, formula: "=COMBIN(A1,B1)", value: { kind: "blank" } }
    ] }] };
  const external = read(readFileSync(new URL("original-libreoffice.xlsx", fixtures)), { xlfn: true }).Sheets.Generated!;
  for (let pass = 0; pass < 2; pass++) {
    const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    // Keep xlfn enabled: the default reader hides a missing prefix despite correct caches.
    const saved = read(output, { xlfn: true }).Sheets.Generated!;
    for (const address of ["A1", "B1", "C1", "D1"]) {
      const { f, t, v } = external[address]!;
      expect(saved[address], address).toMatchObject({ ...(f ? { f } : {}), t, v });
    }
    book = await readXlsx(output, context);
  }
});
