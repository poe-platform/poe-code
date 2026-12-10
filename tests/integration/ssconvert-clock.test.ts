import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell, optionalCommands, ssconvertCommands } from "../../packages/safe-bash/src/core.js";
import { createXlsxWriter, readXlsx, type CapabilityContext } from "../../packages/safe-bash-command-ssconvert/src/index.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 10000 },
  own() {}
};
afterEach(() => vi.restoreAllMocks());

it.each(["optional", "plugin", "explicit"] as const)("uses the %s command clock for volatile formulas and year-less dates", async mode => {
  vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2025, 5, 15, 12));
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(mode === "optional"
    ? optionalCommands({ profile: "full" })
    : ssconvertCommands(mode === "explicit" ? { clock: { now: () => Date.UTC(2024, 0, 1, 6) } } : {}));
  const expectedYear = mode === "explicit" ? 2024 : 2025;
  const expectedHour = mode === "explicit" ? 6 : 12;
  const input = await createXlsxWriter("2006")({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: "=YEAR(TODAY())", value: { kind: "number", value: 0 } },
    { row: 0, column: 1, formula: "=HOUR(NOW())", value: { kind: "number", value: 0 } }
  ] }] }, [], context);
  await writeFuseFile(fs, "/today.xlsx", input);
  await writeFuseFile(fs, "/yearless.csv", new TextEncoder().encode("when,qty\n1/2,5\n"));
  try {
    for (const recalc of ["", "--recalc"]) {
      const result = await shell.exec(`ssconvert ${recalc} /today.xlsx /today.csv`);
      expect(result.stderr).toBe("");
      expect(result.exitCode).toBe(0);
      expect(new TextDecoder().decode(await readFuseFile(fs, "/today.csv"))).toBe(`${expectedYear},${expectedHour}\n`);
    }
    const result = await shell.exec("ssconvert /yearless.csv /yearless.xlsx");
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const workbook = await readXlsx(await readFuseFile(fs, "/yearless.xlsx"), context);
    const serial = (Date.UTC(expectedYear, 0, 2) - Date.UTC(1899, 11, 30)) / 86400000;
    expect(workbook.sheets[0]!.cells.find(cell => cell.row === 1 && cell.column === 0)?.value)
      .toEqual({ kind: "number", value: serial });
    expect(await readFuseFile(fs, "/today.xlsx")).toEqual(input);
  } finally { await shell.dispose(); }
});
