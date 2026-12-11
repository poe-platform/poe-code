import { readFile } from "node:fs/promises";
import { read, write } from "@e965/xlsx";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

it.each([
  { file: "formulatext-no-cache.xlsx", expected: {
    B1: "#N/A", B2: "=1+1", B3: "=1/0", A4: "=B4", B4: "=B4", A5: "=FORMULATEXT(A5)"
  } },
  { file: "formulatext-excel-reference.xlsx", expected: {
    B2: "#N/A", B3: "#N/A", B4: "#N/A", B5: "=1", B6: "=1/0", B7: "=B7",
    B8: "=SIN(1/16)", B9: "#N/A", B10: "=1+1", B11: "=A1", B12: "=E1-6+3",
    A13: "=FORMULATEXT(A13)", B13: "=FORMULATEXT(A13)",
    A14: "=FORMULATEXT(A3)", B14: "=FORMULATEXT(OFFSET(A1,2,1))",
    B15: "#N/A", B16: "#N/A", B17: "#N/A", E1: "=E1 NOT CIRCULAR!", F1: "=E1 NOT CIRCULAR!"
  } }
])("recalculates uncached formula syntax and preserves live formulas in $file", async ({ file, expected }) => {
  const input = await readFile(new URL(`./fixtures/${file}`, import.meta.url));
  const before = read(input, { xlfn: true, sheetStubs: true });
  const original = before.Sheets[before.SheetNames[0]!]!;
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [];
  await writeFuseFile(fs, "/input.xlsx", input);
  try {
    const errors: string[] = [];
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--recalc", "/input.xlsx", "/output.xlsx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    expect(errors).toEqual(file === "formulatext-excel-reference.xlsx"
      ? ["XLSX writer does not export workbook record 'theme'\n"] : []);
    const book = read(await readFuseFile(fs, "/output.xlsx"), { xlfn: true });
    const saved = book.Sheets[book.SheetNames[0]!]!;
    for (const [address, value] of Object.entries(expected)) {
      expect(saved[address], address).toMatchObject(value === "#N/A" ? { t: "e", v: 42 } : { t: "s", v: value });
    }
    for (const [address, cell] of Object.entries(original)) {
      if (address.startsWith("!")) continue;
      if (cell.f) {
        expect(cell.t).toBe("z");
        expect(saved[address]?.f, address).toBe(cell.f);
      } else if (cell.t !== "z") expect(saved[address], address).toMatchObject({ t: cell.t, v: cell.v });
    }
    if (file === "formulatext-excel-reference.xlsx") {
      for (let row = 2; row <= 17; row++) expect(saved[`B${row}`]?.f).toBe(`_xlfn.FORMULATEXT(A${row})`);
      expect(saved.A6).toMatchObject({ t: "e", v: 7 });
      expect(saved.A12).toMatchObject({ t: "e", v: 15 });
      expect(saved.A10).toMatchObject({ t: "n", v: 2 });
    } else {
      expect(saved.A3).toMatchObject({ t: "e", v: 7 });
      expect(saved.A2).toMatchObject({ t: "n", v: 2 });
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(new Uint8Array(input));
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});

it("refreshes FORMULATEXT and dependent values after a formula edit instead of keeping cached text", async () => {
  const input = await readFile(new URL("./fixtures/formulatext-no-cache.xlsx", import.meta.url));
  let book = read(input, { xlfn: true, sheetStubs: true });
  const sheetName = book.SheetNames[0]!;
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [];
  try {
    for (const formula of ["1+1", "10+20"]) {
      const sheet = book.Sheets[sheetName]!;
      sheet.A2 = { f: formula, t: "n", v: 999 };
      sheet.B2 = { f: "_xlfn.FORMULATEXT(A2)", t: "s", v: "stale" };
      sheet.C2 = { f: "LEN(B2)+A2", t: "n", v: 999 };
      sheet["!ref"] = "A1:C5";
      await writeFuseFile(fs, "/input.xlsx", new Uint8Array(write(book, { type: "buffer", bookType: "xlsx", ignoreEC: false })));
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
      expect(book.Sheets[sheetName]!.B2).toMatchObject({ f: "_xlfn.FORMULATEXT(A2)", t: "s", v: "=" + formula });
      expect(book.Sheets[sheetName]!.C2).toMatchObject({ f: "LEN(B2)+A2", t: "n", v: formula === "1+1" ? 6 : 36 });
    }
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
