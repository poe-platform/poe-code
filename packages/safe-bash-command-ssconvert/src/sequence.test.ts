import { read, utils, write } from "@e965/xlsx";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

it("recalculates SEQUENCE arrays and dependent totals through the published engine", async () => {
  const sheet = utils.aoa_to_sheet([[10, true, "10"]]);
  utils.sheet_set_array_formula(sheet, "B2:D3", "_xlfn.SEQUENCE(2,3,A1,2)");
  for (const address of ["B2", "C2", "D2", "B3", "C3", "D3"]) Object.assign(sheet[address]!, { t: "n", v: 999 });
  sheet.F2 = { t: "n", v: 999, f: "SUM(B2:D3)" };
  sheet["!ref"] = "A1:F3";
  let book = utils.book_new(); utils.book_append_sheet(book, sheet, "S");
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [];
  try {
    for (const start of [10, 20]) {
      book.Sheets.S!.A1!.v = start;
      await writeFuseFile(fs, "/input.xlsx", new Uint8Array(write(book, { type: "buffer", bookType: "xlsx", ignoreEC: false })));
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
      book = read(await readFuseFile(fs, "/output.xlsx"), { xlfn: true });
      const saved = book.Sheets.S!;
      for (const [index, address] of ["B2", "C2", "D2", "B3", "C3", "D3"].entries()) {
        expect(saved[address]).toMatchObject({ t: "n", v: start + index * 2, F: "B2:D3" });
      }
      expect(saved.B2!.f).toBe("_xlfn.SEQUENCE(2,3,A1,2)");
      expect(saved.F2).toMatchObject({ t: "n", v: 6 * start + 30, f: "SUM(B2:D3)" });
      expect(saved.B1).toMatchObject({ t: "b", v: true });
      expect(saved.C1).toMatchObject({ t: "s", v: "10" });
    }
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
