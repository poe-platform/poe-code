import { createHash } from "node:crypto";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import { createEngine } from "../engine.js";

it("retains legacy error entry, dependent results and formulas through XLSX recalculation and recovery", async () => {
  // Recorded Gnumeric 1.12.56 C-locale --set results; error numbers are OOXML codes.
  const errors = [
    ["#NULL!", 0], ["#DIV/0!", 7], ["#VALUE!", 15], ["#REF!", 23],
    ["#NAME?", 29], ["#NUM!", 36], ["#N/A", 42]
  ] as const;
  const source = utils.book_new();
  const sheet = utils.aoa_to_sheet(Array.from({ length: 10 }, () => [5]));
  const formulas = new Map<string, string>();
  for (let row = 1; row <= 10; row++) {
    for (const [column, formula] of [
      ["B", `TYPE(A${row})`], ["C", `ISERROR(A${row})`], ["D", `IFERROR(A${row},17)`],
      ["E", `A${row}&"!"`], ["F", `COUNT(A${row})`], ["G", `SUM(A${row},1)`]
    ] as const) {
      const address = `${column}${row}`;
      sheet[address] = { t: "n", f: formula };
      formulas.set(address, formula);
    }
  }
  sheet.A9!.z = "@";
  sheet["!ref"] = "A1:G10";
  utils.book_append_sheet(source, sheet, "Errors");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const originalHash = createHash("sha256").update(input).digest("hex");
  const engine = createEngine({ codecs: [{ id: "xlsx", description: "XLSX", extensions: ["xlsx"],
    read: readXlsx, write: createXlsxWriter("2008") }] });
  let bytes = input;
  try {
    for (const phase of ["entered", "repeated", "recovered"]) {
      const before = createHash("sha256").update(bytes).digest("hex");
      const chunks: Uint8Array[] = [];
      await engine.convert({ input: { kind: "stream", source: [bytes], filename: "input.xlsx" },
        destination: { kind: "stream", sink: { async write(chunk) { chunks.push(chunk); } } },
        importType: "xlsx", exportType: "xlsx", recalc: true,
        updateExpressions: phase === "entered"
          ? [...errors.map(([text], row) => `A${row + 1}=${text}`), "A8='#N/A", "A9=#DIV/0!", "A10==NA()"]
          : phase === "recovered" ? ["A1=5"] : []
      }, { signal: new AbortController().signal });
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(before);
      bytes = Buffer.concat(chunks);
      const output = read(bytes, { cellNF: true }).Sheets.Errors!;
      for (let row = 1; row <= 10; row++) {
        const recovered = phase === "recovered" && row === 1;
        const literal = row === 8 || row === 9;
        const code = errors[row - 1]?.[1] ?? 42;
        const text = row === 8 ? "#N/A" : "#DIV/0!";
        const expected = recovered
          ? [["n", 5], ["n", 1], ["b", false], ["n", 5], ["s", "5!"], ["n", 1], ["n", 6]]
          : literal
            ? [["s", text], ["n", 2], ["b", false], ["s", text], ["s", text + "!"], ["n", 0], ["n", 1]]
            : [["e", code], ["n", 16], ["b", true], ["n", 17], ["e", code], ["n", 0], ["e", code]];
        expect(["A", "B", "C", "D", "E", "F", "G"].map(column => {
          const cell = output[`${column}${row}`]!;
          return [cell.t, cell.v];
        }), `${phase} row ${row}`).toEqual(expected);
      }
      for (const [address, formula] of formulas) expect(output[address]!.f, `${phase} ${address}`).toBe(formula);
      expect(output.A10!.f).toBe("NA()");
      expect(output.A9!.z).toBe("@");
      expect(createHash("sha256").update(input).digest("hex")).toBe(originalHash);
    }
  } finally { await engine.dispose(); }
});
