import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import { createEngine } from "../engine.js";

// native-range.xlsx was saved by Gnumeric 1.12.56 after --set 'A1:B2==ROW()+COLUMN()'.
// Its covered formulas and cached values provide an independent import control.
const native = new Uint8Array(readFileSync(new URL("./fixtures/merged-formulas/native-range.xlsx", import.meta.url)));

it.each([
  { label: "covered", update: "B2==9", expected: [5, undefined, undefined, 9, 14, 2, 9], formulas: [undefined, undefined, undefined, "9"] },
  { label: "rectangle", update: "A1:B2==ROW()+COLUMN()", expected: [2, 3, 3, 4, 12, 4, 4], formulas: Array(4).fill("ROW()+COLUMN()") }
])("retains $label formulas, dependent totals and merge topology across XLSX recalculation", async ({ update, expected, formulas }) => {
  const source = utils.book_new(), sheet = utils.aoa_to_sheet([[5]]);
  for (const [address, formula] of [["C1", "SUM(A1:B2)"], ["D1", "COUNTA(A1:B2)"], ["E1", "SUM(B2)"]]) sheet[address!] = { t: "n", f: formula! };
  sheet["!ref"] = "A1:E2";
  utils.book_append_sheet(source, sheet, "Sheet1");
  const engine = createEngine({ codecs: [{ id: "xlsx", description: "XLSX", extensions: ["xlsx"], read: readXlsx, write: createXlsxWriter("2008") }] });
  try {
    // The paired packages differ only by the merge element in worksheet XML.
    for (const merged of [false, true]) {
      sheet["!merges"] = merged ? [{ s: { r: 0, c: 0 }, e: { r: 1, c: 1 } }] : [];
      let bytes = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
      for (const updates of [[update], []]) {
        const before = createHash("sha256").update(bytes).digest("hex"), chunks: Uint8Array[] = [];
        await engine.convert({ input: { kind: "stream", source: [bytes], filename: "input.xlsx" },
          destination: { kind: "stream", sink: { async write(chunk) { chunks.push(chunk); } } },
          importType: "xlsx", exportType: "xlsx", recalc: true, updateExpressions: updates
        }, { signal: new AbortController().signal });
        expect(createHash("sha256").update(bytes).digest("hex")).toBe(before);
        bytes = new Uint8Array(Buffer.concat(chunks));
        const result = read(bytes).Sheets.Sheet1!;
        expect(["A1", "B1", "A2", "B2", "C1", "D1", "E1"].map(address => result[address]?.v)).toEqual(expected);
        expect(["A1", "B1", "A2", "B2"].map(address => result[address]?.f)).toEqual(Array.from({ length: 4 }, (_, index) => formulas[index]));
        expect(["C1", "D1", "E1"].map(address => result[address]?.f)).toEqual(["SUM(A1:B2)", "COUNTA(A1:B2)", "SUM(B2)"]);
        expect(result["!merges"] ?? []).toEqual(sheet["!merges"]);
      }
    }
  } finally { await engine.dispose(); }
});

it("imports native covered formulas and clears them on a later anchor replacement", async () => {
  const engine = createEngine({ codecs: [{ id: "xlsx", description: "XLSX", extensions: ["xlsx"], read: readXlsx, write: createXlsxWriter("2008") }] });
  let bytes = native;
  try {
    for (const updates of [[], [], ["A1=11"]]) {
      const before = createHash("sha256").update(bytes).digest("hex"), chunks: Uint8Array[] = [];
      await engine.convert({ input: { kind: "stream", source: [bytes], filename: "native.xlsx" },
        destination: { kind: "stream", sink: { async write(chunk) { chunks.push(chunk); } } },
        importType: "xlsx", exportType: "xlsx", recalc: true, updateExpressions: updates
      }, { signal: new AbortController().signal });
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(before);
      bytes = Buffer.concat(chunks);
      const result = read(bytes), sheet = result.Sheets[result.SheetNames[0]!]!;
      expect(["A1", "B1", "A2", "B2", "C1", "D1", "E1"].map(address => sheet[address]?.v))
        .toEqual(updates.length ? [11, undefined, undefined, undefined, 11, 1, 0] : [2, 3, 3, 4, 12, 4, 4]);
      expect(["A1", "B1", "A2", "B2"].map(address => sheet[address]?.f))
        .toEqual(Array(4).fill(updates.length ? undefined : "ROW()+COLUMN()"));
      expect(sheet["!merges"]).toEqual([{ s: { r: 0, c: 0 }, e: { r: 1, c: 1 } }]);
    }
  } finally { await engine.dispose(); }
});
