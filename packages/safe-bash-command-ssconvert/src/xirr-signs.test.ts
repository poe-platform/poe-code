import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/FINANCIAL/XNPV.xlsx, Sheet1!Q6:R6.
it.each([
  ["./fixtures/xirr-signs.xlsx", [
    ["Q2", "XNPV(O2,A2:F2,H2:M2)", 34.48512673025214],
    ["R2", "XIRR(A2:F2,H2:M2)", "#NUM!"],
    ["Q4", "XNPV(0.1,A4:B4,H4:I4)", 0],
    ["R4", "XIRR(A4:B4,H4:I4)", 0.1]
  ]],
  ["../../spreadsheet-engine/src/formulas/fixtures/xirr-no-root.xlsx", [
    ["H2", "XIRR(B2:C2,E2:F2)", "#NUM!"],
    ["H3", "XIRR(B3:D3,E3:G3)", "#NUM!"],
    ["H4", "XIRR(B4:D4,E4:G4)", "#NUM!"],
    ["H5", "XIRR(B5:C5,E5:F5)", 0.1],
    ["H6", "XIRR(B6:C6,E6:F6)", -0.01],
    ["H7", "XIRR(B7:C7,E7:F7)", "#NUM!"],
    ["H8", "XIRR(B8:C8,E8:F8)", "#NUM!"]
  ]]
] as const)("recalculates XIRR errors and valid cashflows through ssconvert in %s", async (fixture, expectedCells) => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 10000 }
  };
  const input = new Uint8Array(await readFile(new URL(fixture, import.meta.url)));
  const original = await readXlsx(input, context);
  const formulas = original.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(expectedCells.length);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", input);
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--recalc", "input.xlsx", "result.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    expect(errors).toEqual([]);
    const bytes = await readFuseFile(fs, "/result.xlsx");
    const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
    const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
    for (const [address, formula, expected] of expectedCells) {
      const cell = cells.find(node => node.attributes.some(attribute => attribute.localName === "r" && attribute.value === address))!;
      expect(cell.children.find(node => node.localName === "f")!.text).toBe(formula);
      const cache = cell.children.find(node => node.localName === "v")!.text;
      if (typeof expected === "number") expect(Number(cache)).toBeCloseTo(expected, 10);
      else {
        expect(cache).toBe(expected);
        expect(cell.attributes).toContainEqual(expect.objectContaining({ localName: "t", value: "e" }));
      }
    }
    const saved = await readXlsx(bytes, context);
    for (const cell of original.sheets[0]!.cells.filter(cell => !cell.formula)) {
      expect(saved.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column)?.value).toEqual(cell.value);
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
