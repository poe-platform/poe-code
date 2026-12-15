import { read, utils, write } from "@e965/xlsx";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createSsconvertCommand } from "./commands.js";
import { odsFormat } from "./formats/ods.js";
import { xlsxFormat } from "./formats/xlsx.js";

it.each(["legacy", "dynamic", "zero"])("materializes XLOOKUP matrix blanks through recalculation and ODS (%s)", async mode => {
  const sheet = utils.aoa_to_sheet([[1, 2], [7, 9], [undefined, 8]]);
  if (mode === "zero") sheet.A3 = { t: "n", v: 0 };
  utils.sheet_set_array_formula(sheet, "D1:D2", "_xlfn.XLOOKUP(1,A1:B1,A2:B3)", mode === "dynamic");
  for (const [row, formula] of ["COUNT(D1:D2)", "ISBLANK(D2)", "COUNTBLANK(D1:D2)", "SUM(D1:D2)", "D2+1"].entries())
    sheet[`H${row + 1}`] = { t: "n", f: formula };
  sheet["!ref"] = "A1:H5";
  const book = utils.book_new(); utils.book_append_sheet(book, sheet, "S");
  const input = new Uint8Array(write(book, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [];
  await writeFuseFile(fs, "/input.xlsx", input);
  const command = createSsconvertCommand({ formats: [xlsxFormat, odsFormat] });
  try {
    let source = "/input.xlsx";
    for (const destination of ["/first.xlsx", "/repeat.xlsx", "/matrix.ods", "/roundtrip.xlsx"]) {
      const errors: string[] = [];
      const result = await command.execute({
        command: "ssconvert", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--recalc", source, destination]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); }
      });
      expect(result.exitCode, errors.join("")).toBe(0);
      if (destination.endsWith(".xlsx")) {
        const saved = read(await readFuseFile(fs, destination)).Sheets.S!;
        expect(saved.D1).toMatchObject({ t: "n", v: 7, f: "XLOOKUP(1,A1:B1,A2:B3)", F: "D1:D2" });
        expect(saved.D2).toMatchObject({ t: "n", v: 0 });
        expect([saved.H1!.v, saved.H2!.v, saved.H3!.v, saved.H4!.v, saved.H5!.v]).toEqual([2, false, 0, 7, 1]);
      }
      source = destination;
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
