import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx, createXlsxWriter } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 1000, sheets: 10, operations: 100, workbookWork: 1000000 }
};

it("recalculates the live payment array and total, preserving inputs and Excel formula names", async () => {
  const original = new Uint8Array(await readFile(new URL("./fixtures/filter-payments.xlsx", import.meta.url)));
  const input = await readXlsx(original, context);
  expect(input.sheets[0]!.cells.filter(cell => cell.column >= 4).map(cell => cell.value))
    .toEqual([0, 0, 0].map(value => ({ kind: "number", value })));
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [];
  await writeFuseFile(fs, "/payments.xlsx", original);
  try {
    for (const [amount, expected] of [[60, [60, 25, 85]], [90, [90, 25, 115]]] as const) {
      if (amount === 90) {
        const saved = await readXlsx(await readFuseFile(fs, "/saved.xlsx"), context);
        const changed = { ...saved, sheets: saved.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
          cell.row === 1 && cell.column === 1 ? { ...cell, value: { kind: "number" as const, value: amount } } : cell) })) };
        await writeFuseFile(fs, "/payments.xlsx", await createXlsxWriter("2008")(changed, [], context));
      }
      const errors: string[] = [];
      const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
        command: "ssconvert", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--recalc", "payments.xlsx", "saved.xlsx"]), signal: context.signal,
        stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); }
      });
      expect(result.exitCode, errors.join("")).toBe(0);
      expect(errors).toEqual([]);
      const bytes = await readFuseFile(fs, "/saved.xlsx"), saved = await readXlsx(bytes, context);
      const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
      const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
      for (const [index, [address, row, column]] of ([["E2", 1, 4], ["E3", 2, 4], ["G2", 1, 6]] as const).entries()) {
        expect(saved.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)?.value)
          .toEqual({ kind: "number", value: expected[index] });
        const xml = cells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === address))!;
        expect(xml.attributes.find(attribute => attribute.localName === "t")?.value).not.toBe("e");
        expect(xml.children.find(node => node.localName === "v")!.text).toBe(String(expected[index]));
        if (address === "E2") {
          const formula = xml.children.find(node => node.localName === "f")!;
          expect(formula.text).toBe("_xlfn._xlws.FILTER(B2:B4,C2:C4=1,0)");
          expect(formula.attributes).toContainEqual(expect.objectContaining({ localName: "ref", value: "E2:E3" }));
        } else if (address === "G2") expect(xml.children.find(node => node.localName === "f")!.text).toBe("SUM(E2:E3)");
      }
      for (const cell of input.sheets[0]!.cells.filter(cell => cell.column < 3)) {
        const value = cell.row === 1 && cell.column === 1 ? { kind: "number", value: amount } : cell.value;
        expect(saved.sheets[0]!.cells.find(candidate => candidate.row === cell.row && candidate.column === cell.column)?.value).toEqual(value);
      }
    }
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});

it("recalculates Excel's FILTER comparison, union and intersection examples", async () => {
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [];
  await writeFuseFile(fs, "/input.xlsx", new Uint8Array(await readFile(new URL("./fixtures/filter-errors.xlsx", import.meta.url))));
  try {
    const errors: string[] = [];
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--recalc", "input.xlsx", "saved.xlsx"]), signal: context.signal,
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const book = await readXlsx(await readFuseFile(fs, "/saved.xlsx"), context), sheet = book.sheets[0]!;
    for (const [row, column, value] of [[0, 2, 4], [8, 4, "a"], [9, 4, "b"], [10, 4, "c"], [8, 5, "a"]] as const)
      expect(sheet.cells.find(cell => cell.row === row && cell.column === column)?.value)
        .toEqual({ kind: typeof value === "number" ? "number" : "string", value });
    expect(sheet.cells.find(cell => cell.row === 0 && cell.column === 9)?.value).toEqual({ kind: "error", value: "#VALUE!" });
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});

it.each([
  { updates: ["C3==1/0"], expected: { kind: "error", value: "#DIV/0!" } },
  { updates: ["C2=0", "C4=0"], expected: { kind: "number", value: 0 } }
])("shrinks dynamic FILTER errors and empty fallbacks to the anchor: $updates", async ({ updates, expected }) => {
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [];
  await writeFuseFile(fs, "/input.xlsx", new Uint8Array(await readFile(new URL("./fixtures/filter-payments.xlsx", import.meta.url))));
  try {
    const errors: string[] = [];
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--recalc", ...updates.flatMap(update => ["--set", update]), "input.xlsx", "saved.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const saved = await readXlsx(await readFuseFile(fs, "/saved.xlsx"), context);
    for (const column of [4, 6])
      expect(saved.sheets[0]!.cells.find(cell => cell.row === 1 && cell.column === column)?.value).toEqual(expected);
    expect(saved.sheets[0]!.cells.find(cell => cell.row === 2 && cell.column === 4))
      .toMatchObject({ value: { kind: "blank" } });
    expect(saved.sheets[0]!.cells.find(cell => cell.row === 2 && cell.column === 4)?.formulaGroup).toBeUndefined();
    expect(saved.sheets[0]!.formulaGroups?.[0]?.range)
      .toEqual({ startRow: 1, endRow: 1, startColumn: 4, endColumn: 4 });
    expect(saved.sheets[0]!.formulaGroups?.[0]?.expression).toContain("EXCEL.FILTER(");
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
