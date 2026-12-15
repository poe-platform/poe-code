import { read, utils, write } from "@e965/xlsx";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

it.each([
  { update: "B2==9", values: [5, undefined, undefined, 9, 14, 2, 9], formulas: [undefined, undefined, undefined, "9"] },
  { update: "A1:B2==ROW()+COLUMN()", values: [2, 3, 3, 4, 12, 4, 4], formulas: Array(4).fill("ROW()+COLUMN()") }
])("retains merged formulas through --set $update with the published engine", async ({ update, values, formulas }) => {
  const sheet = utils.aoa_to_sheet([[5]]), book = utils.book_new();
  for (const [index, formula] of ["SUM(A1:B2)", "COUNTA(A1:B2)", "SUM(B2)"].entries())
    sheet[utils.encode_cell({ r: 0, c: index + 2 })] = { t: "n", f: formula };
  sheet["!ref"] = "A1:E2";
  sheet["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 1, c: 1 } }];
  utils.book_append_sheet(book, sheet, "Sheet1");
  const input = new Uint8Array(write(book, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [];
  await writeFuseFile(fs, "/input.xlsx", input);
  const command = createSsconvertCommand({ formats: [xlsxFormat] });
  try {
    let source = "/input.xlsx";
    for (const destination of ["/first.xlsx", "/repeat.xlsx"]) {
      const errors: string[] = [];
      const result = await command.execute({
        command: "ssconvert", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--recalc", ...(source === "/input.xlsx" ? ["--set", update] : []), source, destination]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); }
      });
      expect(result.exitCode, errors.join("")).toBe(0);
      const saved = read(await readFuseFile(fs, destination)).Sheets.Sheet1!;
      expect(["A1", "B1", "A2", "B2", "C1", "D1", "E1"].map(address => saved[address]?.v)).toEqual(values);
      expect(["A1", "B1", "A2", "B2"].map(address => saved[address]?.f)).toEqual(formulas);
      expect(saved["!merges"]).toEqual(sheet["!merges"]);
      source = destination;
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
