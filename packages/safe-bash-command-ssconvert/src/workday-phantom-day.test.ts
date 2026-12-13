import { read, utils, write } from "@e965/xlsx";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

it.each([false, true])("recalculates WORKDAY caches and dependents across serial 60 (date1904=%s)", async date1904 => {
  // Saved Excel DATE_around_1900.xlsx, IronCalc cbb40012a4e3a69a989058ce0e24e17438668522:
  // Sheet1!A16 has WORKDAY(61,-1) cached as numeric 60.
  const cases = [[61, -1, undefined, 60], [60, 1, undefined, 61], [60, -1, undefined, 59],
    [59, 1, 60, 61], [60, 0, 60, 60]] as const;
  const sheet = utils.aoa_to_sheet(cases.map(([start, days, holiday]) => [start, days, holiday]));
  cases.forEach(([,, holiday], index) => {
    const row = index + 1;
    sheet[`D${row}`] = { t: "n", f: `WORKDAY(A${row},B${row}${holiday === undefined ? "" : `,C${row}`})`, z: "yyyy-mm-dd" };
    sheet[`E${row}`] = { t: "n", f: `D${row}+1` };
  });
  sheet["!ref"] = `A1:E${cases.length}`;
  const book = utils.book_new();
  book.Workbook = { WBProps: { date1904 } };
  utils.book_append_sheet(book, sheet, "Checks");
  const fs = createMemoryFuseFileSystem();
  const cleanups: (() => void | Promise<void>)[] = [];
  const errors: string[] = [];
  try {
    await writeFuseFile(fs, "/input.xlsx", write(book, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--recalc", "input.xlsx", "result.xlsx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    expect(errors).toEqual([]);
    // Read numeric serials without collapsing Excel's fictitious date into a Gregorian Date.
    const saved = read(await readFuseFile(fs, "/result.xlsx"), { cellDates: false }).Sheets.Checks!;
    cases.forEach(([,,, expected], index) => {
      const row = index + 1;
      expect(saved[`D${row}`]).toMatchObject({ t: "n", v: expected, f: sheet[`D${row}`]!.f });
      expect(saved[`E${row}`]).toMatchObject({ t: "n", v: expected + 1, f: `D${row}+1` });
    });
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
    await fs.destroy();
  }
});
