import { read, utils, write } from "@e965/xlsx";
import { afterEach, expect, it, vi } from "vitest";
import * as parser from "@poe-code/spreadsheet-engine/formulas/parser";
import { createEngine } from "./index.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { defaultSsconvertLimits } from "./engine.js";

afterEach(() => vi.restoreAllMocks());

it("keeps published-engine parser work independent of XLSX array size", async () => {
  const parse = vi.spyOn(parser, "parseExpression");
  const counts: number[] = [];
  for (const rows of [1, 64]) {
    parse.mockClear();
    const source = utils.book_new(), sheet = utils.aoa_to_sheet([[999]]);
    const range = `A1:D${rows}`;
    const formula = `_xlfn.MAKEARRAY(${rows},4,_xlfn.LAMBDA(_xlpm.r,_xlpm.c,_xlpm.r*100+_xlpm.c))`;
    utils.sheet_set_array_formula(sheet, range, formula);
    utils.book_append_sheet(source, sheet, "S");
    const input: Uint8Array = write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false });
    const chunks: Uint8Array[] = [];
    const engine = createEngine({ codecs: [], formats: [xlsxFormat], limits: defaultSsconvertLimits,
      environment: { env: {}, locale: "C", timezone: "UTC" } });
    try {
      const result = await engine.convert({
        input: { kind: "stream", filename: "input.xlsx", source: [input] }, recalc: true,
        exportType: "Gnumeric_Excel:xlsx",
        destination: { kind: "stream", sink: { async write(bytes) { chunks.push(new Uint8Array(bytes)); } } }
      }, { signal: new AbortController().signal });
      expect(result.exitCode).toBe(0);
      expect(result.diagnostics).toEqual([]);
      const saved = read(Buffer.concat(chunks), { xlfn: true }).Sheets.S!;
      expect(saved.A1).toMatchObject({ f: formula, F: range });
      expect(Object.values(saved).filter(cell => cell.f)).toHaveLength(1);
      for (let row = 0; row < rows; row++) for (let column = 0; column < 4; column++)
        expect(saved[utils.encode_cell({ r: row, c: column })]).toMatchObject({
          t: "n", v: (row + 1) * 100 + column + 1, F: range
        });
      counts.push(parse.mock.calls.length);
    } finally { await engine.dispose(); }
  }
  expect(counts[0]).toBeGreaterThan(0);
  expect(counts[1]).toBe(counts[0]);
});
