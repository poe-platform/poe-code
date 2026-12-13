import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import { createEngine } from "../index.js";

it("replaces broken loan caches while retaining live XLSX formulas through public conversion", async () => {
  const formulas = [
    "CUMPRINC(7,36,8000,1,36,0)", "CUMIPMT(7,36,8000,1,36,0)",
    "CUMPRINC(7,36,8000,1,36,1)", "CUMIPMT(7,36,8000,1,36,1)",
    "CUMPRINC(7,36,8000,3,10,1)"
  ];
  const expected = [-8000, -2008000, -8000, -244000, -3.3087222529968844e-21];
  const source = utils.book_new();
  utils.book_append_sheet(source, utils.aoa_to_sheet(formulas.map(f => [{ t: "n", f, v: 1e22 }])), "Loan");
  const engine = createEngine({ codecs: [{
    id: "xlsx", description: "XLSX", extensions: ["xlsx"], probeContent: () => true,
    read: readXlsx, write: createXlsxWriter("2008")
  }] });
  try {
    const chunks: Uint8Array[] = [];
    const result = await engine.convert({
      input: { kind: "stream", source: [write(source, { type: "buffer", bookType: "xlsx" })], filename: "loan.xlsx" },
      destination: { kind: "stream", sink: { async write(bytes) { chunks.push(bytes); } } },
      exportType: "xlsx", recalc: true
    }, { signal: new AbortController().signal });
    expect(result.exitCode).toBe(0);
    const saved = read(Buffer.concat(chunks)).Sheets.Loan!;
    formulas.forEach((formula, row) => {
      const cell = saved[`A${row + 1}`]!;
      expect(cell).toMatchObject({ t: "n", f: formula });
      expect(cell.v).toBeTypeOf("number");
      if (typeof cell.v === "number") expect(Math.abs((cell.v - expected[row]!) / expected[row]!)).toBeLessThan(2e-14);
    });
  } finally { await engine.dispose(); }
});
