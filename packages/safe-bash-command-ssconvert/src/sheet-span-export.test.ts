import { read, utils, write } from "@e965/xlsx";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

it("keeps live simple sheet spans through --recalc, --set and cache-free XLSX round trips", async () => {
  const source = utils.book_new();
  utils.book_append_sheet(source, utils.aoa_to_sheet([[11]]), "Alpha");
  utils.book_append_sheet(source, utils.aoa_to_sheet([[22]]), "Beta");
  utils.book_append_sheet(source, {
    B1: { t: "n", f: "SUM(Alpha:Beta!A1)" }, C1: { t: "n", f: "B1*2" }, "!ref": "B1:C1"
  }, "Summary");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx" }));
  const fs = createMemoryFuseFileSystem();
  const cleanups: (() => void | Promise<void>)[] = [];
  await writeFuseFile(fs, "/input.xlsx", input);
  try {
    for (const [args, value] of [
      [["--recalc", "input.xlsx", "original.xlsx"], 11],
      [["--recalc", "cache-free.xlsx", "original-reopened.xlsx"], 11],
      [["--recalc", "--set", "Alpha!A1=20", "original.xlsx", "edited.xlsx"], 20],
      [["--recalc", "cache-free.xlsx", "edited-reopened.xlsx"], 20]
    ] as const) {
      const errors: string[] = [];
      const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
        command: "ssconvert", cwd: "/", env: {}, fs,
        ...createCommandArguments([...args]), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); }
      });
      expect(result.exitCode, errors.join("")).toBe(0);
      const saved = read(await readFuseFile(fs, "/" + args.at(-1)!));
      expect(saved.Sheets.Alpha!.A1).toMatchObject({ t: "n", v: value });
      expect(saved.Sheets.Beta!.A1).toMatchObject({ t: "n", v: 22 });
      // LibreOffice 24.2.7.2 recalculates this spelling; separately quoted
      // simple endpoints instead produce #NAME? in the same consumer.
      expect(saved.Sheets.Summary!.B1).toMatchObject({ t: "n", f: "SUM(Alpha:Beta!A1)", v: value + 22 });
      expect(saved.Sheets.Summary!.C1).toMatchObject({ t: "n", f: "B1*2", v: (value + 22) * 2 });
      for (const cell of [saved.Sheets.Summary!.B1!, saved.Sheets.Summary!.C1!]) delete cell.v;
      const cacheFree = new Uint8Array(write(saved, { type: "buffer", bookType: "xlsx" }));
      const reopened = read(cacheFree, { sheetStubs: true });
      expect(reopened.Sheets.Summary!.B1!.v).toBeUndefined();
      expect(reopened.Sheets.Summary!.C1!.v).toBeUndefined();
      await writeFuseFile(fs, "/cache-free.xlsx", cacheFree);
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
