import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx, probeXlsx } from "@poe-code/xlsx-ast";
import { odsFormat } from "@poe-code/spreadsheet-format-ods";
import { expect, it } from "vitest";
import { createEngine, defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./updates/recalculation.js";

// Recorded Gnumeric 1.12.61 range-entry results. The +0 coerces valid blanks
// in both dialects; overflowing copies must retain a live #REF! expression.
const cases = [
  ["row overflow", "A1048576", ["A1048576", "B1048576", "#REF!", "#REF!"], [0, 0, -99, -99]],
  ["column overflow", "XFD1", ["XFD1", "#REF!", "XFD2", "#REF!"], [0, -99, 0, -99]],
  ["absolute row", "$A$1048576", Array(4).fill("$A$1048576"), [0, 0, 0, 0]],
  ["absolute column", "$XFD$1", Array(4).fill("$XFD$1"), [0, 0, 0, 0]],
  ["within rows", "A1048575", ["A1048575", "B1048575", "A1048576", "B1048576"], [0, 0, 0, 0]],
  ["within columns", "XFC1", ["XFC1", "XFD1", "XFC2", "XFD2"], [0, 0, 0, 0]]
] as const;
const addresses = ["F2", "G2", "F3", "G3", "H2"];

it.each(cases)("preserves %s formulas and results through edits, refills and XLSX/ODS", async (_name, reference, references, values) => {
  const source = utils.book_new();
  const report = utils.aoa_to_sheet([]);
  report.H2 = { t: "n", f: "SUM(F2:G3)" };
  report["!ref"] = "F2:H3";
  utils.book_append_sheet(source, report, "Report");
  utils.book_append_sheet(source, utils.aoa_to_sheet([[100, 1000]]), "Input Data");
  const original = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const engine = createEngine({ formats: [odsFormat], codecs: [{ id: "xlsx", description: "XLSX", extensions: ["xlsx"],
    read: readXlsx, probeContent: probeXlsx, write: createXlsxWriter("2008") }] });
  const operation = { signal: new AbortController().signal };
  const formula = (ref: string) => `IFERROR(${ref === "#REF!" ? ref : `'Input Data'!${ref}`}+0,-99)`;
  const fill = `Report!F2:G3==${formula(reference)}`;
  try {
    for (const exportType of ["xlsx", "Gnumeric_OpenCalc:odf"]) {
      let bytes = original, filename = "input.xlsx";
      for (const [stage, updateExpressions] of [[fill], ["'Input Data'!A1=200"], ["Report!F3=7"], [fill]].entries()) {
        const chunks: Uint8Array[] = [];
        const result = await engine.convert({ input: { kind: "stream", source: [bytes], filename }, exportType,
          updateExpressions, destination: { kind: "stream", sink: { async write(chunk) { chunks.push(chunk.slice()); } } }
        }, operation);
        expect(result.exitCode).toBe(0);
        bytes = Buffer.concat(chunks);
        filename = exportType === "xlsx" ? "output.xlsx" : "output.ods";
        const expectedValues: number[] = [...values];
        if (stage === 2) expectedValues[2] = 7;
        const expected = [...expectedValues, expectedValues.reduce((sum, value) => sum + value, 0)];
        const expectedFormulas: (string | undefined)[] = [...references.map(ref =>
          exportType === "xlsx" || ref === "#REF!" ? formula(ref) : `IFERROR(['Input Data'.${ref}]+0,-99)`), "SUM(F2:G3)"];
        if (stage === 2) expectedFormulas[2] = undefined;
        // Independent file reader checks serialized formulas, including the column
        // overflow case whose old cached values already happened to be correct.
        const saved = read(bytes).Sheets.Report!;
        expect(addresses.map(address => saved[address]?.v)).toEqual(expected);
        expect(addresses.map(address => saved[address]?.f)).toEqual(expectedFormulas);
        const reopened = await engine.readWorkbook({ kind: "stream", source: [bytes], filename }, {}, operation);
        const recalculated = recalculateWorkbook(reopened, { ...operation, own() {}, limits: defaultSsconvertLimits,
          environment: { env: {}, locale: "C", timezone: "UTC" } }, true);
        const cells = recalculated.sheets.find(sheet => sheet.name === "Report")!.cells;
        expect(addresses.map(address => {
          const { r, c } = utils.decode_cell(address);
          return cells.find(cell => cell.row === r && cell.column === c)?.value;
        })).toEqual(expected.map(value => ({ kind: "number", value })));
      }
    }
  } finally { await engine.dispose(); }
});
