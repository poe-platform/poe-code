import { read, utils, write } from "@e965/xlsx";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { csvFormat } from "@poe-code/spreadsheet-format-csv";
import { expect, it } from "vitest";
import { xlsxFormat } from "./index.js";

it.each(["csv", "xlsx"])("exports interoperable DATE from %s through the installed dependencies", async format => {
  const engine = createEngine({ formats: [csvFormat, xlsxFormat] });
  const operation = { signal: new AbortController().signal };
  const original = utils.book_new();
  const sheet = utils.aoa_to_sheet([["year", "date", "next"], [2024]]);
  sheet.B2 = { t: "n", f: "DATE(A2,2,29)" };
  sheet.C2 = { t: "n", f: "B2+1" };
  sheet["!ref"] = "A1:C2";
  utils.book_append_sheet(original, sheet, "Dates");
  let filename = `dates.${format}`;
  let source: Uint8Array[] = [format === "xlsx"
    ? write(original, { type: "buffer", bookType: "xlsx" })
    : new TextEncoder().encode('"year","date","next"\n"2024","=DATE(A2,2,29)","=B2+1"\n')];
  try {
    // Excel serials for Gregorian 2024-02-29 and the 2023-03-01 rollover.
    for (const [year, serial] of [[2024, 45351], [2023, 44986]] as const) {
      for (let pass = 0; pass < 2; pass++) {
        const output: Uint8Array[] = [];
        await engine.convert({
          input: { kind: "stream", filename, source },
          destination: { kind: "stream", sink: { async write(bytes) { output.push(bytes); } } },
          exportType: "Gnumeric_Excel:xlsx2", recalc: true, updateExpressions: [`A2=${year}`]
        }, operation);
        const saved = read(Buffer.concat(output), { xlfn: true });
        const cells = saved.Sheets[saved.SheetNames[0]!]!;
        expect(cells.A2).toMatchObject({ t: "n", v: year });
        expect(cells.B2).toMatchObject({ t: "n", f: "DATE(A2,2,29)", v: serial });
        expect(cells.C2).toMatchObject({ t: "n", f: "B2+1", v: serial + 1 });
        cells.B2 = { t: "n", f: cells.B2!.f! };
        cells.C2 = { t: "n", f: cells.C2!.f! };
        filename = "dates.xlsx";
        source = [write(saved, { type: "buffer", bookType: "xlsx" })];
        const uncached = await engine.readWorkbook({ kind: "stream", filename, source }, {}, operation);
        expect(uncached.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
          .toEqual([{ kind: "blank" }, { kind: "blank" }]);
      }
    }
  } finally { await engine.dispose(); }
});
