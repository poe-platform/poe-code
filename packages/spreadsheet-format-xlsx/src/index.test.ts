import { read } from "@e965/xlsx";
import { expect, it } from "vitest";
import { createEngine, type Codec } from "@poe-code/spreadsheet-engine";
import { xlsxFormat } from "./index.js";

it("uses the shared XLSX implementation for format registration", () => {
  const reader = xlsxFormat.services.find(service => service.direction === "read");
  expect(reader?.read).toBeTypeOf("function");
  expect(reader?.probeContent).toBeTypeOf("function");
  expect(reader?.readSource).toBeTypeOf("function");
  expect(reader?.probeSource).toBeTypeOf("function");
  expect(reader?.replaceText).toBeTypeOf("function");
});

it.each(["buffered", "range"])("composes xlsx read/write with %s input", async (mode) => {
  const fixture: Codec = { id: "fixture", description: "owned workbook", extensions: [],
    async read() { return { sheets: [{ id: "s", name: "Data", cells: [
      { row: 0, column: 0, value: { kind: "string", value: "Label" } },
      { row: 1, column: 0, value: { kind: "number", value: 42 } }
    ] }] }; }
  };
  const engine = createEngine({ formats: [xlsxFormat], codecs: [fixture] });
  const operation = { signal: new AbortController().signal };
  const output: Uint8Array[] = [];
  try {
    const book = await engine.readWorkbook({ kind: "stream", source: [] }, { importType: "fixture" }, operation);
    await engine.writeWorkbook(book, { kind: "stream", sink: { async write(bytes) { output.push(bytes); } } },
      { exportType: "Gnumeric_Excel:xlsx2" }, operation);
    const bytes = output[0]!;
    const roundtrip = await engine.readWorkbook(mode === "buffered" ? { kind: "stream", filename: "book.xlsx", source: output } : {
      kind: "range", filename: "book.xlsx", source: { size: bytes.length, async read(position, maximum) {
        return bytes.subarray(position, position + Math.min(maximum, 37));
      } }
    }, {}, operation);
    expect(roundtrip.sheets[0]!.cells.find(cell => cell.row === 0 && cell.column === 0)?.value).toEqual({ kind: "string", value: "Label" });
    expect(roundtrip.sheets[0]!.cells.find(cell => cell.row === 1 && cell.column === 0)?.value).toMatchObject({ kind: "number", value: 42 });
  } finally { await engine.dispose(); }
});

it("recalculates AGGREGATE invoice payments while ignoring pending prices", async () => {
  const { readFile } = await import("node:fs/promises");
  const bytes = await readFile(new URL("./fixtures/aggregate-payments.xlsx", import.meta.url));
  const engine = createEngine({ formats: [xlsxFormat] });
  const operation = { signal: new AbortController().signal };
  const output: Uint8Array[] = [];
  try {
    await engine.convert({
      input: { kind: "stream", filename: "payments.xlsx", source: [bytes] },
      destination: { kind: "stream", sink: { async write(bytes) { output.push(bytes); } } },
      exportType: "Gnumeric_Excel:xlsx2", recalc: true
    }, operation);
    const book = await engine.readWorkbook({ kind: "stream", filename: "saved.xlsx", source: output }, {}, operation);
    const run = book.sheets.find(sheet => sheet.name === "Run")!;
    for (let row = 0; row < 3; row++) {
      expect(run.cells.find(cell => cell.row === row && cell.column === 1)?.value).toMatchObject({ kind: "number", value: 650 });
    }
  } finally { await engine.dispose(); }
});

it("exports native IF, INDEX and OFFSET through the installed XLSX writer", async () => {
  const formulas = ["IF(A1,A2,A3)", "INDEX(A1:A3,2)", "OFFSET(A1,2,0)"];
  const fixture: Codec = { id: "fixture", description: "native formulas", extensions: [],
    async read() { return { sheets: [{ id: "s", name: "Data", cells: [
      ...[10, 20, 30].map((value, row) => ({ row, column: 0, value: { kind: "number" as const, value } })),
      ...formulas.map((formula, row) => ({ row, column: 1, formula: "=" + formula, value: { kind: "blank" as const } }))
    ] }] }; }
  };
  const engine = createEngine({ formats: [xlsxFormat], codecs: [fixture] });
  const output: Uint8Array[] = [];
  try {
    await engine.convert({
      input: { kind: "stream", source: [] }, importType: "fixture",
      destination: { kind: "stream", sink: { async write(bytes) { output.push(bytes); } } },
      exportType: "Gnumeric_Excel:xlsx2", recalc: true
    }, { signal: new AbortController().signal });
    const sheet = read(Buffer.concat(output), { xlfn: true }).Sheets.Data!;
    for (const [row, formula] of formulas.entries())
      expect(sheet[`B${row + 1}`]).toMatchObject({ f: formula, t: "n", v: [20, 20, 30][row] });
  } finally { await engine.dispose(); }
});
