import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";

it.each([
  { file: "ceiling-precise.xlsx", names: ["CEILING.PRECISE", "ISO.CEILING"], results: [14, -7, -7, 14, -7, 0, 0.07] },
  { file: "floor-precise.xlsx", names: ["FLOOR.PRECISE"], results: [7, -14, -14, 7, -8, 0, 0.07] }
])("recalculates uncached precise rounding formulas in $file through ssconvert", async ({ file, names, results }) => {
  const fs = createMemoryFuseFileSystem();
  const input = await readFile(new URL(`../../spreadsheet-engine/src/formulas/fixtures/${file}`, import.meta.url));
  await writeFuseFile(fs, "/input.xlsx", input);
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const source = await readXlsx(input, context);
  const formulas = source.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(names.length * results.length);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  const cleanups: (() => void | Promise<void>)[] = [];
  const errors: string[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--recalc", "/input.xlsx", "/output.xlsx"]),
      signal: context.signal, stdin: toByteSource(""),
      stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const bytes = await readFuseFile(fs, "/output.xlsx");
    const saved = await readXlsx(bytes, context);
    for (const [functionIndex] of names.entries()) {
      const offset = functionIndex * results.length;
      for (const [index, expected] of results.entries()) {
        const value = { kind: "number", value: expected };
        expect(saved.sheets[0]!.cells.find(cell => cell.row === offset + index + 1 && cell.column === 1))
          .toMatchObject({ formula: formulas[offset + index]!.formula, value, cachedResult: value, formulaDirty: false });
      }
    }
    const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
    const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
    const savedFormulas = cells.filter(cell => cell.children.some(node => node.localName === "f"));
    expect(savedFormulas.map(cell => cell.children.find(node => node.localName === "f")!.text)).toEqual(
      names.flatMap(name =>
        ["10,7", "-10,7", "-10,-7", "10,-7", "-7.1", "10,0", "0.07,0.01"].map(args => `_xlfn.${name}(${args})`))
    );
    expect(savedFormulas.map(cell => Number(cell.children.find(node => node.localName === "v")!.text))).toEqual(
      names.flatMap(() => results)
    );
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
