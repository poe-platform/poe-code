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

it("recalculates cache-free XLSX binomial boundaries, dependent formulas and repeated saves", async () => {
  const cases = [
    [1, 0, 1 / 2, 1], [12, 6, 2510 / 4096, 3302 / 4096],
    [16, 7, 26333 / 65536, 39203 / 65536],
    [20, 0, 1 / 1048576, 21 / 1048576],
    [20, 19, 1048575 / 1048576, 1]
  ] as const;
  const probes = cases.flatMap(([n, k, alpha, nextCdf]) => [-1, 0, 1].map(direction =>
    ({ n, alpha: alpha + direction * 2 ** -24, quantile: direction > 0 ? k + 1 : k, cdf: direction > 0 ? nextCdf : alpha })));
  const inputFormulas = utils.aoa_to_sheet(probes.map(({ n, alpha }) => [n, alpha]));
  for (let row = 1; row <= probes.length; row++) {
    inputFormulas[`C${row}`] = { t: "n", f: `_xlfn.BINOM.INV(A${row},0.5,B${row})` };
    inputFormulas[`D${row}`] = { t: "n", f: `CRITBINOM(A${row},0.5,B${row})` };
    inputFormulas[`E${row}`] = { t: "n", f: `_xlfn.BINOM.DIST(C${row},A${row},0.5,TRUE)` };
    inputFormulas[`F${row}`] = { t: "n", f: `_xlfn.BINOM.DIST(D${row},A${row},0.5,TRUE)` };
  }
  inputFormulas["!ref"] = `A1:F${probes.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, inputFormulas, "S");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx" })), original = input.slice();
  let bytes = input;
  for (let pass = 0; pass < 2; pass++) {
    const reopened = await readXlsx(bytes, context), before = structuredClone(reopened);
    if (pass === 0) {
      const formulas = reopened.sheets[0]!.cells.filter(cell => cell.formula);
      expect(formulas).toHaveLength(probes.length * 4);
      for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
    }
    bytes = await createXlsxWriter("2008")(recalculateWorkbook(reopened, context, true), [], context);
    expect(reopened).toEqual(before);
    const saved = read(bytes, { xlfn: true }).Sheets.S!;
    for (const [index, { n, alpha, quantile, cdf }] of probes.entries()) {
      const row = index + 1;
      expect(saved[`A${row}`]).toMatchObject({ t: "n", v: n });
      expect(saved[`B${row}`]).toMatchObject({ t: "n", v: alpha });
      for (const column of ["C", "D", "E", "F"]) {
        const address = `${column}${row}`;
        expect(saved[address]).toMatchObject({ t: "n", f: inputFormulas[address]!.f });
        if (column === "C" || column === "D") expect(saved[address]!.v).toBe(quantile);
        else expect(saved[address]!.v).toBeCloseTo(cdf, 14);
      }
    }
  }
  expect(input).toEqual(original);
});
