import { read, utils, write } from "@e965/xlsx";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

it("recalculates parity with the published engine while preserving XLSX inputs and live formulas", async () => {
  const cases = [
    ["abc", "e", 15, 15], ["Hey", "e", 15, 15],
    ["5", "b", true, false], ["2.9", "b", false, true], ["-3", "b", true, false]
  ] as const;
  const sheet = utils.aoa_to_sheet(cases.map(([text]) => [text]));
  for (let row = 1; row <= cases.length; row++) {
    sheet[`B${row}`] = { t: "n", f: `ISODD(A${row})` };
    sheet[`C${row}`] = { t: "n", f: `ISEVEN(A${row})` };
  }
  sheet.A6 = { t: "e", v: 7 };
  sheet.B6 = { t: "n", f: "ISODD(A6)" };
  sheet.C6 = { t: "n", f: "ISEVEN(A6)" };
  sheet.B7 = { t: "n", f: 'ISODD("abc")' };
  sheet.C7 = { t: "n", f: 'ISEVEN("abc")' };
  sheet["!ref"] = "A1:C7";
  const workbook = utils.book_new(); utils.book_append_sheet(workbook, sheet, "Data");
  const input = new Uint8Array(write(workbook, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [];
  try {
    await writeFuseFile(fs, "/input.xlsx", input);
    const errors: string[] = [];
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--recalc", "input.xlsx", "output.xlsx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    expect(errors).toEqual([]);
    const saved = read(await readFuseFile(fs, "/output.xlsx")).Sheets.Data!;
    for (const [index, [text, type, odd, even]] of cases.entries()) {
      const row = index + 1;
      expect(saved[`A${row}`]).toMatchObject({ t: "s", v: text });
      expect(saved[`B${row}`]).toMatchObject({ t: type, v: odd, f: `ISODD(A${row})` });
      expect(saved[`C${row}`]).toMatchObject({ t: type, v: even, f: `ISEVEN(A${row})` });
    }
    expect(saved.A6).toMatchObject({ t: "e", v: 7 });
    for (const address of ["B6", "C6", "B7", "C7"])
      expect(saved[address]).toMatchObject({ t: "e", v: address.endsWith("6") ? 7 : 15, f: sheet[address]!.f });
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
