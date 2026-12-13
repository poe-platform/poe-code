import { read, utils, write } from "@e965/xlsx";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { defaultSsconvertLimits } from "./engine.js";
import type { CapabilityContext } from "./contracts.js";

it("recalculates Excel IFERROR and LINEST arrays through the published XLSX dependencies", async () => {
  // Qualified Excel caches: IronCalc cbb40012, LOGICAL/IFERROR.xlsx C49:D55
  // and LINEST_LOGEST_issue_1599.xlsx F85:G86.
  const cases: [string, string, string, (number | string)[][]][] = [
    ["Cross", "IFERROR({1;0;2}/{0;0;0},{7,8})", "A1:B3", [[7, 8], [7, 8], [7, 8]]],
    ["Short", "IFERROR({1;2;3;4}/{0;1;1;0},{20;30})", "A1:A4", [[20], [2], [3], ["#N/A"]]],
    ["SameShape", "IFERROR({1;2;3;4}/{0;1;1;0},{20;30;40;50})", "A1:A4", [[20], [2], [3], [50]]],
    ["Scalar", "IFERROR({1;2;3;4}/{0;1;1;0},99)", "A1:A4", [[99], [2], [3], [99]]],
    ["Linest", "LINEST({2;4;7},{1;2;3},{FALSE,TRUE},{TRUE;FALSE})", "A1:B2", [[31 / 14, 2.5], [31 / 14, 2.5]]]
  ];
  const controls = ['IFERROR(1/0,99)', 'IFERROR(42,1/0)', 'IFERROR(Z99,"err")'];
  const source = utils.book_new();
  for (const [name, formula, range] of cases) {
    const sheet = utils.aoa_to_sheet([[999]]);
    utils.sheet_set_array_formula(sheet, range, formula);
    for (const [index, f] of controls.entries()) sheet[`D${index + 1}`] = { t: "n", v: -1, f };
    sheet["!ref"] = "A1:D4";
    utils.book_append_sheet(source, sheet, name);
  }
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const fs = createMemoryFuseFileSystem();
  let input: Uint8Array = write(source, { type: "buffer", bookType: "xlsx" });
  for (let pass = 0; pass < 2; pass++) {
    await writeFuseFile(fs, "/input.xlsx", input);
    const original = await readXlsx(input, context);
    const errors: string[] = [];
    const cleanups: (() => void | Promise<void>)[] = [];
    try {
      const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
        command: "ssconvert", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--recalc", "input.xlsx", "output.xlsx"]),
        signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); }
      });
      expect(result.exitCode, errors.join("")).toBe(0);
      input = await readFuseFile(fs, "/output.xlsx");
      const saved = read(input);
      const imported = await readXlsx(input, context);
      expect(imported.sheets.map(sheet => sheet.formulaGroups)).toEqual(original.sheets.map(sheet => sheet.formulaGroups));
      for (const [name, formula, range, expected] of cases) {
        const sheet = saved.Sheets[name]!;
        expect(sheet.A1).toMatchObject({ f: formula, F: range });
        for (const [row, values] of expected.entries()) for (const [column, value] of values.entries()) {
          const cell = sheet[utils.encode_cell({ r: row, c: column })]!;
          expect(cell.F).toBe(range);
          expect(cell.t).toBe(typeof value === "number" ? "n" : "e");
          if (typeof value === "number") expect(cell.v).toBeCloseTo(value, 12);
          else expect(cell.v).toBe(42);
        }
        for (const [index, value] of [99, 42, 0].entries()) {
          expect(sheet[`D${index + 1}`]).toMatchObject({ t: "n", v: value, f: controls[index] });
        }
      }
    } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
  }
});
