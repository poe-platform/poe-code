import { readFile } from "node:fs/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { read, write } from "@e965/xlsx";
import { expect, it } from "vitest";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

it("recalculates XLOOKUP dimension errors and live dependents through ssconvert", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = await readFile(new URL("./fixtures/xlookup-shape.xlsx", import.meta.url));
  const workbook = read(input, { sheetStubs: true });
  const sheet = workbook.Sheets[workbook.SheetNames[0]!]!;
  for (const [address, cell] of Object.entries(sheet)) {
    if (!address.startsWith("!") && cell.f) sheet[address] = { t: "n", v: 0, f: cell.f };
  }
  sheet.E3 = { t: "n", v: 0, f: "E2*2" };
  for (const amount of [20, 35]) {
    sheet.B3 = { t: "n", v: amount };
    await writeFuseFile(fs, "/input.xlsx", write(workbook, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
    const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
    try {
      const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
        command: "ssconvert", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--recalc", "input.xlsx", "result.xlsx"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); }
      });
      expect(result.exitCode, errors.join("")).toBe(0);
      expect(errors).toEqual([]);
      const after = read(await readFuseFile(fs, "/result.xlsx")).Sheets[workbook.SheetNames[0]!]!;
      expect(after.C2).toMatchObject({ t: "e", v: 15, f: "XLOOKUP(A3,A2:A3,TRUE)" });
      expect(after.D2).toMatchObject({ t: "e", v: 15, f: "XLOOKUP(A2,A2:A3,B2)" });
      expect(after.E2).toMatchObject({ t: "n", v: amount, f: "XLOOKUP(A3,A2:A3,B2:B3)" });
      expect(after.E3).toMatchObject({ t: "n", v: amount * 2, f: "E2*2" });
      for (const address of ["A2", "A3", "B2", "B3"]) {
        expect(after[address]).toMatchObject({ t: sheet[address]!.t, v: sheet[address]!.v });
      }
    } finally {
      for (const cleanup of cleanups.reverse()) await cleanup();
    }
  }
});
