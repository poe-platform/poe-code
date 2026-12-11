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

it("recalculates uncached FLOOR.MATH through ssconvert and saves Excel formulas", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = await readFile(new URL("../../spreadsheet-engine/src/formulas/fixtures/floor-math.xlsx", import.meta.url));
  await writeFuseFile(fs, "/input.xlsx", input);
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const source = await readXlsx(input, context);
  const formulas = source.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(8);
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
    const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
    const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
    const saved = await readXlsx(bytes, context);
    for (const [index, expected] of [7, -14, -14, -7, -7, -8, 0, 0.07].entries()) {
      const xml = cells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === `B${index + 2}`))!;
      expect(xml.children.find(node => node.localName === "f")!.text).toContain("_xlfn.FLOOR.MATH(");
      expect(Number(xml.children.find(node => node.localName === "v")!.text)).toBe(expected);
      const value = { kind: "number", value: expected };
      expect(saved.sheets[0]!.cells.find(cell => cell.row === index + 1 && cell.column === 1))
        .toMatchObject({ formula: formulas[index]!.formula, value, cachedResult: value, formulaDirty: false });
    }
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
