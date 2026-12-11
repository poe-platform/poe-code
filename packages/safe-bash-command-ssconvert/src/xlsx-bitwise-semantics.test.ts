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
import { defaultSsconvertLimits } from "./engine.js";
import type { CapabilityContext } from "./contracts.js";

// The reference is unmodified IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/ENGINEERING/BITs.xlsx, with Excel's cached results.
// The reduced constraints workbook adds IFERROR consumers and Gnumeric controls,
// with deliberately stale caches (999) to prove --recalc replaces them.
it.each([
  { file: "excel-bitwise-reference.xlsx", count: 164, excel: 158, gnumeric: 0, values: undefined },
  { file: "excel-bitwise-constraints.xlsx", count: 22, excel: 16, gnumeric: 5,
    values: ["#NUM!", "#NUM!", "#NUM!", "#NUM!", "#NUM!", "#NUM!", "#NUM!", "#NUM!", "#NUM!",
      1, 72, 507, 435, 0, 6, "Invalid mask", "Invalid mask", 0, 3, "#VALUE!", 12, 281474976710656] }
])("preserves formulas and cached results when recalculating $file", async ({ file, count, excel, gnumeric, values }) => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${file}`, import.meta.url)));
  const original = await readXlsx(input, context);
  const formulas = original.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(count);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", input);
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const errors: string[] = [];
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--recalc", "input.xlsx", "saved.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const bytes = await readFuseFile(fs, "/saved.xlsx");
    const saved = await readXlsx(bytes, context);
    for (const [index, cell] of formulas.entries()) {
      const expected = values?.[index];
      const value = expected === undefined ? cell.value : {
        kind: typeof expected === "number" ? "number" : expected.startsWith("#") ? "error" : "string", value: expected
      };
      expect(saved.sheets[0]!.cells.find(candidate => candidate.row === cell.row && candidate.column === cell.column), cell.formula)
        .toMatchObject({ formula: cell.formula, value, cachedResult: value, formulaDirty: false });
    }

    const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
    const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
    const savedFormulas = cells.flatMap(cell => cell.children.filter(node => node.localName === "f").map(node => node.text));
    expect(savedFormulas).toHaveLength(count);
    expect(savedFormulas.filter(formula => formula?.includes("_xlfn.BIT"))).toHaveLength(excel);
    expect(savedFormulas.filter(formula => formula?.includes("_xlfngnumeric.BIT"))).toHaveLength(gnumeric);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
