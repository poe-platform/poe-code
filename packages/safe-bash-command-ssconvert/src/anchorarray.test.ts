import { read, utils, write } from "@e965/xlsx";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

it("recalculates live XLSX spill references through the command and refreshes dependent values", async () => {
  const sheet = utils.aoa_to_sheet([[null, null, null, null, null, 1]]);
  utils.sheet_set_array_formula(sheet, "A1:B2", "_xlfn.MUNIT(2)*F1", true);
  utils.sheet_set_array_formula(sheet, "A5:B6", "MINVERSE(_xlfn.ANCHORARRAY(A1))", true);
  sheet.D1 = { t: "n", f: "SUM(_xlfn.ANCHORARRAY(A1))", v: 999 };
  sheet.D2 = { t: "n", f: "ROWS(_xlfn.ANCHORARRAY(A1))", v: 999 };
  sheet.D3 = { t: "n", f: "COLUMNS(_xlfn.ANCHORARRAY(A1))", v: 999 };
  sheet.H1 = { t: "n", f: "SUM(_xlfn.ANCHORARRAY(G1))", v: 999 };
  sheet.G2 = { t: "n", f: "1/0", v: 999 };
  sheet.H2 = { t: "n", f: "SUM(_xlfn.ANCHORARRAY(G2))", v: 999 };
  sheet["!ref"] = "A1:H6";
  let book = utils.book_new(); utils.book_append_sheet(book, sheet, "Checks");
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [];
  try {
    for (const scale of [1, 3]) {
      book.Sheets.Checks!.F1 = { t: "n", v: scale };
      const input = new Uint8Array(write(book, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
      await writeFuseFile(fs, "/input.xlsx", input);
      const errors: string[] = [];
      const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
        command: "ssconvert", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--recalc", "/input.xlsx", "/output.xlsx"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); }
      });
      expect(result.exitCode, errors.join("")).toBe(0);
      expect(errors).toEqual([]);
      book = read(await readFuseFile(fs, "/output.xlsx"), { xlfn: true });
      const saved = book.Sheets.Checks!;
      expect([saved.A1!.v, saved.B1!.v, saved.A2!.v, saved.B2!.v]).toEqual([scale, 0, 0, scale]);
      expect([saved.D1!.v, saved.D2!.v, saved.D3!.v]).toEqual([scale * 2, 2, 2]);
      expect([saved.A5!.v, saved.B5!.v, saved.A6!.v, saved.B6!.v]).toEqual([1 / scale, 0, 0, 1 / scale]);
      expect(saved.A1).toMatchObject({ f: "_xlfn.MUNIT(2)*F1", F: "A1:B2" });
      expect(saved.A5).toMatchObject({ f: "MINVERSE(_xlfn.ANCHORARRAY(A1))", F: "A5:B6" });
      for (const address of ["D1", "D2", "D3", "G2", "H1", "H2"]) expect(saved[address]!.f).toBe(sheet[address]!.f);
      expect(saved.H1).toMatchObject({ t: "e", v: 23 });
      expect(saved.H2).toMatchObject({ t: "e", v: 7 });
      expect(saved.F1).toMatchObject({ t: "n", v: scale });
      expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
    }
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
